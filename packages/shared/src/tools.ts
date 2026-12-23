import { type Tool } from '@modelcontextprotocol/sdk/types.js';
import { DEVICE_PRESET_IDS } from './device-presets';

/**
 * Tool registry. Descriptions are intentionally compact: tools/list is loaded
 * into every client request, so routing/warning prose lives once in
 * MCP_SERVER_INSTRUCTIONS and chrome_list_instances.
 */

/** Field-path projection filters shared by result-returning tools. */
function fieldPathFilters() {
  return {
    select: {
      type: 'array',
      maxItems: 20,
      items: { type: 'string' },
      description: 'Field paths to keep (dots; [] for lists).',
    },
    omit: {
      type: 'array',
      maxItems: 20,
      items: { type: 'string' },
    },
  };
}

export const TOOL_NAMES = {
  BROWSER: {
    GET_WINDOWS_AND_TABS: 'get_windows_and_tabs',
    LIST_INSTANCES: 'chrome_list_instances',
    BACKGROUND_BROWSER: 'chrome_background_browser',
    BATCH: 'chrome_batch',
    SEARCH_TABS_CONTENT: 'search_tabs_content',
    NAVIGATE: 'chrome_navigate',
    SCREENSHOT: 'chrome_screenshot',
    CLOSE_TABS: 'chrome_close_tabs',
    SWITCH_TAB: 'chrome_switch_tab',
    WEB_FETCHER: 'chrome_get_web_content',
    CLICK: 'chrome_click_element',
    FILL: 'chrome_fill_or_select',
    REQUEST_ELEMENT_SELECTION: 'chrome_request_element_selection',
    GET_INTERACTIVE_ELEMENTS: 'chrome_get_interactive_elements',
    NETWORK_CAPTURE: 'chrome_network_capture',
    // Legacy tool names (kept for internal use, not exposed in TOOL_SCHEMAS)
    NETWORK_CAPTURE_START: 'chrome_network_capture_start',
    NETWORK_CAPTURE_STOP: 'chrome_network_capture_stop',
    NETWORK_REQUEST: 'chrome_network_request',
    NETWORK_DEBUGGER_START: 'chrome_network_debugger_start',
    NETWORK_DEBUGGER_STOP: 'chrome_network_debugger_stop',
    KEYBOARD: 'chrome_keyboard',
    HISTORY: 'chrome_history',
    BOOKMARK_SEARCH: 'chrome_bookmark_search',
    BOOKMARK_ADD: 'chrome_bookmark_add',
    BOOKMARK_DELETE: 'chrome_bookmark_delete',
    INJECT_SCRIPT: 'chrome_inject_script',
    SEND_COMMAND_TO_INJECT_SCRIPT: 'chrome_send_command_to_inject_script',
    JAVASCRIPT: 'chrome_javascript',
    CONSOLE: 'chrome_console',
    FILE_UPLOAD: 'chrome_upload_file',
    READ_PAGE: 'chrome_read_page',
    COMPUTER: 'chrome_computer',
    HANDLE_DIALOG: 'chrome_handle_dialog',
    HANDLE_DOWNLOAD: 'chrome_handle_download',
    PERFORMANCE_START_TRACE: 'performance_start_trace',
    PERFORMANCE_STOP_TRACE: 'performance_stop_trace',
    PERFORMANCE_ANALYZE_INSIGHT: 'performance_analyze_insight',
    GIF_RECORDER: 'chrome_gif_recorder',
    WAIT_FOR: 'chrome_wait_for',
    COOKIES: 'chrome_cookies',
    EMULATE: 'chrome_emulate',
    WINDOW: 'chrome_window',
    PRINT_PDF: 'chrome_print_pdf',
    HOVER: 'chrome_hover',
    SCROLL: 'chrome_scroll',
    STORAGE: 'chrome_storage',
    FILL_FORM: 'chrome_fill_form',
    GET_CSS_STYLES: 'chrome_get_css_styles',
    NETWORK_MOCK: 'chrome_network_mock',
    INIT_SCRIPT: 'chrome_init_script',
    DEBUGGER_BREAKPOINT: 'chrome_debugger_breakpoint',
    DEBUGGER_CONTROL: 'chrome_debugger_control',
    DEBUGGER_INSPECT: 'chrome_debugger_inspect',
    DEBUGGER_SCRIPT: 'chrome_debugger_script',
    DEBUGGER_SAVE_SCRIPT: 'chrome_debugger_save_script',
    HTTP_RULES: 'chrome_http_rules',
    USER_AGENT: 'chrome_user_agent',
    DETECT_TECH: 'chrome_detect_tech',
    PROXY: 'chrome_proxy',
    WEBRTC: 'chrome_webrtc',
    WEB_EDITOR: 'chrome_web_editor',
    ELEMENT_MARKER: 'chrome_element_marker',
    ELEMENT_MARKERS: 'chrome_element_markers',
    USER_SCRIPTS: 'chrome_user_scripts',
    PAGE_AUDIT: 'chrome_page_audit',
  },
  RECORD_REPLAY: {
    FLOW_RUN: 'record_replay_flow_run',
    LIST_PUBLISHED: 'record_replay_list_published',
  },
};

export const TOOL_SCHEMAS: Tool[] = [
  {
    name: 'chrome_background_browser',
    description:
      'Manage isolated background browsers. Temporary profiles are removed on stop unless profile/retainProfile is set.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['status', 'start', 'stop'],
          default: 'status',
        },
        mode: {
          type: 'string',
          enum: ['private', 'regular'],
          description:
            'private (default, headless) or regular; persistence needs profile/retainProfile.',
        },
        headless: {
          type: 'boolean',
          description: 'Override window visibility for this start.',
        },
        stealth: {
          type: 'boolean',
          description:
            'Opt-in anti-detection launch hardening (real UA, randomized window, AutomationControlled disabled, locale/timezone). Default false.',
        },
        timezone: {
          type: 'string',
          description: 'Stealth IANA timezone (e.g. America/New_York); defaults to system.',
        },
        locale: {
          type: 'string',
          description: 'Stealth locale (e.g. en-US); defaults to system.',
        },
        userAgent: {
          type: 'string',
          maxLength: 512,
          description:
            'Explicit stealth User-Agent override (stealth mode only; printable ASCII, max 512 chars).',
        },
        profile: {
          type: 'string',
          description: 'Named persistent profile (retained).',
        },
        count: {
          type: 'integer',
          minimum: 1,
          maximum: 8,
          default: 1,
          description: 'Start count.',
        },
        retainProfile: {
          type: 'boolean',
          default: false,
          description: 'Keep each profile after stop.',
        },
        id: {
          type: 'string',
          description: 'Stop one managed instance by instanceId.',
        },
        all: {
          type: 'boolean',
          description: 'Stop all managed instances.',
        },
      },
    },
  },
  {
    name: 'chrome_batch',
    description: 'Run one browser tool on up to 8 instances in parallel; failures stay isolated.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      properties: {
        targets: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: 8,
          description: 'Instance IDs; background/user/active aliases allowed.',
        },
        tool: {
          type: 'string',
          description: 'Browser tool to call (not chrome_batch).',
        },
        args: {
          type: 'object',
          description: 'Arguments forwarded to the tool.',
        },
        concurrency: {
          type: 'number',
          minimum: 1,
          maximum: 4,
          default: 2,
          description: 'Parallel workers (1-4).',
        },
        timeoutMs: {
          type: 'number',
          minimum: 1,
          maximum: 120000,
          default: 30000,
          description: 'Per-target timeout in ms.',
        },
        continueOnError: {
          type: 'boolean',
          default: true,
          description: 'Keep scheduling after a failure.',
        },
      },
      required: ['targets', 'tool'],
    },
  },
  {
    name: 'chrome_bookmark_add',
    description: 'Add a bookmark, defaulting to the active tab URL and the Bookmarks Bar.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'URL to bookmark. If not provided, uses the current active tab URL.',
        },
        title: {
          type: 'string',
          description: 'Title for the bookmark. If not provided, uses the page title from the URL.',
        },
        parentId: {
          type: 'string',
          description: 'Parent folder path or ID; defaults to Bookmarks Bar.',
        },
        createFolder: {
          type: 'boolean',
          description: 'Whether to create the parent folder if it does not exist (default: false)',
        },
      },
    },
  },
  {
    name: 'chrome_bookmark_delete',
    description: 'Delete a bookmark by id or URL. Destructive: deleting by URL requires all:true.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        bookmarkId: {
          type: 'string',
          description: 'ID of the bookmark to delete. Either bookmarkId or url must be provided.',
        },
        url: {
          type: 'string',
          description: 'URL of the bookmark to delete. Used if bookmarkId is not provided.',
        },
        title: {
          type: 'string',
          description: 'Title of the bookmark to help with matching when deleting by URL.',
        },
        all: {
          type: 'boolean',
          description: 'Required when deleting by URL.',
        },
      },
    },
  },
  {
    name: 'chrome_bookmark_search',
    description: 'Search Chrome bookmarks by title and URL.',
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Text to match; empty returns all.',
        },
        maxResults: {
          type: 'number',
          description: 'Maximum number of bookmarks to return (default: 50)',
        },
        folderPath: {
          type: 'string',
          description: 'Folder path or ID.',
        },
      },
    },
  },
  {
    name: 'chrome_click_element',
    description:
      'Click by label, selector, ref or coordinates. Label lookup resolves the accessible name in one call. Prefer read_page refs; use chrome_computer for complex gestures.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      properties: {
        selector: {
          type: 'string',
          description: 'CSS selector or XPath for the element to click.',
        },
        selectorType: {
          type: 'string',
          enum: ['css', 'xpath'],
          description: 'css or xpath',
        },
        ref: {
          type: 'string',
          description: 'Ref from read_page (wins over selector).',
        },
        label: {
          type: 'string',
          description:
            'Accessible name substring; finds and clicks in one call (wins over ref/selector/coordinates).',
        },
        role: {
          oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
          description: 'Role filter for label lookup (button, link, textbox, ...).',
        },
        nth: {
          type: 'number',
          default: 0,
          description: 'Match index for label lookup (0-based).',
        },
        caseInsensitive: {
          type: 'boolean',
          default: false,
          description: 'Case-insensitive label matching.',
        },
        strategy: {
          type: 'string',
          enum: ['events', 'native', 'events+native'],
          default: 'events',
          description:
            'Click dispatch: events = MouseEvent sequence; native = element.click(); events+native = both. Coordinates ignore this.',
        },
        trusted: {
          type: 'boolean',
          default: false,
          description:
            'Use CDP Input.dispatchMouseEvent so the page sees isTrusted=true (top-level frame only). Overrides strategy.',
        },
        coordinates: {
          type: 'object',
          description: 'Viewport coordinates to click at.',
          properties: {
            x: {
              type: 'number',
            },
            y: {
              type: 'number',
            },
          },
          required: ['x', 'y'],
        },
        double: {
          type: 'boolean',
          description: 'Perform double click.',
        },
        button: {
          type: 'string',
          enum: ['left', 'right', 'middle'],
          description: 'Mouse button (default left).',
        },
        modifiers: {
          type: 'object',
          description: 'Modifier keys to hold during click.',
          properties: {
            altKey: {
              type: 'boolean',
            },
            ctrlKey: {
              type: 'boolean',
            },
            metaKey: {
              type: 'boolean',
            },
            shiftKey: {
              type: 'boolean',
            },
          },
        },
        waitForNavigation: {
          type: 'boolean',
          description: 'Wait for navigation after click (default: false).',
        },
        timeout: {
          type: 'number',
          description: 'Timeout in milliseconds for waiting (default: 5000).',
        },
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
        windowId: {
          type: 'number',
          description: 'Window ID (if no tabId).',
        },
        frameId: {
          type: 'number',
          description: 'Frame ID.',
        },
      },
    },
  },
  {
    name: 'chrome_close_tabs',
    description:
      'Close one or more tabs by id or URL. Destructive: closed tabs are not restored by this tool.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        tabIds: {
          type: 'array',
          items: {
            type: 'number',
          },
          description: 'Array of tab IDs to close. If not provided, will close the active tab.',
        },
        url: {
          type: 'string',
          description: 'Close tabs matching this URL. Can be used instead of tabIds.',
        },
      },
    },
  },
  {
    name: 'chrome_computer',
    description:
      'Mouse/keyboard and screenshots. Read the page for refs first; click with cursor tip centered.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
        windowId: {
          type: 'number',
          description: 'Window ID (if no tabId).',
        },
        background: {
          type: 'boolean',
          description: 'Silent; never focus.',
        },
        frameId: {
          type: 'number',
          description: 'Frame ID.',
        },
        action: {
          type: 'string',
          description:
            'left_click, right_click, double_click, triple_click, left_click_drag, scroll, scroll_to, type, key, fill, fill_form, hover, wait, resize_page, zoom, or screenshot (prefer chrome_screenshot unless already inside a computer interaction loop; returns an image block, does not save files).',
        },
        ref: {
          type: 'string',
          description: 'Ref from read_page (wins over coordinates).',
        },
        coordinates: {
          type: 'object',
          properties: {
            x: {
              type: 'number',
            },
            y: {
              type: 'number',
            },
          },
          description: 'Coordinates for click/scroll; drag end point.',
        },
        startCoordinates: {
          type: 'object',
          properties: {
            x: {
              type: 'number',
            },
            y: {
              type: 'number',
            },
          },
          description: 'Starting coordinates for drag action',
        },
        startRef: {
          type: 'string',
          description: 'Drag start ref from chrome_read_page (alternative to startCoordinates).',
        },
        scrollDirection: {
          type: 'string',
          description: 'Scroll direction: up | down | left | right',
        },
        scrollAmount: {
          type: 'number',
          description: 'Scroll ticks (1-10), default 3',
        },
        text: {
          type: 'string',
          description: 'Text to type, or key chords for action=key.',
        },
        repeat: {
          type: 'number',
          description: 'Key repeat count (default: 1).',
        },
        modifiers: {
          type: 'object',
          description: 'Modifier keys for clicks.',
          properties: {
            altKey: {
              type: 'boolean',
            },
            ctrlKey: {
              type: 'boolean',
            },
            metaKey: {
              type: 'boolean',
            },
            shiftKey: {
              type: 'boolean',
            },
          },
        },
        region: {
          type: 'object',
          description: 'Zoom region (x0,y0)-(x1,y1).',
          properties: {
            x0: {
              type: 'number',
            },
            y0: {
              type: 'number',
            },
            x1: {
              type: 'number',
            },
            y1: {
              type: 'number',
            },
          },
          required: ['x0', 'y0', 'x1', 'y1'],
        },
        selector: {
          type: 'string',
          description: 'CSS selector for fill (alternative to ref).',
        },
        value: {
          oneOf: [
            {
              type: 'string',
            },
            {
              type: 'boolean',
            },
            {
              type: 'number',
            },
          ],
          description: 'Value to set for action=fill (string | boolean | number)',
        },
        elements: {
          type: 'array',
          description: 'For action=fill_form: list of elements to fill (ref + value)',
          items: {
            type: 'object',
            properties: {
              ref: {
                type: 'string',
                description: 'Ref from read_page (wins over coordinates).',
              },
              value: {
                type: 'string',
                description: 'Value to set (stringified if non-string)',
              },
            },
            required: ['ref', 'value'],
          },
        },
        width: {
          type: 'number',
          description: 'For action=resize_page: viewport width',
        },
        height: {
          type: 'number',
          description: 'For action=resize_page: viewport height',
        },
        appear: {
          type: 'boolean',
          description: 'Wait for text to appear (default) or disappear.',
        },
        timeout: {
          type: 'number',
          description: 'Wait timeout in ms (default: 10000).',
        },
        duration: {
          type: 'number',
          description: 'Seconds to wait for action=wait (max 30s)',
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'chrome_console',
    description:
      'Read console output in snapshot or buffered mode; use onlyErrors or pattern to reduce noise.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'URL to navigate to before capture.',
        },
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
        windowId: {
          type: 'number',
          description: 'Window ID (if no tabId).',
        },
        background: {
          type: 'boolean',
          description: 'Silent; never focus.',
        },
        takeover: {
          type: 'boolean',
          description: 'Allow focus (default: policy).',
        },
        includeExceptions: {
          type: 'boolean',
          description: 'Include uncaught exceptions in the output (default: true)',
        },
        maxMessages: {
          type: 'number',
          description: 'Max messages to capture in snapshot mode.',
        },
        mode: {
          type: 'string',
          enum: ['snapshot', 'buffer'],
          description: 'snapshot (default) or buffer.',
        },
        buffer: {
          type: 'boolean',
          description: 'Alias for mode=buffer.',
        },
        clear: {
          type: 'boolean',
          description: 'Buffer mode: clear logs before reading.',
        },
        clearAfterRead: {
          type: 'boolean',
          description: 'Buffer mode: clear logs after reading.',
        },
        pattern: {
          type: 'string',
          description: 'Regex filter for message text.',
        },
        onlyErrors: {
          type: 'boolean',
          description: 'Only error-level messages.',
        },
        limit: {
          type: 'number',
          description: 'Max messages to return.',
        },
        includeRawArgs: {
          type: 'boolean',
          default: false,
          description: 'Include raw argument objects.',
        },
        includeStack: {
          type: 'boolean',
          default: false,
          description: 'Include stack traces.',
        },
        maxTextChars: {
          type: 'number',
          default: 16000,
          description: 'Max characters per message text.',
        },
        ...fieldPathFilters(),
      },
    },
  },
  {
    name: 'chrome_cookies',
    description:
      'Read, set, remove or clear cookies. Destructive: clearing without a url/domain filter requires all:true.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['get', 'set', 'remove', 'clear'],
        },
        url: {
          type: 'string',
          description: 'Cookie URL (set/remove; filter for get/clear).',
        },
        domain: {
          type: 'string',
          description: 'Domain filter for get/clear.',
        },
        name: {
          type: 'string',
          description: 'Cookie name (required for set/remove).',
        },
        value: {
          type: 'string',
          description: 'Cookie value (set).',
        },
        path: {
          type: 'string',
          description: 'Cookie path (set).',
        },
        secure: {
          type: 'boolean',
          description: 'Secure flag (set).',
        },
        httpOnly: {
          type: 'boolean',
          description: 'HttpOnly flag (set).',
        },
        sameSite: {
          type: 'string',
          enum: ['no_restriction', 'lax', 'strict', 'unspecified'],
          description: 'SameSite policy (set).',
        },
        expirationDate: {
          type: 'number',
          description: 'Unix timestamp in seconds (set).',
        },
        storeId: {
          type: 'string',
          description: 'Cookie store ID (optional).',
        },
        all: {
          type: 'boolean',
          description: 'Confirm clearing every cookie without a filter.',
        },
        partitionKey: {
          type: 'object',
          description: 'Optional CHIPS partition filter.',
          properties: {
            topLevelSite: {
              type: 'string',
            },
            hasCrossSiteAncestor: {
              type: 'boolean',
            },
          },
        },
        details: {
          type: 'boolean',
          default: false,
          description: 'Include extra cookie attributes.',
        },
        includeValues: {
          type: 'boolean',
          default: false,
          description: 'Include cookie values in results.',
        },
        limit: {
          type: 'number',
          default: 100,
          description: 'Max cookies to return.',
        },
        offset: {
          type: 'number',
          default: 0,
          description: 'Start offset for pagination.',
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'chrome_detect_tech',
    description: 'Detect page technologies (server, framework, CMS, CDN, analytics, WAF) per tab.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['get', 'detect', 'settings_get', 'settings_set', 'clear'],
        },
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
        enabled: {
          type: 'boolean',
          description: 'Automatic scanning switch for settings_set.',
        },
        disabledHosts: {
          type: 'array',
          items: {
            type: 'string',
          },
          description: 'Hosts skipped by auto-detection.',
        },
        detail: {
          type: 'string',
          enum: ['summary', 'full'],
          default: 'summary',
        },
        ...fieldPathFilters(),
      },
      required: ['action'],
    },
  },
  {
    name: 'chrome_element_marker',
    description:
      'Control the element-picker overlay (元素标注). Use chrome_element_markers to manage saved markers.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['status', 'start', 'stop', 'toggle'],
          default: 'status',
        },
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
      },
    },
  },
  {
    name: 'chrome_element_markers',
    description:
      'Manage saved element markers. Destructive; marker URLs are subject to the origin policy.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'get', 'save', 'update', 'delete'],
          default: 'list',
        },
        id: {
          type: 'string',
          description: 'Marker id.',
        },
        url: {
          type: 'string',
          description: 'URL filter for list.',
        },
        marker: {
          type: 'object',
          description: 'Marker payload for save/update.',
          properties: {
            id: {
              type: 'string',
              description: 'Marker id.',
            },
            url: {
              type: 'string',
              description: 'URL filter for list.',
            },
            name: {
              type: 'string',
            },
            selector: {
              type: 'string',
            },
            selectorType: {
              type: 'string',
              enum: ['css', 'xpath'],
              description: 'css or xpath',
            },
            listMode: {
              type: 'boolean',
            },
            matchType: {
              type: 'string',
              enum: ['exact', 'prefix', 'host'],
            },
            action: {
              type: 'string',
              enum: ['click', 'fill', 'custom'],
            },
            scriptAction: {
              type: 'string',
              enum: ['hide', 'remove', 'click', 'text'],
            },
            scriptValue: {
              type: 'string',
            },
          },
        },
      },
    },
  },
  {
    name: 'chrome_emulate',
    description:
      'Override viewport, UA, geo, timezone, media, network and CPU for one tab. Device presets bundle viewport, DPR, mobile, touch and UA; reset:true clears all overrides.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
        windowId: {
          type: 'number',
          description: 'Window ID (if no tabId).',
        },
        reset: {
          type: 'boolean',
          description: 'Clear all overrides (default: false).',
        },
        device: {
          type: 'string',
          enum: [...DEVICE_PRESET_IDS],
          description: 'Device preset id; explicit viewport/userAgent override it.',
        },
        viewport: {
          type: 'object',
          description: 'Device metrics override.',
          properties: {
            width: {
              type: 'number',
            },
            height: {
              type: 'number',
            },
            deviceScaleFactor: {
              type: 'number',
              description: 'Default: 1.',
            },
            mobile: {
              type: 'boolean',
              description: 'Default: false.',
            },
            touch: {
              type: 'boolean',
              description: 'Touch emulation; overrides the device preset.',
            },
          },
          required: ['width', 'height'],
        },
        userAgent: {
          type: 'string',
          description: 'UA override; empty clears.',
        },
        geolocation: {
          type: 'object',
          description: 'Geolocation override.',
          properties: {
            latitude: {
              type: 'number',
            },
            longitude: {
              type: 'number',
            },
            accuracy: {
              type: 'number',
              description: 'Default: 0.',
            },
          },
          required: ['latitude', 'longitude'],
        },
        timezone: {
          type: 'string',
          description: 'IANA timezone; empty clears.',
        },
        colorScheme: {
          type: 'string',
          enum: ['light', 'dark'],
          description: 'Emulated prefers-color-scheme.',
        },
        reducedMotion: {
          type: 'string',
          enum: ['reduce', 'no-preference'],
          description: 'Emulated prefers-reduced-motion.',
        },
        forcedColors: {
          type: 'string',
          enum: ['active', 'none'],
          description: 'Emulated forced-colors mode.',
        },
        contrast: {
          type: 'string',
          enum: ['more', 'less', 'no-preference', 'custom'],
          description: 'Emulated prefers-contrast.',
        },
        cpuThrottlingRate: {
          type: 'number',
          description: 'CPU throttling multiplier (1 = off, max 20); overrides cpuProfile.',
        },
        cpuProfile: {
          type: 'string',
          enum: ['none', '4x', '6x', '10x'],
          description: 'CPU throttling preset (none = off).',
        },
        extraHeaders: {
          type: 'object',
          description: 'Extra request headers; {} clears.',
        },
        networkProfile: {
          type: 'string',
          enum: ['slow3g', 'fast3g', '4g', 'offline', 'cable'],
          description: 'Named network throttling preset; explicit network fields override.',
        },
        network: {
          type: 'object',
          description: 'Network conditions; null clears.',
          properties: {
            offline: {
              type: 'boolean',
            },
            latencyMs: {
              type: 'number',
              description: 'Added latency in ms.',
            },
            downloadKbps: {
              type: 'number',
              description: 'Download throughput in kbit/s (0 = unlimited).',
            },
            uploadKbps: {
              type: 'number',
              description: 'Upload throughput in kbit/s (0 = unlimited).',
            },
          },
        },
      },
    },
  },
  {
    name: 'chrome_fill_form',
    description:
      'Fill one or many form controls (inputs/selects, checkboxes/radios, sliders, contenteditable, custom widgets). Target by ref, selector, label/name, or fillJson {label:value}; probe returns widget kind; advance clicks the next control.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      properties: {
        elements: {
          type: 'array',
          description: 'Fields to fill, in order.',
          items: {
            type: 'object',
            properties: {
              selector: {
                type: 'string',
                description: 'CSS selector.',
              },
              selectorType: {
                type: 'string',
                enum: ['css', 'xpath'],
                description: 'css or xpath',
              },
              ref: {
                type: 'string',
                description: 'Ref from read_page.',
              },
              value: {
                description: 'Value to set. Strings for text, booleans for checkboxes.',
              },
            },
            required: ['value'],
          },
        },
        fields: {
          type: 'array',
          maxItems: 100,
          description: 'Batch fill by label/name/selector/ref.',
          items: {
            type: 'object',
            properties: {
              label: {
                type: 'string',
              },
              name: {
                type: 'string',
              },
              selector: {
                type: 'string',
              },
              ref: {
                type: 'string',
              },
              value: {
                type: ['string', 'number', 'boolean'],
                description: 'Value to set (unless action is click).',
              },
              action: {
                type: 'string',
                enum: ['fill', 'click', 'check', 'uncheck', 'select', 'upload'],
                description: 'Action (default: fill).',
              },
            },
          },
        },
        fillJson: {
          type: 'object',
          additionalProperties: { type: ['string', 'number', 'boolean'] },
          description: 'Labels as keys; "click" clicks; "Label#2" targets the Nth duplicate.',
        },
        advance: {
          type: 'object',
          description: 'Control to click after the batch.',
          properties: {
            label: {
              type: 'string',
            },
            selector: {
              type: 'string',
            },
            ref: {
              type: 'string',
            },
          },
        },
        probe: {
          type: 'boolean',
          default: false,
          description: 'Widget kind/driver only; do not fill.',
        },
        dryRun: {
          type: 'boolean',
          default: false,
          description: 'Plan without changing the page.',
        },
        stopOnError: {
          type: 'boolean',
          description: 'Stop at the first failing field (default: false).',
        },
        frameId: {
          type: 'number',
          description: 'Frame ID.',
        },
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
        windowId: {
          type: 'number',
          description: 'Window ID (if no tabId).',
        },
      },
    },
  },
  {
    name: 'chrome_fill_or_select',
    description: 'Fill or select a form element by selector, ref or coordinates.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      properties: {
        selector: {
          type: 'string',
          description: 'CSS selector or XPath for the form element.',
        },
        selectorType: {
          type: 'string',
          enum: ['css', 'xpath'],
          description: 'css or xpath',
        },
        ref: {
          type: 'string',
          description: 'Ref from read_page (wins over selector).',
        },
        value: {
          type: ['string', 'number', 'boolean'],
          description: 'Value: string, boolean, or select option.',
        },
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
        windowId: {
          type: 'number',
          description: 'Window ID (if no tabId).',
        },
        frameId: {
          type: 'number',
          description: 'Frame ID.',
        },
      },
      required: ['value'],
    },
  },
  {
    name: 'chrome_get_css_styles',
    description: 'Inspect matched CSS rules and computed styles for an element.',
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        selector: {
          type: 'string',
          description: 'CSS selector.',
        },
        computedProperties: {
          type: 'array',
          items: {
            type: 'string',
          },
          description:
            'Computed property names to return (e.g. ["display","color"]). Omit for a common subset.',
        },
        fullComputed: {
          type: 'boolean',
          description: 'Return every computed property instead of the common subset.',
        },
        includeInherited: {
          type: 'boolean',
          description: 'Include inherited matched rules (default: false).',
        },
        includeUserAgent: {
          type: 'boolean',
          description: 'Include user-agent matched rules (default: false).',
        },
        maxRules: {
          type: 'number',
          description: 'Maximum matched rules to return.',
          default: 20,
        },
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
        windowId: {
          type: 'number',
          description: 'Window ID (if no tabId).',
        },
        includeRuleProperties: {
          type: 'boolean',
          default: false,
          description: 'Include full properties for each matched rule.',
        },
      },
      required: ['selector'],
    },
  },
  {
    name: 'chrome_get_web_content',
    description:
      'Fetch page text or HTML, reusing an open tab with the same URL. Use read_page for visible accessibility structure.',
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'URL to fetch; reuses an open tab.',
        },
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
        windowId: {
          type: 'number',
          description: 'Window ID (if no tabId).',
        },
        background: {
          type: 'boolean',
          description: 'Silent; never focus.',
        },
        takeover: {
          type: 'boolean',
          description: 'Allow focus (default: policy).',
        },
        htmlContent: {
          type: 'boolean',
          description: 'Return visible HTML (overrides textContent).',
        },
        textContent: {
          type: 'boolean',
          description: 'Return visible text (default true).',
        },
        selector: {
          type: 'string',
          description: 'CSS selector to scope the content.',
        },
        maxChars: {
          type: 'number',
          default: 20000,
          description: 'Max text characters to return.',
        },
        maxHtmlChars: {
          type: 'number',
          default: 200000,
          description: 'Max HTML characters to return.',
        },
        offset: {
          type: 'number',
          default: 0,
          description: 'Start character offset.',
        },
        full: {
          type: 'boolean',
          default: false,
          description: 'Return full content, overriding limits.',
        },
        ...fieldPathFilters(),
      },
    },
  },
  {
    name: 'chrome_gif_recorder',
    description:
      'Record tab activity as an animated GIF (fixed-FPS or auto-capture on actions). stop saves the GIF; clear discards it.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['start', 'stop', 'status', 'auto_start', 'capture', 'clear', 'export'],
        },
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
        fps: {
          type: 'number',
          description: 'Frames per second (1-30, default: 5).',
        },
        durationMs: {
          type: 'number',
          description: 'Max recording duration in ms (default: 5000).',
        },
        maxFrames: {
          type: 'number',
          description: 'Max frames to capture (default: 50/100).',
        },
        width: {
          type: 'number',
          description: 'Output GIF width in pixels (default: 800, max: 1920).',
        },
        height: {
          type: 'number',
          description: 'Output GIF height in pixels (default: 600, max: 1080).',
        },
        maxColors: {
          type: 'number',
          description: 'Palette size (default: 256).',
        },
        filename: {
          type: 'string',
          description: 'Output filename (without extension). Defaults to timestamped name.',
        },
        captureDelayMs: {
          type: 'number',
          description: 'Auto-capture delay in ms (default: 150).',
        },
        frameDelayCs: {
          type: 'number',
          description: 'Frame duration in centiseconds (default: 20).',
        },
        annotation: {
          type: 'string',
          description: 'Label drawn on the captured frame.',
        },
        download: {
          type: 'boolean',
          description: 'Download (default) or drag&drop upload.',
        },
        coordinates: {
          type: 'object',
          description: 'Drag&drop target coordinates (export).',
          properties: {
            x: {
              type: 'number',
            },
            y: {
              type: 'number',
            },
          },
          required: ['x', 'y'],
        },
        ref: {
          type: 'string',
          description: 'Drag&drop target ref (export).',
        },
        selector: {
          type: 'string',
          description: 'Drag&drop target selector (export).',
        },
        enhancedRendering: {
          oneOf: [
            {
              type: 'boolean',
            },
            {
              type: 'object',
              additionalProperties: true,
            },
          ],
          description:
            'Overlay options; true = defaults. Fields: clickIndicators, dragPaths, labels, durationMs.',
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'chrome_handle_dialog',
    description:
      'Accept or dismiss an open alert/confirm/prompt. Dialogs auto-dismiss without a debugger, so call immediately after triggering.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          description: 'accept | dismiss',
        },
        promptText: {
          type: 'string',
          description: 'Optional prompt text when accepting a prompt',
        },
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
        waitMs: {
          type: 'number',
          description: 'Wait for a dialog before handling (default: 0).',
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'chrome_handle_download',
    description: 'Wait for a browser download and return its metadata.',
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        filenameContains: {
          type: 'string',
          description: 'Filter by substring in filename or URL',
        },
        timeoutMs: {
          type: 'number',
          description: 'Timeout in ms (default 60000, max 300000)',
        },
        waitForComplete: {
          type: 'boolean',
          description: 'Wait for completion (default: true).',
        },
      },
    },
  },
  {
    name: 'chrome_history',
    description: 'Search browsing history by text and time range.',
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        text: {
          type: 'string',
          description: 'Text to search for; empty returns all.',
        },
        startTime: {
          type: 'string',
          description: 'Start time (ISO, relative, or today/yesterday). Default: 24h ago.',
        },
        endTime: {
          type: 'string',
          description: 'End time (ISO, relative, or now). Default: current time.',
        },
        maxResults: {
          type: 'number',
          description: 'Max entries to return (default: 100).',
        },
        excludeCurrentTabs: {
          type: 'boolean',
          description: 'Hide URLs open in tabs (default: false).',
        },
      },
    },
  },
  {
    name: 'chrome_hover',
    description: 'Hover an element to trigger tooltips, menus or hover styles.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        selector: {
          type: 'string',
          description: 'CSS selector.',
        },
        selectorType: {
          type: 'string',
          enum: ['css', 'xpath'],
          description: 'css or xpath',
        },
        coordinates: {
          type: 'object',
          description: 'Viewport coordinates to hover at (alternative to selector).',
          properties: {
            x: {
              type: 'number',
            },
            y: {
              type: 'number',
            },
          },
          required: ['x', 'y'],
        },
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
        windowId: {
          type: 'number',
          description: 'Window ID (if no tabId).',
        },
        frameId: {
          type: 'number',
          description: 'Frame ID.',
        },
      },
    },
  },
  {
    name: 'chrome_http_rules',
    description:
      'Manage persistent header/redirect rules. Rules are browser-wide and can bypass origin policy; reload pages after changes.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'upsert', 'delete', 'activate', 'set_enabled', 'clear'],
        },
        profileId: {
          type: 'string',
          description: 'Profile id for delete/activate.',
        },
        profile: {
          type: 'object',
          description: 'Profile payload for action="upsert".',
          properties: {
            id: {
              type: 'string',
            },
            name: {
              type: 'string',
            },
            enabled: {
              type: 'boolean',
            },
            request: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  name: {
                    type: 'string',
                  },
                  value: {
                    type: 'string',
                  },
                  operation: {
                    type: 'string',
                    enum: ['set', 'append', 'remove'],
                  },
                  enabled: {
                    type: 'boolean',
                  },
                },
                required: ['name'],
              },
            },
            response: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  name: {
                    type: 'string',
                  },
                  value: {
                    type: 'string',
                  },
                  operation: {
                    type: 'string',
                    enum: ['set', 'append', 'remove'],
                  },
                  enabled: {
                    type: 'boolean',
                  },
                },
                required: ['name'],
              },
            },
            redirects: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  pattern: {
                    type: 'string',
                  },
                  replacement: {
                    type: 'string',
                  },
                  enabled: {
                    type: 'boolean',
                  },
                },
                required: ['pattern', 'replacement'],
              },
            },
            urlFilter: {
              type: 'string',
            },
            excludeDomains: {
              type: 'array',
              items: {
                type: 'string',
              },
            },
            resourceTypes: {
              type: 'array',
              items: {
                type: 'string',
              },
            },
            groupIds: {
              type: 'array',
              items: {
                type: 'string',
              },
              description: 'Shared site-group ids to scope this profile; empty = all sites.',
            },
            includeLocalhost: {
              type: 'boolean',
            },
          },
        },
        enabled: {
          type: 'boolean',
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'chrome_debugger_breakpoint',
    description:
      'Manage JS breakpoints via CDP: add/remove/list url, script, xhr, dom, event, exception or function breakpoints.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['add', 'remove', 'list'],
        },
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
        type: {
          type: 'string',
          enum: ['url', 'script', 'xhr', 'dom', 'event', 'exception', 'function'],
          description: 'Breakpoint type for add/remove.',
        },
        breakpointId: {
          type: 'string',
          description: 'Breakpoint id for remove.',
        },
        all: {
          type: 'boolean',
          description: 'Remove all breakpoints for the tab.',
        },
        url: {
          type: 'string',
          description: 'URL (url/xhr) or script URL substring.',
        },
        urlRegex: {
          type: 'string',
          description: 'URL regex (type=url).',
        },
        scriptId: {
          type: 'string',
          description: 'Script id (type=script or remove by id).',
        },
        text: {
          type: 'string',
          description: 'Script URL or source text to match (type=script).',
        },
        lineNumber: {
          type: 'number',
          description: '0-based line number.',
        },
        columnNumber: {
          type: 'number',
          description: '0-based column number.',
        },
        condition: {
          type: 'string',
          description: 'Breakpoint condition expression.',
        },
        nodeId: {
          type: 'number',
          description: 'DOM node id (type=dom).',
        },
        selector: {
          type: 'string',
          description: 'CSS selector resolved to nodeId (type=dom).',
        },
        mutationType: {
          type: 'string',
          enum: ['subtree-modified', 'attribute-modified', 'node-removed'],
          description: 'DOM mutation type.',
        },
        eventName: {
          type: 'string',
          description: 'Event name (type=event).',
        },
        targetName: {
          type: 'string',
          description: 'Optional event target name.',
        },
        state: {
          type: 'string',
          enum: ['uncaught', 'all', 'none'],
          description: 'Pause-on-exceptions state.',
        },
        expression: {
          type: 'string',
          description: 'Function expression (type=function).',
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'chrome_debugger_control',
    description:
      'Control paused JS execution via CDP: status, wait for pause, pause, resume, step, or stop (clears breakpoints + resumes).',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['status', 'wait', 'pause', 'resume', 'step_over', 'step_into', 'step_out', 'stop'],
        },
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
        timeoutMs: {
          type: 'number',
          default: 30000,
          description: 'Wait timeout (ms, max 110000).',
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'chrome_debugger_inspect',
    description:
      'Inspect a debugger-paused JS frame: frames, scopes, scope_props, or evaluate in call frame.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['frames', 'scopes', 'scope_props', 'evaluate'],
        },
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
        callFrameId: {
          type: 'string',
          description: 'Paused call frame id (default first frame).',
        },
        frameIndex: {
          type: 'number',
          default: 0,
          description: 'Call frame index (default 0).',
        },
        scopeIndex: {
          type: 'number',
          default: 0,
          description: 'Scope index for scope_props.',
        },
        objectId: {
          type: 'string',
          description: 'Remote objectId for scope_props.',
        },
        expression: {
          type: 'string',
          description: 'JS expression for evaluate.',
        },
        returnByValue: {
          type: 'boolean',
          default: false,
        },
        awaitPromise: {
          type: 'boolean',
          default: false,
          description:
            'Return a fulfilled promise result (pending awaits stay pending while paused).',
        },
        throwOnSideEffect: { type: 'boolean', default: false },
        silent: { type: 'boolean', default: false },
        generatePreview: { type: 'boolean', default: true },
        includeCommandLineAPI: { type: 'boolean', default: false },
        objectGroup: { type: 'string' },
        ownProperties: { type: 'boolean', default: true },
        offset: {
          type: 'number',
          default: 0,
        },
        limit: {
          type: 'number',
          default: 50,
          description: 'Max properties/frames returned.',
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'chrome_debugger_script',
    description:
      'List, regex-search or read parsed JS sources by scriptId/url; search returns line/column matches. Attaches the CDP debugger.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'search', 'get'],
        },
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
        urlContains: {
          type: 'string',
          description: 'Filter scripts by URL substring (or regex).',
        },
        regex: {
          type: 'boolean',
          default: false,
          description: 'Treat urlContains as regex.',
        },
        scriptId: {
          type: 'string',
          description: 'Restrict to / read this scriptId.',
        },
        url: {
          type: 'string',
          description: 'Script URL (exact or substring) for get.',
        },
        query: {
          type: 'string',
          description: 'Regex (or literal) source search query.',
        },
        literal: {
          type: 'boolean',
          default: false,
          description: 'Treat query as literal text.',
        },
        ignoreCase: {
          type: 'boolean',
          default: false,
        },
        urlRegex: {
          type: 'boolean',
          default: false,
          description: 'Treat urlContains as regex in search.',
        },
        offset: {
          type: 'number',
          default: 0,
        },
        limit: {
          type: 'number',
          default: 50,
          description: 'Max results (list/search).',
        },
        maxMatches: {
          type: 'number',
          default: 2000,
          description: 'Max matches scanned per search.',
        },
        maxBytes: {
          type: 'number',
          default: 204800,
          description: 'Max source bytes returned by get.',
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'chrome_debugger_save_script',
    description:
      'Save a script source (scriptId or url) to a file via bridge uploads or downloads; format=true beautifies.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
        scriptId: {
          type: 'string',
          description: 'Script id to save.',
        },
        url: {
          type: 'string',
          description: 'Script URL (exact or substring) to save.',
        },
        format: {
          type: 'boolean',
          default: false,
          description: 'Beautify source before saving (lightweight formatter).',
        },
        indentSize: {
          type: 'number',
          default: 2,
        },
        fileName: {
          type: 'string',
          description: 'Basename for the saved file (optional).',
        },
      },
    },
  },
  {
    name: 'chrome_init_script',
    description:
      'Add, remove or list scripts that run before page load in a tab. Applies on the next navigation.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['add', 'remove', 'list'],
        },
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
        id: {
          type: 'string',
          description: 'Script id for action="remove".',
        },
        script: {
          type: 'string',
          description: 'Script source for action=add.',
        },
        world: {
          type: 'string',
          enum: ['MAIN', 'ISOLATED'],
          default: 'MAIN',
          description: 'Execution world (default MAIN).',
        },
        runImmediately: {
          type: 'boolean',
          default: false,
          description: 'Also run in existing contexts immediately.',
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'chrome_javascript',
    description: 'Execute JavaScript in a tab (trusted code only); output is truncated.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      properties: {
        code: {
          type: 'string',
          description: 'Code to run in an async function body.',
        },
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
        frameId: {
          type: 'number',
          description: 'Frame ID.',
        },
        timeoutMs: {
          type: 'number',
          description: 'Execution timeout in milliseconds (default: 15000).',
        },
        maxOutputBytes: {
          type: 'number',
          description: 'Max output bytes (default: 51200).',
        },
      },
      required: ['code'],
    },
  },
  {
    name: 'chrome_keyboard',
    description:
      'Send keys, chords or text to the page or a focused element. Does not focus the browser window.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      properties: {
        keys: {
          type: 'string',
          description: 'Keys, chords, or text; comma-separated for sequences.',
        },
        selector: {
          type: 'string',
          description: 'CSS selector or XPath for the target element.',
        },
        selectorType: {
          type: 'string',
          enum: ['css', 'xpath'],
          description: 'css or xpath',
        },
        delay: {
          type: 'number',
          description: 'Delay between keystrokes in milliseconds (default: 50).',
        },
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
        windowId: {
          type: 'number',
          description: 'Window ID (if no tabId).',
        },
        frameId: {
          type: 'number',
          description: 'Frame ID.',
        },
      },
      required: ['keys'],
    },
  },
  {
    name: 'chrome_list_instances',
    description: 'List connected instances; pass their instanceId to target one.',
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'chrome_navigate',
    description:
      'Navigate to a URL, go back/forward, or refresh the tab. Silent by default; pass takeover:true to activate the tab and focus the window.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'URL, or back/forward for history.',
        },
        newWindow: {
          type: 'boolean',
          description: 'Create a new window. Default: false.',
        },
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
        windowId: {
          type: 'number',
          description: 'Window ID (if no tabId).',
        },
        background: {
          type: 'boolean',
          description: 'Silent; never focus.',
        },
        takeover: {
          type: 'boolean',
          description: 'Allow focus (default: policy).',
        },
        width: {
          type: 'number',
          description: 'Window width.',
        },
        height: {
          type: 'number',
          description: 'Window height.',
        },
        refresh: {
          type: 'boolean',
          description: 'Refresh the active tab instead of navigating.',
        },
      },
    },
  },
  {
    name: 'chrome_network_capture',
    description:
      'Start/stop network capture, or export_har/import_har (HAR 1.2). Default webRequest; needResponseBody or WS options (includeWebSockets:true, analyze_ws, fullFrames, ws_analysis_*) use the Debugger API (may conflict with DevTools). WS frames are debugger-only; captures initiators, GraphQL and WS analysis.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['start', 'stop', 'export_har', 'import_har'],
        },
        needResponseBody: {
          type: 'boolean',
          description: 'Capture response bodies via the Debugger API.',
        },
        url: {
          type: 'string',
          description: 'URL to capture; defaults to the active tab.',
        },
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
        maxCaptureTime: {
          type: 'number',
          description: 'Maximum capture time in milliseconds (default: 180000)',
        },
        inactivityTimeout: {
          type: 'number',
          description: 'Stop after inactivity in milliseconds (default: 60000). Set 0 to disable.',
        },
        includeStatic: {
          type: 'boolean',
          description: 'Include static resources like images/scripts/styles (default: false)',
        },
        maxBodyBytes: {
          type: 'number',
          default: 8192,
          description: 'Max bytes per captured body.',
        },
        maxTotalBytes: {
          type: 'number',
          default: 262144,
          description: 'Max total captured body bytes.',
        },
        fullBodies: {
          type: 'boolean',
          default: false,
          description: 'Return full bodies, overriding limits.',
        },
        includeWebSockets: {
          type: 'boolean',
          default: true,
          description:
            'Capture WebSocket sessions and frames. Setting true auto-selects the debugger backend; webRequest cannot observe frames.',
        },
        maxFrameBytes: {
          type: 'number',
          default: 2048,
          description:
            'Per-frame retained text payload cap in bytes. Auto-selects the debugger backend.',
        },
        maxTotalFrameBytes: {
          type: 'number',
          default: 262144,
          description:
            'Total retained WebSocket payload cap in bytes for the capture. Auto-selects the debugger backend.',
        },
        fullFrames: {
          type: 'boolean',
          default: false,
          description:
            'Keep full text/binary frames (bounded by maxTotalFrameBytes). Auto-selects the debugger backend.',
        },
        analyze_ws: {
          type: 'boolean',
          default: false,
          description:
            'Add WebSocket payload pattern/JSON-field analysis. Auto-selects the debugger backend.',
        },
        ws_analysis_filter: {
          type: 'string',
          description:
            'Substring or /regex/ payload filter for WS analysis. Auto-selects the debugger backend.',
        },
        ws_analysis_limit: {
          type: 'number',
          default: 20,
          description: 'Max WS analysis pattern groups. Auto-selects the debugger backend.',
        },
        har: {
          type: 'object',
          additionalProperties: true,
          description: 'import_har: inline HAR 1.2 object (max 5 MB).',
        },
        filePath: {
          type: 'string',
          description: 'import_har: bridge-allowlisted HAR path.',
        },
        fileUrl: {
          type: 'string',
          description: 'import_har: HTTPS URL downloaded into bridge uploads first.',
        },
        ...fieldPathFilters(),
      },
      required: ['action'],
    },
  },
  {
    name: 'chrome_network_mock',
    description:
      'Add, remove, clear or list CDP network mocks for a tab. Rules persist until cleared or the worker restarts.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['add', 'remove', 'clear', 'list'],
        },
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
        id: {
          type: 'string',
          description: 'Rule id for action="remove".',
        },
        urlContains: {
          type: 'string',
          description: 'URL substring or regex to match.',
        },
        regex: {
          type: 'boolean',
          description: 'Treat urlContains as regex.',
        },
        method: {
          type: 'string',
          description: 'HTTP method filter.',
        },
        resourceType: {
          type: 'string',
          description: 'CDP resource type filter.',
        },
        abort: {
          type: 'boolean',
          description: 'Fail the request instead of fulfilling it (default: false).',
        },
        status: {
          type: 'number',
          description: 'Response status code (default: 200).',
        },
        headers: {
          type: 'object',
          description: 'Response headers as a name/value object.',
        },
        body: {
          type: 'string',
          description: 'Response body text.',
        },
        delayMs: {
          type: 'number',
          description: 'Response delay in ms.',
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'chrome_network_request',
    description:
      'Send an HTTP request from the browser with its cookies and context. State-changing requests are destructive.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'URL.',
        },
        method: {
          type: 'string',
          description: 'HTTP method to use (default: GET)',
        },
        headers: {
          type: 'object',
          description: 'Headers to include in the request',
        },
        body: {
          type: 'string',
          description: 'Body of the request (for POST, PUT, etc.)',
        },
        timeout: {
          type: 'number',
          description: 'Timeout in milliseconds (default: 30000)',
        },
        formData: {
          type: 'object',
          description: 'Multipart form descriptor; overrides body.',
        },
        maxResponseBytes: {
          type: 'number',
          default: 65536,
          description: 'Max response bytes to return.',
        },
        fullResponse: {
          type: 'boolean',
          default: false,
          description: 'Return the full response body.',
        },
        ...fieldPathFilters(),
      },
      required: ['url'],
    },
  },
  {
    name: 'chrome_print_pdf',
    description: 'Render a tab to PDF and return base64 or save it as a download.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
        windowId: {
          type: 'number',
          description: 'Window ID (if no tabId).',
        },
        filePath: {
          type: 'string',
          description: 'Download filename, e.g. "page.pdf". Omit to return base64 only.',
        },
        landscape: {
          type: 'boolean',
          description: 'Landscape orientation. Default: false.',
        },
        printBackground: {
          type: 'boolean',
          description: 'Print background graphics. Default: true.',
        },
        paperWidth: {
          type: 'number',
          description: 'Paper width in inches (default: 8.27 = A4).',
        },
        paperHeight: {
          type: 'number',
          description: 'Paper height in inches (default: 11.69 = A4).',
        },
        scale: {
          type: 'number',
          description: 'Page scale (default: 1).',
        },
        marginTop: {
          type: 'number',
          description: 'Top margin in inches (default: 0.4).',
        },
        marginBottom: {
          type: 'number',
          description: 'Bottom margin in inches (default: 0.4).',
        },
        marginLeft: {
          type: 'number',
          description: 'Left margin in inches (default: 0.4).',
        },
        marginRight: {
          type: 'number',
          description: 'Right margin in inches (default: 0.4).',
        },
        returnBase64: {
          type: 'boolean',
          description: 'Include the PDF bytes as base64 in the result. Default: false.',
        },
      },
    },
  },
  {
    name: 'chrome_page_audit',
    description:
      'Audit a page: accessibility (axe-core or lite), QA report (markdown/json), DOM snapshot/diff, iframe frames, keyboard focus order, or collect matched nodes. Read-only except focus.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['a11y', 'report', 'snapshot', 'diff', 'frames', 'collect', 'focus'],
          default: 'a11y',
        },
        engine: {
          type: 'string',
          enum: ['axe', 'lite'],
          default: 'axe',
          description: 'a11y/report engine: axe (WCAG 2.1 A/AA) or lite; default axe.',
        },
        format: {
          type: 'string',
          enum: ['markdown', 'json'],
          default: 'markdown',
          description: 'report output format.',
        },
        scope: {
          type: 'string',
          description: 'CSS selector limiting the audited subtree.',
        },
        maxIssues: {
          type: 'number',
          default: 200,
          description: 'Max issues returned (1-500).',
        },
        includeContrast: {
          type: 'boolean',
          default: false,
          description: 'Sample visible text contrast (WCAG AA).',
        },
        maxNodes: {
          type: 'number',
          description: 'Max snapshot nodes (1-20000); focus: candidates (default 200, max 1000).',
        },
        name: {
          type: 'string',
          description: 'Snapshot name; defaults to the generated id.',
        },
        snapshotId: {
          type: 'string',
          description: 'Snapshot id or name for diff (default: latest).',
        },
        targetSnapshotId: {
          type: 'string',
          description: 'Second snapshot id or name; omit to diff against the current DOM.',
        },
        selector: {
          type: 'string',
          description: 'collect: selector.',
        },
        role: {
          type: 'string',
          description: 'collect: role.',
        },
        nameContains: {
          type: 'string',
          description: 'collect: name substring.',
        },
        within: {
          type: 'string',
          description: 'collect: scope selector.',
        },
        fields: {
          type: 'array',
          maxItems: 20,
          items: { type: 'string' },
          description:
            'collect: per-node fields text|value|name|role|tag|selector|href|state|geometry|attr:<name>|style:<property>.',
        },
        limit: {
          type: 'number',
          default: 100,
          minimum: 1,
          maximum: 500,
          description: 'collect: max nodes returned (1-500).',
        },
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
        frameId: {
          type: 'number',
          description: 'Frame ID.',
        },
        ...fieldPathFilters(),
      },
    },
  },
  {
    name: 'chrome_proxy',
    description:
      'Configure proxy servers and routing rules. Loopback bypasses the proxy; mutations are denied while origin rules are active.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['status', 'set', 'clear', 'test'],
        },
        enabled: {
          type: 'boolean',
          description: 'Enable the proxy.',
        },
        profileId: {
          type: 'string',
          description: 'Default proxy server id.',
        },
        profile: {
          type: 'object',
          properties: {
            id: {
              type: 'string',
            },
            name: {
              type: 'string',
            },
            type: {
              type: 'string',
              enum: ['http', 'https', 'socks4', 'socks5'],
            },
            host: {
              type: 'string',
            },
            port: {
              type: 'number',
            },
            username: {
              type: 'string',
            },
            password: {
              type: 'string',
            },
          },
          required: ['host', 'port'],
        },
        rules: {
          type: 'array',
          description: 'Ordered routing rules; first match wins.',
          items: {
            type: 'object',
            properties: {
              id: {
                type: 'string',
              },
              name: {
                type: 'string',
              },
              enabled: {
                type: 'boolean',
                description: 'Enable the proxy.',
              },
              targets: {
                type: 'array',
                items: {
                  type: 'string',
                },
              },
              action: {
                type: 'string',
                enum: ['direct', 'proxy'],
              },
              profileId: {
                type: 'string',
                description: 'Proxy server for action="proxy"; omitted = default server.',
              },
            },
            required: ['targets', 'action'],
          },
        },
        includeSettings: {
          type: 'boolean',
          default: false,
          description: 'Include full proxy settings in the result.',
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'chrome_read_page',
    description:
      'Read visible elements as an accessibility tree with refs for click/fill; interactive-only optional.',
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      properties: {
        filter: {
          type: 'string',
          description: 'Filter: interactive (default: all visible).',
        },
        depth: {
          type: 'number',
          description: 'Max DOM depth.',
        },
        refId: {
          type: 'string',
          description: 'Subtree ref from a recent chrome_read_page call.',
        },
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
        windowId: {
          type: 'number',
          description: 'Window ID (if no tabId).',
        },
        frameId: {
          type: 'number',
          description: 'Frame ID.',
        },
        maxLines: {
          type: 'number',
          default: 300,
          description: 'Max lines to return (0 = all).',
        },
        offset: {
          type: 'number',
          default: 0,
          description: 'Start line offset.',
        },
        full: {
          type: 'boolean',
          default: false,
          description: 'Return all lines, overriding maxLines.',
        },
        ...fieldPathFilters(),
      },
    },
  },
  {
    name: 'chrome_request_element_selection',
    description:
      'Ask the user to pick elements when automation cannot. Returns refs usable by click and fill tools.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        requests: {
          type: 'array',
          description: 'Selection requests; one picked element each.',
          minItems: 1,
          items: {
            type: 'object',
            properties: {
              id: {
                type: 'string',
                description: 'Optional request id.',
              },
              name: {
                type: 'string',
                description: 'Label for the element to pick.',
              },
              description: {
                type: 'string',
                description: 'Longer instruction for the user.',
              },
            },
            required: ['name'],
          },
        },
        timeoutMs: {
          type: 'number',
          description: 'Selection timeout in ms (default: 180000).',
        },
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
        windowId: {
          type: 'number',
          description: 'Window ID (if no tabId).',
        },
      },
      required: ['requests'],
    },
  },
  {
    name: 'chrome_screenshot',
    description:
      'Canonical screenshot entry for any page, element, or full-page image capture. Prefer it over page JS canvas/blob/data-URL download workarounds or clicking page "save image" controls. Returns an image block by default; savePng is opt-in (default false), only when the user wants a file saved on disk. Silent by default.',
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'Name for the saved screenshot',
        },
        selector: {
          type: 'string',
          description: 'CSS selector for element to screenshot',
        },
        device: {
          type: 'string',
          enum: [...DEVICE_PRESET_IDS],
          description: 'Apply this device preset, then restore prior emulation.',
        },
        devices: {
          type: 'array',
          maxItems: 6,
          items: {
            type: 'string',
            enum: [...DEVICE_PRESET_IDS],
          },
          description: 'Capture one image per device preset (max 6, serial).',
        },
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
        windowId: {
          type: 'number',
          description: 'Window ID (if no tabId).',
        },
        background: {
          type: 'boolean',
          description: 'Silent; never focus.',
        },
        width: {
          type: 'number',
          description: 'Width in pixels (default: 800)',
        },
        height: {
          type: 'number',
          description: 'Height in pixels (default: 600)',
        },
        storeBase64: {
          type: 'boolean',
          default: true,
          description:
            'Return the image block; false omits it (combine with savePng:true for file-only).',
        },
        fullPage: {
          type: 'boolean',
          default: false,
          description:
            'Capture the whole scrollable page instead of the viewport. Ignored when selector is set (selector wins).',
        },
        savePng: {
          type: 'boolean',
          default: false,
          description:
            'Opt-in; default false. Save the encoded image (PNG or JPEG matching the response) to disk via chrome.downloads.',
        },
        format: {
          type: 'string',
          enum: ['png', 'jpeg'],
          description:
            'Image format. Defaults to jpeg when storeBase64 is true (the default); png when storeBase64 is false.',
        },
        quality: {
          type: 'number',
          minimum: 1,
          maximum: 100,
          description: 'JPEG quality 1-100 (jpeg only; ignored for png).',
        },
        includeTextBase64: {
          type: 'boolean',
          default: false,
          description: 'Also put base64 in a text block; default image block only.',
        },
        annotate: {
          type: 'boolean',
          default: false,
          description: 'Annotate interactive elements with numbered boxes (viewport only; max 40).',
        },
      },
    },
  },
  {
    name: 'chrome_scroll',
    description: 'Scroll to a position, by a delta, or bring an element into view.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        selector: {
          type: 'string',
          description: 'Scroll this element into view (box: center).',
        },
        x: {
          type: 'number',
          description: 'Absolute horizontal scroll position.',
        },
        y: {
          type: 'number',
          description: 'Absolute vertical scroll position.',
        },
        deltaX: {
          type: 'number',
          description: 'Relative horizontal scroll delta.',
        },
        deltaY: {
          type: 'number',
          description: 'Relative vertical scroll delta.',
        },
        behavior: {
          type: 'string',
          enum: ['auto', 'smooth', 'instant'],
          description: 'Scroll behavior (default: instant).',
        },
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
        windowId: {
          type: 'number',
          description: 'Window ID (if no tabId).',
        },
      },
    },
  },
  {
    name: 'chrome_storage',
    description: 'Inspect/edit localStorage, sessionStorage or IndexedDB for a tab.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'get', 'set', 'remove', 'clear', 'export', 'import'],
          default: 'list',
        },
        scope: {
          type: 'string',
          enum: ['local', 'session', 'indexeddb'],
          description: 'Storage scope.',
        },
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
        frameId: {
          type: 'number',
          description: 'Frame ID.',
        },
        keys: {
          type: 'array',
          items: { type: 'string' },
          description: 'Keys to read/remove.',
        },
        key: {
          type: ['string', 'number'],
          description: 'Single key.',
        },
        value: {
          type: 'string',
          description: 'Value to set.',
        },
        entries: {
          type: 'object',
          description: 'Key->value map.',
        },
        database: {
          type: 'string',
          description: 'DB name.',
        },
        store: {
          type: 'string',
          description: 'Store name.',
        },
        limit: {
          type: 'number',
          description: 'Max items.',
        },
        offset: {
          type: 'number',
          description: 'Skip items.',
        },
        includeValues: {
          type: 'boolean',
          description: 'Full values.',
        },
        confirm: {
          type: 'boolean',
          description: 'Destructive confirm.',
        },
        ...fieldPathFilters(),
      },
    },
  },
  {
    name: 'chrome_switch_tab',
    description: 'Switch the active tab. Requires takeover because it changes the active tab.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
        windowId: {
          type: 'number',
          description: 'Window ID (if no tabId).',
        },
        takeover: {
          type: 'boolean',
          description: 'Allow focus (default: policy).',
        },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'chrome_upload_file',
    description: 'Upload a local or downloaded file into a file input.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
        windowId: {
          type: 'number',
          description: 'Window ID (if no tabId).',
        },
        frameId: {
          type: 'number',
          description: 'Frame ID.',
        },
        selector: {
          type: 'string',
          description: 'CSS selector for the file input.',
        },
        filePath: {
          type: 'string',
          description: 'Local file path to upload',
        },
        fileUrl: {
          type: 'string',
          description: 'URL to download file from before uploading',
        },
        base64Data: {
          type: 'string',
          description: 'Base64 encoded file data to upload',
        },
        fileName: {
          type: 'string',
          description: 'Optional filename when using base64 or URL (default: "uploaded-file")',
        },
        multiple: {
          type: 'boolean',
          description: 'Whether the input accepts multiple files (default: false)',
        },
      },
      required: ['selector'],
    },
  },
  {
    name: 'chrome_user_agent',
    description:
      'Manage persistent UA overrides globally or per site. Survives restarts; reload pages after changes.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['get', 'set', 'clear', 'list_presets'],
        },
        scope: {
          type: 'string',
          enum: ['global', 'site'],
        },
        host: {
          type: 'string',
          description: 'Site host (scope=site).',
        },
        groupId: {
          type: 'string',
          description: 'Group id for clear.',
        },
        groupName: {
          type: 'string',
          description: 'New group name.',
        },
        ua: {
          type: 'string',
          description: 'UA string for set.',
        },
        presetId: {
          type: 'string',
          description: 'Preset id for set (instead of ua).',
        },
        patchNavigator: {
          type: 'boolean',
          description: 'Patch navigator.* too.',
        },
        query: {
          type: 'string',
          description: 'list_presets filter.',
        },
        platform: {
          type: 'string',
          description: 'list_presets platform filter.',
        },
        limit: {
          type: 'number',
          description: 'Preset limit (default 50).',
        },
        offset: {
          type: 'number',
          description: 'list_presets offset.',
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'chrome_user_scripts',
    description:
      'Manage user scripts (用户脚本); import/export Tampermonkey-compatible .user.js. Destructive; match URLs are subject to the origin policy.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'status',
            'list',
            'get',
            'save',
            'delete',
            'set_enabled',
            'reorder',
            'run',
            'import',
            'export',
          ],
          default: 'list',
        },
        id: {
          type: 'string',
          description: 'Script id.',
        },
        includeCode: {
          type: 'boolean',
          description: 'list only: include each script code (default false).',
        },
        enabled: {
          type: 'boolean',
          description: 'set_enabled target state.',
        },
        ids: {
          type: 'array',
          items: {
            type: 'string',
          },
          description: 'reorder: script ids in the desired order.',
        },
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
        text: {
          type: 'string',
          description: 'import: .user.js file content.',
        },
        files: {
          type: 'array',
          items: {
            type: 'string',
          },
          description: 'import: .user.js file contents.',
        },
        fileNames: {
          type: 'array',
          items: {
            type: 'string',
          },
          description: 'File names for files[].',
        },
        script: {
          type: 'object',
          description: 'Full UserScript object.',
          properties: {
            name: {
              type: 'string',
            },
            enabled: {
              type: 'boolean',
            },
            order: {
              type: 'number',
            },
            runAt: {
              type: 'string',
              enum: ['document_start', 'document_end', 'document_idle'],
            },
            matchType: {
              type: 'string',
              enum: ['pattern', 'contains', 'regex', 'manual'],
            },
            matchValue: {
              type: 'string',
              description: 'URL condition (pattern/contains).',
            },
            code: {
              type: 'string',
            },
            namespace: {
              type: 'string',
            },
            version: {
              type: 'string',
            },
            description: {
              type: 'string',
            },
            author: {
              type: 'string',
            },
            homepage: {
              type: 'string',
            },
            includes: {
              type: 'array',
              items: {
                type: 'string',
              },
            },
            excludes: {
              type: 'array',
              items: {
                type: 'string',
              },
            },
            grants: {
              type: 'array',
              items: {
                type: 'string',
              },
            },
            connects: {
              type: 'array',
              items: {
                type: 'string',
              },
            },
            requires: {
              type: 'array',
              items: {
                type: 'string',
              },
            },
            allFrames: {
              type: 'boolean',
            },
          },
        },
      },
    },
  },
  {
    name: 'chrome_wait_for',
    description: 'Wait for a selector, text, URL change or tab load without stealing focus.',
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        selector: {
          type: 'string',
          description: 'CSS selector to wait for (visible in the DOM).',
        },
        text: {
          type: 'string',
          description: 'Text to wait for in document.body.innerText.',
        },
        urlContains: {
          type: 'string',
          description: 'Wait until the tab URL contains this substring.',
        },
        navigation: {
          type: 'boolean',
          description: 'Wait until the tab finishes loading (status=complete). Default: false.',
        },
        timeoutMs: {
          type: 'number',
          description: 'Timeout in milliseconds (default: 10000, max: 120000).',
        },
        intervalMs: {
          type: 'number',
          description: 'Polling interval in milliseconds (default: 200).',
        },
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
        windowId: {
          type: 'number',
          description: 'Window ID (if no tabId).',
        },
      },
    },
  },
  {
    name: 'chrome_web_editor',
    description:
      'Toggle the in-page editor overlay (网页编辑) to edit text/styles and inspect elements.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['status', 'toggle'],
          default: 'status',
        },
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
      },
    },
  },
  {
    name: 'chrome_webrtc',
    description: 'Configure WebRTC IP-leak protection and optional device-enumeration blocking.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['status', 'set'],
        },
        enabled: {
          type: 'boolean',
        },
        policy: {
          type: 'string',
          enum: ['default', 'default_public_interface_only', 'disable_non_proxied_udp'],
        },
        blockSupport: {
          type: 'boolean',
          description: 'Hide RTCPeerConnection/getUserMedia.',
        },
        blockEnumeration: {
          type: 'boolean',
        },
        blockAdditional: {
          type: 'boolean',
          description: 'Hide additional RTC globals.',
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'chrome_window',
    description:
      'Create, resize, move, focus or close browser windows. Silent by default; closing a window is destructive.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['create', 'resize', 'move', 'focus', 'minimize', 'maximize', 'restore', 'close'],
        },
        windowId: {
          type: 'number',
          description: 'Target window ID (required except create).',
        },
        url: {
          type: 'string',
          description: 'URL to open after creating the window.',
        },
        width: {
          type: 'number',
          description: 'Window width in pixels.',
        },
        height: {
          type: 'number',
          description: 'Window height in pixels.',
        },
        left: {
          type: 'number',
          description: 'Window left position in pixels.',
        },
        top: {
          type: 'number',
          description: 'Window top position in pixels.',
        },
        focused: {
          type: 'boolean',
          description: 'Focus override for create/focus.',
        },
        state: {
          type: 'string',
          enum: ['normal', 'minimized', 'maximized', 'fullscreen'],
          description: 'Window state for resize/restore.',
        },
        takeover: {
          type: 'boolean',
          description: 'Allow focus (default: policy).',
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'get_windows_and_tabs',
    description: 'List currently open browser windows and tabs.',
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'number',
          default: 100,
          description: 'Max tab entries to return.',
        },
        includeTitles: {
          type: 'boolean',
          default: true,
          description: 'Include tab titles.',
        },
        full: {
          type: 'boolean',
          default: false,
          description: 'Return full tab metadata.',
        },
      },
    },
  },
  {
    name: 'performance_analyze_insight',
    description:
      'Summarize the last performance trace. For deep CWV or breakdown analysis, use Chrome DevTools.',
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        insightName: {
          type: 'string',
          description:
            'Optional insight keyword (long/task, lcp, or cls/shift/layout) for focused trace analysis.',
        },
        timeoutMs: {
          type: 'number',
          description:
            'Timeout for deep analysis via native host (milliseconds). Default 60000. Increase for large traces.',
        },
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
      },
    },
  },
  {
    name: 'performance_start_trace',
    description:
      'Start a performance trace on a tab, optionally reloading and auto-stopping. Use performance_stop_trace to finish.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        reload: {
          type: 'boolean',
          description: 'Reload the page before tracing (ignore cache).',
        },
        autoStop: {
          type: 'boolean',
          description: 'Auto-stop when true (default false).',
        },
        durationMs: {
          type: 'number',
          description: 'Auto-stop duration in milliseconds when autoStop is true (default 5000).',
        },
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
      },
    },
  },
  {
    name: 'performance_stop_trace',
    description:
      'Stop a performance trace and optionally save it to Downloads. Without tabId, stops the only recording trace.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        saveToDownloads: {
          type: 'boolean',
          description: 'Also save the trace to Downloads (default: false).',
        },
        filenamePrefix: {
          type: 'string',
          description: 'Optional filename prefix for the downloaded trace JSON.',
        },
        tabId: {
          type: 'number',
          description: 'Tab ID (active default; set if silent).',
        },
      },
    },
  },
];

/**
 * Input schema for the generic `record_replay_flow_run` tool. The tool is not
 * part of TOOL_SCHEMAS today (dynamic `flow.<slug>` tools wrap it), but the
 * schema is exported so handlers and dynamic flow tools share one definition.
 */
export const RECORD_REPLAY_FLOW_RUN_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    flowId: { type: 'string', description: 'Flow ID to run.' },
    args: { type: 'object', description: 'Variable values for the flow.' },
    tabTarget: { type: 'string', enum: ['current', 'new'], default: 'current' },
    refresh: { type: 'boolean', default: false },
    captureNetwork: { type: 'boolean', default: false },
    returnLogs: { type: 'boolean', default: false },
    includeFailureScreenshot: {
      type: 'boolean',
      default: false,
      description: 'Screenshot on failure.',
    },
    timeoutMs: { type: 'number', minimum: 0 },
    startUrl: { type: 'string', description: 'Open this URL before running.' },
  },
  required: ['flowId'],
};

/** Run options forwarded by every dynamic `flow.<slug>` tool. */
export const RECORD_REPLAY_FLOW_RUN_OPTION_DEFAULTS = {
  tabTarget: {
    type: 'string',
    enum: ['current', 'new'],
    default: 'current',
  },
  refresh: { type: 'boolean', default: false },
  captureNetwork: { type: 'boolean', default: false },
  returnLogs: { type: 'boolean', default: false },
  includeFailureScreenshot: {
    type: 'boolean',
    default: false,
    description: 'Screenshot on failure.',
  },
  timeoutMs: { type: 'number', minimum: 0 },
} as const;
