import type {
  CallToolResult,
  TextContent,
  ImageContent,
  EmbeddedResource,
} from '@modelcontextprotocol/sdk/types.js';

export interface ToolResult extends CallToolResult {
  content: (TextContent | ImageContent | EmbeddedResource)[];
  isError: boolean;
}

export interface ToolExecutor {
  execute(args: any): Promise<ToolResult>;
}

export const createErrorResponse = (
  message: string = 'Unknown error, please try again',
): ToolResult => {
  return {
    content: [
      {
        type: 'text',
        text: message,
      },
    ],
    isError: true,
  };
};

/**
 * Legacy compatibility switch for tools that used to duplicate base64 payloads
 * in their text block. Setting CHROME_MCP_LEGACY_BASE64_TEXT=1 restores the
 * duplicate for older clients.
 */
export function isLegacyBase64TextEnabled(): boolean {
  try {
    const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
    const raw = proc?.env?.CHROME_MCP_LEGACY_BASE64_TEXT;
    return raw === '1' || String(raw).toLowerCase() === 'true';
  } catch {
    return false;
  }
}
