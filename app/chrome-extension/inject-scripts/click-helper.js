// click-helper.js
// This script is injected into the page to handle click operations

if (window.__CLICK_HELPER_INITIALIZED__) {
  // Already initialized, skip
} else {
  window.__CLICK_HELPER_INITIALIZED__ = true;

  // ---------------------------------------------------------------------------
  // Actionability auto-wait (Playwright-style), duplicated per inject script.
  // Polls every 50ms until the element is attached, visible, stable, enabled
  // and receives pointer events at its action point (or the timeout expires).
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

  /**
   * Poll until the coordinates resolve to an element (used for coordinate clicks).
   */
  async function waitForPointTarget(x, y, timeout) {
    var timeoutMs = normalizeActionTimeout(timeout);
    var deadline = actionNow() + timeoutMs;
    while (true) {
      var found = elementFromPointDeep(x, y);
      if (found) return { ok: true, element: found, point: { x: x, y: y } };
      var remaining = deadline - actionNow();
      if (remaining <= 0) return { ok: false, reason: 'timed_out', point: { x: x, y: y } };
      await actionSleep(Math.min(ACTIONABILITY_POLL_INTERVAL, remaining));
    }
  }

  function buildClickElementInfo(element, clickMethod, extra) {
    var rect = element.getBoundingClientRect();
    var info = {
      tagName: element.tagName,
      id: element.id,
      className: element.className,
      text: element.textContent?.trim().substring(0, 100) || '',
      href: element.href || null,
      type: element.type || null,
      isVisible: true,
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
      clickMethod: clickMethod,
    };
    if (clickMethod === 'ref' && extra && extra.ref) info.ref = extra.ref;
    if (clickMethod === 'coordinates' && extra && extra.clickPosition) {
      info.clickPosition = extra.clickPosition;
    }
    return info;
  }

  function buildClickActionabilityError(elementInfo, selector, ref, readiness) {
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
   * Click on an element matching the selector or at specific coordinates
   * @param {string} selector - CSS selector for the element to click
   * @param {boolean} waitForNavigation - Whether to wait for navigation to complete after click
   * @param {number} timeout - Timeout in milliseconds for waiting for the element or navigation
   * @param {Object} coordinates - Optional coordinates for clicking at a specific position
   * @param {number} coordinates.x - X coordinate relative to the viewport
   * @param {number} coordinates.y - Y coordinate relative to the viewport
   * @returns {Promise<Object>} - Result of the click operation
   */
  async function clickElement(
    selector,
    waitForNavigation = false,
    timeout = 5000,
    coordinates = null,
    ref = null,
    double = false,
    options = {},
  ) {
    try {
      const actionTimeout = normalizeActionTimeout(timeout);
      const strategy = normalizeClickStrategy(options && options.strategy);
      let element = null;
      let elementInfo = null;
      let clickX, clickY;

      if (ref && typeof ref === 'string') {
        // Resolve element from weak map
        let target = null;
        try {
          const map = window.__claudeElementMap;
          const weak = map && map[ref];
          target = weak && typeof weak.deref === 'function' ? weak.deref() : null;
        } catch (e) {
          // ignore
        }

        if (!target || !(target instanceof Element)) {
          return {
            error: `Element ref "${ref}" not found. Please call chrome_read_page first and ensure the ref is still valid.`,
          };
        }

        element = target;
        const readiness = await waitForActionableElement(element, { timeout: actionTimeout });
        elementInfo = buildClickElementInfo(element, 'ref', { ref });
        if (!readiness.ok) {
          elementInfo.isVisible = false;
          return buildClickActionabilityError(elementInfo, selector, ref, readiness);
        }
        clickX = readiness.point.x;
        clickY = readiness.point.y;
      } else if (
        coordinates &&
        typeof coordinates.x === 'number' &&
        typeof coordinates.y === 'number'
      ) {
        clickX = coordinates.x;
        clickY = coordinates.y;

        const pointResult = await waitForPointTarget(clickX, clickY, actionTimeout);
        element = pointResult.element || null;

        if (element) {
          elementInfo = buildClickElementInfo(element, 'coordinates', {
            clickPosition: { x: clickX, y: clickY },
          });
        } else {
          elementInfo = {
            clickMethod: 'coordinates',
            clickPosition: { x: clickX, y: clickY },
            warning: 'No element found at the specified coordinates',
          };
        }

        if (!pointResult.ok) {
          return buildClickActionabilityError(elementInfo, selector, ref, pointResult);
        }
      } else {
        const found = await waitForElementBySelector(selector, actionTimeout);
        if (!found.ok) {
          return {
            error: `Element with selector "${selector}" not found`,
            reason: found.reason || 'timed_out',
            hint: ACTIONABILITY_HINT,
          };
        }

        element = found.element;
        const readiness = await waitForActionableElement(element, { timeout: found.remaining });
        elementInfo = buildClickElementInfo(element, 'selector');
        if (!readiness.ok) {
          elementInfo.isVisible = false;
          return buildClickActionabilityError(elementInfo, selector, ref, readiness);
        }
        clickX = readiness.point.x;
        clickY = readiness.point.y;
      }

      let navigationPromise;
      if (waitForNavigation) {
        navigationPromise = new Promise((resolve) => {
          const beforeUnloadListener = () => {
            window.removeEventListener('beforeunload', beforeUnloadListener);
            resolve(true);
          };
          window.addEventListener('beforeunload', beforeUnloadListener);

          setTimeout(() => {
            window.removeEventListener('beforeunload', beforeUnloadListener);
            resolve(false);
          }, timeout);
        });
      }

      if (
        element &&
        (elementInfo.clickMethod === 'selector' || elementInfo.clickMethod === 'ref')
      ) {
        performElementClick(element, clickX, clickY, options, double, strategy);
      } else {
        if (double) simulateDoubleClick(clickX, clickY, options);
        else simulateClick(clickX, clickY, options);
      }

      // Wait for navigation if needed
      let navigationOccurred = false;
      if (waitForNavigation) {
        navigationOccurred = await navigationPromise;
      }

      return {
        success: true,
        message: 'Element clicked successfully',
        elementInfo,
        navigationOccurred,
        strategy:
          elementInfo.clickMethod === 'selector' || elementInfo.clickMethod === 'ref'
            ? strategy
            : 'coordinates',
      };
    } catch (error) {
      return {
        error: `Error clicking element: ${error.message}`,
      };
    }
  }

  /**
   * Simulate a mouse click at specific coordinates
   * @param {number} x - X coordinate relative to the viewport
   * @param {number} y - Y coordinate relative to the viewport
   */
  function simulateClick(x, y, options = {}) {
    const element = document.elementFromPoint(x, y);
    if (!element) return;
    dispatchClickSequence(element, x, y, options, false);
  }

  /**
   * Simulate a double click sequence at specific coordinates
   */
  function simulateDoubleClick(x, y, options = {}) {
    const element = document.elementFromPoint(x, y);
    if (!element) return;
    dispatchClickSequence(element, x, y, options, true);
  }

  /**
   * Simulate double click using element when available
   */
  function _simulateDomDoubleClick(element, x, y, options) {
    dispatchClickSequence(element, x, y, options, true);
  }

  function normalizeMouseOpts(x, y, options = {}) {
    const bubbles = options.bubbles !== false; // default true
    const cancelable = options.cancelable !== false; // default true
    const altKey = !!(options.modifiers && options.modifiers.altKey);
    const ctrlKey = !!(options.modifiers && options.modifiers.ctrlKey);
    const metaKey = !!(options.modifiers && options.modifiers.metaKey);
    const shiftKey = !!(options.modifiers && options.modifiers.shiftKey);
    const btn = String(options.button || 'left');
    const button = btn === 'right' ? 2 : btn === 'middle' ? 1 : 0;
    const buttons = btn === 'right' ? 2 : btn === 'middle' ? 4 : 1;
    return {
      bubbles,
      cancelable,
      altKey,
      ctrlKey,
      metaKey,
      shiftKey,
      button,
      buttons,
      clientX: x,
      clientY: y,
      view: window,
    };
  }

  function dispatchClickSequence(element, x, y, options = {}, isDouble = false) {
    const base = normalizeMouseOpts(x, y, options);
    const down = new MouseEvent('mousedown', base);
    const up = new MouseEvent('mouseup', base);
    const click = new MouseEvent('click', base);
    try {
      element.dispatchEvent(down);
    } catch {}
    try {
      element.dispatchEvent(up);
    } catch {}
    try {
      element.dispatchEvent(click);
    } catch {}
    if (base.button === 2) {
      // right button contextmenu
      const ctx = new MouseEvent('contextmenu', base);
      try {
        element.dispatchEvent(ctx);
      } catch {}
    }
    if (isDouble) {
      // second sequence + dblclick
      setTimeout(() => {
        try {
          element.dispatchEvent(new MouseEvent('mousedown', base));
        } catch {}
        try {
          element.dispatchEvent(new MouseEvent('mouseup', base));
        } catch {}
        try {
          element.dispatchEvent(new MouseEvent('click', base));
        } catch {}
        try {
          element.dispatchEvent(new MouseEvent('dblclick', base));
        } catch {}
      }, 30);
    }
  }

  /**
   * Click strategies:
   * - events (default): synthetic MouseEvent sequence (existing behaviour).
   * - native: element.click() after scrollIntoView. Needed by Polymer/lit
   *   pages where synthetic events do not dirty the form model.
   * - events+native: both, for pages that listen to either path.
   */
  function normalizeClickStrategy(value) {
    return value === 'native' || value === 'events+native' ? value : 'events';
  }

  function nativeClickElement(element, x, y, options, isDouble) {
    try {
      element.click();
    } catch (e) {
      // ignore; fall through to the dblclick path if requested
    }
    if (isDouble) {
      setTimeout(() => {
        try {
          element.click();
        } catch (e) {
          // ignore
        }
        try {
          element.dispatchEvent(new MouseEvent('dblclick', normalizeMouseOpts(x, y, options)));
        } catch (e) {
          // ignore
        }
      }, 30);
    }
  }

  function performElementClick(element, x, y, options, isDouble, strategy) {
    if (strategy === 'native') {
      nativeClickElement(element, x, y, options, isDouble);
      return;
    }
    if (isDouble) {
      dispatchClickSequence(element, x, y, options, true);
    } else {
      dispatchClickSequence(element, x, y, options, false);
    }
    if (strategy === 'events+native') {
      try {
        element.click();
      } catch (e) {
        // ignore
      }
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

    if (
      rect.bottom < 0 ||
      rect.top > window.innerHeight ||
      rect.right < 0 ||
      rect.left > window.innerWidth
    ) {
      return false;
    }

    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;

    const elementAtPoint = document.elementFromPoint(centerX, centerY);
    if (!elementAtPoint) return false;

    return element === elementAtPoint || element.contains(elementAtPoint);
  }

  // Listen for messages from the extension
  chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
    if (request.action === 'clickElement') {
      clickElement(
        request.selector,
        request.waitForNavigation,
        request.timeout,
        request.coordinates,
        request.ref,
        !!request.double,
        {
          button: request.button,
          bubbles: request.bubbles,
          cancelable: request.cancelable,
          modifiers: request.modifiers,
          strategy: request.strategy,
        },
      )
        .then(sendResponse)
        .catch((error) => {
          sendResponse({
            error: `Unexpected error: ${error.message}`,
          });
        });
      return true; // Indicates async response
    } else if (request.action === 'chrome_click_element_ping') {
      sendResponse({ status: 'pong' });
      return false;
    }
  });
}
