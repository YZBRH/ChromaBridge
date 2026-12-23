// fill-helper.js
// This script is injected into the page to handle form filling operations

if (window.__FILL_HELPER_INITIALIZED__) {
  // Already initialized, skip
} else {
  window.__FILL_HELPER_INITIALIZED__ = true;

  // ---------------------------------------------------------------------------
  // Actionability auto-wait (Playwright-style), duplicated per inject script.
  // Polls every 50ms until the element is attached, visible, stable, enabled
  // and (except for native selects) receives pointer events at its action point.
  // ---------------------------------------------------------------------------
  var ACTIONABILITY_POLL_INTERVAL = 50;
  var ACTIONABILITY_DEFAULT_TIMEOUT = 5000;
  var ACTIONABILITY_STABILITY_TOLERANCE = 1;
  var ACTIONABILITY_HINT =
    'element may be covered; take a screenshot or call chrome_read_page for fresh refs';

  function actionNow() {
    try {
      if (
        typeof performance !== 'undefined' &&
        performance &&
        typeof performance.now === 'function'
      ) {
        return performance.now();
      }
    } catch (e) {
      // fall through
    }
    return Date.now();
  }

  function actionSleep(ms) {
    return new Promise(function (resolve) {
      setTimeout(resolve, ms);
    });
  }

  function normalizeActionTimeout(timeout) {
    return typeof timeout === 'number' && isFinite(timeout) && timeout >= 0
      ? timeout
      : ACTIONABILITY_DEFAULT_TIMEOUT;
  }

  function isElementAttachedToDom(element) {
    if (!element || element.nodeType !== 1) return false;
    if (typeof element.isConnected === 'boolean') return element.isConnected;
    return !!(document.documentElement && document.documentElement.contains(element));
  }

  function getComposedParent(node) {
    if (!node) return null;
    if (node.parentElement) return node.parentElement;
    try {
      var root = typeof node.getRootNode === 'function' ? node.getRootNode() : null;
      if (root && root !== document && root.host) return root.host;
    } catch (e) {
      // ignore
    }
    return null;
  }

  function elementFromPointDeep(x, y) {
    if (typeof document.elementFromPoint !== 'function') return null;
    var found = document.elementFromPoint(x, y);
    var guard = 0;
    while (found && found.shadowRoot && guard < 20) {
      guard++;
      var inner = null;
      try {
        inner = found.shadowRoot.elementFromPoint ? found.shadowRoot.elementFromPoint(x, y) : null;
      } catch (e) {
        inner = null;
      }
      if (!inner || inner === found) break;
      found = inner;
    }
    return found;
  }

  function isDescendantOrSelf(ancestor, node) {
    if (!ancestor || !node) return false;
    if (ancestor === node) return true;
    try {
      if (typeof ancestor.contains === 'function' && ancestor.contains(node)) return true;
    } catch (e) {
      // ignore
    }
    var root = null;
    try {
      root = typeof node.getRootNode === 'function' ? node.getRootNode() : null;
    } catch (e) {
      root = null;
    }
    var guard = 0;
    while (root && root.host && guard < 20) {
      guard++;
      if (root.host === ancestor) return true;
      try {
        if (typeof ancestor.contains === 'function' && ancestor.contains(root.host)) return true;
      } catch (e) {
        // ignore
      }
      try {
        root = typeof root.host.getRootNode === 'function' ? root.host.getRootNode() : null;
      } catch (e) {
        root = null;
      }
    }
    return false;
  }

  function closestInComposedTree(element, selector) {
    var node = element;
    var guard = 0;
    while (node && node.nodeType === 1 && guard < 100) {
      guard++;
      try {
        if (typeof node.matches === 'function' && node.matches(selector)) return true;
      } catch (e) {
        // ignore invalid selector
      }
      node = getComposedParent(node);
    }
    return false;
  }

  function getActionabilityVisibility(element) {
    if (!isElementAttachedToDom(element)) return { visible: false, reason: 'detached' };

    var rect = element.getBoundingClientRect();
    if (!(rect.width > 0) || !(rect.height > 0)) {
      return { visible: false, reason: 'not_visible' };
    }

    var node = element;
    var guard = 0;
    while (node && node.nodeType === 1 && guard < 100) {
      guard++;
      var style = null;
      try {
        style = window.getComputedStyle(node);
      } catch (e) {
        style = null;
      }
      if (style) {
        if (style.display === 'none') return { visible: false, reason: 'not_visible' };
        if (style.visibility === 'hidden' || style.visibility === 'collapse') {
          return { visible: false, reason: 'not_visible' };
        }
        if (style.opacity !== '' && style.opacity !== null) {
          var opacity = parseFloat(style.opacity);
          if (!isNaN(opacity) && opacity <= 0.01) {
            return { visible: false, reason: 'not_visible' };
          }
        }
      }
      if (node.getAttribute && node.getAttribute('aria-hidden') === 'true') {
        return { visible: false, reason: 'not_visible' };
      }
      node = getComposedParent(node);
    }

    return { visible: true, rect: rect };
  }

  function getActionabilityEnabled(element, requireEditable) {
    if (element.disabled === true) return { enabled: false, reason: 'disabled' };
    if (element.getAttribute && element.getAttribute('aria-disabled') === 'true') {
      return { enabled: false, reason: 'disabled' };
    }
    if (closestInComposedTree(element, '[inert]')) {
      return { enabled: false, reason: 'disabled' };
    }
    if (requireEditable) {
      if (element.readOnly === true) return { enabled: false, reason: 'read_only' };
      if (element.getAttribute && element.getAttribute('aria-readonly') === 'true') {
        return { enabled: false, reason: 'read_only' };
      }
    }
    return { enabled: true };
  }

  function snapshotActionRect(rect) {
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  }

  function rectsWithinTolerance(a, b, tolerance) {
    if (!a || !b) return false;
    return (
      Math.abs(a.left - b.left) <= tolerance &&
      Math.abs(a.top - b.top) <= tolerance &&
      Math.abs(a.width - b.width) <= tolerance &&
      Math.abs(a.height - b.height) <= tolerance
    );
  }

  function scrollElementIntoView(element) {
    try {
      element.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
      return;
    } catch (e) {
      // older engines reject 'instant'
    }
    try {
      element.scrollIntoView({ block: 'center', inline: 'center' });
    } catch (e) {
      // ignore
    }
  }

  /**
   * Poll an element until it is actionable. Returns { ok, reason, detail, rect, point }.
   * @param {Element} element
   * @param {{timeout?: number, requireEditable?: boolean, skipHitTest?: boolean}} opts
   */
  async function waitForActionableElement(element, opts) {
    opts = opts || {};
    var timeoutMs = normalizeActionTimeout(opts.timeout);
    var requireEditable = !!opts.requireEditable;
    var skipHitTest = !!opts.skipHitTest;
    var startedAt = actionNow();
    var deadline = startedAt + timeoutMs;

    if (!isElementAttachedToDom(element)) {
      return { ok: false, reason: 'detached', waitedMs: 0 };
    }

    scrollElementIntoView(element);

    var previousRect = null;
    var lastReason = 'timed_out';
    var lastDetail = '';
    var retriedScroll = false;

    while (true) {
      if (!isElementAttachedToDom(element)) {
        return {
          ok: false,
          reason: 'detached',
          waitedMs: Math.round(actionNow() - startedAt),
        };
      }

      var visibility = getActionabilityVisibility(element);
      if (!visibility.visible) {
        lastReason = visibility.reason || 'not_visible';
        previousRect = null;
      } else {
        var enabled = getActionabilityEnabled(element, requireEditable);
        if (!enabled.enabled) {
          lastReason = enabled.reason || 'disabled';
          previousRect = null;
        } else {
          var rect = visibility.rect || element.getBoundingClientRect();
          if (!previousRect) {
            previousRect = snapshotActionRect(rect);
            lastReason = 'timed_out';
          } else if (!rectsWithinTolerance(previousRect, rect, ACTIONABILITY_STABILITY_TOLERANCE)) {
            previousRect = snapshotActionRect(rect);
            lastReason = 'timed_out';
          } else {
            var point = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
            if (skipHitTest) {
              return {
                ok: true,
                rect: rect,
                point: point,
                waitedMs: Math.round(actionNow() - startedAt),
              };
            }
            // jsdom and a few embedded engines do not implement hit testing.
            // Without it we can still report attached/visible/enabled/stable.
            if (typeof document.elementFromPoint !== 'function') {
              return {
                ok: true,
                rect: rect,
                point: point,
                waitedMs: Math.round(actionNow() - startedAt),
              };
            }
            var hit = elementFromPointDeep(point.x, point.y);
            if (hit && isDescendantOrSelf(element, hit)) {
              return {
                ok: true,
                rect: rect,
                point: point,
                waitedMs: Math.round(actionNow() - startedAt),
              };
            }
            lastReason = 'covered';
            if (!retriedScroll) {
              retriedScroll = true;
              lastDetail = 'hit test failed; re-scrolled element into view';
              scrollElementIntoView(element);
            }
          }
        }
      }

      var remaining = deadline - actionNow();
      if (remaining <= 0) break;
      await actionSleep(Math.min(ACTIONABILITY_POLL_INTERVAL, remaining));
    }

    return {
      ok: false,
      reason: lastReason,
      detail: lastDetail || undefined,
      waitedMs: Math.round(actionNow() - startedAt),
    };
  }

  /**
   * Poll document.querySelector until a selector resolves or the deadline expires.
   */
  async function waitForElementBySelector(selector, timeout) {
    var timeoutMs = normalizeActionTimeout(timeout);
    var deadline = actionNow() + timeoutMs;
    if (!selector || typeof selector !== 'string') {
      return { ok: false, reason: 'timed_out', remaining: 0 };
    }
    while (true) {
      var found = document.querySelector(selector);
      if (found) {
        return { ok: true, element: found, remaining: Math.max(0, deadline - actionNow()) };
      }
      var remaining = deadline - actionNow();
      if (remaining <= 0) return { ok: false, reason: 'timed_out', remaining: 0 };
      await actionSleep(Math.min(ACTIONABILITY_POLL_INTERVAL, remaining));
    }
  }

  function buildFillActionabilityError(elementInfo, selector, ref, readiness) {
    var label = selector
      ? 'Element with selector "' + selector + '"'
      : ref
        ? 'Element ref "' + ref + '"'
        : 'Element';
    var reason = (readiness && readiness.reason) || 'timed_out';
    var phrase;
    switch (reason) {
      case 'not_visible':
        phrase = 'is not visible';
        break;
      case 'covered':
        phrase = 'is not actionable: element may be covered';
        break;
      case 'disabled':
        phrase = 'is not actionable: element is disabled';
        break;
      case 'detached':
        phrase = 'is not actionable: element is detached from the DOM';
        break;
      case 'read_only':
        phrase = 'is not actionable: element is read-only';
        break;
      default:
        phrase = 'is not actionable: timed out waiting for the element';
        break;
    }
    var payload = {
      error: label + ' ' + phrase,
      reason: reason,
      hint: ACTIONABILITY_HINT,
      elementInfo: elementInfo || null,
    };
    if (readiness && readiness.detail) payload.detail = readiness.detail;
    if (readiness && typeof readiness.waitedMs === 'number') {
      payload.waitedMs = readiness.waitedMs;
    }
    return payload;
  }

  /**
   * Fill an input element with the specified value
   * @param {string} selector - CSS selector for the element to fill
   * @param {string} value - Value to fill into the element
   * @returns {Promise<Object>} - Result of the fill operation
   */
  async function fillElement(selector, value, ref = null, timeout = 5000) {
    try {
      const actionTimeout = normalizeActionTimeout(timeout);
      let actionRemaining = actionTimeout;
      // Find the element
      let element = null;
      if (ref && typeof ref === 'string') {
        try {
          const map = window.__claudeElementMap;
          const weak = map && map[ref];
          element = weak && typeof weak.deref === 'function' ? weak.deref() : null;
        } catch (e) {
          // ignore
        }
        if (!element || !(element instanceof Element)) {
          return {
            error: `Element ref "${ref}" not found. Please call chrome_read_page first and ensure the ref is still valid.`,
          };
        }
      } else {
        const found = await waitForElementBySelector(selector, actionTimeout);
        if (!found.ok) {
          return {
            error: selector
              ? `Element with selector "${selector}" not found`
              : `Element for ref not found`,
            reason: found.reason || 'timed_out',
            hint: ACTIONABILITY_HINT,
          };
        }
        element = found.element;
        actionRemaining = found.remaining;
      }
      if (!element) {
        return {
          error: selector
            ? `Element with selector "${selector}" not found`
            : `Element for ref not found`,
          reason: 'timed_out',
          hint: ACTIONABILITY_HINT,
        };
      }

      // Get element information
      const rect = element.getBoundingClientRect();
      const elementInfo = {
        tagName: element.tagName,
        id: element.id,
        className: element.className,
        type: element.type || null,
        isVisible: getActionabilityVisibility(element).visible,
        rect: {
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom,
          left: rect.left,
        },
      };

      // Check if element is an input, textarea, or select
      const validTags = ['INPUT', 'TEXTAREA', 'SELECT'];
      // Keep a permissive list to allow type-specific branches below to handle behavior
      const validInputTypes = [
        'text',
        'email',
        'password',
        'number',
        'search',
        'tel',
        'url',
        'date',
        'datetime-local',
        'month',
        'time',
        'week',
        'color',
        'checkbox',
        'radio',
        'range',
      ];

      if (!validTags.includes(element.tagName)) {
        // If the element is a custom element with open shadow root, try to find a fillable inner control
        try {
          const anyEl = /** @type {any} */ (element);
          const sr = anyEl && anyEl.shadowRoot ? anyEl.shadowRoot : null;
          if (sr) {
            // Search common fillable targets inside shadow root (breadth-first)
            const queue = Array.from(sr.children || []);
            const isFillable = (el) =>
              !!el &&
              (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT');
            while (queue.length) {
              const cur = queue.shift();
              if (!cur) continue;
              if (isFillable(cur)) {
                element = cur;
                break;
              }
              try {
                const children = cur.children || [];
                for (let i = 0; i < children.length; i++) queue.push(children[i]);
                const innerSr = /** @type {any} */ (cur).shadowRoot;
                if (innerSr && innerSr.children) {
                  for (let i = 0; i < innerSr.children.length; i++) queue.push(innerSr.children[i]);
                }
              } catch (_) {}
            }
            if (!validTags.includes(element.tagName)) {
              return {
                error: `Element with selector "${selector}" is not a fillable element (must be INPUT, TEXTAREA, or SELECT)`,
                elementInfo,
              };
            }
          } else {
            return {
              error: `Element with selector "${selector}" is not a fillable element (must be INPUT, TEXTAREA, or SELECT)`,
              elementInfo,
            };
          }
        } catch (_) {
          return {
            error: `Element with selector "${selector}" is not a fillable element (must be INPUT, TEXTAREA, or SELECT)`,
            elementInfo,
          };
        }
      }

      // For input elements, check if the type is valid (allow type-specific branches below)
      if (
        element.tagName === 'INPUT' &&
        !validInputTypes.includes(element.type) &&
        element.type !== null
      ) {
        return {
          error: `Input element with selector "${selector}" has type "${element.type}" which is not fillable`,
          elementInfo,
        };
      }

      // Actionability wait on the resolved fill target (shadow roots resolved above).
      const readiness = await waitForActionableElement(element, {
        timeout: actionRemaining,
        requireEditable: true,
        skipHitTest: element.tagName === 'SELECT',
      });
      if (!readiness.ok) {
        elementInfo.isVisible = false;
        return buildFillActionabilityError(elementInfo, selector, ref, readiness);
      }
      elementInfo.isVisible = true;

      // Focus the element
      element.focus();

      // Type-specific handling for tricky inputs first
      if (element.tagName === 'INPUT' && element.type === 'checkbox') {
        // Accept boolean or string-like boolean
        let checkedVal;
        if (typeof value === 'boolean') {
          checkedVal = value;
        } else if (typeof value === 'string') {
          const v = value.trim().toLowerCase();
          if (['true', '1', 'yes', 'on'].includes(v)) checkedVal = true;
          else if (['false', '0', 'no', 'off'].includes(v)) checkedVal = false;
        }
        if (typeof checkedVal !== 'boolean') {
          return {
            error:
              'Checkbox requires a boolean (true/false) or a boolean-like string ("true"/"false"/"on"/"off").',
            elementInfo,
          };
        }
        const previous = element.checked;
        element.checked = checkedVal;
        element.focus();
        element.dispatchEvent(new Event('input', { bubbles: true }));
        element.dispatchEvent(new Event('change', { bubbles: true }));
        element.blur();
        return {
          success: true,
          message: `Checkbox set to ${element.checked}`,
          elementInfo: { ...elementInfo, checked: element.checked, previousChecked: previous },
        };
      }

      if (element.tagName === 'INPUT' && element.type === 'radio') {
        // For radios, the selector/ref should target the specific input to select
        const previous = element.checked;
        element.checked = true;
        element.focus();
        element.dispatchEvent(new Event('input', { bubbles: true }));
        element.dispatchEvent(new Event('change', { bubbles: true }));
        element.blur();
        return {
          success: true,
          message: 'Radio selected',
          elementInfo: {
            ...elementInfo,
            checked: element.checked,
            previousChecked: previous,
            name: element.name || null,
          },
        };
      }

      if (element.tagName === 'INPUT' && element.type === 'range') {
        const numericValue = typeof value === 'number' ? value : Number(value);
        if (Number.isNaN(numericValue)) {
          return { error: 'Range input requires a numeric value', elementInfo };
        }
        const _previous = element.value;
        element.value = String(numericValue);
        element.focus();
        element.dispatchEvent(new Event('input', { bubbles: true }));
        element.dispatchEvent(new Event('change', { bubbles: true }));
        element.blur();
        return {
          success: true,
          message: `Set range to ${element.value} (min: ${element.min}, max: ${element.max})`,
          elementInfo: { ...elementInfo, value: element.value },
        };
      }

      if (element.tagName === 'INPUT' && element.type === 'number') {
        if (value !== '' && value !== null && value !== undefined && Number.isNaN(Number(value))) {
          return { error: 'Number input requires a numeric value', elementInfo };
        }
        const previous = element.value;
        element.value = String(value ?? '');
        element.focus();
        element.dispatchEvent(new Event('input', { bubbles: true }));
        element.dispatchEvent(new Event('change', { bubbles: true }));
        element.blur();
        return {
          success: true,
          message: `Set number input to ${element.value} (previous: ${previous})`,
          elementInfo: { ...elementInfo, value: element.value },
        };
      }

      // Fill the element based on its type
      if (element.tagName === 'SELECT') {
        // For select elements, find the option with matching value or text
        let optionFound = false;
        for (const option of element.options) {
          if (option.value === value || option.text === value) {
            element.value = option.value;
            optionFound = true;
            break;
          }
        }

        if (!optionFound) {
          return {
            error: `No option with value or text "${value}" found in select element`,
            elementInfo,
          };
        }

        // Trigger change event
        element.dispatchEvent(new Event('change', { bubbles: true }));
      } else {
        // For input and textarea elements
        // Clear the current value then set new value
        element.value = '';
        element.dispatchEvent(new Event('input', { bubbles: true }));

        element.value = String(value);

        element.dispatchEvent(new Event('input', { bubbles: true }));
        element.dispatchEvent(new Event('change', { bubbles: true }));
      }

      // Blur the element
      element.blur();

      return {
        success: true,
        message: 'Element filled successfully',
        elementInfo: {
          ...elementInfo,
          value: element.value, // Include the final value in the response
        },
      };
    } catch (error) {
      return {
        error: `Error filling element: ${error.message}`,
      };
    }
  }

  /**
   * Check if an element is visible
   * @param {Element} element - The element to check
   * @returns {boolean} - Whether the element is visible
   */
  function _isElementVisible(element) {
    if (!element) return false;

    const style = window.getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
      return false;
    }

    const rect = element.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) {
      return false;
    }

    // Check if element is within viewport
    if (
      rect.bottom < 0 ||
      rect.top > window.innerHeight ||
      rect.right < 0 ||
      rect.left > window.innerWidth
    ) {
      return false;
    }

    // Check if element is actually visible at its center point
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;

    const elementAtPoint = document.elementFromPoint(centerX, centerY);
    if (!elementAtPoint) return false;

    return element === elementAtPoint || element.contains(elementAtPoint);
  }

  // ===========================================================================
  // Batch fill engine for chrome_fill_form:
  // fields / fillJson / advance / probe / dryRun.
  // Resolution runs against the live DOM in one page call.
  // ===========================================================================

  var FF_TYPES = {
    file: 'file',
    checkbox: 'checkbox',
    radio: 'radio',
    range: 'range',
    color: 'color',
    date: 'date',
    time: 'time',
    'datetime-local': 'datetime-local',
    month: 'month',
    week: 'week',
    number: 'number',
    password: 'password',
    email: 'email',
  };
  var FF_DRIVERS = {
    file: 'file-input',
    checkbox: 'native-click',
    radio: 'native-click',
    range: 'native-setter',
    color: 'native-setter',
    date: 'native-setter',
    time: 'native-setter',
    'datetime-local': 'native-setter',
    month: 'native-setter',
    week: 'native-setter',
    number: 'native-setter',
    password: 'native-setter',
    email: 'native-setter',
  };
  var FF_DATE_HINTS = {
    date: 'YYYY-MM-DD',
    time: 'HH:mm',
    'datetime-local': 'YYYY-MM-DDTHH:mm',
    month: 'YYYY-MM',
    week: 'YYYY-Www',
    color: '#rrggbb',
  };
  var FF_SELECTISH = { select: 1, combobox: 1, listbox: 1, 'custom-select': 1 };
  var FF_CUSTOM_RE =
    /react-select__control|MuiSelect-select|ant-select-selector|select-trigger|dropdown-toggle/i;
  var FF_ROLES = {
    combobox: 'combobox',
    listbox: 'listbox',
    slider: 'slider',
    checkbox: 'checkbox',
    radio: 'radio',
    spinbutton: 'number',
    textbox: 'text',
  };
  var FF_ROLE_DRIVERS = {
    combobox: 'keyboard-select',
    listbox: 'keyboard-select',
    slider: 'aria-slider',
    checkbox: 'native-click',
    radio: 'native-click',
    spinbutton: 'keyboard-select',
    textbox: 'unsupported-custom',
  };
  var FF_MAX_CANDIDATES = 20;
  var FF_SHADOW_MAX_DEPTH = 10;
  var FF_SHADOW_MAX_NODES = 5000;
  var FF_CONTROL_SELECTOR =
    'input,textarea,select,[contenteditable=""],[contenteditable="true"],' +
    '[contenteditable="plaintext-only"],[role="combobox"],[role="listbox"],[role="slider"],' +
    '[role="checkbox"],[role="radio"],[role="spinbutton"],[role="textbox"],[role="button"],' +
    'button,a[href],[class*="react-select__control"],[class*="MuiSelect-select"],' +
    '[class*="ant-select-selector"],[class*="select-trigger"],[class*="dropdown-toggle"],' +
    '[data-radix-select-trigger],[class*="tag-input"],[class*="tags-input"],[class*="token-input"]';

  var ffCallCache = null;

  function ffBeginCall() {
    ffCallCache = { roots: null, rootLabels: [], labels: null, controls: null };
    try {
      ffCallCache.labels = new WeakMap();
    } catch (e) {
      ffCallCache.labels = null;
    }
  }

  function ffGetRoot(node) {
    try {
      var root = node && typeof node.getRootNode === 'function' ? node.getRootNode() : null;
      if (root && (root.nodeType === 9 || root.host)) return root;
    } catch (e) {
      // ignore
    }
    return document;
  }

  // Bounded open-shadow-root walker: depth <= 10, visited elements <= 5000.
  // Closed shadow roots are not reachable and stay unsupported.
  function ffCollectRoots(refresh) {
    if (!refresh && ffCallCache && ffCallCache.roots) return ffCallCache.roots;
    var roots = [document];
    var queue = [{ root: document, depth: 0 }];
    var seen = [];
    var visited = 0;
    while (queue.length) {
      var item = queue.shift();
      var nodes = [];
      try {
        nodes = item.root.querySelectorAll('*');
      } catch (e) {
        nodes = [];
      }
      for (var i = 0; i < nodes.length; i++) {
        if (++visited > FF_SHADOW_MAX_NODES) {
          queue.length = 0;
          break;
        }
        var shadow = null;
        try {
          shadow = nodes[i].shadowRoot;
        } catch (e) {
          shadow = null;
        }
        if (shadow && seen.indexOf(shadow) < 0) {
          seen.push(shadow);
          roots.push(shadow);
          if (item.depth + 1 <= FF_SHADOW_MAX_DEPTH) {
            queue.push({ root: shadow, depth: item.depth + 1 });
          }
        }
      }
    }
    if (ffCallCache) ffCallCache.roots = roots;
    return roots;
  }

  function ffAll(selector, refresh) {
    var roots = ffCollectRoots(refresh);
    var out = [];
    for (var r = 0; r < roots.length; r++) {
      var found = [];
      try {
        found = roots[r].querySelectorAll(selector);
      } catch (e) {
        found = [];
      }
      for (var i = 0; i < found.length; i++) out.push(found[i]);
    }
    return out;
  }

  function ffFirst(selector) {
    var roots = ffCollectRoots();
    for (var r = 0; r < roots.length; r++) {
      try {
        var found = roots[r].querySelector(selector);
        if (found) return found;
      } catch (e) {
        // ignore invalid selector for this root
      }
    }
    return null;
  }

  function ffRootElement(root, id) {
    if (!id) return null;
    try {
      if (typeof root.getElementById === 'function') {
        var byId = root.getElementById(id);
        if (byId) return byId;
      }
    } catch (e) {
      // ignore
    }
    try {
      var escaped = id;
      try {
        if (typeof CSS !== 'undefined' && CSS && typeof CSS.escape === 'function') {
          escaped = CSS.escape(id);
        }
      } catch (e) {
        escaped = id;
      }
      return root.querySelector('#' + escaped);
    } catch (e) {
      return null;
    }
  }

  function ffRootLabels(root) {
    if (ffCallCache) {
      for (var c = 0; c < ffCallCache.rootLabels.length; c++) {
        if (ffCallCache.rootLabels[c].root === root) return ffCallCache.rootLabels[c].labels;
      }
    }
    var labels = [];
    try {
      labels = Array.prototype.slice.call(root.querySelectorAll('label[for]'));
    } catch (e) {
      labels = [];
    }
    if (ffCallCache) ffCallCache.rootLabels.push({ root: root, labels: labels });
    return labels;
  }

  function ffAttr(element, name) {
    return element && element.getAttribute ? element.getAttribute(name) : null;
  }

  function ffText(value) {
    return value === null || value === undefined ? '' : String(value).replace(/\s+/g, ' ').trim();
  }

  function ffKey(value) {
    return ffText(value).toLowerCase();
  }

  function ffAdd(list, value) {
    var text = ffText(value);
    if (!text || text.length > 400) return;
    var key = text.toLowerCase();
    for (var i = 0; i < list.length; i++) if (list[i].key === key) return;
    list.push({ text: text, key: key });
  }

  function ffIsDisplayed(element) {
    if (!element || element.nodeType !== 1) return false;
    if (element.tagName === 'INPUT' && element.type === 'hidden') return false;
    var node = element;
    for (var i = 0; node && node.nodeType === 1 && i < 6; i++) {
      var style = window.getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      node = getComposedParent(node);
    }
    return true;
  }

  function ffIsCE(element) {
    if (!element || element.nodeType !== 1) return false;
    var attr = ffAttr(element, 'contenteditable');
    if (attr !== null) {
      attr = String(attr).toLowerCase();
      if (attr === '' || attr === 'true' || attr === 'plaintext-only') return true;
      if (attr === 'false') return false;
    }
    return element.isContentEditable === true;
  }

  function ffAddNearby(element, out) {
    var previous = element.previousElementSibling;
    if (
      previous &&
      !/^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/.test(previous.tagName) &&
      ffIsDisplayed(previous)
    ) {
      ffAdd(out, previous.textContent);
    }
  }

  function ffLabelCandidates(element) {
    if (ffCallCache && ffCallCache.labels && ffCallCache.labels.has(element)) {
      return ffCallCache.labels.get(element);
    }
    var out = [];
    var root = ffGetRoot(element);
    var labelledby = ffAttr(element, 'aria-labelledby');
    if (labelledby) {
      var ids = String(labelledby).split(/\s+/);
      for (var i = 0; i < ids.length; i++) {
        // IDREFs resolve inside the control's own tree (light DOM or one shadow root).
        var ref = ids[i] ? ffRootElement(root, ids[i]) : null;
        if (ref) ffAdd(out, ref.textContent);
      }
    }
    var attrs = ['aria-label', 'placeholder', 'name', 'title'];
    for (var a = 0; a < attrs.length; a++) ffAdd(out, ffAttr(element, attrs[a]));
    var tag = String(element.tagName || '').toUpperCase();
    if (tag === 'BUTTON' || tag === 'A' || ffKey(ffAttr(element, 'role')) === 'button') {
      ffAdd(out, element.textContent);
    }
    var id = element.id;
    if (id) {
      var labels = ffRootLabels(root);
      for (var l = 0; l < labels.length; l++) {
        if (ffAttr(labels[l], 'for') === id) ffAdd(out, labels[l].textContent);
      }
    }
    var node = element;
    for (var n = 0; node && node.nodeType === 1 && n < 20; n++) {
      if (node.tagName === 'LABEL') {
        ffAdd(out, node.textContent);
        break;
      }
      node = getComposedParent(node);
    }
    // Nearby text is a last-resort hint. Applying it to controls that already
    // have an explicit label creates false matches (e.g. a combobox picking up
    // the text of the button before it).
    if (!out.length) ffAddNearby(element, out);
    if (ffCallCache && ffCallCache.labels) ffCallCache.labels.set(element, out);
    return out;
  }

  function ffIsTags(element) {
    if (
      !element ||
      element.nodeType !== 1 ||
      element.tagName === 'INPUT' ||
      element.tagName === 'TEXTAREA' ||
      element.tagName === 'SELECT'
    ) {
      return false;
    }
    var hay = (
      (typeof element.className === 'string' ? element.className : '') +
      ' ' +
      (element.id || '')
    ).toLowerCase();
    if (!/(tag|token|chip)/.test(hay)) return false;
    try {
      return !!element.querySelector('input, [contenteditable="true"], [role="combobox"]');
    } catch (e) {
      return false;
    }
  }

  function ffIsControl(element) {
    if (!element || element.nodeType !== 1) return false;
    var tag = element.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON') return true;
    if (tag === 'A') return ffAttr(element, 'href') !== null;
    if (ffIsCE(element)) return true;
    var role = ffKey(ffAttr(element, 'role'));
    if (role === 'button' || FF_ROLES[role]) return true;
    if (FF_CUSTOM_RE.test(typeof element.className === 'string' ? element.className : '')) {
      return true;
    }
    return ffAttr(element, 'data-radix-select-trigger') !== null || ffIsTags(element);
  }

  function ffControls() {
    if (ffCallCache && ffCallCache.controls) return ffCallCache.controls;
    var found = ffAll(FF_CONTROL_SELECTOR);
    var out = [];
    for (var i = 0; i < found.length; i++) {
      if (ffIsControl(found[i]) && ffIsDisplayed(found[i])) out.push(found[i]);
    }
    if (ffCallCache) ffCallCache.controls = out;
    return out;
  }

  function ffWidget(element) {
    if (!element || element.nodeType !== 1) {
      return { kind: 'unknown', driver: 'unsupported-custom' };
    }
    var tag = element.tagName;
    var type = ffKey(ffAttr(element, 'type'));
    var role = ffKey(ffAttr(element, 'role'));
    var className = typeof element.className === 'string' ? element.className : '';
    if (tag === 'INPUT') {
      if (type === 'button' || type === 'submit' || type === 'reset' || type === 'image') {
        return { kind: 'button', driver: 'native-click' };
      }
      if (type === 'hidden') return { kind: 'hidden', driver: 'unsupported-custom' };
      var kind = FF_TYPES[type] || 'text';
      return { kind: kind, driver: FF_DRIVERS[kind] || 'native-setter' };
    }
    if (tag === 'TEXTAREA') return { kind: 'textarea', driver: 'native-setter' };
    if (tag === 'SELECT') return { kind: 'select', driver: 'native-setter' };
    if (ffIsCE(element)) return { kind: 'contenteditable', driver: 'contenteditable-insert' };
    if (ffIsTags(element)) return { kind: 'tags', driver: 'tags-enter' };
    if (FF_ROLES[role]) return { kind: FF_ROLES[role], driver: FF_ROLE_DRIVERS[role] };
    if (FF_CUSTOM_RE.test(className)) {
      return { kind: 'custom-select', driver: 'keyboard-select' };
    }
    if (ffAttr(element, 'data-radix-select-trigger') !== null) {
      return { kind: 'custom-select', driver: 'keyboard-select' };
    }
    if (tag === 'BUTTON' || tag === 'A' || role === 'button') {
      return { kind: 'button', driver: 'native-click' };
    }
    return { kind: 'unknown', driver: 'unsupported-custom' };
  }

  function ffCandidates(elements) {
    var out = [];
    for (var i = 0; i < elements.length && i < FF_MAX_CANDIDATES; i++) {
      var labels = ffLabelCandidates(elements[i]);
      out.push(labels.length ? labels[0].text : ffText(elements[i].textContent));
    }
    return out;
  }

  function ffSplitDuplicate(raw) {
    var text = raw === null || raw === undefined ? '' : String(raw);
    var match = text.match(/^(.*)#(\d+)$/);
    if (!match || !ffText(match[1])) return { base: text, duplicate: null };
    return { base: match[1], duplicate: parseInt(match[2], 10) };
  }

  function ffEvalLabel(query, controls) {
    var key = ffKey(query);
    var exact = [];
    var partial = [];
    if (!key) return { exact: exact, partial: partial };
    for (var i = 0; i < controls.length; i++) {
      var labels = ffLabelCandidates(controls[i]);
      var isExact = false;
      var isPartial = false;
      for (var j = 0; j < labels.length; j++) {
        if (labels[j].key === key) isExact = true;
        else if (labels[j].key.indexOf(key) >= 0) isPartial = true;
      }
      if (isExact) exact.push(controls[i]);
      else if (isPartial) partial.push(controls[i]);
    }
    return { exact: exact, partial: partial };
  }

  function ffByLabel(rawLabel, controls) {
    var pool = controls || ffControls();
    var parsed = ffSplitDuplicate(rawLabel);
    var evaluated = ffEvalLabel(parsed.base, pool);
    var hits = evaluated.exact.length ? evaluated.exact : evaluated.partial;
    if (hits.length > 1) {
      var forms = [];
      for (var i = 0; i < hits.length; i++) {
        var tag = hits[i].tagName;
        if (tag !== 'BUTTON' && tag !== 'A' && ffKey(ffAttr(hits[i], 'role')) !== 'button') {
          forms.push(hits[i]);
        }
      }
      if (forms.length) hits = forms;
    }
    var base = ffText(parsed.base);
    if (!hits.length) {
      return { error: 'No control for label "' + base + '"', candidates: [] };
    }
    if (!evaluated.exact.length && evaluated.partial.length > 1) {
      return {
        error: 'Label "' + base + '" is ambiguous (' + hits.length + ' matches)',
        candidates: ffCandidates(hits),
      };
    }
    if (parsed.duplicate !== null) {
      if (parsed.duplicate < 1) {
        return { error: 'Duplicate index must be >= 1', candidates: [] };
      }
      if (parsed.duplicate > hits.length) {
        return {
          error:
            'Label "' +
            base +
            '" has ' +
            hits.length +
            ' match(es); #' +
            parsed.duplicate +
            ' is out of range',
          candidates: ffCandidates(hits),
        };
      }
      return { element: hits[parsed.duplicate - 1] };
    }
    return { element: hits[0] };
  }

  function ffByRef(ref) {
    try {
      var weak = window.__claudeElementMap && window.__claudeElementMap[ref];
      var element = weak && typeof weak.deref === 'function' ? weak.deref() : null;
      if (element && element instanceof Element) return { element: element };
    } catch (e) {
      // ignore
    }
    return { error: 'Element ref "' + ref + '" not found', candidates: [] };
  }

  function ffBySelector(selector, selectorType) {
    if (selectorType === 'xpath') {
      try {
        // 9 = XPathResult.FIRST_ORDERED_NODE_TYPE
        var node = document.evaluate(selector, document, null, 9, null).singleNodeValue;
        if (node && node.nodeType === 1) return { element: node };
      } catch (e) {
        // ignore
      }
    } else {
      var element = ffFirst(selector);
      if (element) return { element: element };
    }
    return {
      error:
        'No element for ' +
        (selectorType === 'xpath' ? 'XPath' : 'selector') +
        ' "' +
        selector +
        '"',
      candidates: [],
    };
  }

  function ffResolve(target, controls) {
    if (!target) return { error: 'Target is empty', candidates: [] };
    if (target.ref) return ffByRef(target.ref);
    if (target.selector) return ffBySelector(target.selector, target.selectorType);
    if (target.label) return ffByLabel(target.label, controls);
    if (target.name) return ffByLabel(target.name, controls);
    return { error: 'ref, selector, label, or name required', candidates: [] };
  }

  function ffBool(value) {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value !== 0;
    var key = ffKey(value);
    if (key === 'true' || key === '1' || key === 'yes' || key === 'on' || key === 'checked') {
      return true;
    }
    if (key === 'false' || key === '0' || key === 'no' || key === 'off' || key === 'unchecked') {
      return false;
    }
    return null;
  }

  function ffPlan(widget, requested, value) {
    var action = requested || 'fill';
    var kind = widget.kind;
    if (action === 'upload') {
      return {
        action: 'upload',
        driver: 'file-input',
        error: 'upload unsupported; use chrome_upload_file',
      };
    }
    if (action === 'click') return { action: 'click', driver: 'native-click' };
    if (action === 'check' || action === 'uncheck') {
      if (kind === 'button') return { action: 'click', driver: 'native-click' };
      var desired = ffBool(value);
      if ((kind === 'checkbox' || kind === 'radio') && desired !== null) {
        return { action: desired ? 'check' : 'uncheck', driver: 'native-click' };
      }
      return { action: action, driver: widget.driver, error: 'check needs a checkbox' };
    }
    if (action === 'select') {
      return FF_SELECTISH[kind]
        ? { action: 'select', driver: widget.driver }
        : { action: 'select', driver: widget.driver, error: 'select needs a select widget' };
    }
    if (kind === 'file') {
      return {
        action: 'fill',
        driver: 'file-input',
        error: 'file input unsupported; use chrome_upload_file',
      };
    }
    if (kind === 'hidden') {
      return { action: 'fill', driver: 'unsupported-custom', error: 'hidden input' };
    }
    if (kind === 'button') {
      return { action: 'fill', driver: 'native-click', error: 'button; use action "click"' };
    }
    if (kind === 'checkbox') {
      var checked = ffBool(value);
      return checked === null
        ? { action: 'fill', driver: 'native-click', error: 'checkbox needs a boolean' }
        : { action: checked ? 'check' : 'uncheck', driver: 'native-click' };
    }
    if (kind === 'radio') return { action: 'click', driver: 'native-click' };
    if (FF_SELECTISH[kind]) return { action: 'select', driver: widget.driver };
    if (kind === 'tags') return { action: 'fill', driver: 'tags-enter' };
    if (kind === 'slider') return { action: 'fill', driver: 'aria-slider' };
    if (kind === 'unknown') {
      return { action: 'fill', driver: 'unsupported-custom', error: 'unsupported custom widget' };
    }
    return { action: 'fill', driver: widget.driver };
  }

  function ffClick(element) {
    try {
      element.click();
      return true;
    } catch (e) {
      return false;
    }
  }

  function ffPointerDown(element) {
    try {
      element.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          cancelable: true,
          composed: true,
          pointerType: 'mouse',
          button: 0,
          buttons: 1,
        }),
      );
    } catch (e) {
      // ignore
    }
  }

  function ffEvents(element, value) {
    element.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        composed: true,
        inputType: 'insertText',
        data: value === null || value === undefined ? null : String(value),
      }),
    );
    element.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
  }

  function ffSetValue(element, value) {
    var text = value === null || value === undefined ? '' : String(value);
    var proto =
      typeof HTMLInputElement !== 'undefined' && element instanceof HTMLInputElement
        ? HTMLInputElement.prototype
        : typeof HTMLTextAreaElement !== 'undefined' && element instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : typeof HTMLSelectElement !== 'undefined' && element instanceof HTMLSelectElement
            ? HTMLSelectElement.prototype
            : null;
    if (proto) {
      var descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
      if (descriptor && descriptor.set) {
        descriptor.set.call(element, text);
        return;
      }
    }
    element.value = text;
  }

  function ffFocus(element) {
    try {
      element.focus();
    } catch (e) {
      // ignore
    }
  }

  function ffResult(target, extra) {
    extra = extra || {};
    var result = {
      index: target && typeof target.index === 'number' ? target.index : 0,
      target: !target
        ? 'unknown'
        : target.ref
          ? 'ref "' + target.ref + '"'
          : target.selector
            ? 'selector "' + target.selector + '"'
            : target.label
              ? 'label "' + target.label + '"'
              : target.name
                ? 'name "' + target.name + '"'
                : target.key
                  ? 'fillJson "' + target.key + '"'
                  : 'unknown',
      action: 'fill',
      success: false,
      widget: 'unknown',
      driver: 'unsupported-custom',
    };
    for (var key in extra) {
      var value = extra[key];
      if (value === undefined || value === null || value === false) continue;
      if (Array.isArray(value) && !value.length) continue;
      result[key] = value;
    }
    return result;
  }

  function ffReadiness(readiness) {
    var reason = (readiness && readiness.reason) || 'timed_out';
    return 'Element is ' + reason.replace(/_/g, ' ');
  }

  function ffLabelProxy(element) {
    var node = element;
    for (var i = 0; node && node.nodeType === 1 && i < 10; i++) {
      if (node.tagName === 'LABEL') return node;
      node = getComposedParent(node);
    }
    var id = element.id;
    if (id) {
      var labels = ffRootLabels(ffGetRoot(element));
      for (var j = 0; j < labels.length; j++) {
        if (ffAttr(labels[j], 'for') === id) return labels[j];
      }
    }
    return null;
  }

  function ffToggle(element, widget, desired) {
    if (widget.kind === 'radio') {
      if (element.checked) return { success: true, message: 'Radio already selected', value: true };
      ffClick(ffLabelProxy(element) || element);
      if (!element.checked) {
        element.checked = true;
        ffEvents(element, true);
      }
      return { success: true, message: 'Radio selected', value: !!element.checked };
    }
    if (element.checked === desired) {
      return {
        success: true,
        message: desired ? 'Already checked' : 'Already unchecked',
        value: !!element.checked,
      };
    }
    ffClick(ffLabelProxy(element) || element);
    if (element.checked !== desired) {
      element.checked = desired;
      ffEvents(element, desired);
    }
    return {
      success: element.checked === desired,
      message: desired ? 'Checked' : 'Unchecked',
      value: !!element.checked,
    };
  }

  function ffOptions(element) {
    return element.options ? Array.prototype.slice.call(element.options) : [];
  }

  function ffOptionValues(element) {
    var options = ffOptions(element);
    var out = [];
    for (var i = 0; i < options.length && i < FF_MAX_CANDIDATES; i++) out.push(options[i].value);
    return out;
  }

  function ffSelectNative(element, value) {
    var want = value === null || value === undefined ? '' : String(value);
    var key = ffKey(want);
    var options = ffOptions(element);
    var exact = [];
    var loose = [];
    for (var i = 0; i < options.length; i++) {
      var optionValue = String(options[i].value);
      var optionText = ffText(options[i].textContent);
      if (optionValue === want || optionText === want) exact.push(options[i]);
      else if (ffKey(optionValue) === key || ffKey(optionText) === key) loose.push(options[i]);
    }
    var match = exact.length ? exact[0] : loose.length === 1 ? loose[0] : null;
    if (!match) {
      if (loose.length > 1) {
        return {
          success: false,
          error:
            'Option "' +
            want +
            '" is ambiguous (' +
            loose.length +
            ' case-insensitive matches). Available options: ' +
            JSON.stringify(ffOptionValues(element)),
        };
      }
      return {
        success: false,
        error:
          'Option "' +
          want +
          '" not found. Available options: ' +
          JSON.stringify(ffOptionValues(element)),
      };
    }
    if (element.multiple) {
      for (i = 0; i < options.length; i++) options[i].selected = options[i] === match;
    } else {
      ffSetValue(element, match.value);
    }
    ffEvents(element, match.value);
    return {
      success: true,
      message: 'Selected "' + ffText(match.textContent) + '"',
      value: match.value,
    };
  }

  function ffContentEditable(element, value) {
    var text = value === null || value === undefined ? '' : String(value);
    ffFocus(element);
    var inserted = false;
    try {
      var selection = window.getSelection();
      var range = document.createRange();
      range.selectNodeContents(element);
      selection.removeAllRanges();
      selection.addRange(range);
    } catch (e) {
      // ignore
    }
    try {
      inserted =
        typeof document.execCommand === 'function' &&
        document.execCommand('insertText', false, text);
    } catch (e) {
      inserted = false;
    }
    if (!inserted) {
      try {
        element.textContent = text;
      } catch (e) {
        // ignore
      }
    }
    ffEvents(element, text);
    return { success: true, message: 'Inserted text', value: ffText(element.textContent) };
  }

  function ffTagInput(container) {
    try {
      return container.querySelector(
        'input:not([type="hidden"]),textarea,[contenteditable=""],[contenteditable="true"],[role="combobox"]',
      );
    } catch (e) {
      return null;
    }
  }

  function ffTagValues(value) {
    var out = [];
    var parts = Array.isArray(value)
      ? value
      : value === null || value === undefined
        ? []
        : String(value).indexOf(',') >= 0
          ? String(value).split(',')
          : [value];
    for (var i = 0; i < parts.length; i++) {
      var text = ffText(parts[i]);
      if (text) out.push(text);
    }
    return out;
  }

  function ffTagChips(container, input) {
    var out = [];
    var nodes = [];
    try {
      nodes = container.querySelectorAll(
        '[data-tag],[data-value],[class*="tag"],[class*="token"],[class*="chip"]',
      );
    } catch (e) {
      nodes = [];
    }
    for (var i = 0; i < nodes.length && i < 100; i++) {
      var node = nodes[i];
      if (
        node === container ||
        node === input ||
        (input && node.contains(input)) ||
        /^(INPUT|TEXTAREA|SCRIPT|STYLE)$/.test(node.tagName)
      ) {
        continue;
      }
      var text = ffText(node.textContent);
      if (text && text.length <= 120) ffAdd(out, text);
    }
    if (!out.length) {
      var children = container.children || [];
      for (var c = 0; c < children.length && c < 50; c++) {
        var child = children[c];
        if (
          child === input ||
          (input && child.contains(input)) ||
          /^(INPUT|TEXTAREA|SCRIPT|STYLE)$/.test(child.tagName)
        ) {
          continue;
        }
        ffAdd(out, child.textContent);
      }
    }
    return out;
  }

  function ffTagHas(chips, tag) {
    var key = ffKey(tag);
    for (var i = 0; i < chips.length; i++) {
      if (chips[i].key === key || chips[i].key.indexOf(key + ' ') === 0) return true;
    }
    return false;
  }

  function ffTagValue(input) {
    if (!input) return '';
    if (ffIsCE(input)) return ffText(input.textContent);
    return input.value === undefined ? ffText(input.textContent) : String(input.value);
  }

  function ffPressEnter(input) {
    var init = {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true,
      composed: true,
    };
    try {
      input.dispatchEvent(new KeyboardEvent('keydown', init));
    } catch (e) {
      // ignore
    }
    try {
      input.dispatchEvent(new KeyboardEvent('keyup', init));
    } catch (e) {
      // ignore
    }
  }

  async function ffFillTags(container, value) {
    var input = ffTagInput(container);
    if (!input) {
      return {
        success: false,
        driver: 'tags-enter',
        error: 'Tags container has no editable input',
      };
    }
    var tags = ffTagValues(value);
    if (!tags.length) {
      return {
        success: false,
        driver: 'tags-enter',
        error: 'Tags input needs at least one non-empty value',
      };
    }
    ffFocus(input);
    var added = [];
    for (var i = 0; i < tags.length; i++) {
      var tag = tags[i];
      if (ffTagHas(ffTagChips(container, input), tag)) continue;
      var beforeValue = ffTagValue(input);
      var beforeText = ffText(container.textContent);
      if (ffIsCE(input)) {
        try {
          input.textContent = tag;
        } catch (e) {
          // ignore
        }
      } else if ('value' in input) {
        ffSetValue(input, tag);
      } else {
        try {
          input.textContent = tag;
        } catch (e) {
          // ignore
        }
      }
      ffEvents(input, tag);
      ffPressEnter(input);
      var accepted = false;
      for (var wait = 0; wait < 2 && !accepted; wait++) {
        if (wait) await actionSleep(25);
        accepted =
          ffTagHas(ffTagChips(container, input), tag) ||
          (ffTagValue(input) === '' && beforeValue !== '') ||
          (ffText(container.textContent).indexOf(tag) >= 0 &&
            ffText(container.textContent) !== beforeText);
      }
      if (!accepted) {
        return {
          success: false,
          driver: 'tags-enter',
          error:
            'Tags input did not accept "' +
            tag +
            '": no chip appeared and the input was not cleared',
          value: added.join(', '),
        };
      }
      added.push(tag);
    }
    return {
      success: true,
      driver: 'tags-enter',
      message: 'Added ' + added.length + ' tag(s)',
      value: added.join(', '),
    };
  }

  function ffSliderNumber(element, name) {
    var raw = ffAttr(element, name);
    if (raw === null || raw === '') return null;
    var num = Number(raw);
    return isFinite(num) ? num : null;
  }

  function ffPressArrow(element, key) {
    var keyCode = key === 'ArrowRight' ? 39 : 37;
    var init = {
      key: key,
      code: key,
      keyCode: keyCode,
      which: keyCode,
      bubbles: true,
      cancelable: true,
      composed: true,
    };
    try {
      element.dispatchEvent(new KeyboardEvent('keydown', init));
    } catch (e) {
      // ignore
    }
    try {
      element.dispatchEvent(new KeyboardEvent('keyup', init));
    } catch (e) {
      // ignore
    }
  }

  async function ffFillAriaSlider(element, value) {
    var target = typeof value === 'number' ? value : Number(String(value).trim());
    if (!isFinite(target)) {
      return {
        success: false,
        driver: 'unsupported-custom',
        error: 'ARIA slider requires a numeric value',
      };
    }
    var min = ffSliderNumber(element, 'aria-valuemin');
    var max = ffSliderNumber(element, 'aria-valuemax');
    var step = ffSliderNumber(element, 'step');
    if (step === null) step = ffSliderNumber(element, 'data-step');
    if ((min !== null && target < min) || (max !== null && target > max)) {
      return {
        success: false,
        driver: 'unsupported-custom',
        error:
          'ARIA slider value ' +
          target +
          ' is outside the range ' +
          (min === null ? '-inf' : min) +
          '..' +
          (max === null ? 'inf' : max),
      };
    }
    var previous = ffSliderNumber(element, 'aria-valuenow');
    ffFocus(element);
    element.setAttribute('aria-valuenow', String(target));
    element.setAttribute('aria-valuetext', String(target));
    ffEvents(element, target);
    ffPressArrow(element, previous !== null && target < previous ? 'ArrowLeft' : 'ArrowRight');
    await actionSleep(0);
    var read = ffSliderNumber(element, 'aria-valuenow');
    var tolerance = step !== null && step > 0 ? step / 2 + 1e-9 : 1e-9;
    if (read === null) {
      return {
        success: false,
        driver: 'unsupported-custom',
        error: 'ARIA slider did not expose numeric aria-valuenow after input; cannot verify',
      };
    }
    if (Math.abs(read - target) > tolerance) {
      return {
        success: false,
        driver: 'unsupported-custom',
        error: 'ARIA slider readback ' + read + ' did not match requested ' + target,
        value: read,
      };
    }
    return { success: true, driver: 'aria-slider', message: 'Set ARIA slider', value: read };
  }

  async function ffFillNative(element, widget, value, timeout) {
    var kind = widget.kind;
    var readiness = await waitForActionableElement(element, {
      timeout: timeout,
      requireEditable: kind !== 'select' && kind !== 'checkbox' && kind !== 'radio',
      skipHitTest: kind === 'select',
    });
    if (!readiness.ok) return { success: false, error: ffReadiness(readiness) };
    if (kind === 'checkbox' || kind === 'radio') return ffToggle(element, widget, ffBool(value));
    if (kind === 'select') return ffSelectNative(element, value);
    if (kind === 'number' || kind === 'range') {
      var numeric = typeof value === 'number' ? value : Number(value);
      if (value !== '' && value !== null && value !== undefined && isNaN(numeric)) {
        return { success: false, error: kind + ' needs a number' };
      }
      ffFocus(element);
      ffSetValue(element, kind === 'range' ? numeric : value);
      ffEvents(element, element.value);
      return { success: true, message: 'Set ' + kind, value: element.value };
    }
    if (FF_DATE_HINTS[kind]) {
      ffFocus(element);
      ffSetValue(element, String(value));
      if (String(value) !== '' && element.value === '') {
        return {
          success: false,
          error:
            'Rejected "' +
            String(value) +
            '"; expected ' +
            (FF_DATE_HINTS[kind] || 'a native value'),
          value: element.value,
        };
      }
      ffEvents(element, element.value);
      return { success: true, message: 'Set ' + kind, value: element.value };
    }
    ffFocus(element);
    ffSetValue(element, value);
    ffEvents(element, value);
    return { success: true, message: 'Filled ' + kind, value: element.value };
  }

  function ffCollectOptions() {
    // Refresh roots so dropdown/portal shadow roots created after the open are seen.
    var containers = ffAll(
      '[role="listbox"], [role="menu"], .react-select__menu, .ant-select-dropdown, .MuiMenu-root, .MuiAutocomplete-popper, [data-radix-popper-content-wrapper]',
      true,
    );
    var scope = [];
    for (var i = 0; i < containers.length; i++) {
      if (ffIsDisplayed(containers[i])) scope.push(containers[i]);
    }
    var selector =
      '[role="option"], li[data-value], .react-select__option, .ant-select-item-option, .MuiMenuItem-root, .MuiAutocomplete-option, [data-radix-collection-item]';
    var options = [];
    if (scope.length) {
      var all = ffAll(selector);
      for (var o = 0; o < all.length; o++) {
        for (var s = 0; s < scope.length; s++) {
          if (isDescendantOrSelf(scope[s], all[o])) {
            options.push(all[o]);
            break;
          }
        }
      }
    } else {
      options = ffAll(selector);
    }
    var visible = [];
    for (var v = 0; v < options.length && visible.length < FF_MAX_CANDIDATES; v++) {
      if (ffIsDisplayed(options[v])) visible.push(options[v]);
    }
    return visible;
  }

  async function ffWaitOptions(timeoutMs) {
    var deadline = actionNow() + timeoutMs;
    while (true) {
      var options = ffCollectOptions();
      if (options.length) return options;
      if (actionNow() >= deadline) return [];
      await actionSleep(50);
    }
  }

  function ffOptionText(option) {
    return ffText(option.textContent);
  }

  function ffMatchOption(options, value) {
    var want = ffText(value);
    var key = want.toLowerCase();
    var exact = [];
    var loose = [];
    var partial = [];
    for (var i = 0; i < options.length; i++) {
      var text = ffOptionText(options[i]);
      var data = ffAttr(options[i], 'data-value') || ffAttr(options[i], 'value') || '';
      if (text === want || String(data) === want) exact.push(options[i]);
      else if (text.toLowerCase() === key || String(data).toLowerCase() === key) {
        loose.push(options[i]);
      } else if (text.toLowerCase().indexOf(key) >= 0) partial.push(options[i]);
    }
    var hits = exact.length ? exact : loose.length ? loose : partial;
    if (!hits.length) return { error: 'Option "' + want + '" not found', options: options };
    if (!exact.length && hits.length > 1) {
      return { error: 'Option "' + want + '" is ambiguous', options: hits };
    }
    return { option: hits[0] };
  }

  function ffOptionLabels(options) {
    var out = [];
    for (var i = 0; i < options.length && i < FF_MAX_CANDIDATES; i++) {
      out.push(ffOptionText(options[i]));
    }
    return out;
  }

  async function ffSelectCustom(element, value, _timeout) {
    ffFocus(element);
    ffClick(element);
    var options = await ffWaitOptions(300);
    if (!options.length) {
      ffPointerDown(element);
      options = await ffWaitOptions(500);
    }
    if (!options.length) {
      var tag = element.tagName;
      if (
        (tag === 'INPUT' || tag === 'TEXTAREA' || ffIsCE(element)) &&
        value !== null &&
        value !== undefined
      ) {
        ffSetValue(element, value);
        ffEvents(element, value);
        options = await ffWaitOptions(200);
      }
    }
    if (!options.length) {
      return { success: false, error: 'custom select did not open options' };
    }
    var match = ffMatchOption(options, value);
    if (!match.option) {
      return {
        success: false,
        error:
          match.error + '. Available options: ' + JSON.stringify(ffOptionLabels(match.options)),
      };
    }
    var label = ffOptionText(match.option);
    ffClick(match.option);
    return { success: true, message: 'Selected "' + label + '"', value: label };
  }

  async function ffTarget(target, mode, timeout) {
    var fillJson = target && target.kind === 'fillJson';
    var controls = ffControls();
    var resolution = fillJson ? ffByLabel(target.key, controls) : ffResolve(target, controls);
    if (!resolution.element) {
      return ffResult(target, {
        action: (target && target.action) || 'fill',
        success: false,
        widget: 'unknown',
        driver: 'unsupported-custom',
        error: resolution.error || 'Target not found',
        candidates: resolution.candidates,
      });
    }
    var element = resolution.element;
    var widget = ffWidget(element);
    var action = fillJson
      ? ffKey(target.value) === 'click'
        ? 'click'
        : 'fill'
      : (target && target.action) || 'fill';
    var planned = ffPlan(widget, action, target ? target.value : undefined);
    if (mode === 'probe') {
      return ffResult(target, {
        action: planned.action,
        success: true,
        widget: widget.kind,
        driver: widget.driver,
        planned: true,
        message: 'probe ' + widget.kind + '/' + widget.driver,
      });
    }
    if (mode === 'dryRun') {
      return ffResult(target, {
        action: planned.action,
        success: !planned.error,
        widget: widget.kind,
        driver: widget.driver,
        planned: true,
        error: planned.error,
        message: planned.error ? undefined : 'dryRun ' + planned.action,
      });
    }
    if (planned.error) {
      return ffResult(target, {
        action: planned.action,
        success: false,
        widget: widget.kind,
        driver: widget.driver,
        error: planned.error,
      });
    }
    var outcome;
    if (planned.action === 'click') {
      outcome = { success: ffClick(element), message: 'Clicked' };
    } else if (planned.action === 'check' || planned.action === 'uncheck') {
      outcome = ffToggle(element, widget, planned.action === 'check');
    } else if (planned.action === 'select') {
      outcome =
        widget.kind === 'select'
          ? ffSelectNative(element, target.value)
          : await ffSelectCustom(element, target.value, timeout);
    } else if (widget.kind === 'slider') {
      outcome = await ffFillAriaSlider(element, target.value);
    } else if (widget.kind === 'tags') {
      outcome = await ffFillTags(element, target.value);
    } else if (widget.kind === 'contenteditable') {
      outcome = ffContentEditable(element, target.value);
    } else {
      outcome = await ffFillNative(element, widget, target.value, timeout);
    }
    return ffResult(target, {
      action: planned.action,
      success: !!(outcome && outcome.success),
      widget: widget.kind,
      driver: (outcome && outcome.driver) || widget.driver,
      message: outcome && outcome.message,
      error: outcome && outcome.error,
      value: outcome ? outcome.value : undefined,
    });
  }

  async function ffAdvance(advance, mode, index) {
    var target = {
      index: index,
      label: advance && advance.label,
      name: advance && advance.name,
      selector: advance && advance.selector,
      selectorType: advance && advance.selectorType,
      ref: advance && advance.ref,
    };
    var resolution = ffResolve(target);
    if (!resolution.element) {
      return ffResult(target, {
        action: 'advance',
        success: false,
        error: resolution.error || 'Advance target not found',
        candidates: resolution.candidates,
      });
    }
    var widget = ffWidget(resolution.element);
    if (mode === 'probe' || mode === 'dryRun') {
      return ffResult(target, {
        action: 'advance',
        success: true,
        widget: widget.kind,
        driver: 'native-click',
        planned: true,
        message: mode + ': advance skipped',
      });
    }
    var clicked = ffClick(resolution.element);
    return ffResult(target, {
      action: 'advance',
      success: clicked,
      widget: widget.kind,
      driver: 'native-click',
      message: clicked ? 'Clicked advance control' : 'Could not click advance control',
    });
  }

  async function ffRunBatch(request) {
    ffBeginCall();
    var mode =
      request && request.mode === 'probe'
        ? 'probe'
        : request && request.mode === 'dryRun'
          ? 'dryRun'
          : 'fill';
    var targets = request && Array.isArray(request.targets) ? request.targets : [];
    var timeout = normalizeActionTimeout(request && request.timeout);
    var results = [];
    var maxIndex = -1;
    var stopped = false;
    for (var i = 0; i < targets.length; i++) {
      if (targets[i] && typeof targets[i].index === 'number' && targets[i].index > maxIndex) {
        maxIndex = targets[i].index;
      }
      var result = await ffTarget(targets[i], mode, timeout);
      results.push(result);
      if (request && request.stopOnError && !result.success) {
        stopped = true;
        break;
      }
    }
    if (request && request.advance && !stopped) {
      results.push(await ffAdvance(request.advance, mode, maxIndex + 1));
    }
    return { ok: true, mode: mode, results: results };
  }

  // Listen for messages from the extension
  chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
    if (request.action === 'fillElement') {
      fillElement(request.selector, request.value, request.ref, request.timeout)
        .then(sendResponse)
        .catch((error) => {
          sendResponse({
            error: `Unexpected error: ${error.message}`,
          });
        });
      return true; // Indicates async response
    } else if (request.action === 'fillFormBatch') {
      ffRunBatch(request)
        .then(sendResponse)
        .catch((error) => {
          sendResponse({
            ok: false,
            error: `Unexpected fill batch error: ${error && error.message ? error.message : String(error)}`,
          });
        });
      return true; // Indicates async response
    } else if (
      request.action === 'chrome_fill_or_select_ping' ||
      request.action === 'chrome_fill_form_ping'
    ) {
      sendResponse({ status: 'pong' });
      return false;
    }
  });
}
