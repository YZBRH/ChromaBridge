import type { MessageParams } from './types';

/**
 * A message held in component state as semantic data instead of a translated
 * string. Resolving it during render keeps visible notices reactive when the
 * user switches language while they are still on screen.
 */
export type LocalizedParam = string | number | LocalizedMessage;

export type LocalizedMessage =
  { key: string; params?: Record<string, LocalizedParam> } | { raw: string };

export type LocalizedTranslator = (key: string, params?: MessageParams) => string;

export function msg(key: string, params?: Record<string, LocalizedParam>): LocalizedMessage {
  return params ? { key, params } : { key };
}

export function rawMessage(value: unknown): LocalizedMessage {
  return { raw: value == null ? '' : String(value) };
}

export function resolveLocalizedMessage(
  message: LocalizedMessage | null | undefined,
  t: LocalizedTranslator,
): string {
  if (!message) return '';
  if ('raw' in message) return message.raw;
  if (!message.params) return t(message.key);
  const params: MessageParams = {};
  for (const [name, value] of Object.entries(message.params)) {
    params[name] = typeof value === 'object' ? resolveLocalizedMessage(value, t) : value;
  }
  return t(message.key, params);
}
