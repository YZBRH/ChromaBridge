import { createErrorResponse, ToolResult } from '@/common/tool-handler';
import { BaseBrowserToolExecutor } from '../base-browser';
import { TOOL_NAMES } from 'chromabridge-shared';
import { TOOL_MESSAGE_TYPES } from '@/common/message-types';
import { applyFocus, shouldActivateTab } from '../../focus-policy';

interface WebFetcherToolParams {
  htmlContent?: boolean; // get the visible HTML content of the current page. default: false
  textContent?: boolean; // get the visible text content of the current page. default: true
  url?: string; // optional URL to fetch content from (if not provided, uses active tab)
  selector?: string; // optional CSS selector to get content from a specific element
  tabId?: number; // target existing tab id
  background?: boolean; // do not activate/focus
  takeover?: boolean; // allow this call to take over the browser focus
  windowId?: number; // target window id to pick active tab or create tab
  maxChars?: number; // max characters of textContent (default 20000, 0 = all)
  maxHtmlChars?: number; // max characters of htmlContent (default 200000, 0 = all)
  offset?: number; // character offset for text/html content (default 0)
  full?: boolean; // disable character caps and offset (default false)
}

const DEFAULT_MAX_TEXT_CHARS = 20000;
const DEFAULT_MAX_HTML_CHARS = 200000;

interface CharWindow {
  value: string;
  totalChars: number;
  truncated: boolean;
  nextOffset: number | null;
}

function parseNonNegativeInteger(value: unknown, fallback: number): number | null {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) return null;
  return n;
}

/**
 * Return a character window of `value`. `full` or a `maxChars` of 0 disables
 * the cap. `nextOffset` is populated only when more characters remain.
 */
function applyCharWindow(
  value: string,
  options: { maxChars: number; offset: number; full: boolean },
): CharWindow {
  const totalChars = value.length;
  if (options.full || options.maxChars === 0) {
    return { value, totalChars, truncated: false, nextOffset: null };
  }

  const start = Math.min(Math.max(0, options.offset), totalChars);
  const end = Math.min(start + options.maxChars, totalChars);
  const truncated = end < totalChars;

  return {
    value: value.slice(start, end),
    totalChars,
    truncated,
    nextOffset: truncated ? end : null,
  };
}

class WebFetcherTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.WEB_FETCHER;

  /**
   * Execute web fetcher operation
   */
  async execute(args: WebFetcherToolParams): Promise<ToolResult> {
    // Handle mutually exclusive parameters: if htmlContent is true, textContent is forced to false
    const htmlContent = args.htmlContent === true;
    const textContent = htmlContent ? false : args.textContent !== false; // Default is true, unless htmlContent is true or textContent is explicitly set to false
    const url = args.url;
    const selector = args.selector;
    const explicitTabId = args.tabId;
    const background = args.background === true;
    const takeoverIntent = background ? false : args.takeover;
    const windowId = args.windowId;

    // Validate compaction parameters
    const full = args.full === true;
    const maxChars = parseNonNegativeInteger(args.maxChars, DEFAULT_MAX_TEXT_CHARS);
    if (maxChars === null) {
      return createErrorResponse(
        'Invalid parameters: maxChars must be a non-negative integer (0 = all)',
      );
    }
    const maxHtmlChars = parseNonNegativeInteger(args.maxHtmlChars, DEFAULT_MAX_HTML_CHARS);
    if (maxHtmlChars === null) {
      return createErrorResponse(
        'Invalid parameters: maxHtmlChars must be a non-negative integer (0 = all)',
      );
    }
    const offset = parseNonNegativeInteger(args.offset, 0);
    if (offset === null) {
      return createErrorResponse('Invalid parameters: offset must be a non-negative integer');
    }
    // Tabs created by this call are read once and then closed, unless the
    // caller asked for a specific existing tab.
    let createdTabId: number | undefined;

    console.log(`Starting web fetcher with options:`, {
      htmlContent,
      textContent,
      url,
      selector,
    });

    try {
      // Get tab to fetch content from
      let tab: chrome.tabs.Tab;

      if (typeof explicitTabId === 'number') {
        const explicit = await this.tryGetTab(explicitTabId);
        if (!explicit?.id) {
          return createErrorResponse(`Tab not found: ${explicitTabId}`);
        }
        tab = explicit;
      } else if (url) {
        // If URL is provided, check if it's already open
        console.log(`Checking if URL is already open: ${url}`);
        const allTabs = await chrome.tabs.query({});

        // Find tab with matching URL
        const matchingTabs = allTabs.filter((t) => {
          // Normalize URLs for comparison (remove trailing slashes)
          const tabUrl = t.url?.endsWith('/') ? t.url.slice(0, -1) : t.url;
          const targetUrl = url.endsWith('/') ? url.slice(0, -1) : url;
          return tabUrl === targetUrl;
        });

        if (matchingTabs.length > 0) {
          // Use existing tab
          tab = matchingTabs[0];
          console.log(`Found existing tab with URL: ${url}, tab ID: ${tab.id}`);
        } else {
          // Create new tab with the URL. Silent by default: only activate when
          // the focus policy allows it (background instance or takeover).
          console.log(`No existing tab found with URL: ${url}, creating new tab`);
          const created = await chrome.tabs.create({
            url,
            active: await shouldActivateTab(takeoverIntent),
          });
          createdTabId = created.id;
          // Wait for the load to actually finish instead of a fixed sleep.
          if (created.id !== undefined) {
            await this.waitForTabComplete(created.id, 15_000);
            tab = await chrome.tabs.get(created.id);
          } else {
            tab = created;
          }
        }
      } else {
        // Use active tab (prefer specified window)
        const tabs =
          typeof windowId === 'number'
            ? await chrome.tabs.query({ active: true, windowId })
            : await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tabs[0]) {
          return createErrorResponse('No active tab found');
        }
        tab = tabs[0];
      }

      if (!tab.id) {
        return createErrorResponse('Tab has no ID');
      }

      // Focus only when the caller/policy allows takeover
      await applyFocus(tab, {
        activate: true,
        focusWindow: true,
        takeover: takeoverIntent,
        reason: 'web_fetcher',
      });

      // Prepare result object
      const result: any = {
        success: true,
        url: tab.url,
        title: tab.title,
      };

      await this.injectContentScript(tab.id, ['inject-scripts/web-fetcher-helper.js']);

      // Get HTML content if requested
      if (htmlContent) {
        const htmlResponse = await this.sendMessageToTab(tab.id, {
          action: TOOL_MESSAGE_TYPES.WEB_FETCHER_GET_HTML_CONTENT,
          selector: selector,
        });

        if (htmlResponse.success) {
          if (typeof htmlResponse.htmlContent === 'string') {
            const window = applyCharWindow(htmlResponse.htmlContent, {
              maxChars: maxHtmlChars,
              offset,
              full,
            });
            result.htmlContent = window.value;
            result.htmlTotalChars = window.totalChars;
            result.htmlTruncated = window.truncated;
            result.htmlNextOffset = window.nextOffset;
          } else {
            result.htmlContent = htmlResponse.htmlContent;
          }
        } else {
          console.error('Failed to get HTML content:', htmlResponse.error);
          result.htmlContentError = htmlResponse.error;
        }
      }

      // Get text content if requested (and htmlContent is not true)
      if (textContent) {
        const textResponse = await this.sendMessageToTab(tab.id, {
          action: TOOL_MESSAGE_TYPES.WEB_FETCHER_GET_TEXT_CONTENT,
          selector: selector,
        });

        if (textResponse.success) {
          if (typeof textResponse.textContent === 'string') {
            const window = applyCharWindow(textResponse.textContent, {
              maxChars,
              offset,
              full,
            });
            result.textContent = window.value;
            result.textTotalChars = window.totalChars;
            result.textTruncated = window.truncated;
            result.textNextOffset = window.nextOffset;
          } else {
            result.textContent = textResponse.textContent;
          }

          // Include article metadata if available
          if (textResponse.article) {
            result.article = {
              title: textResponse.article.title,
              byline: textResponse.article.byline,
              siteName: textResponse.article.siteName,
              excerpt: textResponse.article.excerpt,
              lang: textResponse.article.lang,
            };
          }

          // Include page metadata if available
          if (textResponse.metadata) {
            result.metadata = textResponse.metadata;
          }
        } else {
          console.error('Failed to get text content:', textResponse.error);
          result.textContentError = textResponse.error;
        }
      }

      // Interactive elements feature has been removed

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(result),
          },
        ],
        isError: false,
      };
    } catch (error) {
      console.error('Error in web fetcher:', error);
      return createErrorResponse(
        `Error fetching web content: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      // Reading a URL creates a throwaway tab unless the caller supplied tabId.
      if (createdTabId !== undefined && typeof explicitTabId !== 'number') {
        try {
          await chrome.tabs.remove(createdTabId);
        } catch {
          // Tab may already be gone.
        }
      }
    }
  }

  /** Poll until a tab reports status=complete, tolerating a closed tab. */
  private async waitForTabComplete(tabId: number, timeoutMs: number): Promise<void> {
    const deadline = Date.now() + Math.max(0, timeoutMs);
    while (Date.now() < deadline) {
      try {
        const tab = await chrome.tabs.get(tabId);
        if (tab.status === 'complete') return;
      } catch {
        // Tab disappeared; stop waiting.
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

export const webFetcherTool = new WebFetcherTool();

interface GetInteractiveElementsToolParams {
  textQuery?: string; // Text to search for within interactive elements (fuzzy search)
  selector?: string; // CSS selector to filter interactive elements
  includeCoordinates?: boolean; // Include element coordinates in the response (default: true)
  types?: string[]; // Types of interactive elements to include (default: all types)
}

class GetInteractiveElementsTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.GET_INTERACTIVE_ELEMENTS;

  /**
   * Execute get interactive elements operation
   */
  async execute(args: GetInteractiveElementsToolParams): Promise<ToolResult> {
    const { textQuery, selector, includeCoordinates = true, types } = args;

    console.log(`Starting get interactive elements with options:`, args);

    try {
      // Get current tab
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tabs[0]) {
        return createErrorResponse('No active tab found');
      }

      const tab = tabs[0];
      if (!tab.id) {
        return createErrorResponse('Active tab has no ID');
      }

      // Ensure content script is injected
      await this.injectContentScript(tab.id, ['inject-scripts/interactive-elements-helper.js']);

      // Send message to content script
      const result = await this.sendMessageToTab(tab.id, {
        action: TOOL_MESSAGE_TYPES.GET_INTERACTIVE_ELEMENTS,
        textQuery,
        selector,
        includeCoordinates,
        types,
      });

      if (!result.success) {
        return createErrorResponse(result.error || 'Failed to get interactive elements');
      }

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              success: true,
              elements: result.elements,
              count: result.elements.length,
              query: {
                textQuery,
                selector,
                types: types || 'all',
              },
            }),
          },
        ],
        isError: false,
      };
    } catch (error) {
      console.error('Error in get interactive elements operation:', error);
      return createErrorResponse(
        `Error getting interactive elements: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

export const getInteractiveElementsTool = new GetInteractiveElementsTool();
