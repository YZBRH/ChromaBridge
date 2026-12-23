import { createErrorResponse, ToolResult } from '@/common/tool-handler';
import { BaseBrowserToolExecutor } from '../base-browser';
import { TOOL_NAMES } from 'chromabridge-shared';
import { cdpSessionManager } from '@/utils/cdp-session-manager';

type InitScriptAction = 'add' | 'remove' | 'list';
type InitScriptWorld = 'MAIN' | 'ISOLATED';

/** Named isolated world used for world=ISOLATED (MAIN omits worldName). */
export const INIT_SCRIPT_ISOLATED_WORLD = 'chromabridge-isolated';

interface InitScriptParams {
  action: InitScriptAction;
  tabId?: number;
  windowId?: number;
  id?: string;
  script?: string;
  world?: InitScriptWorld;
  runImmediately?: boolean;
}

interface InitScriptRecord {
  id: string;
  identifier: string;
  source: string;
  createdAt: number;
  world: InitScriptWorld;
  runImmediately: boolean;
}

const scriptsByTab = new Map<number, InitScriptRecord[]>();
const attachedTabs = new Set<number>();
let cleanupInstalled = false;

function ensureCleanup(): void {
  if (cleanupInstalled) return;
  cleanupInstalled = true;
  chrome.tabs.onRemoved.addListener((tabId) => {
    scriptsByTab.delete(tabId);
    attachedTabs.delete(tabId);
  });
}

function publicScript(record: InitScriptRecord) {
  return {
    id: record.id,
    sourceLength: record.source.length,
    sourcePreview: record.source.slice(0, 200),
    createdAt: record.createdAt,
    world: record.world,
    runImmediately: record.runImmediately,
  };
}

class InitScriptTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.INIT_SCRIPT as any;

  async execute(args: InitScriptParams): Promise<ToolResult> {
    const action = args?.action;
    if (!['add', 'remove', 'list'].includes(action)) {
      return createErrorResponse('action must be one of: add, remove, list');
    }

    try {
      const explicitTabId = this.parseOptionalTabId(args?.tabId);
      let tabId = explicitTabId;
      if (tabId === undefined) {
        const tab = await this.getActiveTabOrThrowInWindow(args?.windowId);
        if (!tab.id) return createErrorResponse('No active tab found');
        tabId = tab.id;
      }
      const targetTabId: number = tabId;

      ensureCleanup();

      if (action === 'list') {
        const list =
          explicitTabId !== undefined
            ? scriptsByTab.get(targetTabId) || []
            : [...scriptsByTab.values()].flat();
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                success: true,
                tabId: targetTabId,
                scripts: list.map(publicScript),
              }),
            },
          ],
          isError: false,
        };
      }

      if (action === 'remove') {
        const id = String(args?.id || '').trim();
        if (!id) return createErrorResponse('id is required for action=remove');
        const list = scriptsByTab.get(targetTabId) || [];
        const index = list.findIndex((s) => s.id === id);
        if (index < 0) {
          return createErrorResponse(
            `Init script "${id}" not found for tab ${targetTabId}. ` +
              'Scripts live in the service worker; if it restarted, re-add them.',
          );
        }
        const [record] = list.splice(index, 1);
        try {
          await cdpSessionManager.sendCommand(
            targetTabId,
            'Page.removeScriptToEvaluateOnNewDocument',
            { identifier: record.identifier },
          );
        } catch {
          // session may be gone; ignore
        }
        if (list.length === 0) {
          scriptsByTab.delete(targetTabId);
          await cdpSessionManager.detach(targetTabId, 'init-script').catch(() => {});
          attachedTabs.delete(targetTabId);
        }
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                success: true,
                tabId: targetTabId,
                removed: id,
                remaining: list.length,
              }),
            },
          ],
          isError: false,
        };
      }

      // action === 'add'
      const script = String(args?.script || '');
      if (!script.trim()) return createErrorResponse('script is required for action=add');
      const worldRaw = args?.world ?? 'MAIN';
      if (worldRaw !== 'MAIN' && worldRaw !== 'ISOLATED') {
        return createErrorResponse('world must be one of: MAIN, ISOLATED');
      }
      const world: InitScriptWorld = worldRaw;
      if (args?.runImmediately !== undefined && typeof args.runImmediately !== 'boolean') {
        return createErrorResponse('runImmediately must be a boolean');
      }
      const runImmediately = args?.runImmediately === true;

      if (!attachedTabs.has(targetTabId)) {
        await cdpSessionManager.attach(targetTabId, 'init-script');
        await cdpSessionManager.sendCommand(targetTabId, 'Page.enable');
        attachedTabs.add(targetTabId);
      }

      const cdpParams: Record<string, unknown> = { source: script };
      // MAIN is CDP's default world (no worldName). ISOLATED maps to a stable
      // named isolated world so remove/list can identify it.
      if (world === 'ISOLATED') cdpParams.worldName = INIT_SCRIPT_ISOLATED_WORLD;
      if (runImmediately) cdpParams.runImmediately = true;

      const res = (await cdpSessionManager.sendCommand(
        targetTabId,
        'Page.addScriptToEvaluateOnNewDocument',
        cdpParams,
      )) as { identifier?: string };

      if (!res?.identifier) throw new Error('CDP did not return a script identifier');

      const record: InitScriptRecord = {
        id: `init_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        identifier: res.identifier,
        source: script,
        createdAt: Date.now(),
        world,
        runImmediately,
      };
      const list = scriptsByTab.get(targetTabId) || [];
      list.push(record);
      scriptsByTab.set(targetTabId, list);

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              success: true,
              tabId: targetTabId,
              script: publicScript(record),
              total: list.length,
              note: 'Applies on the next navigation or reload of this tab.',
            }),
          },
        ],
        isError: false,
      };
    } catch (error: any) {
      return createErrorResponse(`Init script failed: ${error?.message || String(error)}`);
    }
  }
}

export const initScriptTool = new InitScriptTool();
