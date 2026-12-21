// node-spec-i18n.ts — localize shared NodeSpec text into the active UI locale.
//
// The builtin NodeSpecs in `packages/shared` keep their original (zh-CN) copy so
// the shared registry stays locale-agnostic. Builder components pass labels,
// help text, option labels and validation messages through these helpers,
// which map the source text to `popup.spec.*` keys (zh-CN values are identical
// to the source strings; English values live in `common/i18n/messages/popup.ts`).

import { translate, type UiLocale } from '@/common/i18n';
import type { FieldSpec } from './node-spec';

const SPEC_TEXT_KEYS: Record<string, string> = {
  '目标地址，支持变量模板 {var}': 'popup.spec.targetUrlHelp',
  'URL 必填': 'popup.spec.urlRequired',
  目标: 'popup.spec.target',
  选择或输入元素选择器: 'popup.spec.targetHelp',
  执行前: 'popup.spec.before',
  滚动到可见: 'popup.spec.scrollIntoView',
  等待选择器: 'popup.spec.waitForSelector',
  执行后: 'popup.spec.after',
  等待导航完成: 'popup.spec.waitForNavigation',
  等待网络空闲: 'popup.spec.waitForNetworkIdle',
  输入值: 'popup.spec.inputValue',
  '支持 {var} 模板': 'popup.spec.valueTemplateHelp',
  按键序列: 'popup.spec.keySequence',
  '如 Backspace Enter 或 cmd+a': 'popup.spec.keySequenceHelp',
  '焦点目标(可选)': 'popup.spec.targetOptionalFocus',
  模式: 'popup.spec.mode',
  元素: 'popup.spec.modeElement',
  偏移: 'popup.spec.offset',
  容器: 'popup.spec.modeContainer',
  '目标(当元素/容器)': 'popup.spec.targetElementContainer',
  起点: 'popup.spec.start',
  终点: 'popup.spec.end',
  路径坐标: 'popup.spec.pathCoordinates',
  点: 'popup.spec.point',
  '条件(JSON)': 'popup.spec.conditionJson',
  '如 {"sleep":1000} 或 {"text":"Hello","appear":true}': 'popup.spec.waitConditionHelp',
  '断言(JSON)': 'popup.spec.assertJson',
  '如 {"exists":"#id"} / {"visible":".btn"}': 'popup.spec.assertHelp',
  失败策略: 'popup.spec.failStrategy',
  停止: 'popup.spec.failStop',
  警告: 'popup.spec.failWarn',
  重试: 'popup.spec.failRetry',
  方法: 'popup.spec.method',
  '请求头(JSON)': 'popup.spec.headersJson',
  '请求体(JSON)': 'popup.spec.bodyJson',
  '表单(JSON)': 'popup.spec.formDataJson',
  保存为变量: 'popup.spec.saveAs',
  '映射(JSON)': 'popup.spec.assignJson',
  选择器: 'popup.spec.selector',
  属性: 'popup.spec.attr',
  '文本(text)': 'popup.spec.attrText',
  '文本(textContent)': 'popup.spec.attrTextContent',
  自定义属性名: 'popup.spec.attrCustom',
  自定义JS: 'popup.spec.customJs',
  在页面中执行并返回值: 'popup.spec.customJsHelp',
  保存变量: 'popup.spec.saveVariable',
  目标选择器: 'popup.spec.targetSelector',
  整页截图: 'popup.spec.fullPage',
  事件类型: 'popup.spec.eventType',
  冒泡: 'popup.spec.bubbles',
  可取消: 'popup.spec.cancelable',
  属性名: 'popup.spec.attrName',
  属性值: 'popup.spec.attrValue',
  移除属性: 'popup.spec.removeAttr',
  列表变量名: 'popup.spec.listVarName',
  项变量名: 'popup.spec.itemVarName',
  子流程ID: 'popup.spec.subflowId',
  frame定位: 'popup.spec.frameLocator',
  索引: 'popup.spec.index',
  URL包含: 'popup.spec.urlContains',
  文件名包含: 'popup.spec.filenameContains',
  等待完成: 'popup.spec.waitForComplete',
  '超时(ms)': 'popup.spec.timeoutMs',
  执行上下文: 'popup.spec.execWorld',
  脚本代码: 'popup.spec.scriptCode',
  执行时机: 'popup.spec.execTiming',
  新窗口: 'popup.spec.newWindow',
  流程ID: 'popup.spec.flowId',
  内联执行: 'popup.spec.inlineRun',
  '参数(JSON)': 'popup.spec.argsJson',
  标题包含: 'popup.spec.titleContains',
  '条件表达式(JSON)': 'popup.spec.conditionExprJson',
  '如 {"expression":"vars.a>0"} 等': 'popup.spec.conditionExprHelp',
  分支: 'popup.spec.branches',
  名称: 'popup.spec.name',
  表达式: 'popup.spec.expression',
  '启用 else': 'popup.spec.enableElse',
  列表变量: 'popup.spec.listVar',
  项变量: 'popup.spec.itemVar',
  并发数: 'popup.spec.concurrency',
  '并发执行子流程（浅拷贝变量，不自动合并）': 'popup.spec.concurrencyHelp',
  最大次数: 'popup.spec.maxIterations',
  启用: 'popup.spec.enabled',
  描述: 'popup.spec.description',
  手动: 'popup.spec.modeManual',
  'URL 触发': 'popup.spec.modeUrl',
  右键菜单: 'popup.spec.contextMenu',
  快捷键: 'popup.spec.command',
  'DOM 事件': 'popup.spec.domEvent',
  定时: 'popup.spec.schedule',
  'URL 规则': 'popup.spec.urlRules',
  规则列表: 'popup.spec.ruleList',
  规则: 'popup.spec.rule',
  类型: 'popup.spec.type',
  域名: 'popup.spec.ruleDomain',
  路径: 'popup.spec.rulePath',
  值: 'popup.spec.value',
  标题: 'popup.spec.title',
  运行工作流: 'popup.spec.defaultMenuTitle',
  出现: 'popup.spec.appear',
  一次: 'popup.spec.once',
  '防抖(ms)': 'popup.spec.debounceMs',
  计划: 'popup.spec.scheduleItem',
  间隔: 'popup.spec.scheduleInterval',
  每日: 'popup.spec.scheduleDaily',
  '时间(ISO/cron)': 'popup.spec.when',
  延迟: 'popup.spec.delayField',
};

/** Translate a NodeSpec label/help/option/validation string when it is known. */
export function localizeSpecText(locale: UiLocale, text: string): string;
export function localizeSpecText(locale: UiLocale, text?: string): string | undefined;
export function localizeSpecText(locale: UiLocale, text?: string): string | undefined {
  if (!text) return text;
  const key = SPEC_TEXT_KEYS[text];
  return key ? translate(locale, key) : text;
}

/** Recursively localize labels/help/options/defaults of a FieldSpec. */
export function localizeSpecField(locale: UiLocale, field: FieldSpec): FieldSpec {
  const localized: any = {
    ...field,
    label: localizeSpecText(locale, field.label),
  };

  if (field.help !== undefined) {
    localized.help = localizeSpecText(locale, field.help);
  }
  if (field.placeholder !== undefined) {
    localized.placeholder = localizeSpecText(locale, field.placeholder);
  }
  if (typeof localized.default === 'string') {
    localized.default = localizeSpecText(locale, localized.default);
  }
  if (field.type === 'select') {
    localized.options = field.options.map((option) => ({
      ...option,
      label: localizeSpecText(locale, option.label),
    }));
  }
  if (field.type === 'object') {
    localized.fields = field.fields.map((child) => localizeSpecField(locale, child));
  }
  if (field.type === 'array') {
    localized.item = localizeSpecField(locale, field.item);
  }

  return localized as FieldSpec;
}
