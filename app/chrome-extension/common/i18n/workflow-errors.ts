import type { MessageParams } from './types';
import { msg, rawMessage, type LocalizedMessage } from './localized-message';

type Translator = (key: string, params?: MessageParams) => string;

/** Known backend/run error strings that are authored in zh-CN. */
const WORKFLOW_ERROR_KEYS: Readonly<Record<string, string>> = {
  '工作流没有可执行节点（只有触发器），请先添加动作节点再运行':
    'sidepanel.workflows.errorTriggerOnly',
};

function workflowErrorKey(raw: string): string | undefined {
  return WORKFLOW_ERROR_KEYS[raw] ?? WORKFLOW_ERROR_KEYS[raw.trim()];
}

export function workflowErrorMessage(raw: unknown, fallbackKey?: string): LocalizedMessage {
  const text = raw == null ? '' : String(raw);
  if (!text) return fallbackKey ? msg(fallbackKey) : rawMessage('');
  const key = workflowErrorKey(text);
  return key ? msg(key) : rawMessage(text);
}

export function localizeWorkflowError(raw: unknown, t: Translator, fallbackKey?: string): string {
  const text = raw == null ? '' : String(raw);
  if (!text) return fallbackKey ? t(fallbackKey) : '';
  const key = workflowErrorKey(text);
  return key ? t(key) : text;
}
