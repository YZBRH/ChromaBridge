/**
 * Types and helpers for runtime UI localization.
 *
 * Each message domain is defined with `defineMessages`, which enforces that
 * every key present in `zhCN` also exists in `en` at compile time.
 */

export type UiLocale = 'zh-CN' | 'en';

export type MessageTable = Record<string, string>;

export type MessageParams = Record<string, string | number>;

export interface MessageModule<T extends MessageTable = MessageTable> {
  readonly zhCN: T;
  readonly en: Record<keyof T, string>;
}

/**
 * Define one domain's messages with compile-time key parity.
 * Both `zhCN` and `en` must have exactly the same keys.
 */
export function defineMessages<const T extends MessageTable>(
  messages: MessageModule<T>,
): MessageModule<T> {
  return messages;
}
