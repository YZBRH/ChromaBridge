import { defineMessages } from '../types';

// Overlay UI strings (key prefix: `overlays.`). Filled by page localization agents.
export default defineMessages({
  zhCN: {
    // Element picker panel
    'overlays.elementPicker.title': '元素选择器',
    'overlays.elementPicker.subtitle': '点击请求的元素',
    'overlays.elementPicker.hint': '点击 AI 需要的每个元素。按 Esc 取消。',
    'overlays.elementPicker.progress': '{selected}/{total} 已选择',
    'overlays.elementPicker.cancel': '取消',
    'overlays.elementPicker.confirm': '确认',
    'overlays.elementPicker.confirmWithCount': '确认（{selected}/{total}）',
    'overlays.elementPicker.statusPending': '待选择',
    'overlays.elementPicker.statusSelected': '已选择',
    'overlays.elementPicker.statusPicking': '选择中…',
    'overlays.elementPicker.actionPick': '选择',
    'overlays.elementPicker.actionPicking': '选择中…',
    'overlays.elementPicker.actionClear': '清除',

    // Proxy indicator banner
    'overlays.proxyIndicator.message': '霁桥 · 当前浏览器流量正在经代理转发',
    'overlays.proxyIndicator.closeTitle': '仅关闭本页提示',
    'overlays.proxyIndicator.closeAria': '关闭代理提示',

    // Context-menu titles
    'overlays.contextMenu.webEditorToggle': '切换网页编辑模式',
    'overlays.contextMenu.elementMarkerMark': '标注元素',
    'overlays.contextMenu.recordReplayRunFlow': '运行工作流',

    // Background web-editor status errors
    'overlays.webEditor.noActiveTab': '没有可用的活动标签页',
  },
  en: {
    // Element picker panel
    'overlays.elementPicker.title': 'Element Picker',
    'overlays.elementPicker.subtitle': 'Click on the requested elements',
    'overlays.elementPicker.hint': 'Click on each element the AI needs. Press Esc to cancel.',
    'overlays.elementPicker.progress': '{selected}/{total} selected',
    'overlays.elementPicker.cancel': 'Cancel',
    'overlays.elementPicker.confirm': 'Confirm',
    'overlays.elementPicker.confirmWithCount': 'Confirm ({selected}/{total})',
    'overlays.elementPicker.statusPending': 'Pending',
    'overlays.elementPicker.statusSelected': 'Selected',
    'overlays.elementPicker.statusPicking': 'Picking...',
    'overlays.elementPicker.actionPick': 'Pick',
    'overlays.elementPicker.actionPicking': 'Picking...',
    'overlays.elementPicker.actionClear': 'Clear',

    // Proxy indicator banner
    'overlays.proxyIndicator.message': 'ChromaBridge · Browser traffic is going through the proxy',
    'overlays.proxyIndicator.closeTitle': 'Close this page notice only',
    'overlays.proxyIndicator.closeAria': 'Close proxy notice',

    // Context-menu titles
    'overlays.contextMenu.webEditorToggle': 'Toggle Web Editor Mode',
    'overlays.contextMenu.elementMarkerMark': 'Mark Element',
    'overlays.contextMenu.recordReplayRunFlow': 'Run Workflow',

    // Background web-editor status errors
    'overlays.webEditor.noActiveTab': 'No active tab available',
  },
});
