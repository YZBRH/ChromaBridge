import { TOOL_NAMES } from './tools';

/**
 * Tool exposure profile. `full` exposes every registered tool; `minimal` and
 * `core` expose a curated subset via {@link TOOL_PROFILES}.
 */
export type ToolProfile = 'minimal' | 'core' | 'full';

const MINIMAL_TOOLS: string[] = [
  TOOL_NAMES.BROWSER.GET_WINDOWS_AND_TABS,
  TOOL_NAMES.BROWSER.LIST_INSTANCES,
  TOOL_NAMES.BROWSER.NAVIGATE,
  TOOL_NAMES.BROWSER.READ_PAGE,
  TOOL_NAMES.BROWSER.CLICK,
  TOOL_NAMES.BROWSER.FILL,
  TOOL_NAMES.BROWSER.SCREENSHOT,
  TOOL_NAMES.BROWSER.WAIT_FOR,
  TOOL_NAMES.BROWSER.JAVASCRIPT,
];

const CORE_TOOLS: string[] = [
  ...MINIMAL_TOOLS,
  TOOL_NAMES.BROWSER.BACKGROUND_BROWSER,
  TOOL_NAMES.BROWSER.SWITCH_TAB,
  TOOL_NAMES.BROWSER.CLOSE_TABS,
  TOOL_NAMES.BROWSER.WEB_FETCHER,
  TOOL_NAMES.BROWSER.FILL_FORM,
  TOOL_NAMES.BROWSER.KEYBOARD,
  TOOL_NAMES.BROWSER.HOVER,
  TOOL_NAMES.BROWSER.SCROLL,
  TOOL_NAMES.BROWSER.COMPUTER,
  TOOL_NAMES.BROWSER.CONSOLE,
  TOOL_NAMES.BROWSER.COOKIES,
  TOOL_NAMES.BROWSER.PRINT_PDF,
  TOOL_NAMES.BROWSER.HANDLE_DIALOG,
  TOOL_NAMES.BROWSER.FILE_UPLOAD,
  TOOL_NAMES.BROWSER.PAGE_AUDIT,
  TOOL_NAMES.BROWSER.DEBUGGER_BREAKPOINT,
  TOOL_NAMES.BROWSER.DEBUGGER_CONTROL,
  TOOL_NAMES.BROWSER.DEBUGGER_INSPECT,
];

/** Tool name allow-lists for the non-`full` profiles. */
export const TOOL_PROFILES: Record<Exclude<ToolProfile, 'full'>, string[]> = {
  minimal: MINIMAL_TOOLS,
  core: CORE_TOOLS,
};

/**
 * Normalize an arbitrary configuration value to a known {@link ToolProfile}.
 * Matching is case-insensitive; anything unrecognised falls back to `full`.
 */
export function resolveToolProfile(value: unknown): ToolProfile {
  if (typeof value !== 'string') return 'full';
  switch (value.trim().toLowerCase()) {
    case 'minimal':
      return 'minimal';
    case 'core':
      return 'core';
    case 'full':
      return 'full';
    default:
      return 'full';
  }
}

/**
 * Whether a tool is exposed under the given profile. `full` exposes
 * everything; `flow.*` tools are always limited to `full`.
 */
export function isToolInProfile(toolName: string, profile: ToolProfile): boolean {
  if (profile === 'full') return true;
  if (toolName.startsWith('flow.')) return false;
  return TOOL_PROFILES[profile].includes(toolName);
}

/**
 * Return a new array of tools stably sorted by `name` (ties keep their
 * original relative order). The input array is not mutated.
 */
export function sortToolsAlphabetically<T extends { name: string }>(tools: T[]): T[] {
  return tools
    .map((tool, index) => ({ tool, index }))
    .sort((a, b) => {
      if (a.tool.name < b.tool.name) return -1;
      if (a.tool.name > b.tool.name) return 1;
      return a.index - b.index;
    })
    .map((entry) => entry.tool);
}
