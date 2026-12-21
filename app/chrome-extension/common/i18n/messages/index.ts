import type { MessageTable, UiLocale } from '../types';
import common from './common';
import overlayScripts from './overlay-scripts';
import overlays from './overlays';
import pages from './pages';
import popup from './popup';
import sidepanel from './sidepanel';
import toolkitNetwork from './toolkit-network';
import toolkitWorkbench from './toolkit-workbench';

/**
 * All message domains keyed by their logical name.
 * Exported so parity tests and tooling can iterate every domain module.
 */
export const MESSAGE_DOMAINS = {
  common,
  popup,
  pages,
  sidepanel,
  toolkitWorkbench,
  toolkitNetwork,
  overlays,
  overlayScripts,
} as const;

export type MessageDomainName = keyof typeof MESSAGE_DOMAINS;

function collectMessages(localeKey: 'zhCN' | 'en'): MessageTable {
  const merged: MessageTable = {};
  for (const domain of Object.values(MESSAGE_DOMAINS)) {
    Object.assign(merged, domain[localeKey] as MessageTable);
  }
  return merged;
}

/** Merged message tables for every supported UI locale. */
export const MESSAGES: Record<UiLocale, MessageTable> = {
  'zh-CN': collectMessages('zhCN'),
  en: collectMessages('en'),
};
