/* eslint-disable */
// accessibility-tree-helper.js
// Injected script to generate an accessibility-like tree of the visible page
// Elements receive stable refs (ref_*) via WeakRef mapping for later reference.

(function () {
  if (window.__ACCESSIBILITY_TREE_HELPER_INITIALIZED__) return;
  window.__ACCESSIBILITY_TREE_HELPER_INITIALIZED__ = true;

  // ============================================================================
  // Runtime UI localization (zh-CN default, follows chrome.storage.local uiLocale)
  // ============================================================================
  const I18N = [
    ['Record-Replay 运行日志', 'Record-Replay Run Log'], // 0: a11yLogTitle
    ['点击选取元素（Esc 取消）', 'Click to pick an element (Esc to cancel)'], // 1: a11yPickerTip
    ['请输入参数 {label} ({key})', 'Enter parameter {label} ({key})'], // 2: a11yPromptParameter
    ['请输入回放参数', 'Enter replay parameters'], // 3: a11yReplayParamsTitle
    [' (敏感)', ' (sensitive)'], // 4: a11ySensitiveSuffix
    ['确定', 'OK'], // 5: a11yOk
    ['取消', 'Cancel'], // 6: a11yCancel
  ];
  let uiLocale = 'zh-CN';
  const localeListeners = new Set();
  function normalizeUiLocale(v) {
    return typeof v === 'string' && v.trim().toLowerCase().startsWith('en') ? 'en' : 'zh-CN';
  }
  function tr(i, p) {
    const e = I18N[i];
    const tpl = e ? e[uiLocale === 'en' ? 1 : 0] || e[0] : String(i);
    if (!p) return tpl;
    return tpl.replace(/\{([^{}]+)\}/g, (m, k) =>
      p[k] !== undefined && p[k] !== null ? String(p[k]) : m,
    );
  }
  function applyLocale(next) {
    const n = normalizeUiLocale(next);
    if (n === uiLocale) return;
    uiLocale = n;
    localeListeners.forEach((fn) => {
      try {
        fn(uiLocale);
      } catch {}
    });
  }
  (function initLocale() {
    try {
      const s = typeof chrome !== 'undefined' && chrome && chrome.storage;
      if (!s) return;
      if (s.onChanged) {
        s.onChanged.addListener((c, a) => {
          if ((!a || a === 'local') && c && c.uiLocale) applyLocale(c.uiLocale.newValue);
        });
      }
      if (s.local && s.local.get) {
        const r = s.local.get('uiLocale', (res) => applyLocale(res && res.uiLocale));
        if (r && r.then) r.then((res) => applyLocale(res && res.uiLocale)).catch(() => {});
      }
    } catch {}
  })();

  // Traversal and output limits to ensure stability on very large/complex pages
  const MAX_DEPTH = 30; // maximum DOM depth to traverse
  const MAX_NODES = 4000; // hard limit on included nodes to avoid long blocking on huge DOMs
  // Work budget: every visited element (included or excluded) can cost a
  // getComputedStyle/layout read, so cap total visited nodes too. This keeps
  // pages with tens of thousands of hidden/filtered wrappers bounded.
  const MAX_VISITED_NODES = 20000;
  const MAX_LINE_LABEL = 100; // max characters for a single label in output
  const MAX_ATTR_VALUE = 160; // max characters for emitted attribute values (id/href/etc.)
  const MAX_LABEL_SOURCE = MAX_LINE_LABEL * 4; // cap raw attribute/text reads for labels
  const REF_MAP_LIMIT = 1000; // limit size of the ref map to keep payload small
  const DEFAULT_MAX_LINES = 300; // default line window used by chrome_read_page
  const WINDOW_REF_MARGIN = 32; // extra detailed lines past the window for ref slack

  /**
   * Normalize an attribute value for single-line output: collapse whitespace
   * (so newlines cannot forge extra tree lines), escape quotes/backslashes and
   * hard-cap length. Drops nothing else, so URLs stay readable.
   * @param {string} value
   * @param {number} [maxLen]
   * @returns {string}
   */
  function sanitizeAttrValue(value, maxLen) {
    const limit = maxLen || MAX_ATTR_VALUE;
    let text = String(value == null ? '' : value)
      .replace(/\s+/g, ' ')
      .trim();
    if (text.length > limit) text = text.slice(0, Math.max(0, limit - 3)) + '...';
    return text.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  }

  /**
   * Append ` name="value"` to a line with the value capped/sanitized.
   * @param {string} line
   * @param {string} name
   * @param {string|null} value
   */
  function appendAttr(line, name, value) {
    if (value == null || value === '') return line;
    const safe = sanitizeAttrValue(value);
    if (!safe) return line;
    return `${line} ${name}="${safe}"`;
  }

  // Hoisted lookup tables: these were rebuilt on every node before, which made
  // large DOM traversals needlessly slow.
  const SKIP_TAGS = new Set(['script', 'style', 'meta', 'link', 'title', 'noscript']);
  const INTERACTIVE_TAGS = new Set([
    'a',
    'button',
    'input',
    'select',
    'textarea',
    'details',
    'summary',
  ]);
  const INTERACTIVE_ROLES = new Set([
    'button',
    'link',
    'checkbox',
    'radio',
    'switch',
    'slider',
    'option',
    'menuitem',
    'textbox',
    'searchbox',
    'combobox',
    'spinbutton',
    'tab',
    'treeitem',
  ]);
  const STRUCTURAL_TAGS = new Set([
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'nav',
    'main',
    'header',
    'footer',
    'section',
    'article',
    'aside',
  ]);
  const ROLE_BY_TAG = Object.freeze({
    a: 'link',
    button: 'button',
    select: 'combobox',
    textarea: 'textbox',
    h1: 'heading',
    h2: 'heading',
    h3: 'heading',
    h4: 'heading',
    h5: 'heading',
    h6: 'heading',
    img: 'image',
    nav: 'navigation',
    main: 'main',
    header: 'banner',
    footer: 'contentinfo',
    section: 'region',
    article: 'article',
    aside: 'complementary',
    form: 'form',
    table: 'table',
    ul: 'list',
    ol: 'list',
    li: 'listitem',
    label: 'label',
  });

  // Keep a weak map from ref id to elements
  if (!window.__claudeElementMap) window.__claudeElementMap = {};
  if (!window.__claudeRefCounter) window.__claudeRefCounter = 0;

  /**
   * Infer ARIA-like role from element
   * @param {Element} el
   * @param {string} [tag] Pre-lowercased tag name
   * @param {string|null} [roleAttr] Pre-read role attribute
   * @returns {string}
   */
  function inferRole(el, tag, roleAttr) {
    const role = roleAttr !== undefined ? roleAttr : el.getAttribute('role');
    if (role) return role;
    const t = tag || el.tagName.toLowerCase();
    if (t === 'input') {
      const type = el.getAttribute('type') || '';
      if (type === 'submit' || type === 'button' || type === 'file') return 'button';
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      return 'textbox';
    }
    return ROLE_BY_TAG[t] || 'generic';
  }

  /**
   * Lazily build a map of `label[for]` text. The old code ran a document-wide
   * attribute query for every element that had an id, which dominated large
   * page traversals.
   */
  let labelForCache = null;
  function getLabelTextFor(id) {
    if (labelForCache === null) {
      labelForCache = new Map();
      try {
        const labels = document.querySelectorAll('label[for]');
        for (let i = 0; i < labels.length; i++) {
          const lab = labels[i];
          const key = lab.getAttribute('for');
          if (key && !labelForCache.has(key)) labelForCache.set(key, lab);
        }
      } catch (_) {
        /* ignore */
      }
    }
    const lab = labelForCache.get(id);
    if (!lab || !lab.textContent) return '';
    return lab.textContent.trim().slice(0, MAX_LABEL_SOURCE);
  }

  /**
   * Derive readable label for element.
   * @param {Element} el
   * @param {string} [tag] Pre-lowercased tag name
   * @param {boolean} [presenceOnly] Only report whether a label exists (cheap)
   * @returns {string}
   */
  function inferLabel(el, tag, presenceOnly) {
    const t = tag || el.tagName.toLowerCase();
    if (t === 'select') {
      const sel = /** @type {HTMLSelectElement} */ (el);
      const opt = sel.querySelector('option[selected]') || sel.options[sel.selectedIndex];
      if (opt && opt.textContent) {
        const s = opt.textContent.trim();
        if (s) return presenceOnly ? '1' : s.slice(0, MAX_LABEL_SOURCE);
      }
    }
    const aria = el.getAttribute('aria-label');
    if (aria) {
      const s = aria.trim().slice(0, MAX_LABEL_SOURCE);
      if (s) return presenceOnly ? '1' : s;
    }
    const placeholder = el.getAttribute('placeholder');
    if (placeholder) {
      const s = placeholder.trim().slice(0, MAX_LABEL_SOURCE);
      if (s) return presenceOnly ? '1' : s;
    }
    const title = el.getAttribute('title');
    if (title) {
      const s = title.trim().slice(0, MAX_LABEL_SOURCE);
      if (s) return presenceOnly ? '1' : s;
    }
    const alt = el.getAttribute('alt');
    if (alt) {
      const s = alt.trim().slice(0, MAX_LABEL_SOURCE);
      if (s) return presenceOnly ? '1' : s;
    }
    const elId = /** @type {HTMLElement} */ (el).id;
    if (elId) {
      const labText = getLabelTextFor(elId);
      if (labText) return presenceOnly ? '1' : labText;
    }
    if (t === 'input') {
      const input = /** @type {HTMLInputElement} */ (el);
      const type = input.getAttribute('type') || '';
      const val = input.getAttribute('value');
      if (type === 'submit' && val && val.trim()) return presenceOnly ? '1' : val.trim();
      if (input.value && input.value.length < 50 && input.value.trim())
        return presenceOnly ? '1' : input.value.trim();
    }
    if (t === 'button' || t === 'a' || t === 'summary') {
      let text = '';
      for (let i = 0; i < el.childNodes.length; i++) {
        const n = el.childNodes[i];
        if (n.nodeType === Node.TEXT_NODE) {
          if (text.length <= MAX_LABEL_SOURCE) text += n.textContent || '';
          if (presenceOnly && text.trim()) return '1';
        }
      }
      if (text.trim()) return presenceOnly ? '1' : text.trim().slice(0, MAX_LABEL_SOURCE);
    }
    if (t.length === 2 && t.charCodeAt(0) === 104 /* h */) {
      const d = t.charCodeAt(1);
      if (d >= 49 && d <= 54) {
        const s = el.textContent;
        if (s && s.trim()) return presenceOnly ? '1' : s.trim().substring(0, MAX_LINE_LABEL);
      }
    }
    if (t === 'img') {
      const src = el.getAttribute('src');
      if (src) {
        const file = src.split('/').pop()?.split('?')[0];
        return presenceOnly ? '1' : `Image: ${file}`;
      }
    }
    let agg = '';
    for (let i = 0; i < el.childNodes.length; i++) {
      const n = el.childNodes[i];
      if (n.nodeType === Node.TEXT_NODE) {
        if (agg.length > MAX_LABEL_SOURCE) break;
        agg += n.textContent || '';
        if (presenceOnly && agg.trim().length >= 3) return '1';
      }
    }
    const trimmed = agg.trim();
    if (trimmed && trimmed.length >= 3) {
      if (presenceOnly) return '1';
      return trimmed.length > 50 ? trimmed.substring(0, 50) + '...' : trimmed;
    }
    return '';
  }

  /**
   * Whether the element is interactive
   * @param {Element} el
   * @param {string} [tag] Pre-lowercased tag name
   * @param {string|null} [roleAttr] Pre-read role attribute
   */
  function isInteractive(el, tag, roleAttr) {
    // Native interactive tags
    const t = tag || el.tagName.toLowerCase();
    if (INTERACTIVE_TAGS.has(t)) return true;

    // Generic interactive hints
    if (el.getAttribute('onclick') != null) return true;
    const tabindex = el.getAttribute('tabindex');
    if (
      tabindex != null &&
      String(tabindex).trim() !== '' &&
      !String(tabindex).trim().startsWith('-')
    )
      return true;
    if (el.getAttribute('contenteditable') === 'true') return true;

    // ARIA roles commonly used by custom elements
    const role = roleAttr !== undefined ? roleAttr : el.getAttribute('role') || '';
    if (role && INTERACTIVE_ROLES.has(role.toLowerCase())) return true;

    // Shadow host case: treat host as interactive if its open shadow root contains
    // an interactive control (textarea/input/select/button/a or contenteditable).
    try {
      const anyEl = /** @type {any} */ (el);
      const sr = anyEl && anyEl.shadowRoot ? anyEl.shadowRoot : null;
      if (sr) {
        const inner = sr.querySelector(
          'input, textarea, select, button, a[href], [contenteditable="true"], [role="button"], [role="link"], [role="textbox"], [role="combobox"], [role="searchbox"], [role="menuitem"], [role="option"], [role="switch"], [role="radio"], [role="checkbox"], [role="tab"], [role="slider"]',
        );
        if (inner) return true;
      }
    } catch (_) {
      /* ignore */
    }
    return false;
  }

  /**
   * Structural containers useful to include
   * @param {Element} el
   * @param {string} [tag] Pre-lowercased tag name
   * @param {string|null} [roleAttr] Pre-read role attribute
   */
  function isStructural(el, tag, roleAttr) {
    const t = tag || el.tagName.toLowerCase();
    if (STRUCTURAL_TAGS.has(t)) return true;
    const role = roleAttr !== undefined ? roleAttr : el.getAttribute('role');
    return role != null;
  }

  /**
   * Form-ish containers to keep
   * @param {Element} el
   * @param {string} [tag] Pre-lowercased tag name
   * @param {string|null} [roleAttr] Pre-read role attribute
   */
  function isFormishContainer(el, tag, roleAttr) {
    const t = tag || el.tagName.toLowerCase();
    const role =
      roleAttr !== undefined ? roleAttr : (el.getAttribute && el.getAttribute('role')) || '';
    const id = /** @type {HTMLElement} */ (el).id || '';
    // Normalize className for HTML/SVG elements
    let cls = '';
    try {
      const attr = el.getAttribute && el.getAttribute('class');
      if (typeof attr === 'string') cls = attr;
      else {
        const cn = /** @type {any} */ (el).className;
        if (typeof cn === 'string') cls = cn;
        else if (cn && typeof cn.baseVal === 'string') cls = cn.baseVal;
      }
    } catch (e) {
      /* ignore */
    }
    return (
      role === 'search' ||
      role === 'form' ||
      role === 'group' ||
      role === 'toolbar' ||
      role === 'navigation' ||
      tag === 'form' ||
      tag === 'fieldset' ||
      tag === 'nav' ||
      tag === 'legend' ||
      id.includes('search') ||
      cls.includes('search') ||
      id.includes('form') ||
      cls.includes('form') ||
      id.includes('menu') ||
      cls.includes('menu') ||
      id.includes('nav') ||
      cls.includes('nav')
    );
  }

  // Utility: query CSS across open shadow roots (best-effort)
  function querySelectorDeepFirst(selector) {
    try {
      // Fast path
      const direct = document.querySelector(selector);
      if (direct) return direct;
    } catch (_) {}
    const visited = new Set();
    const stack = [document.documentElement];
    while (stack.length) {
      const node = stack.pop();
      if (!node || visited.has(node)) continue;
      visited.add(node);
      try {
        const root = /** @type {any} */ (node).shadowRoot || (node.nodeType === 9 ? node : null);
        if (root) {
          try {
            const hit = root.querySelector(selector);
            if (hit) return hit;
          } catch (_) {}
        }
      } catch (_) {}
      // Traverse DOM and shadow roots
      try {
        const children = /** @type {Element} */ (node).children || [];
        for (let i = 0; i < children.length; i++) stack.push(children[i]);
        const sr = /** @type {any} */ (node).shadowRoot;
        if (sr && sr.children) {
          for (let i = 0; i < sr.children.length; i++) stack.push(sr.children[i]);
        }
      } catch (_) {}
    }
    return null;
  }

  /**
   * Query CSS selector and return match info including uniqueness check.
   * @param {string} selector - CSS selector to query
   * @param {boolean} allowMultiple - If true, skip uniqueness check and return first match
   * @returns {{element: Element | null, matchCount: number, error?: string}}
   * Note: matchCount is capped at 2 (where 2 means "2 or more") for performance
   */
  function querySelectorWithUniquenessCheck(selector, allowMultiple = false) {
    const seen = new Set();
    let firstMatch = null;
    let matchCount = 0;

    const recordMatch = (el) => {
      if (!(el instanceof Element) || seen.has(el)) return false;
      seen.add(el);
      matchCount++;
      if (!firstMatch) firstMatch = el;
      // Short-circuit if:
      // - allowMultiple is true and we found first match (no need to continue)
      // - allowMultiple is false and we found multiple matches
      if (allowMultiple && firstMatch) return true;
      if (!allowMultiple && matchCount >= 2) return true;
      return false;
    };

    // Query in main document
    let selectorError = null;
    try {
      const directMatches = document.querySelectorAll(selector);
      for (let i = 0; i < directMatches.length; i++) {
        if (recordMatch(directMatches[i])) {
          // Early exit: either found first match (allowMultiple) or found multiple (not allowed)
          return { element: firstMatch, matchCount: allowMultiple ? 1 : 2 };
        }
      }
    } catch (e) {
      selectorError = e;
    }

    if (selectorError) {
      return {
        element: null,
        matchCount: 0,
        error: `Invalid CSS selector "${selector}": ${selectorError.message || selectorError}`,
      };
    }

    // If allowMultiple and we already have a match, return immediately
    if (allowMultiple && firstMatch) {
      return { element: firstMatch, matchCount: 1 };
    }

    // Query in shadow DOMs
    const visited = new Set();
    const stack = [document.documentElement];
    while (stack.length) {
      const node = stack.pop();
      if (!node || visited.has(node)) continue;
      visited.add(node);

      try {
        const shadowRoot = /** @type {any} */ (node).shadowRoot;
        if (shadowRoot) {
          try {
            const shadowMatches = shadowRoot.querySelectorAll(selector);
            for (let i = 0; i < shadowMatches.length; i++) {
              if (recordMatch(shadowMatches[i])) {
                // Early exit: either found first match (allowMultiple) or found multiple (not allowed)
                return { element: firstMatch, matchCount: allowMultiple ? 1 : 2 };
              }
            }
          } catch (e) {
            return {
              element: null,
              matchCount: 0,
              error: `Invalid CSS selector "${selector}": ${e.message || e}`,
            };
          }

          // Add shadow root children to stack
          try {
            const shadowChildren = shadowRoot.children || [];
            for (let i = 0; i < shadowChildren.length; i++) {
              stack.push(shadowChildren[i]);
            }
          } catch (_) {}
        }
      } catch (_) {}

      // Add regular children to stack
      try {
        const children = /** @type {Element} */ (node).children || [];
        for (let i = 0; i < children.length; i++) {
          stack.push(children[i]);
        }
      } catch (_) {}
    }

    return { element: firstMatch, matchCount: Math.min(matchCount, 2) };
  }

  /**
   * Query XPath selector and return match info including uniqueness check.
   * @param {string} selector - XPath selector to query
   * @param {boolean} allowMultiple - If true, skip uniqueness check and return first match
   * @returns {{element: Element | null, matchCount: number, error?: string}}
   * Note: matchCount is capped at 2 (where 2 means "2 or more") for performance
   */
  function queryXPathWithUniquenessCheck(selector, allowMultiple = false) {
    if (!selector) {
      return { element: null, matchCount: 0 };
    }

    try {
      if (allowMultiple) {
        // When multiple matches are allowed, use ANY_UNORDERED_NODE_TYPE for performance
        // This returns just the first match without evaluating the entire result set
        const result = document.evaluate(
          selector,
          document,
          null,
          XPathResult.ANY_UNORDERED_NODE_TYPE,
          null,
        );
        const firstMatch =
          result.singleNodeValue instanceof Element
            ? /** @type {Element} */ (result.singleNodeValue)
            : null;
        return { element: firstMatch, matchCount: firstMatch ? 1 : 0 };
      } else {
        // When uniqueness is required, use ORDERED_NODE_SNAPSHOT_TYPE to count matches
        const snapshot = document.evaluate(
          selector,
          document,
          null,
          XPathResult.ORDERED_NODE_SNAPSHOT_TYPE,
          null,
        );
        const totalMatches = snapshot.snapshotLength;
        // Cap at 2 for performance (2 means "2 or more")
        const matchCount = Math.min(totalMatches, 2);
        const firstMatch =
          totalMatches > 0 && snapshot.snapshotItem(0) instanceof Element
            ? /** @type {Element} */ (snapshot.snapshotItem(0))
            : null;
        return { element: firstMatch, matchCount };
      }
    } catch (e) {
      return {
        element: null,
        matchCount: 0,
        error: `Invalid XPath "${selector}": ${e.message || e}`,
      };
    }
  }

  /**
   * Decide whether a node belongs in the tree and cache the cheap facts used
   * by both the counting pass and the detail pass. Returns null when excluded.
   * @param {Element} el
   * @param {number} depth
   * @param {{filter?: 'all'|'interactive', maxDepth?: number}} cfg
   */
  function analyzeElement(el, depth, cfg) {
    const tag = el.tagName.toLowerCase();
    if (SKIP_TAGS.has(tag)) return null;
    if (el.getAttribute('aria-hidden') === 'true') return null;

    let cs = null;
    try {
      cs = window.getComputedStyle(/** @type {HTMLElement} */ (el));
    } catch (_) {
      return null;
    }
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return null;
    const he = /** @type {HTMLElement} */ (el);
    if (!(he.offsetWidth > 0 && he.offsetHeight > 0)) return null;

    let rect = null;
    if (cfg.filter !== 'all' && depth !== 0) {
      rect = he.getBoundingClientRect();
      if (!(
        rect.top < window.innerHeight &&
        rect.bottom > 0 &&
        rect.left < window.innerWidth &&
        rect.right > 0
      ))
        return null;
    }

    const roleAttr = el.getAttribute('role');
    const interactive = isInteractive(el, tag, roleAttr);
    if (cfg.filter === 'interactive') {
      return interactive ? { tag, cs, rect, roleAttr, interactive, label: undefined } : null;
    }
    if (interactive) return { tag, cs, rect, roleAttr, interactive, label: undefined };
    if (isStructural(el, tag, roleAttr))
      return { tag, cs, rect, roleAttr, interactive: false, label: undefined };
    if (inferLabel(el, tag, true))
      return { tag, cs, rect, roleAttr, interactive: false, label: undefined };
    if (isFormishContainer(el, tag, roleAttr))
      return { tag, cs, rect, roleAttr, interactive: false, label: undefined };
    return null;
  }

  /**
   * Root nodes (depth 0) are always included, mirroring the old
   * `shouldInclude(el) || depth === 0` behaviour without paying visibility
   * checks for the root.
   */
  function makeRootInfo(el) {
    const tag = el.tagName.toLowerCase();
    const roleAttr = el.getAttribute('role');
    return {
      tag,
      cs: null,
      rect: null,
      roleAttr,
      interactive: isInteractive(el, tag, roleAttr),
      label: undefined,
    };
  }

  /**
   * Cache of per-parent sibling positions. Building it once per parent keeps
   * selector generation O(children) instead of O(children) per ref.
   */
  function getSiblingPosition(parent, el, cache) {
    let entry = cache.get(parent);
    if (!entry) {
      entry = { index: new Map(), total: new Map() };
      const children = parent.children;
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        const tag = child.tagName;
        const n = (entry.total.get(tag) || 0) + 1;
        entry.total.set(tag, n);
        entry.index.set(child, n);
      }
      cache.set(parent, entry);
    }
    return {
      index: entry.index.get(el) || 1,
      total: entry.total.get(el.tagName) || 1,
    };
  }

  /**
   * Generate a fairly stable CSS selector
   * @param {Element} el
   * @param {WeakMap<Element, {index: Map<Element, number>, total: Map<string, number>}>} [indexCache]
   * @returns {string}
   */
  function generateSelector(el, indexCache) {
    if (!(el instanceof Element)) return '';
    if (/** @type {HTMLElement} */ (el).id) {
      const idSel = `#${CSS.escape(/** @type {HTMLElement} */ (el).id)}`;
      if (document.querySelectorAll(idSel).length === 1) return idSel;
    }
    for (const attr of ['data-testid', 'data-cy', 'name']) {
      const attrValue = el.getAttribute(attr);
      if (attrValue) {
        const s = `[${attr}="${CSS.escape(attrValue)}"]`;
        if (document.querySelectorAll(s).length === 1) return s;
      }
    }
    const cache = indexCache || new WeakMap();
    let path = '';
    let current = el;
    while (current && current.nodeType === Node.ELEMENT_NODE && current.tagName !== 'BODY') {
      let selector = current.tagName.toLowerCase();
      const parent = current.parentElement;
      if (parent) {
        const pos = getSiblingPosition(parent, current, cache);
        if (pos.total > 1) selector += `:nth-of-type(${pos.index})`;
      }
      path = path ? `${selector} > ${path}` : selector;
      current = parent;
    }
    return path ? `body > ${path}` : 'body';
  }

  /**
   * Ensure a stable ref id exists for an element, reusing an existing one.
   * `refByElement` is a reverse index built once per traversal; the old code
   * scanned the whole ref map for every included node (O(n^2) on big pages).
   * @param {Element} el
   * @param {WeakMap<Element, string>} refByElement
   * @returns {string}
   */
  function ensureRef(el, refByElement) {
    let refId = refByElement.get(el);
    if (!refId) {
      refId = `ref_${++window.__claudeRefCounter}`;
      window.__claudeElementMap[refId] = new WeakRef(el);
      refByElement.set(el, refId);
    }
    return refId;
  }

  function getComputedStyleSafe(el) {
    try {
      return window.getComputedStyle(/** @type {HTMLElement} */ (el));
    } catch (_) {
      return null;
    }
  }

  /**
   * Build one output line plus its ref bookkeeping.
   * @param {Element} el
   * @param {number} depth
   * @param {{tag:string, cs:CSSStyleDeclaration|null, rect:DOMRect|null, roleAttr:string|null, interactive:boolean, label:string|undefined}} info
   * @param {WeakMap<Element, string>} refByElement
   */
  function buildLine(el, depth, info, refByElement) {
    const role = inferRole(el, info.tag, info.roleAttr);
    let label = info.label === undefined ? inferLabel(el, info.tag, false) : info.label;
    const refId = ensureRef(el, refByElement);
    const rect = info.rect || /** @type {HTMLElement} */ (el).getBoundingClientRect();
    const cx = Math.round(rect.left + rect.width / 2);
    const cy = Math.round(rect.top + rect.height / 2);
    let line = `${'  '.repeat(depth)}- ${role}`;
    if (label) {
      label = label.replace(/\s+/g, ' ').substring(0, MAX_LINE_LABEL);
      line += ` "${label.replace(/"/g, '\\"')}"`;
    }
    line += ` [ref=${refId}] (x=${cx},y=${cy})`;
    const elId = /** @type {HTMLElement} */ (el).id;
    if (elId) line = appendAttr(line, 'id', elId);
    const href = el.getAttribute('href');
    if (href) line = appendAttr(line, 'href', href);
    const type = el.getAttribute('type');
    if (type) line = appendAttr(line, 'type', type);
    const placeholder = el.getAttribute('placeholder');
    if (placeholder) line = appendAttr(line, 'placeholder', placeholder);
    const dataTestId = el.getAttribute('data-testid');
    if (dataTestId) line = appendAttr(line, 'data-testid', dataTestId);
    // Surface disabled/pointer-events for better agent judgement
    try {
      const disabled = el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true';
      if (disabled) line += ` disabled`;
      const cs = info.cs || getComputedStyleSafe(el);
      if (cs && cs.pointerEvents === 'none') line += ` pe=none`;
    } catch (_) {
      /* ignore style issues */
    }
    // Compact state flags: only truthy values are emitted so the line stays
    // scannable. These follow the existing suffix (disabled / pe=none).
    try {
      const aria = (name) => el.getAttribute(name);
      if (el.checked === true || aria('aria-checked') === 'true') line += ` checked`;
      else if (aria('aria-checked') === 'mixed') line += ` checked=mixed`;
      if (el.selected === true || aria('aria-selected') === 'true') line += ` selected`;
      if (aria('aria-expanded') === 'true') line += ` expanded`;
      if (aria('aria-pressed') === 'true') line += ` pressed`;
      else if (aria('aria-pressed') === 'mixed') line += ` pressed=mixed`;
      if (el.required === true || aria('aria-required') === 'true') line += ` required`;
      if (el.readOnly === true || aria('aria-readonly') === 'true') line += ` readonly`;
      if (document.activeElement === el) line += ` focused`;
    } catch (_) {
      /* ignore state issues */
    }
    return { line, refId, rect, interactive: info.interactive };
  }

  /**
   * Traverse DOM and build the requested window of pageContent lines.
   *
   * Two modes share one walk:
   * - detail mode builds line text, refs and refMap entries (bounded window);
   * - count mode only decides inclusion so `totalLines` stays exact.
   * Nodes before `offset` are skipped without building any detail.
   *
   * @param {Element} el
   * @param {number} depth
   * @param {{filter?: 'all'|'interactive', maxDepth?: number}} cfg
   * @param {{
   *   included:number,
   *   stopped:boolean,
   *   visited:WeakSet<Element>,
   *   refByElement:WeakMap<Element,string>,
   *   out:string[],
   *   refMap:Array<{ref:string, selector:string, rect:{x:number,y:number,width:number,height:number}}>,
   *   detailStart:number,
   *   detailEnd:number,
   *   returnEnd:number,
   *   full:boolean,
   *   indexCache:WeakMap<Element, {index: Map<Element, number>, total: Map<string, number>}>,
   * }} ctx
   */
  function traverse(el, depth, cfg, ctx) {
    if (!el || !el.tagName) return;
    if (depth > cfg.maxDepth) return;
    if (ctx.visited.has(el)) return;
    if (ctx.visitedCount >= ctx.maxVisitedNodes) {
      ctx.stopped = true;
      if (!ctx.stopReason) ctx.stopReason = 'visited_limit';
      return;
    }
    ctx.visited.add(el);
    ctx.visitedCount += 1;

    const info = depth === 0 ? makeRootInfo(el) : analyzeElement(el, depth, cfg);
    let include = !!info;
    let childDepth = depth;
    if (include) {
      const lineIdx = ctx.included;
      ctx.included++;
      childDepth = depth + 1;
      const wantDetail = ctx.full || (lineIdx >= ctx.detailStart && lineIdx < ctx.detailEnd);
      if (wantDetail) {
        const built = buildLine(el, depth, info, ctx.refByElement);
        ctx.out.push(built.line);
        // Only collect ref mapping for interactive elements that are actually
        // part of the returned window (the ref margin is not returned).
        if (built.interactive && lineIdx < ctx.returnEnd && ctx.refMap.length < REF_MAP_LIMIT) {
          ctx.refMap.push({
            ref: built.refId,
            selector: generateSelector(el, ctx.indexCache),
            rect: {
              x: built.rect.x,
              y: built.rect.y,
              width: built.rect.width,
              height: built.rect.height,
            },
          });
        }
      }
      if (ctx.included >= MAX_NODES) {
        ctx.stopped = true;
        if (!ctx.stopReason) ctx.stopReason = 'node_limit';
        return;
      }
    }

    const maxDepth = cfg.maxDepth;
    // Traverse light DOM children. Non-included wrappers are walked at the
    // same depth so their descendants are still emitted, as before.
    if (/** @type {HTMLElement} */ (el).children && depth < maxDepth) {
      const children = /** @type {HTMLElement} */ (el).children;
      for (let i = 0; i < children.length; i++) {
        if (ctx.stopped) break;
        traverse(children[i], childDepth, cfg, ctx);
      }
    }
    if (ctx.stopped) return;
    // Traverse shadow DOM roots (limited by maxDepth and MAX_NODES)
    try {
      const anyEl = /** @type {any} */ (el);
      if (anyEl && anyEl.shadowRoot && depth < maxDepth) {
        const srChildren = anyEl.shadowRoot.children || [];
        for (let i = 0; i < srChildren.length; i++) {
          if (ctx.stopped) break;
          traverse(srChildren[i], childDepth, cfg, ctx);
        }
      }
    } catch (_) {
      /* ignore shadow errors */
    }
  }

  /**
   * Generate tree and return. When `maxLines` is a positive number (and
   * `full` is false), only the requested window of lines is built; the walk
   * still counts the remaining included nodes so totalLines/truncated are
   * exact. With no window requested, behaviour matches the original full
   * traversal.
   *
   * @param {'all'|'interactive'|null} filter
   * @param {{maxDepth?: number, refId?: string, maxLines?: number, offset?: number, full?: boolean}|undefined} options
   */
  function __generateAccessibilityTree(filter, options) {
    try {
      const start = performance && performance.now ? performance.now() : Date.now();
      const cfg = { filter: filter || undefined };

      // Clamp maxDepth to MAX_DEPTH to keep costs bounded
      if (options && Number.isFinite(options.maxDepth)) {
        const d = Math.max(0, Math.floor(Number(options.maxDepth)));
        cfg.maxDepth = Math.min(d, MAX_DEPTH);
      } else {
        cfg.maxDepth = MAX_DEPTH;
      }

      // Normalize the line window. An omitted maxLines uses the default
      // 300-line window; maxLines=0 or full:true retain the full traversal.
      const full = !!(options && options.full);
      const rawMaxLines = options && options.maxLines;
      const maxLines =
        typeof rawMaxLines === 'number' && Number.isFinite(rawMaxLines)
          ? Math.max(0, Math.floor(rawMaxLines))
          : null;
      const requestedOffset =
        options && typeof options.offset === 'number' && Number.isFinite(options.offset)
          ? Math.max(0, Math.floor(options.offset))
          : 0;
      // Default window when the caller does not specify one.
      const windowed = !full && (maxLines === null || maxLines > 0);
      const windowSize = maxLines === null ? DEFAULT_MAX_LINES : maxLines;
      // Fast path for the default 300-line window: build exactly the lines
      // that are returned, without the ref slack margin.
      const refMargin = options && options.fastPath ? 0 : WINDOW_REF_MARGIN;
      const detailStart = windowed ? requestedOffset : 0;
      const detailEnd = windowed ? requestedOffset + windowSize + refMargin : 0;

      // Fresh label cache per call so DOM changes are observed.
      labelForCache = null;

      const refMap = [];
      const refByElement = new WeakMap();
      for (const k in window.__claudeElementMap) {
        const weak = window.__claudeElementMap[k];
        if (weak && weak.deref) {
          const refEl = weak.deref();
          if (refEl) refByElement.set(refEl, k);
        }
      }
      const maxVisitedNodes =
        options &&
        typeof options.maxVisitedNodes === 'number' &&
        Number.isFinite(options.maxVisitedNodes)
          ? Math.max(1, Math.floor(options.maxVisitedNodes))
          : MAX_VISITED_NODES;
      const ctx = {
        included: 0,
        visitedCount: 0,
        maxVisitedNodes,
        stopped: false,
        /** @type {string|null} */
        stopReason: null,
        visited: new WeakSet(),
        refByElement,
        out: [],
        refMap,
        detailStart,
        detailEnd,
        returnEnd: windowed ? requestedOffset + windowSize : Infinity,
        full: !windowed,
        indexCache: new WeakMap(),
      };

      // Determine root element (body or refId-specified element)
      let focus = null;
      let root = document.body;
      if (options && options.refId) {
        const refIdStr = String(options.refId || '').trim();
        if (refIdStr) {
          const el = resolveRef(refIdStr);
          if (!el || !(el instanceof Element)) {
            return { error: `ref "${refIdStr}" not found or expired` };
          }
          root = el;
          focus = { refId: refIdStr };
        }
      }

      if (root) traverse(root, 0, cfg, ctx);

      for (const k in window.__claudeElementMap) {
        if (!window.__claudeElementMap[k].deref || !window.__claudeElementMap[k].deref())
          delete window.__claudeElementMap[k];
      }

      const totalLines = ctx.included;
      let shownLines = totalLines;
      let windowOffset = 0;
      let truncated = false;
      let nextOffset = null;
      let pageContent;
      if (windowed) {
        windowOffset = Math.min(requestedOffset, totalLines);
        // Detail lines start at `requestedOffset` (when it is within range).
        const available = ctx.out.length;
        shownLines = Math.min(windowSize, Math.max(0, totalLines - windowOffset), available);
        truncated = windowOffset + shownLines < totalLines;
        nextOffset = truncated ? windowOffset + shownLines : null;
        pageContent = ctx.out
          .slice(0, shownLines)
          .filter((line) => !/^\s*- generic \[ref=ref_\d+\]$/.test(line))
          .join('\n');
        if (!truncated) {
          // Not truncated: offset was clamped to the real end of content.
          windowOffset = Math.min(windowOffset, totalLines);
        }
      } else {
        pageContent = ctx.out
          .filter((line) => !/^\s*- generic \[ref=ref_\d+\]$/.test(line))
          .join('\n');
        shownLines = totalLines;
      }

      // A traversal cut short by the node/visited cap is incomplete even when
      // the caller asked for "all" lines (full:true / maxLines:0). Surface that
      // explicitly instead of reporting truncated:false with an exact-looking
      // total.
      if (ctx.stopped) {
        truncated = true;
        if (nextOffset === null && windowed) {
          // Nothing more can be paged within the capped traversal.
          nextOffset = null;
        }
      }

      const end = performance && performance.now ? performance.now() : Date.now();
      return {
        pageContent,
        focus,
        viewport: {
          width: window.innerWidth,
          height: window.innerHeight,
          dpr: window.devicePixelRatio || 1,
        },
        stats: {
          processed: ctx.included,
          included: ctx.included,
          visited: ctx.visitedCount,
          excluded: Math.max(0, ctx.visitedCount - ctx.included),
          stopped: ctx.stopped,
          durationMs: Math.round(end - start),
        },
        refMap,
        // Stop metadata: distinguishes a complete traversal from one halted by
        // MAX_NODES (included-node cap) or MAX_VISITED_NODES (work budget).
        stopped: ctx.stopped,
        stopReason: ctx.stopReason || null,
        limits: {
          maxNodes: MAX_NODES,
          maxVisitedNodes: ctx.maxVisitedNodes,
          maxAttrValue: MAX_ATTR_VALUE,
        },
        // Window metadata: lets the background handler skip a second pass.
        windowed: true,
        totalLines,
        shownLines,
        offset: windowOffset,
        truncated,
        nextOffset,
      };
    } catch (err) {
      throw new Error(
        'Error generating accessibility tree: ' +
          (err && err.message ? err.message : 'Unknown error'),
      );
    }
  }

  // Expose API on window
  window.__generateAccessibilityTree = __generateAccessibilityTree;

  // ============================================================================
  // Hover for Ref (DOM Fallback Support)
  // ============================================================================

  async function handleHoverForRef(ref) {
    if (!ref) return { success: false, error: 'ref is required' };
    const el = resolveRef(ref);
    if (el) {
      dispatchHoverEvents(el);
      return { success: true, target: summarizeElement(el) };
    }
    return await forwardHoverRefToChildren(ref);
  }

  function resolveRef(ref) {
    const map = window.__claudeElementMap || {};
    const weak = map[ref];
    return weak && typeof weak.deref === 'function' ? weak.deref() : null;
  }

  function dispatchHoverEvents(el) {
    const rect = el.getBoundingClientRect();
    const center = {
      x: Math.round(rect.left + rect.width / 2),
      y: Math.round(rect.top + rect.height / 2),
    };
    ['mousemove', 'mouseover', 'mouseenter'].forEach((type) => {
      el.dispatchEvent(
        new MouseEvent(type, {
          bubbles: true,
          cancelable: true,
          clientX: center.x,
          clientY: center.y,
          view: window,
        }),
      );
    });
  }

  function summarizeElement(el) {
    return {
      tagName: el.tagName,
      id: el.id || '',
      className: el.className || '',
      text: (el.textContent || '').trim().slice(0, 100),
    };
  }

  // ============================================================================
  // Label lookup (click by accessible name)
  // ============================================================================

  const MAX_LABEL_LOOKUP_NODES = 20000;

  function normalizeLookupText(value) {
    return String(value || '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function lookupParent(node) {
    if (!node) return null;
    if (node.parentElement) return node.parentElement;
    try {
      const root = typeof node.getRootNode === 'function' ? node.getRootNode() : null;
      return root && root !== document && root.host ? root.host : null;
    } catch (_) {
      return null;
    }
  }

  /** Attached + rendered check; visibility does not require being in-viewport. */
  function lookupVisibility(el) {
    if (!el || el.nodeType !== 1 || !el.isConnected) {
      return { attached: false, visible: false, hidden: true };
    }
    let rect = null;
    try {
      rect = el.getBoundingClientRect();
    } catch (_) {
      rect = null;
    }
    let hidden = false;
    let node = el;
    let guard = 0;
    while (node && node.nodeType === 1 && guard++ < 100) {
      let cs = null;
      try {
        cs = window.getComputedStyle(node);
      } catch (_) {
        cs = null;
      }
      if (cs) {
        const opacity = parseFloat(cs.opacity);
        if (
          cs.display === 'none' ||
          cs.visibility === 'hidden' ||
          cs.visibility === 'collapse' ||
          (!isNaN(opacity) && opacity <= 0.01)
        ) {
          hidden = true;
        }
      }
      if (node.getAttribute && node.getAttribute('aria-hidden') === 'true') hidden = true;
      if (hidden) break;
      node = lookupParent(node);
    }
    return {
      attached: true,
      visible: !hidden && !!rect && Number(rect.width) > 0 && Number(rect.height) > 0,
      hidden,
    };
  }

  /**
   * Find a ref by accessible-name substring and optional role filter.
   * Tiers: visible+interactive, visible, attached-but-zero-size. Hidden and
   * detached nodes are never returned.
   */
  function findRefByLabel(label, options) {
    const needle = normalizeLookupText(label);
    if (!needle) return { success: false, message: 'label is required' };
    const opts = options || {};
    const caseInsensitive = opts.caseInsensitive === true;
    const roles = (Array.isArray(opts.role) ? opts.role : [opts.role])
      .map((role) =>
        String(role == null ? '' : role)
          .trim()
          .toLowerCase(),
      )
      .filter(Boolean);
    const nth =
      typeof opts.nth === 'number' && isFinite(opts.nth) && opts.nth >= 0
        ? Math.floor(opts.nth)
        : 0;
    const wanted = caseInsensitive ? needle.toLowerCase() : needle;

    const matches = [];
    const stack = [document.documentElement];
    let seen = 0;
    while (stack.length && seen++ < MAX_LABEL_LOOKUP_NODES) {
      const el = stack.pop();
      if (!el || el.nodeType !== 1) continue;
      const tag = el.tagName.toLowerCase();
      const roleAttr = el.getAttribute('role');
      const role = inferRole(el, tag, roleAttr);
      const roleCmp = String(role).toLowerCase();
      if (
        !SKIP_TAGS.has(tag) &&
        (!roles.length || roles.indexOf(roleCmp) >= 0 || roles.indexOf(tag) >= 0)
      ) {
        const text = normalizeLookupText(inferLabel(el, tag, false));
        const cmp = caseInsensitive ? text.toLowerCase() : text;
        if (text && cmp.indexOf(wanted) >= 0) {
          const visibility = lookupVisibility(el);
          if (visibility.attached && !visibility.hidden) {
            matches.push({
              el,
              role,
              label: text,
              visible: visibility.visible,
              interactive: isInteractive(el, tag, roleAttr),
            });
          }
        }
      }
      const kids = [];
      try {
        const light = el.children || [];
        for (let i = 0; i < light.length; i++) kids.push(light[i]);
        const shadow = el.shadowRoot;
        if (shadow && shadow.children) {
          for (let i = 0; i < shadow.children.length; i++) kids.push(shadow.children[i]);
        }
      } catch (_) {
        /* ignore */
      }
      for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
    }

    const visibleMatches = matches.filter((match) => match.visible);
    let pool = visibleMatches.filter((match) => match.interactive);
    if (pool.length === 0) pool = visibleMatches;
    if (pool.length === 0) pool = matches;
    if (pool.length === 0) {
      return {
        success: false,
        message: `No element matched label "${needle}"`,
        matchCount: 0,
        candidates: [],
      };
    }
    if (nth >= pool.length) {
      return {
        success: false,
        message: `Label "${needle}" matched ${pool.length} element(s); nth ${nth} is out of range`,
        matchCount: pool.length,
        candidates: pool.slice(0, 20).map((match) => ({
          role: match.role,
          label: match.label,
          visible: match.visible,
          interactive: match.interactive,
        })),
      };
    }

    const chosen = pool[nth];
    const map = window.__claudeElementMap || (window.__claudeElementMap = {});
    let ref = null;
    for (const key in map) {
      const weak = map[key];
      if (weak && typeof weak.deref === 'function' && weak.deref() === chosen.el) {
        ref = key;
        break;
      }
    }
    if (!ref) {
      ref = `ref_${++window.__claudeRefCounter}`;
      map[ref] = new WeakRef(chosen.el);
    }
    let center;
    try {
      const rect = chosen.el.getBoundingClientRect();
      center = {
        x: Math.round(rect.left + rect.width / 2),
        y: Math.round(rect.top + rect.height / 2),
      };
    } catch (_) {
      center = undefined;
    }
    return {
      success: true,
      ref,
      matchCount: pool.length,
      totalMatches: matches.length,
      label: chosen.label,
      role: chosen.role,
      ...(center ? { center } : {}),
    };
  }

  // Chrome message bridge for ping and tree generation
  chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
    try {
      if (request && request.action === 'chrome_read_page_ping') {
        sendResponse({ status: 'pong' });
        return false;
      }
      if (request && request.action === 'rr_overlay') {
        try {
          const cmd = request.cmd || 'init';
          let root = document.getElementById('__rr_overlay_root');
          if (!root) {
            root = document.createElement('div');
            root.id = '__rr_overlay_root';
            Object.assign(root.style, {
              position: 'fixed',
              right: '8px',
              bottom: '8px',
              zIndex: 2_147_483_647,
              maxWidth: '40vw',
              maxHeight: '40vh',
              overflow: 'auto',
              background: 'rgba(0,0,0,0.6)',
              color: '#fff',
              fontFamily:
                'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
              fontSize: '12px',
              padding: '8px',
              borderRadius: '6px',
              boxShadow: '0 2px 8px rgba(0,0,0,0.3)',
            });
            const title = document.createElement('div');
            title.textContent = tr(0);
            Object.assign(title.style, { fontWeight: 'bold', marginBottom: '6px' });
            const syncLogLocale = () =>
              title.isConnected
                ? (title.textContent = tr(0))
                : localeListeners.delete(syncLogLocale);
            localeListeners.add(syncLogLocale);
            const body = document.createElement('div');
            body.id = '__rr_overlay_body';
            root.appendChild(title);
            root.appendChild(body);
            document.documentElement.appendChild(root);
          }
          const body = document.getElementById('__rr_overlay_body');
          if (cmd === 'append' && body) {
            const line = document.createElement('div');
            line.textContent = String(request.text || '');
            body.appendChild(line);
            body.scrollTop = body.scrollHeight;
          }
          if (cmd === 'done' && root) {
            root.style.opacity = '0.5';
          }
          sendResponse({ success: true });
          return true;
        } catch (e) {
          sendResponse({ success: false, error: String(e && e.message ? e.message : e) });
          return true;
        }
      }
      // Element picker: start a temporary overlay to let user pick an element
      if (request && request.action === 'rr_picker_start') {
        try {
          // state
          const state = { active: true };
          const hostId = '__rr_picker_host__';
          let host = document.getElementById(hostId);
          if (host) host.remove();
          host = document.createElement('div');
          host.id = hostId;
          Object.assign(host.style, {
            position: 'fixed',
            inset: '0',
            zIndex: 2147483646,
            cursor: 'crosshair',
            background: 'rgba(0,0,0,0.0)',
          });
          const box = document.createElement('div');
          Object.assign(box.style, {
            position: 'fixed',
            border: '2px solid #3b82f6',
            background: 'rgba(59,130,246,0.15)',
            pointerEvents: 'none',
          });
          const tip = document.createElement('div');
          tip.textContent = tr(1);
          Object.assign(tip.style, {
            position: 'fixed',
            top: '10px',
            left: '10px',
            background: 'rgba(0,0,0,0.7)',
            color: '#fff',
            padding: '6px 10px',
            borderRadius: '6px',
            fontSize: '12px',
            fontFamily: 'system-ui,-apple-system,Segoe UI,Roboto,Arial',
          });
          host.appendChild(box);
          host.appendChild(tip);
          document.documentElement.appendChild(host);

          const syncPickerLocale = () =>
            tip.isConnected ? (tip.textContent = tr(1)) : localeListeners.delete(syncPickerLocale);
          localeListeners.add(syncPickerLocale);

          const cleanup = () => {
            localeListeners.delete(syncPickerLocale);
            try {
              host.remove();
            } catch {}
            try {
              document.removeEventListener('mousemove', onMove, true);
            } catch {}
            try {
              document.removeEventListener('click', onClick, true);
            } catch {}
            try {
              document.removeEventListener('keydown', onKey, true);
            } catch {}
            state.active = false;
          };

          const onMove = (e) => {
            if (!state.active) return;
            const el = e.target instanceof Element ? e.target : null;
            if (!el) return;
            try {
              const r = el.getBoundingClientRect();
              Object.assign(box.style, {
                left: `${Math.round(r.left)}px`,
                top: `${Math.round(r.top)}px`,
                width: `${Math.round(Math.max(0, r.width))}px`,
                height: `${Math.round(Math.max(0, r.height))}px`,
                display: r.width > 0 && r.height > 0 ? 'block' : 'none',
              });
            } catch {}
          };
          const uniqueClassSelector = (node) => {
            try {
              const classes = Array.from(node.classList || []).filter(
                (c) => c && /^[a-zA-Z0-9_-]+$/.test(c),
              );
              for (const cls of classes) {
                const sel = `.${CSS.escape(cls)}`;
                if (document.querySelectorAll(sel).length === 1) return sel;
              }
              const tag = node.tagName ? node.tagName.toLowerCase() : '';
              for (const cls of classes) {
                const sel = `${tag}.${CSS.escape(cls)}`;
                if (document.querySelectorAll(sel).length === 1) return sel;
              }
              for (let i = 0; i < Math.min(classes.length, 3); i++) {
                for (let j = i + 1; j < Math.min(classes.length, 3); j++) {
                  const sel = `.${CSS.escape(classes[i])}.${CSS.escape(classes[j])}`;
                  if (document.querySelectorAll(sel).length === 1) return sel;
                }
              }
            } catch {}
            return '';
          };
          const computeCandidates = (el) => {
            const cands = [];
            // css by id / class / short path
            if (el.id) {
              const idSel = `#${CSS.escape(el.id)}`;
              if (document.querySelectorAll(idSel).length === 1)
                cands.push({ type: 'css', value: idSel });
            }
            const classSel = uniqueClassSelector(el);
            if (classSel) cands.push({ type: 'css', value: classSel });
            // data-* and name
            for (const attr of ['data-testid', 'data-cy', 'name']) {
              const val = el.getAttribute(attr);
              if (val) {
                const s = `[${attr}="${CSS.escape(val)}"]`;
                if (document.querySelectorAll(s).length === 1)
                  cands.push({ type: 'attr', value: s });
              }
            }
            // aria
            const aria = el.getAttribute && el.getAttribute('aria-label');
            if (aria) cands.push({ type: 'aria', value: `textbox[name=${aria}]` });
            // text for clickable
            const tag = (el.tagName || '').toLowerCase();
            if (['button', 'a', 'summary'].includes(tag)) {
              const text = (el.textContent || '').trim();
              if (text) cands.push({ type: 'text', value: text.substring(0, 64) });
            }
            // fallback path selector
            const gen = (node) => {
              if (!(node instanceof Element)) return '';
              let path = '';
              let current = node;
              while (
                current &&
                current.nodeType === Node.ELEMENT_NODE &&
                current.tagName !== 'BODY'
              ) {
                let sel = current.tagName.toLowerCase();
                const parent = current.parentElement;
                if (parent) {
                  const siblings = Array.from(parent.children).filter(
                    (child) => child.tagName === current.tagName,
                  );
                  if (siblings.length > 1) {
                    const index = siblings.indexOf(current) + 1;
                    sel += `:nth-of-type(${index})`;
                  }
                }
                path = path ? `${sel} > ${path}` : sel;
                current = parent;
              }
              return path ? `body > ${path}` : 'body';
            };
            const pathSel = gen(el);
            if (pathSel) cands.push({ type: 'css', value: pathSel });
            return cands;
          };
          const onClick = (e) => {
            if (!state.active) return;
            e.preventDefault();
            e.stopPropagation();
            const el = e.target instanceof Element ? e.target : null;
            if (!el) {
              cleanup();
              sendResponse({ success: false, error: 'no element' });
              return true;
            }
            // create ref
            try {
              if (!window.__claudeElementMap) window.__claudeElementMap = {};
              if (!window.__claudeRefCounter) window.__claudeRefCounter = 0;
            } catch {}
            let refId = null;
            try {
              for (const k in window.__claudeElementMap) {
                if (
                  window.__claudeElementMap[k].deref &&
                  window.__claudeElementMap[k].deref() === el
                ) {
                  refId = k;
                  break;
                }
              }
              if (!refId) {
                refId = `ref_${++window.__claudeRefCounter}`;
                window.__claudeElementMap[refId] = new WeakRef(el);
              }
            } catch {}
            const cands = computeCandidates(el);
            cleanup();
            sendResponse({ success: true, ref: refId, candidates: cands });
            return true;
          };
          const onKey = (e) => {
            if (e.key === 'Escape') {
              cleanup();
              sendResponse({ success: false, cancelled: true });
            }
          };
          document.addEventListener('mousemove', onMove, true);
          document.addEventListener('click', onClick, true);
          document.addEventListener('keydown', onKey, true);
          return true; // async
        } catch (e) {
          sendResponse({ success: false, error: String(e && e.message ? e.message : e) });
          return true;
        }
      }
      if (request && request.action === 'rr_picker_stop') {
        try {
          const host = document.getElementById('__rr_picker_host__');
          if (host) host.remove();
          sendResponse({ success: true });
          return true;
        } catch (e) {
          sendResponse({ success: false, error: String(e && e.message ? e.message : e) });
          return true;
        }
      }
      if (request && request.action === 'generateAccessibilityTree') {
        const result = __generateAccessibilityTree(request.filter || null, {
          maxDepth: request.depth,
          refId: request.refId,
          maxLines: request.maxLines,
          offset: request.offset,
          full: request.full,
          fastPath: request.fastPath,
        });
        if (result && result.error) {
          sendResponse({ success: false, error: result.error });
          return true;
        }
        sendResponse({ success: true, ...result });
        return true;
      }
      if (request && request.action === 'ensureRefForSelector') {
        try {
          // Composite selector support: "frameSelector |> innerSelector"
          const maybeSel = String(request.selector || '').trim();
          const allowMultiple = !!request.allowMultiple;
          if (maybeSel.includes('|>')) {
            try {
              const parts = maybeSel
                .split('|>')
                .map((s) => s.trim())
                .filter(Boolean);
              if (parts.length >= 2) {
                const frameSel = parts[0];
                const innerSel = parts.slice(1).join(' |> ');
                // Find target frame element in current document
                let frameEl = null;
                try {
                  frameEl = querySelectorDeepFirst(frameSel) || document.querySelector(frameSel);
                } catch {}
                if (
                  !frameEl ||
                  !(frameEl instanceof HTMLIFrameElement || frameEl instanceof HTMLFrameElement)
                ) {
                  sendResponse({
                    success: false,
                    error: `Composite frame selector not found: ${frameSel}`,
                  });
                  return true;
                }
                const cw = frameEl.contentWindow;
                if (!cw) {
                  sendResponse({
                    success: false,
                    error: 'Unable to obtain contentWindow of target frame',
                  });
                  return true;
                }
                // Bridge to child frame via postMessage with timeout
                const reqId = `rrc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
                const BRIDGE_TIMEOUT_MS = 5000; // 5 second timeout for iframe bridge
                let responded = false;
                let timeoutHandle = null;

                const cleanup = () => {
                  window.removeEventListener('message', listener, true);
                  if (timeoutHandle) {
                    clearTimeout(timeoutHandle);
                    timeoutHandle = null;
                  }
                };

                const listener = (ev) => {
                  try {
                    const data = ev && ev.data;
                    if (
                      !data ||
                      data.type !== 'rr-bridge-ensure-ref-result' ||
                      data.reqId !== reqId
                    )
                      return;
                    // Validate source is the expected frame (security check)
                    if (ev.source !== cw) return;

                    if (responded) return; // Already timed out
                    responded = true;
                    cleanup();

                    if (data.success) {
                      sendResponse({
                        success: true,
                        ref: data.ref,
                        center: data.center,
                        href: data.href,
                      });
                    } else {
                      sendResponse({ success: false, error: data.error || 'child failed' });
                    }
                  } catch (e) {
                    if (!responded) {
                      responded = true;
                      cleanup();
                      sendResponse({
                        success: false,
                        error: String(e && e.message ? e.message : e),
                      });
                    }
                  }
                };

                // Set up timeout to prevent infinite wait
                timeoutHandle = setTimeout(() => {
                  if (!responded) {
                    responded = true;
                    cleanup();
                    sendResponse({
                      success: false,
                      error: `iframe bridge timeout after ${BRIDGE_TIMEOUT_MS}ms`,
                    });
                  }
                }, BRIDGE_TIMEOUT_MS);

                window.addEventListener('message', listener, true);
                cw.postMessage(
                  {
                    type: 'rr-bridge-ensure-ref',
                    reqId,
                    selector: innerSel,
                    useText: !!request.useText,
                    isXPath: !!request.isXPath,
                    tagName: String(request.tagName || ''),
                    allowMultiple: !!request.allowMultiple,
                  },
                  '*',
                );
                return true; // async response via message bridge
              }
            } catch (e) {
              sendResponse({ success: false, error: String(e && e.message ? e.message : e) });
              return true;
            }
          }
          // Support CSS selector, XPath, or visible text search
          const useText = !!request.useText;
          const textQuery = String(request.text || '').trim();
          const sel = String(request.selector || '').trim();
          const isXPath = !!request.isXPath;
          const limitTag = String(request.tagName || '')
            .trim()
            .toUpperCase();
          let el = null;
          if (useText && textQuery) {
            const normalize = (s) =>
              String(s || '')
                .replace(/\s+/g, ' ')
                .trim()
                .toLowerCase();
            const query = normalize(textQuery);
            const bigrams = (s) => {
              const arr = [];
              for (let i = 0; i < s.length - 1; i++) arr.push(s.slice(i, i + 2));
              return arr;
            };
            const dice = (a, b) => {
              if (!a || !b) return 0;
              const A = bigrams(a);
              const B = bigrams(b);
              if (A.length === 0 || B.length === 0) return 0;
              let inter = 0;
              const map = new Map();
              for (const t of A) map.set(t, (map.get(t) || 0) + 1);
              for (const t of B) {
                const c = map.get(t) || 0;
                if (c > 0) {
                  inter++;
                  map.set(t, c - 1);
                }
              }
              return (2 * inter) / (A.length + B.length);
            };
            let best = { el: null, score: 0 };
            // Deep traversal including shadow roots
            const stack = [document.documentElement];
            let visited = 0;
            while (stack.length) {
              const node = /** @type {any} */ (stack.pop());
              if (!node || !(node instanceof Element)) continue;
              try {
                if (limitTag && String(node.tagName || '').toUpperCase() !== limitTag) {
                  // still traverse into children/shadow for performance? yes
                } else {
                  const cs = window.getComputedStyle(node);
                  if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') {
                    /* skip hidden */
                  } else {
                    const rect = /** @type {HTMLElement} */ (node).getBoundingClientRect();
                    if (rect.width > 0 && rect.height > 0) {
                      const txt = normalize(node.textContent || '');
                      if (txt) {
                        if (txt.includes(query)) {
                          el = /** @type {Element} */ (node);
                          break;
                        }
                        const sc = dice(txt, query);
                        if (sc > best.score)
                          best = { el: /** @type {Element} */ (node), score: sc };
                      }
                    }
                  }
                }
              } catch {}
              // push children and shadow children
              try {
                const children = node.children || [];
                for (let i = 0; i < children.length; i++) stack.push(children[i]);
              } catch {}
              try {
                const sr = node.shadowRoot;
                if (sr && sr.children) {
                  for (let i = 0; i < sr.children.length; i++) stack.push(sr.children[i]);
                }
              } catch {}
              if (++visited > 8000) break;
            }
            if (!el && best.el && best.score >= 0.6) el = best.el;
          } else if (isXPath) {
            if (!sel) {
              sendResponse({ success: false, error: 'selector is required' });
              return true;
            }
            const result = queryXPathWithUniquenessCheck(sel, allowMultiple);
            if (result.error) {
              sendResponse({ success: false, error: result.error });
              return true;
            }
            if (result.matchCount === 0) {
              sendResponse({ success: false, error: `selector not found: ${sel}` });
              return true;
            }
            if (!allowMultiple && result.matchCount > 1) {
              sendResponse({
                success: false,
                error: `Selector "${sel}" matched multiple elements. Please refine the selector to match only one element.`,
              });
              return true;
            }
            el = result.element;
          } else {
            if (!sel) {
              sendResponse({ success: false, error: 'selector is required' });
              return true;
            }
            const result = querySelectorWithUniquenessCheck(sel, allowMultiple);
            if (result.error) {
              sendResponse({ success: false, error: result.error });
              return true;
            }
            if (result.matchCount === 0) {
              sendResponse({ success: false, error: `selector not found: ${sel}` });
              return true;
            }
            if (!allowMultiple && result.matchCount > 1) {
              sendResponse({
                success: false,
                error: `Selector "${sel}" matched multiple elements. Please refine the selector to match only one element.`,
              });
              return true;
            }
            el = result.element;
          }
          if (!el) {
            sendResponse({ success: false, error: `selector not found: ${sel}` });
            return true;
          }
          let refId = null;
          for (const k in window.__claudeElementMap) {
            if (window.__claudeElementMap[k].deref && window.__claudeElementMap[k].deref() === el) {
              refId = k;
              break;
            }
          }
          if (!refId) {
            refId = `ref_${++window.__claudeRefCounter}`;
            window.__claudeElementMap[refId] = new WeakRef(el);
          }
          const rect = /** @type {HTMLElement} */ (el).getBoundingClientRect();
          sendResponse({
            success: true,
            ref: refId,
            center: {
              x: Math.round(rect.left + rect.width / 2),
              y: Math.round(rect.top + rect.height / 2),
            },
          });
          return true;
        } catch (e) {
          sendResponse({ success: false, error: String(e && e.message ? e.message : e) });
          return true;
        }
      }
      if (request && request.action === 'findRefByLabel') {
        try {
          sendResponse(
            findRefByLabel(String(request.label || ''), {
              role: request.role,
              nth: request.nth,
              caseInsensitive: request.caseInsensitive === true,
            }),
          );
        } catch (e) {
          sendResponse({ success: false, error: String(e && e.message ? e.message : e) });
        }
        return true;
      }
      if (request && request.action === 'dispatchHoverForRef') {
        handleHoverForRef(String(request.ref || '').trim())
          .then((result) => sendResponse(result))
          .catch((error) =>
            sendResponse({ success: false, error: error?.message || String(error) }),
          );
        return true;
      }
      if (request && request.action === 'getAttributeForSelector') {
        try {
          const sel = String(request.selector || '').trim();
          const name = String(request.name || '').trim();
          if (!sel || !name) {
            sendResponse({ success: false, error: 'selector and name are required' });
            return true;
          }
          const el = document.querySelector(sel) || querySelectorDeepFirst(sel);
          if (!el) {
            sendResponse({ success: false, error: `selector not found: ${sel}` });
            return true;
          }
          let value = null;
          if (name === 'text' || name === 'textContent') {
            value = (el.textContent || '').trim();
          } else if (name === 'value') {
            try {
              value = /** @type {HTMLInputElement} */ (el).value ?? null;
            } catch (_) {
              value = el.getAttribute('value');
            }
          } else {
            value = el.getAttribute(name);
          }
          sendResponse({ success: true, value });
          return true;
        } catch (e) {
          sendResponse({ success: false, error: String(e && e.message ? e.message : e) });
          return true;
        }
      }
      if (request && request.action === 'collectVariables') {
        try {
          let vars = Array.isArray(request.variables) ? request.variables : [];
          if ((!vars || vars.length === 0) && request.payload) {
            try {
              const p = JSON.parse(String(request.payload || '{}'));
              if (Array.isArray(p.variables)) vars = p.variables;
            } catch {}
          }
          const useOverlay = request.useOverlay !== false; // default true
          const values = {};
          if (!useOverlay) {
            // Sequential in-page prompts (no native window.prompt). Cancel
            // keeps the old fallback semantics: use default and continue.
            const runSequentialPrompts = async () => {
              try {
                for (const v of vars) {
                  const key = String(v && v.key ? v.key : '');
                  if (!key) continue;
                  const label = v.label || key;
                  const def = v.default || '';
                  values[key] = await new Promise((resolve) => {
                    const hostId = '__rr_var_prompt_overlay__';
                    const old = document.getElementById(hostId);
                    if (old) old.remove();
                    const returnFocus =
                      document.activeElement instanceof HTMLElement ? document.activeElement : null;
                    const el = (tag, css, text) => {
                      const node = document.createElement(tag);
                      if (css) node.style.cssText = css;
                      if (text) node.textContent = text;
                      return node;
                    };
                    const host = el('div');
                    host.id = hostId;
                    host.style.cssText =
                      'position:fixed;inset:0;background:rgba(0,0,0,.35);z-index:2147483646;display:flex;align-items:center;justify-content:center';
                    const panel = el(
                      'div',
                      'background:#fff;color:#111;border-radius:8px;width:min(420px,96vw);box-sizing:border-box;box-shadow:0 8px 24px rgba(0,0,0,.2);padding:16px;font-family:system-ui,sans-serif',
                    );
                    panel.setAttribute('role', 'dialog');
                    panel.setAttribute('aria-modal', 'true');
                    const title = el('div', 'font-size:15px;font-weight:600;margin-bottom:12px');
                    title.id = '__rr_var_prompt_title__';
                    panel.setAttribute('aria-labelledby', title.id);
                    const form = document.createElement('form');
                    const input = el(
                      'input',
                      'width:100%;box-sizing:border-box;padding:8px 10px;border:1px solid #d0d7de;border-radius:6px',
                    );
                    input.type = 'text';
                    input.value = def;
                    const actions = el('div', 'display:flex;gap:8px;margin-top:12px');
                    const ok = el(
                      'button',
                      'background:#0969da;color:#fff;border:none;padding:8px 16px;border-radius:6px;cursor:pointer',
                    );
                    ok.type = 'submit';
                    const cancel = el(
                      'button',
                      'background:#f3f4f6;color:#111;border:1px solid #d0d7de;padding:8px 16px;border-radius:6px;cursor:pointer',
                    );
                    cancel.type = 'button';
                    let done = false;
                    const syncLocale = () => {
                      if (!host.isConnected) return void localeListeners.delete(syncLocale);
                      title.textContent = tr(2, { label, key });
                      input.setAttribute('aria-label', title.textContent);
                      ok.textContent = tr(5);
                      cancel.textContent = tr(6);
                    };
                    localeListeners.add(syncLocale);
                    const onKey = (e) => {
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        cleanup(def);
                      } else if (e.key === 'Tab') {
                        const items = [input, ok, cancel];
                        const idx = items.indexOf(document.activeElement);
                        if (idx < 0) {
                          e.preventDefault();
                          input.focus();
                        } else if (e.shiftKey && idx === 0) {
                          e.preventDefault();
                          cancel.focus();
                        } else if (!e.shiftKey && idx === items.length - 1) {
                          e.preventDefault();
                          input.focus();
                        }
                      }
                    };
                    const cleanup = (val) => {
                      if (done) return;
                      done = true;
                      localeListeners.delete(syncLocale);
                      document.removeEventListener('keydown', onKey, true);
                      try {
                        host.remove();
                      } catch {}
                      if (returnFocus && returnFocus.isConnected) {
                        try {
                          returnFocus.focus({ preventScroll: true });
                        } catch {}
                      }
                      resolve(val);
                    };
                    document.addEventListener('keydown', onKey, true);
                    cancel.onclick = () => cleanup(def);
                    form.onsubmit = (e) => {
                      e.preventDefault();
                      cleanup(input.value);
                    };
                    actions.append(ok, cancel);
                    form.append(input, actions);
                    panel.append(title, form);
                    host.append(panel);
                    document.documentElement.appendChild(host);
                    syncLocale();
                    input.focus();
                    try {
                      input.select();
                    } catch {}
                  });
                }
                sendResponse({ success: true, values });
              } catch (e) {
                sendResponse({
                  success: false,
                  error: String(e && e.message ? e.message : e),
                });
              }
            };
            void runSequentialPrompts();
            return true;
          }
          // Build overlay form
          const hostId = '__rr_var_overlay__';
          let host = document.getElementById(hostId);
          if (host) host.remove();
          host = document.createElement('div');
          host.id = hostId;
          Object.assign(host.style, {
            position: 'fixed',
            inset: '0',
            background: 'rgba(0,0,0,0.35)',
            zIndex: 2147483646,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          });
          const panel = document.createElement('div');
          Object.assign(panel.style, {
            background: '#fff',
            borderRadius: '8px',
            width: 'min(520px, 96vw)',
            maxHeight: '80vh',
            overflow: 'auto',
            boxShadow: '0 8px 24px rgba(0,0,0,0.2)',
            padding: '16px',
            fontFamily: 'system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif',
          });
          const title = document.createElement('div');
          title.textContent = tr(3);
          Object.assign(title.style, { fontSize: '16px', fontWeight: '600', marginBottom: '12px' });
          const form = document.createElement('form');
          const labels = [];
          for (const v of vars) {
            const row = document.createElement('div');
            Object.assign(row.style, { marginBottom: '10px' });
            const label = document.createElement('label');
            const baseLabel = v.label || v.key;
            label.textContent = `${baseLabel}${v.sensitive ? tr(4) : ''}`;
            labels.push({ label, baseLabel, sensitive: !!v.sensitive });
            Object.assign(label.style, {
              display: 'block',
              marginBottom: '6px',
              fontWeight: '500',
            });
            const input = document.createElement('input');
            input.type = v.sensitive ? 'password' : 'text';
            input.name = String(v.key);
            input.value = String(v.default || '');
            Object.assign(input.style, {
              width: '100%',
              boxSizing: 'border-box',
              padding: '8px 10px',
              border: '1px solid #d0d7de',
              borderRadius: '6px',
              outline: 'none',
            });
            row.appendChild(label);
            row.appendChild(input);
            form.appendChild(row);
          }
          const actions = document.createElement('div');
          Object.assign(actions.style, { display: 'flex', gap: '8px', marginTop: '12px' });
          const ok = document.createElement('button');
          ok.type = 'submit';
          ok.textContent = tr(5);
          Object.assign(ok.style, {
            background: '#0969da',
            color: '#fff',
            border: 'none',
            padding: '8px 16px',
            borderRadius: '6px',
            cursor: 'pointer',
          });
          const cancel = document.createElement('button');
          cancel.type = 'button';
          cancel.textContent = tr(6);
          Object.assign(cancel.style, {
            background: '#f3f4f6',
            color: '#111',
            border: '1px solid #d0d7de',
            padding: '8px 16px',
            borderRadius: '6px',
            cursor: 'pointer',
          });
          actions.appendChild(ok);
          actions.appendChild(cancel);
          panel.appendChild(title);
          panel.appendChild(form);
          panel.appendChild(actions);
          host.appendChild(panel);
          document.documentElement.appendChild(host);

          const syncVarLocale = () => {
            if (!host.isConnected) return void localeListeners.delete(syncVarLocale);
            title.textContent = tr(3);
            labels.forEach((e) => {
              e.label.textContent = `${e.baseLabel}${e.sensitive ? tr(4) : ''}`;
            });
            ok.textContent = tr(5);
            cancel.textContent = tr(6);
          };
          localeListeners.add(syncVarLocale);

          const cleanup = () => {
            localeListeners.delete(syncVarLocale);
            try {
              host.remove();
            } catch {}
          };
          cancel.onclick = () => {
            cleanup();
            sendResponse({ success: false, cancelled: true });
          };
          form.onsubmit = (e) => {
            e.preventDefault();
            for (const v of vars) {
              const el = form.querySelector(`input[name="${CSS.escape(String(v.key))}"]`);
              if (el) values[v.key] = /** @type {HTMLInputElement} */ (el).value;
            }
            cleanup();
            sendResponse({ success: true, values });
          };
          return true; // async
        } catch (e) {
          sendResponse({ success: false, error: String(e && e.message ? e.message : e) });
          return true;
        }
      }
      if (request && request.action === 'resolveRef') {
        const ref = request.ref;
        try {
          const map = window.__claudeElementMap;
          const weak = map && map[ref];
          const el = weak && typeof weak.deref === 'function' ? weak.deref() : null;
          if (!el || !(el instanceof Element)) {
            sendResponse({ success: false, error: `ref "${ref}" not found or expired` });
            return true;
          }
          const rect = /** @type {HTMLElement} */ (el).getBoundingClientRect();
          sendResponse({
            success: true,
            rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
            center: {
              x: Math.round(rect.left + rect.width / 2),
              y: Math.round(rect.top + rect.height / 2),
            },
            selector: (function () {
              // Simple selector generation inline to avoid duplication
              const generateSelector = function (node) {
                if (!(node instanceof Element)) return '';
                if (node.id) {
                  const idSel = `#${CSS.escape(node.id)}`;
                  if (document.querySelectorAll(idSel).length === 1) return idSel;
                }
                // prefer unique class selectors if available
                try {
                  const classes = Array.from(node.classList || []).filter(
                    (c) => c && /^[a-zA-Z0-9_-]+$/.test(c),
                  );
                  for (const cls of classes) {
                    const sel = `.${CSS.escape(cls)}`;
                    if (document.querySelectorAll(sel).length === 1) return sel;
                  }
                  const tag = node.tagName ? node.tagName.toLowerCase() : '';
                  for (const cls of classes) {
                    const sel = `${tag}.${CSS.escape(cls)}`;
                    if (document.querySelectorAll(sel).length === 1) return sel;
                  }
                  for (let i = 0; i < Math.min(classes.length, 3); i++) {
                    for (let j = i + 1; j < Math.min(classes.length, 3); j++) {
                      const sel = `.${CSS.escape(classes[i])}.${CSS.escape(classes[j])}`;
                      if (document.querySelectorAll(sel).length === 1) return sel;
                    }
                  }
                } catch {}
                for (const attr of ['data-testid', 'data-cy', 'name']) {
                  const val = node.getAttribute(attr);
                  if (val) {
                    const s = `[${attr}="${CSS.escape(val)}"]`;
                    if (document.querySelectorAll(s).length === 1) return s;
                  }
                }
                let path = '';
                let current = node;
                while (
                  current &&
                  current.nodeType === Node.ELEMENT_NODE &&
                  current.tagName !== 'BODY'
                ) {
                  let sel = current.tagName.toLowerCase();
                  const parent = current.parentElement;
                  if (parent) {
                    const siblings = Array.from(parent.children).filter(
                      (c) => c.tagName === current.tagName,
                    );
                    if (siblings.length > 1) {
                      const idx = siblings.indexOf(current) + 1;
                      sel += `:nth-of-type(${idx})`;
                    }
                  }
                  path = path ? `${sel} > ${path}` : sel;
                  current = parent;
                }
                return path ? `body > ${path}` : 'body';
              };
              return generateSelector(el);
            })(),
          });
          return true;
        } catch (e) {
          sendResponse({ success: false, error: String(e && e.message ? e.message : e) });
          return true;
        }
      }
      if (request && request.action === 'verifyFingerprint') {
        try {
          const ref = String(request.ref || '').trim();
          const fingerprint = String(request.fingerprint || '').trim();
          if (!ref || !fingerprint) {
            sendResponse({ success: false, error: 'ref and fingerprint are required' });
            return true;
          }
          const map = window.__claudeElementMap;
          const weak = map && map[ref];
          const el = weak && typeof weak.deref === 'function' ? weak.deref() : null;
          if (!el || !(el instanceof Element)) {
            sendResponse({ success: false, error: `ref "${ref}" not found or expired` });
            return true;
          }
          // 验证指纹：解析存储的指纹并与当前元素对比
          const parts = fingerprint.split('|');
          const storedTag = parts[0] || 'unknown';
          const currentTag = el.tagName ? String(el.tagName).toLowerCase() : 'unknown';
          // Tag 必须匹配
          if (storedTag !== currentTag) {
            sendResponse({ success: true, match: false });
            return true;
          }
          // 如果存储的指纹有 id，当前元素必须有相同的 id
          const storedIdPart = parts.find((p) => p.startsWith('id='));
          if (storedIdPart) {
            const storedId = storedIdPart.slice(3);
            const currentId = el.id ? String(el.id).trim() : '';
            if (storedId !== currentId) {
              sendResponse({ success: true, match: false });
              return true;
            }
          }
          sendResponse({ success: true, match: true });
          return true;
        } catch (e) {
          sendResponse({ success: false, error: String(e && e.message ? e.message : e) });
          return true;
        }
      }
      if (request && request.action === 'focusByRef') {
        try {
          const ref = String(request.ref || '');
          const map = window.__claudeElementMap || {};
          const weak = map[ref];
          const el = weak && typeof weak.deref === 'function' ? weak.deref() : null;
          if (!el || !(el instanceof Element)) {
            sendResponse({ success: false, error: `ref "${ref}" not found or expired` });
            return true;
          }
          try {
            /** @type {HTMLElement} */ (el).scrollIntoView({
              behavior: 'instant',
              block: 'center',
              inline: 'nearest',
            });
          } catch {}
          try {
            /** @type {HTMLElement} */ (el).focus && /** @type {HTMLElement} */ (el).focus();
          } catch {}
          sendResponse({ success: true });
          return true;
        } catch (e) {
          sendResponse({ success: false, error: String(e && e.message ? e.message : e) });
          return true;
        }
      }
    } catch (e) {
      sendResponse({ success: false, error: e && e.message ? e.message : String(e) });
      return true;
    }
    return false;
  });

  console.log('Accessibility tree helper script loaded');
  // Cross-frame bridge: child listens for ensure-ref requests from parent (composite selector)
  try {
    window.addEventListener(
      'message',
      (ev) => {
        try {
          const data = ev && ev.data;
          // Handle hover-ref bridge requests from parent frame
          if (data && data.type === 'rr-bridge-hover-ref') {
            handleHoverForRef(data.ref)
              .then((result) => {
                ev.source?.postMessage(
                  { type: 'rr-bridge-hover-ref-result', reqId: data.reqId, result },
                  '*',
                );
              })
              .catch((error) => {
                ev.source?.postMessage(
                  {
                    type: 'rr-bridge-hover-ref-result',
                    reqId: data.reqId,
                    result: { success: false, error: error?.message || String(error) },
                  },
                  '*',
                );
              });
            return;
          }
          if (!data || data.type !== 'rr-bridge-ensure-ref') return;
          const { reqId, selector, useText, isXPath, tagName } = data || {};
          const respond = (payload) => {
            try {
              ev.source &&
                ev.source.postMessage(
                  { type: 'rr-bridge-ensure-ref-result', reqId, ...payload },
                  '*',
                );
            } catch {}
          };
          try {
            const sel = String(selector || '').trim();
            const limitTag = String(tagName || '')
              .trim()
              .toUpperCase();
            let el = null;
            if (useText && sel) {
              const normalize = (s) =>
                String(s || '')
                  .replace(/\s+/g, ' ')
                  .trim()
                  .toLowerCase();
              const query = normalize(sel);
              const bigrams = (s) => {
                const arr = [];
                for (let i = 0; i < s.length - 1; i++) arr.push(s.slice(i, i + 2));
                return arr;
              };
              const dice = (a, b) => {
                if (!a || !b) return 0;
                const A = bigrams(a),
                  B = bigrams(b);
                if (!A.length || !B.length) return 0;
                let inter = 0;
                const m = new Map();
                for (const t of A) m.set(t, (m.get(t) || 0) + 1);
                for (const t of B) {
                  const c = m.get(t) || 0;
                  if (c > 0) {
                    inter++;
                    m.set(t, c - 1);
                  }
                }
                return (2 * inter) / (A.length + B.length);
              };
              let best = { el: null, score: 0 };
              const stack = [document.documentElement];
              while (stack.length) {
                const node = stack.pop();
                if (!node || !(node instanceof Element)) continue;
                try {
                  if (limitTag && String(node.tagName || '').toUpperCase() !== limitTag) {
                  } else {
                    const cs = window.getComputedStyle(node);
                    if (cs.display !== 'none' && cs.visibility !== 'hidden' && cs.opacity !== '0') {
                      const rect = node.getBoundingClientRect();
                      if (rect.width > 0 && rect.height > 0) {
                        const txt = normalize(node.textContent || '');
                        if (txt) {
                          if (txt.includes(query)) {
                            el = node;
                            break;
                          }
                          const sc = dice(txt, query);
                          if (sc > best.score) best = { el: node, score: sc };
                        }
                      }
                    }
                  }
                } catch {}
                try {
                  const children = node.children || [];
                  for (let i = 0; i < children.length; i++) stack.push(children[i]);
                  const sr = node.shadowRoot;
                  if (sr && sr.children)
                    for (let i = 0; i < sr.children.length; i++) stack.push(sr.children[i]);
                } catch {}
              }
              if (!el && best.el) el = best.el;
            } else if (isXPath) {
              if (!sel) {
                respond({ success: false, error: 'selector is required' });
                return;
              }
              const allowMultiple = !!data.allowMultiple;
              const result = queryXPathWithUniquenessCheck(sel, allowMultiple);
              if (result.error) {
                respond({ success: false, error: result.error });
                return;
              }
              if (result.matchCount === 0) {
                respond({ success: false, error: `Selector "${sel}" not found in child frame` });
                return;
              }
              if (!allowMultiple && result.matchCount > 1) {
                respond({
                  success: false,
                  error: `Selector "${sel}" matched multiple elements inside frame. Please refine the selector to match only one element.`,
                });
                return;
              }
              el = result.element;
            } else {
              if (!sel) {
                respond({ success: false, error: 'selector is required' });
                return;
              }
              const allowMultiple = !!data.allowMultiple;
              const result = querySelectorWithUniquenessCheck(sel, allowMultiple);
              if (result.error) {
                respond({ success: false, error: result.error });
                return;
              }
              if (result.matchCount === 0) {
                respond({ success: false, error: `Selector "${sel}" not found in child frame` });
                return;
              }
              if (!allowMultiple && result.matchCount > 1) {
                respond({
                  success: false,
                  error: `Selector "${sel}" matched multiple elements inside frame. Please refine the selector to match only one element.`,
                });
                return;
              }
              el = result.element;
            }
            if (!el || !(el instanceof Element)) {
              respond({ success: false, error: 'Element not found in child frame' });
              return;
            }
            if (!window.__claudeElementMap) window.__claudeElementMap = {};
            if (!window.__claudeRefCounter) window.__claudeRefCounter = 0;
            let refId = null;
            for (const k in window.__claudeElementMap) {
              const w = window.__claudeElementMap[k];
              if (w && typeof w.deref === 'function' && w.deref && w.deref() === el) {
                refId = k;
                break;
              }
            }
            if (!refId) {
              refId = `ref_${++window.__claudeRefCounter}`;
              window.__claudeElementMap[refId] = new WeakRef(el);
            }
            const rect = el.getBoundingClientRect();
            respond({
              success: true,
              ref: refId,
              center: {
                x: Math.round(rect.left + rect.width / 2),
                y: Math.round(rect.top + rect.height / 2),
              },
              href: String(location && location.href ? location.href : ''),
            });
          } catch (e) {
            respond({ success: false, error: String(e && e.message ? e.message : e) });
          }
        } catch {}
      },
      true,
    );
  } catch {}
})();
