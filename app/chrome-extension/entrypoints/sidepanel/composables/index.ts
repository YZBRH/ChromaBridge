/**
 * Sidepanel composables.
 *
 * The extension is a pure MCP browser-tool provider; LLM/agent chat lives in
 * the MCP client, not here.
 */
export { useAgentTheme, preloadAgentTheme, THEME_LABELS, THEME_MODE_LABELS } from './useAgentTheme';
export type { AgentThemeId, AgentThemeMode, UseAgentTheme } from './useAgentTheme';

// RR V3 Composables
export { useRRV3Rpc } from './useRRV3Rpc';
export { useRRV3Debugger } from './useRRV3Debugger';
export type { UseRRV3Rpc, UseRRV3RpcOptions, RpcRequestOptions } from './useRRV3Rpc';
export type { UseRRV3Debugger, UseRRV3DebuggerOptions } from './useRRV3Debugger';

// Textarea Auto-Resize
export { useTextareaAutoResize } from './useTextareaAutoResize';
export type {
  UseTextareaAutoResizeOptions,
  UseTextareaAutoResizeReturn,
} from './useTextareaAutoResize';
