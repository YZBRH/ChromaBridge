import type { ToolResult } from '@/common/tool-handler';
import { createErrorResponse } from '@/common/tool-handler';
import { getOrCreateInstanceId, isBackgroundInstance } from '@/common/browser-instance';
import {
  TOOL_NAMES,
  parseChromeBatchArgs,
  runChromeBatch,
  type ChromeBatchDispatch,
  type ChromeBatchRequest,
} from 'chromabridge-shared';

/**
 * `chrome_batch` executor for a single extension instance.
 *
 * Multi-instance fan-out is owned by the native MCP bridge, which routes every
 * child call through the normal `instanceId` path. This executor only runs when
 * the tool is invoked directly inside one browser instance (e.g. from the
 * extension UI): a target that resolves to this instance runs locally, while a
 * foreign target is reported as an error instead of silently running on the
 * wrong browser.
 */

function extractText(result: any): string {
  const content = Array.isArray(result?.content) ? result.content : [];
  const text = content.find(
    (item: any) => item && item.type === 'text' && typeof item.text === 'string',
  );
  return typeof text?.text === 'string' ? text.text : 'tool call failed';
}

/** Aggregate a validated batch with an injected dispatcher. Exported for tests. */
export async function executeChromeBatchRequest(
  request: ChromeBatchRequest,
  dispatch: ChromeBatchDispatch,
): Promise<ToolResult> {
  const run = await runChromeBatch(request, dispatch);
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          success: true,
          tool: request.tool,
          summary: run.summary,
          results: run.results,
        }),
      },
    ],
    isError: false,
  };
}

/** Dispatch that only accepts targets belonging to this browser instance. */
export async function createLocalBatchDispatcher(): Promise<ChromeBatchDispatch> {
  const [localId, localBackground] = await Promise.all([
    getOrCreateInstanceId(),
    isBackgroundInstance(),
  ]);

  return async (target, tool, childArgs) => {
    const isLocal =
      target === localId ||
      target === 'local' ||
      (target === 'background' && localBackground) ||
      ((target === 'user' || target === 'active') && !localBackground);

    if (!isLocal) {
      return {
        ok: false,
        error:
          `target "${target}" is not this browser instance. ` +
          'Use the MCP bridge (chrome_batch over MCP) for multi-instance execution.',
      };
    }

    try {
      // Lazy import avoids a cycle: tools/index imports the browser registry.
      const { handleCallTool } = await import('../index');
      const result = await handleCallTool({ name: tool, args: childArgs });
      if (result?.isError) {
        return { ok: false, error: extractText(result), result };
      }
      return { ok: true, result };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  };
}

class BatchTool {
  name = TOOL_NAMES.BROWSER.BATCH;

  async execute(args: any): Promise<ToolResult> {
    const parsed = parseChromeBatchArgs(args);
    if (!parsed.ok) {
      return createErrorResponse(`chrome_batch: ${parsed.error}`);
    }
    return executeChromeBatchRequest(parsed.request, await createLocalBatchDispatcher());
  }
}

export const batchTool = new BatchTool();
