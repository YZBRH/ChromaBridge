/**
 * Display-layer localization helpers for the toolkit panels.
 *
 * Reaction to runtime locale switches: refs that hold notices/errors must not
 * cache the rendered `t()` output of the locale that was active when the
 * message was produced. `useLiveText` stores the message key (or raw backend
 * text) instead and renders it on read, so switching zh-CN <-> en updates any
 * message currently on screen.
 *
 * Backend helpers in `common/toolkit/*` and `entrypoints/background/toolkit/*`
 * throw stable Chinese messages. They stay untouched for logic, cancel
 * detection and storage compatibility; `localizeToolkitMessage` maps the
 * known strings to message keys at render time (zh-CN round-trips to the same
 * text, en renders the translated message).
 */
import { shallowRef } from 'vue';
import { localizeToolkitMessage } from './toolkit-message-rules';
import { useUiLocale, type TranslateFn } from '@/entrypoints/shared/composables';

export { localizeToolkitMessage };

export interface LiveSegment {
  key: string;
  params?: Record<string, unknown>;
}

/** Build a message segment for composed notices (rendered at display time). */
export function liveSegment(key: string, params?: Record<string, unknown>): LiveSegment {
  return { key, params };
}

type MessagePart =
  { kind: 'key'; key: string; params?: Record<string, unknown> } | { kind: 'raw'; text: string };

export interface LiveText {
  readonly __v_isRef: true;
  readonly value: string;
  set(key: string, params?: Record<string, unknown>): void;
  append(key: string, params?: Record<string, unknown>): void;
  /** Replace content with segments/raw text joined by `separator`. */
  setSegments(segments: Array<LiveSegment | string | null | undefined>, separator?: string): void;
  setRaw(value: unknown): void;
  clear(): void;
  /** True when the current content is exactly this message key. */
  has(key: string): boolean;
}

function isLiveSegment(value: unknown): value is LiveSegment {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof (value as LiveSegment).key === 'string' &&
    !('kind' in (value as Record<string, unknown>))
  );
}

/** Render a single key/params segment against the active locale. */
export function renderLiveSegment(segment: LiveSegment, t: TranslateFn): string {
  if (!segment.params) return t(segment.key);
  const params: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(segment.params)) {
    const resolved = resolveParam(value, t);
    params[name] = typeof resolved === 'number' ? resolved : String(resolved ?? '');
  }
  return t(segment.key, params);
}

function resolveParam(value: unknown, t: TranslateFn): unknown {
  const resolved = typeof value === 'function' ? (value as () => unknown)() : value;
  if (typeof resolved === 'string') return localizeToolkitMessage(resolved, t);
  if (Array.isArray(resolved)) {
    return resolved
      .map((item) => resolveParam(item, t))
      .filter((item) => item !== '' && item != null)
      .join(t('toolkitNetwork.common.listSeparator'));
  }
  if (isLiveSegment(resolved)) return renderLiveSegment(resolved, t);
  return resolved;
}

function renderPart(part: MessagePart, t: TranslateFn): string {
  if (part.kind === 'raw') return localizeToolkitMessage(part.text, t);
  return renderLiveSegment({ key: part.key, params: part.params }, t);
}

/**
 * String-like ref that renders its stored message key/raw text through the
 * active locale on every read. `__v_isRef` lets Vue templates auto-unwrap it
 * exactly like a normal ref.
 */
export function useLiveText(): LiveText {
  const { t } = useUiLocale();
  const parts = shallowRef<MessagePart[]>([]);
  const refLike: LiveText = {
    __v_isRef: true,
    get value(): string {
      return parts.value.map((part) => renderPart(part, t)).join('');
    },
    set(key: string, params?: Record<string, unknown>): void {
      parts.value = key ? [{ kind: 'key', key, params }] : [];
    },
    append(key: string, params?: Record<string, unknown>): void {
      if (!key) return;
      parts.value = [...parts.value, { kind: 'key', key, params }];
    },
    setSegments(segments, separator = ''): void {
      const next: MessagePart[] = [];
      for (const segment of segments) {
        if (!segment) continue;
        if (typeof segment === 'string') {
          if (!segment) continue;
          next.push({ kind: 'raw', text: segment });
        } else {
          next.push({ kind: 'key', key: segment.key, params: segment.params });
        }
      }
      if (!next.length) {
        parts.value = [];
        return;
      }
      if (!separator) {
        parts.value = next;
        return;
      }
      const joined: MessagePart[] = [];
      next.forEach((part, index) => {
        if (index > 0) joined.push({ kind: 'raw', text: separator });
        joined.push(part);
      });
      parts.value = joined;
    },
    setRaw(value: unknown): void {
      const text = value == null ? '' : String(value);
      parts.value = text ? [{ kind: 'raw', text }] : [];
    },
    clear(): void {
      parts.value = [];
    },
    has(key: string): boolean {
      const current = parts.value;
      return current.length === 1 && current[0].kind === 'key' && current[0].key === key;
    },
  };
  return refLike;
}

const DATA_LABEL_KEYS: Record<string, string> = {
  默认配置: 'toolkitNetwork.dataLabel.defaultProfile',
  本地代理: 'toolkitNetwork.dataLabel.localProxy',
  新分组: 'toolkitNetwork.dataLabel.newUaGroup',
  新规则: 'toolkitNetwork.dataLabel.newRule',
  代理链: 'toolkitNetwork.dataLabel.proxyChain',
  新代理池: 'toolkitNetwork.dataLabel.newProxyPool',
  直连列表: 'toolkitNetwork.dataLabel.directList',
  代理列表: 'toolkitNetwork.dataLabel.proxyList',
  旧版直连列表: 'toolkitNetwork.dataLabel.legacyDirectList',
  默认: 'toolkitNetwork.common.defaultRuleName',
  新环境: 'toolkitNetwork.dataLabel.newEnvironment',
};

/**
 * Map built-in default data names from `packages/shared/src/toolkit.ts` to
 * localized display labels. Only the rendered text changes; the stored value
 * and all logic keep using the original string.
 */
export function localizeToolkitDataLabel(raw: unknown, t: TranslateFn): string {
  const text = raw == null ? '' : String(raw);
  if (!text) return '';
  const key = DATA_LABEL_KEYS[text];
  if (key) return t(key);
  const legacySite = /^旧版按站点规则 (\d+)$/.exec(text);
  if (legacySite) return t('toolkitNetwork.dataLabel.legacySiteRule', { index: legacySite[1] });
  return text;
}
