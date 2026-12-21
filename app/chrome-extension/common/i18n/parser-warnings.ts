import type { MessageParams } from './types';

type ParserWarningTranslator = (key: string, params?: MessageParams) => string;

const EXACT_WARNING_SUFFIXES: Readonly<Record<string, string>> = {
  '没有找到 // ==UserScript== 元数据块；整段内容将作为脚本代码，默认仅手动运行。': 'warnNoMetadata',
  '没有有效的 @match/@include 规则；脚本不会自动运行，只能在管理页手动运行。': 'warnNoValidRule',
  '缺少 @name，导入后请重命名。': 'warnMissingName',
};

/**
 * Parser warnings are produced in zh-CN by the shared parser. Map known
 * warnings to the caller's message namespace so display strings localize
 * consistently and react to language changes.
 */
export function localizeParserWarning(
  warning: string,
  t: ParserWarningTranslator,
  keyPrefix: string,
): string {
  const exact = EXACT_WARNING_SUFFIXES[warning];
  if (exact) return t(`${keyPrefix}.${exact}`);

  let match = /^无法识别的 @(match|include|exclude-match|exclude) 规则：([\s\S]*)$/.exec(warning);
  if (match) return t(`${keyPrefix}.warnUnknownRule`, { kind: match[1], value: match[2] });

  match = /^@grant (.+) 暂未实现，调用时会报错。$/.exec(warning);
  if (match) return t(`${keyPrefix}.warnGrantUnsupported`, { grant: match[1] });

  match = /^@grant (.+) 不是 GM_\* API，已忽略。$/.exec(warning);
  if (match) return t(`${keyPrefix}.warnGrantNotGm`, { grant: match[1] });

  match = /^@resource (.+) 缺少 URL。$/.exec(warning);
  if (match) return t(`${keyPrefix}.warnResourceMissingUrl`, { name: match[1] });

  match = /^@(.+) 已忽略：本扩展不自动更新第三方脚本。$/.exec(warning);
  if (match) return t(`${keyPrefix}.warnIgnoredKey`, { key: match[1] });

  return warning;
}
