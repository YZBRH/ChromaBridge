import { createErrorResponse, ToolResult } from '@/common/tool-handler';
import { BaseBrowserToolExecutor } from '../base-browser';
import { TOOL_NAMES } from 'chromabridge-shared';
import { TOOL_MESSAGE_TYPES } from '@/common/message-types';
import { TIMEOUTS, ERROR_MESSAGES } from '@/common/constants';

interface Coordinates {
  x: number;
  y: number;
}

interface ClickToolParams {
  selector?: string; // CSS selector or XPath for the element to click
  selectorType?: 'css' | 'xpath'; // Type of selector (default: 'css')
  ref?: string; // Element ref from accessibility tree (window.__claudeElementMap)
  label?: string; // Accessible name substring; resolves and clicks in one call
  role?: string | string[]; // Role filter for label lookup
  nth?: number; // 0-based match index for label lookup (default: 0)
  caseInsensitive?: boolean; // Case-insensitive label matching (default: false)
  strategy?: 'events' | 'native' | 'events+native'; // Click dispatch strategy
  coordinates?: Coordinates; // Coordinates to click at (x, y relative to viewport)
  waitForNavigation?: boolean; // Whether to wait for navigation to complete after click
  timeout?: number; // Timeout in milliseconds for waiting for the element or navigation
  frameId?: number; // Target frame for ref/selector resolution
  double?: boolean; // Perform double click when true
  button?: 'left' | 'right' | 'middle';
  bubbles?: boolean;
  cancelable?: boolean;
  modifiers?: { altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean };
  tabId?: number; // target existing tab id
  windowId?: number; // when no tabId, pick active tab from this window
}

/**
 * Tool for clicking elements on web pages
 */
class ClickTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.CLICK;

  /**
   * Execute click operation
   */
  async execute(args: ClickToolParams): Promise<ToolResult> {
    const {
      selector,
      selectorType = 'css',
      coordinates,
      waitForNavigation = false,
      timeout = TIMEOUTS.DEFAULT_WAIT * 5,
      frameId,
      button,
      bubbles,
      cancelable,
      modifiers,
      label,
      role,
      nth,
      caseInsensitive,
      strategy = 'events',
    } = args;

    console.log(`Starting click operation with options:`, args);

    const labelQuery = typeof label === 'string' ? label.trim() : '';
    const hasLabel = labelQuery.length > 0;
    if (label !== undefined && typeof label !== 'string') {
      return createErrorResponse(ERROR_MESSAGES.INVALID_PARAMETERS + ': label must be a string');
    }
    if (
      role !== undefined &&
      typeof role !== 'string' &&
      !(Array.isArray(role) && role.every((entry) => typeof entry === 'string'))
    ) {
      return createErrorResponse(
        ERROR_MESSAGES.INVALID_PARAMETERS + ': role must be a string or string array',
      );
    }
    if (hasLabel && coordinates) {
      return createErrorResponse(
        ERROR_MESSAGES.INVALID_PARAMETERS + ': label cannot be combined with coordinates',
      );
    }
    if (!selector && !coordinates && !args.ref && !hasLabel) {
      return createErrorResponse(
        ERROR_MESSAGES.INVALID_PARAMETERS + ': Provide label, ref, selector or coordinates',
      );
    }

    const clickStrategy: 'events' | 'native' | 'events+native' =
      strategy === 'native' || strategy === 'events+native' ? strategy : 'events';
    const labelNth =
      typeof nth === 'number' && Number.isFinite(nth) && nth >= 0 ? Math.floor(nth) : 0;

    try {
      // Resolve tab
      const explicit = await this.tryGetTab(args.tabId);
      const tab = explicit || (await this.getActiveTabOrThrowInWindow(args.windowId));
      if (!tab.id) {
        return createErrorResponse(ERROR_MESSAGES.TAB_NOT_FOUND + ': Active tab has no ID');
      }

      let finalRef = args.ref;
      let finalSelector = selector;
      let labelMatch: { label: string; role: string; matchCount: number } | undefined;

      // Label lookup wins over ref/selector/coordinates: resolve it to a ref
      // against the live DOM, then use the normal click path.
      if (hasLabel) {
        await this.injectContentScript(tab.id, ['inject-scripts/accessibility-tree-helper.js']);
        try {
          const resolved = await this.sendMessageToTab(
            tab.id,
            {
              action: TOOL_MESSAGE_TYPES.FIND_REF_BY_LABEL,
              label: labelQuery,
              role,
              nth: labelNth,
              caseInsensitive: caseInsensitive === true,
            },
            frameId ?? 0,
          );
          if (!resolved || resolved.success !== true || !resolved.ref) {
            const candidates =
              Array.isArray(resolved?.candidates) && resolved.candidates.length > 0
                ? `; candidates: ${JSON.stringify(resolved.candidates)}`
                : '';
            const reason = resolved?.message || resolved?.error || 'no matching element';
            return createErrorResponse(`Label lookup failed: ${reason}${candidates}`);
          }
          finalRef = resolved.ref;
          finalSelector = undefined;
          labelMatch = {
            label: typeof resolved.label === 'string' ? resolved.label : labelQuery,
            role: typeof resolved.role === 'string' ? resolved.role : '',
            matchCount: typeof resolved.matchCount === 'number' ? resolved.matchCount : 1,
          };
        } catch (error) {
          return createErrorResponse(
            `Error resolving label: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }

      // If selector is XPath, convert to ref first
      if (!hasLabel && selector && selectorType === 'xpath') {
        await this.injectContentScript(tab.id, ['inject-scripts/accessibility-tree-helper.js']);
        try {
          const resolved = await this.sendMessageToTab(
            tab.id,
            {
              action: TOOL_MESSAGE_TYPES.ENSURE_REF_FOR_SELECTOR,
              selector,
              isXPath: true,
            },
            frameId ?? 0,
          );
          if (resolved && resolved.success && resolved.ref) {
            finalRef = resolved.ref;
            finalSelector = undefined; // Use ref instead of selector
          } else {
            return createErrorResponse(
              `Failed to resolve XPath selector: ${resolved?.error || 'unknown error'}`,
            );
          }
        } catch (error) {
          return createErrorResponse(
            `Error resolving XPath: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }

      await this.injectContentScript(
        tab.id,
        ['inject-scripts/click-helper.js'],
        false,
        'ISOLATED',
        false,
        frameId === undefined ? undefined : [frameId],
      );

      // Send click message to content script
      const result = await this.sendMessageToTab(
        tab.id,
        {
          action: TOOL_MESSAGE_TYPES.CLICK_ELEMENT,
          selector: finalSelector,
          coordinates,
          ref: finalRef,
          waitForNavigation,
          timeout,
          double: args.double === true,
          button,
          bubbles,
          cancelable,
          modifiers,
          strategy: clickStrategy,
        },
        frameId ?? 0,
      );

      // Determine actual click method used
      let clickMethod: string;
      if (hasLabel) {
        clickMethod = 'label';
      } else if (coordinates) {
        clickMethod = 'coordinates';
      } else if (finalRef) {
        clickMethod = 'ref';
      } else if (finalSelector) {
        clickMethod = 'selector';
      } else {
        clickMethod = 'unknown';
      }

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              success: true,
              message: result.message || 'Click operation successful',
              elementInfo: result.elementInfo,
              navigationOccurred: result.navigationOccurred,
              clickMethod,
              strategy: result.strategy || clickStrategy,
              ...(labelMatch
                ? {
                    label: labelMatch.label,
                    role: labelMatch.role,
                    matchedCount: labelMatch.matchCount,
                  }
                : {}),
            }),
          },
        ],
        isError: false,
      };
    } catch (error) {
      console.error('Error in click operation:', error);
      return createErrorResponse(
        `Error performing click: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

export const clickTool = new ClickTool();

interface FillToolParams {
  selector?: string;
  selectorType?: 'css' | 'xpath'; // Type of selector (default: 'css')
  ref?: string; // Element ref from accessibility tree
  // Accept string | number | boolean for broader form input coverage
  value: string | number | boolean;
  frameId?: number;
  tabId?: number; // target existing tab id
  windowId?: number; // when no tabId, pick active tab from this window
}

/**
 * Tool for filling form elements on web pages
 */
class FillTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.FILL;

  /**
   * Execute fill operation
   */
  async execute(args: FillToolParams): Promise<ToolResult> {
    const { selector, selectorType = 'css', ref, value, frameId } = args;

    console.log(`Starting fill operation with options:`, args);

    if (!selector && !ref) {
      return createErrorResponse(ERROR_MESSAGES.INVALID_PARAMETERS + ': Provide ref or selector');
    }

    if (value === undefined || value === null) {
      return createErrorResponse(ERROR_MESSAGES.INVALID_PARAMETERS + ': Value must be provided');
    }

    try {
      const explicit = await this.tryGetTab(args.tabId);
      const tab = explicit || (await this.getActiveTabOrThrowInWindow(args.windowId));
      if (!tab.id) {
        return createErrorResponse(ERROR_MESSAGES.TAB_NOT_FOUND + ': Active tab has no ID');
      }

      let finalRef = ref;
      let finalSelector = selector;

      // If selector is XPath, convert to ref first
      if (selector && selectorType === 'xpath') {
        await this.injectContentScript(tab.id, ['inject-scripts/accessibility-tree-helper.js']);
        try {
          const resolved = await this.sendMessageToTab(
            tab.id,
            {
              action: TOOL_MESSAGE_TYPES.ENSURE_REF_FOR_SELECTOR,
              selector,
              isXPath: true,
            },
            frameId ?? 0,
          );
          if (resolved && resolved.success && resolved.ref) {
            finalRef = resolved.ref;
            finalSelector = undefined; // Use ref instead of selector
          } else {
            return createErrorResponse(
              `Failed to resolve XPath selector: ${resolved?.error || 'unknown error'}`,
            );
          }
        } catch (error) {
          return createErrorResponse(
            `Error resolving XPath: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }

      await this.injectContentScript(
        tab.id,
        ['inject-scripts/fill-helper.js'],
        false,
        'ISOLATED',
        false,
        frameId === undefined ? undefined : [frameId],
      );

      // Send fill message to content script
      const result = await this.sendMessageToTab(
        tab.id,
        {
          action: TOOL_MESSAGE_TYPES.FILL_ELEMENT,
          selector: finalSelector,
          ref: finalRef,
          value,
        },
        frameId ?? 0,
      );

      if (result && result.error) {
        return createErrorResponse(result.error);
      }

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              success: true,
              message: result.message || 'Fill operation successful',
              elementInfo: result.elementInfo,
            }),
          },
        ],
        isError: false,
      };
    } catch (error) {
      console.error('Error in fill operation:', error);
      return createErrorResponse(
        `Error filling element: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

export const fillTool = new FillTool();

type FillFormScalar = string | number | boolean;
type FillFormAction = 'fill' | 'click' | 'check' | 'uncheck' | 'select' | 'upload';

interface FillFormElement {
  selector?: string;
  selectorType?: 'css' | 'xpath';
  ref?: string;
  value: FillFormScalar;
}

interface FillFormField {
  label?: string;
  name?: string;
  selector?: string;
  selectorType?: 'css' | 'xpath';
  ref?: string;
  value: FillFormScalar;
  action?: FillFormAction;
}

interface FillFormAdvanceTarget {
  label?: string;
  name?: string;
  selector?: string;
  selectorType?: 'css' | 'xpath';
  ref?: string;
}

interface FillFormParams {
  elements?: FillFormElement[];
  fields?: FillFormField[];
  fillJson?: Record<string, FillFormScalar>;
  advance?: FillFormAdvanceTarget;
  probe?: boolean;
  dryRun?: boolean;
  stopOnError?: boolean;
  frameId?: number;
  tabId?: number;
  windowId?: number;
}

interface FillFormBatchTarget {
  kind: 'field' | 'fillJson' | 'element';
  index: number;
  label?: string;
  name?: string;
  selector?: string;
  selectorType?: 'css' | 'xpath';
  ref?: string;
  key?: string;
  value?: FillFormScalar;
  action?: FillFormAction;
}

function readResultText(res: ToolResult): any {
  const text = res.content?.find((c) => c.type === 'text')?.text;
  try {
    return JSON.parse(text || '');
  } catch {
    return text;
  }
}

/**
 * Tool for filling form elements on web pages.
 *
 * The legacy `elements` path is preserved byte-for-byte in behaviour and result
 * shape. The newer batch capabilities (`fields` / `fillJson` / `advance` /
 * `probe` / `dryRun`) are resolved and executed in a single page-side call so
 * label lookups, duplicate disambiguation and custom widgets all run against
 * the live DOM.
 */
class FillFormTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.FILL_FORM;

  async execute(args: FillFormParams): Promise<ToolResult> {
    const elements = Array.isArray(args?.elements) ? args.elements : [];
    const fields = Array.isArray(args?.fields) ? args.fields : [];
    const fillJson =
      args?.fillJson && typeof args.fillJson === 'object' && !Array.isArray(args.fillJson)
        ? args.fillJson
        : {};
    const fillJsonEntries = Object.entries(fillJson);
    const probe = args?.probe === true;
    const dryRun = args?.dryRun === true;
    const hasBatch =
      fields.length > 0 || fillJsonEntries.length > 0 || !!args?.advance || probe || dryRun;

    if (!hasBatch && elements.length === 0) {
      return createErrorResponse(
        'elements must be a non-empty array (or provide fields, fillJson, or advance)',
      );
    }

    if (!hasBatch) {
      // Legacy path: one fillTool.execute per element, unchanged result shape.
      return this.runLegacyElements(elements, args);
    }

    try {
      const explicit = await this.tryGetTab(args.tabId);
      const tab = explicit || (await this.getActiveTabOrThrowInWindow(args.windowId));
      if (!tab.id) {
        return createErrorResponse(ERROR_MESSAGES.TAB_NOT_FOUND + ': Active tab has no ID');
      }

      const tabId = tab.id;
      const frameId = typeof args.frameId === 'number' ? args.frameId : undefined;
      const results: Array<Record<string, unknown>> = [];
      let failed = 0;

      // In normal mode the legacy elements keep their exact old code path.
      // In probe/dryRun they are folded into the batch as read-only targets.
      const legacyElements = probe || dryRun ? [] : elements;
      if (legacyElements.length > 0) {
        const legacy = await this.runLegacyElements(legacyElements, args);
        const parsed = readResultText(legacy);
        if (Array.isArray(parsed?.results)) {
          for (const item of parsed.results) results.push(item);
        }
        failed += Number(parsed?.failed) || 0;
        if (args.stopOnError && failed > 0) {
          return this.formatBatchResponse(results, failed, probe || dryRun);
        }
      }

      const targets: FillFormBatchTarget[] = [];
      const indexOffset = results.length;
      let nextIndex = indexOffset;

      if (probe || dryRun) {
        for (const element of elements) {
          targets.push({
            kind: 'element',
            index: nextIndex++,
            selector: element.selector,
            selectorType: element.selectorType,
            ref: element.ref,
            value: element.value,
          });
        }
      }
      for (const field of fields) {
        targets.push({
          kind: 'field',
          index: nextIndex++,
          label: field.label,
          name: field.name,
          selector: field.selector,
          selectorType: field.selectorType,
          ref: field.ref,
          value: field.value,
          action: field.action,
        });
      }
      for (const [key, value] of fillJsonEntries) {
        targets.push({ kind: 'fillJson', index: nextIndex++, key, value });
      }

      if (targets.length === 0 && !args.advance) {
        return createErrorResponse(
          'No targets to fill. Provide elements, fields, fillJson, or advance.',
        );
      }

      await this.injectContentScript(
        tabId,
        ['inject-scripts/fill-helper.js'],
        false,
        'ISOLATED',
        false,
        frameId === undefined ? undefined : [frameId],
      );

      const response = await this.sendMessageToTab(
        tabId,
        {
          action: TOOL_MESSAGE_TYPES.FILL_FORM_BATCH,
          mode: probe ? 'probe' : dryRun ? 'dryRun' : 'fill',
          stopOnError: args.stopOnError === true,
          targets,
          advance: args.advance,
        },
        frameId ?? 0,
      );

      if (!response || response.ok !== true) {
        return createErrorResponse(
          `Fill form failed: ${response?.error || 'unexpected page helper response'}`,
        );
      }

      const batchResults = Array.isArray(response.results) ? response.results : [];
      for (const item of batchResults) {
        results.push(item);
        if (!item?.success) failed += 1;
      }

      return this.formatBatchResponse(results, failed, probe || dryRun);
    } catch (error) {
      return createErrorResponse(
        `Error filling form: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private formatBatchResponse(
    results: Array<Record<string, unknown>>,
    failed: number,
    readOnly: boolean,
  ): ToolResult {
    const filled = readOnly ? 0 : results.length - failed;
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            success: failed === 0,
            filled,
            failed,
            results,
          }),
        },
      ],
      isError: false,
    };
  }

  private async runLegacyElements(
    elements: FillFormElement[],
    args: FillFormParams,
  ): Promise<ToolResult> {
    const results: Array<Record<string, unknown>> = [];
    let failed = 0;

    for (let index = 0; index < elements.length; index++) {
      const element = elements[index];
      if (!element || element.value === undefined || element.value === null) {
        failed += 1;
        results.push({ index, success: false, error: 'value is required', element });
        if (args.stopOnError) break;
        continue;
      }
      if (!element.selector && !element.ref) {
        failed += 1;
        results.push({ index, success: false, error: 'selector or ref is required', element });
        if (args.stopOnError) break;
        continue;
      }

      const res = await fillTool.execute({
        selector: element.selector,
        selectorType: element.selectorType,
        ref: element.ref,
        value: element.value,
        frameId: args.frameId,
        tabId: args.tabId,
        windowId: args.windowId,
      });
      const parsed: any = readResultText(res);
      const ok = !res.isError;
      if (!ok) failed += 1;
      results.push({
        index,
        success: ok,
        selector: element.selector,
        ref: element.ref,
        ...(ok
          ? { message: parsed?.message, elementInfo: parsed?.elementInfo }
          : { error: parsed }),
      });
      if (!ok && args.stopOnError) break;
    }

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            success: failed === 0,
            filled: results.length - failed,
            failed,
            results,
          }),
        },
      ],
      isError: false,
    };
  }
}

export const fillFormTool = new FillFormTool();
