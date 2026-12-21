/**
 * @fileoverview 触发器处理器接口定义
 * @description 定义各类触发器的统一接口
 */

import type { TriggerSpec, TriggerKind } from '../../domain/triggers';

/**
 * A chrome event captured by the early trigger buffer before TriggerManager has
 * installed its trigger specs. Events are replayed through the owning handler so
 * matching and one-shot semantics stay identical to the live path.
 */
export type TriggerDispatchEvent =
  | {
      kind: 'command';
      command: string;
      sourceTabId?: number;
      sourceUrl?: string;
      seq?: number;
      receivedAt?: number;
    }
  | {
      kind: 'contextMenu';
      menuItemId: string;
      sourceTabId?: number;
      sourceUrl?: string;
      seq?: number;
      receivedAt?: number;
    }
  | {
      kind: 'url';
      url: string;
      sourceTabId?: number;
      seq?: number;
      receivedAt?: number;
    }
  | {
      kind: 'alarm';
      alarmName: string;
      seq?: number;
      receivedAt?: number;
    };

/**
 * Extra metadata for per-trigger dedupe. `eventKey` identifies the originating
 * chrome event, letting TriggerManager drop a replay that races with the live
 * listener during cold-start handoff.
 */
export interface TriggerFireMeta {
  eventKey?: string;
}

/**
 * 触发器处理器接口
 * @description 每种触发器类型需要实现此接口
 */
export interface TriggerHandler<K extends TriggerKind = TriggerKind> {
  /** 触发器类型 */
  readonly kind: K;

  /**
   * 安装触发器
   * @description 注册 chrome API 监听器等
   * @param trigger 触发器规范
   */
  install(trigger: Extract<TriggerSpec, { kind: K }>): Promise<void>;

  /**
   * 卸载触发器
   * @description 移除 chrome API 监听器等
   * @param triggerId 触发器 ID
   */
  uninstall(triggerId: string): Promise<void>;

  /**
   * 卸载所有触发器
   * @description 清理所有此类型的触发器
   */
  uninstallAll(): Promise<void>;

  /**
   * 获取已安装的触发器 ID 列表
   */
  getInstalledIds(): string[];

  /**
   * Replay a chrome event that was buffered before trigger specs were
   * installed. Returns true when the event matched an installed trigger of this
   * handler's kind (and was therefore dispatched).
   */
  dispatchEvent?(event: TriggerDispatchEvent): boolean | Promise<boolean>;

  /**
   * 首次启动时是否调用 uninstallAll 清理残留状态。
   * 默认为 true。对于依赖 chrome.alarms 等跨 SW 生命周期持久状态的 handler，
   * 应设为 false，否则会在每次 SW 启动时清空并重置调度。
   */
  readonly cleanupOnStart?: boolean;
}

/**
 * 触发器触发回调
 * @description TriggerManager 注入给各 Handler 的回调
 */
export interface TriggerFireCallback {
  /**
   * 触发器被触发时调用
   * @param triggerId 触发器 ID
   * @param context 触发上下文
   */
  onFire(
    triggerId: string,
    context: {
      sourceTabId?: number;
      sourceUrl?: string;
    },
    meta?: TriggerFireMeta,
  ): Promise<void>;
}

/**
 * 触发器处理器工厂
 */
export type TriggerHandlerFactory<K extends TriggerKind> = (
  fireCallback: TriggerFireCallback,
) => TriggerHandler<K>;
