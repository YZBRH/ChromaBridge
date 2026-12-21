#!/usr/bin/env node
/**
 * Regenerate docs/TOOLS.md and docs/TOOLS_zh.md from the shared tool registry.
 *
 *   pnpm --filter chromabridge-shared build
 *   node scripts/generate-tools-doc.mjs
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import prettier from 'prettier';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const { TOOL_SCHEMAS, TOOL_PROFILES, DEVICE_PRESETS } = await import(
  join(root, 'packages/shared/dist/index.mjs')
);

const tools = [...TOOL_SCHEMAS].sort((a, b) => a.name.localeCompare(b.name, 'en'));

const L = {
  en: {
    flags: {
      readOnly: 'read-only',
      destructive: 'destructive',
      idempotent: 'idempotent',
      openWorld: 'open-world',
    },
    flagsLabel: 'Flags',
    table: ['| Name | Type | Required | Description |', '| --- | --- | --- | --- |'],
    noParams: 'No parameters.\n',
    profiles: (name, count) => `- **${name}**: ${count} tools`,
    header: () => [
      '# ChromaBridge tool reference',
      '',
      '> Generated from `packages/shared/src/tools.ts` by `node scripts/generate-tools-doc.mjs`.',
      '> Do not edit by hand. Tool count and descriptions depend on the installed build.',
      '',
      `Tools: **${tools.length}**`,
      '',
      'Every browser tool also accepts an optional `instanceId` (not listed below):',
      "a UUID from `chrome_list_instances`, `'background'` for the managed browser,",
      "or `'user'` for the newest user browser. Omit it to use the managed browser.",
      '',
      'Tool profiles (`--tool-profile`):',
      ...profileRows('en'),
      '',
      '---',
      '',
    ],
  },
  zh: {
    flags: {
      readOnly: '只读',
      destructive: '破坏性',
      idempotent: '幂等',
      openWorld: '开放网络',
    },
    flagsLabel: '标记',
    table: ['| 参数 | 类型 | 必填 | 说明 |', '| --- | --- | --- | --- |'],
    noParams: '无参数。\n',
    profiles: (name, count) => `- **${name}**：${count} 个工具`,
    header: () => [
      '# 霁桥工具参考',
      '',
      '> 由 `node scripts/generate-tools-doc.mjs` 从 `packages/shared/src/tools.ts` 生成。',
      '> 请勿手工编辑。工具数量与描述来自当前构建，描述文本为注册表中的英文原文。',
      '',
      `工具总数：**${tools.length}**`,
      '',
      '每个浏览器工具还接受一个可选的 `instanceId`（下表未列出）：',
      "来自 `chrome_list_instances` 的 UUID、`'background'`（托管浏览器）或 `'user'`（最新的用户浏览器）。省略时使用托管浏览器。",
      '',
      '工具分档（`--tool-profile`）：',
      ...profileRows('zh'),
      '',
      '---',
      '',
    ],
  },
};

function typeOf(schema) {
  if (!schema) return '';
  if (schema.type === 'array') return `array<${typeOf(schema.items) || 'any'}>`;
  if (schema.type) return schema.type;
  if (Array.isArray(schema.enum)) return 'enum';
  return 'any';
}

function annotationsLine(annotations, lang) {
  if (!annotations) return '';
  const l = L[lang];
  const flags = [];
  if (annotations.readOnlyHint) flags.push(l.flags.readOnly);
  if (annotations.destructiveHint) flags.push(l.flags.destructive);
  if (annotations.idempotentHint) flags.push(l.flags.idempotent);
  if (annotations.openWorldHint) flags.push(l.flags.openWorld);
  return flags.length ? `\n_${l.flagsLabel}: ${flags.join(', ')}_` : '';
}

function paramTable(schema, lang) {
  const l = L[lang];
  const props = schema?.properties ?? {};
  const required = new Set(schema?.required ?? []);
  const names = Object.keys(props).filter((name) => name !== 'instanceId');
  if (names.length === 0) return l.noParams;
  const rows = names.map((name) => {
    const prop = props[name] ?? {};
    // Description compaction can leave a parameter with no prose (e.g. an
    // action enum). Fall back to the enum values so the row is not blank.
    const fallback = !prop.description && Array.isArray(prop.enum) ? prop.enum.join(' | ') : '';
    const desc = String(prop.description ?? fallback)
      .replace(/\|/g, '\\|')
      .replace(/\n/g, ' ');
    const def = prop.default !== undefined ? ` (default: \`${JSON.stringify(prop.default)}\`)` : '';
    const tag = required.has(name) ? 'yes' : '';
    return `| \`${name}\` | ${typeOf(prop)} | ${tag} | ${desc}${def} |`;
  });
  return [...l.table, ...rows, ''].join('\n');
}

function profileRows(lang) {
  return Object.entries(TOOL_PROFILES).map(([name, list]) => L[lang].profiles(name, list.length));
}

function devicePresetTable(lang) {
  const heading =
    lang === 'zh'
      ? '设备预设（`chrome_emulate.device`，`chrome_screenshot` 同样接受）：'
      : 'Device presets (`chrome_emulate.device`, also accepted by `chrome_screenshot`):';
  const table =
    lang === 'zh'
      ? ['| Id | 名称 | 视口 | DPR | Mobile | Touch |', '| --- | --- | --- | --- | --- | --- |']
      : [
          '| Id | Label | Viewport | DPR | Mobile | Touch |',
          '| --- | --- | --- | --- | --- | --- |',
        ];
  const rows = DEVICE_PRESETS.map(
    (preset) =>
      `| \`${preset.id}\` | ${preset.label} | ${preset.width}x${preset.height} | ${preset.deviceScaleFactor} | ${preset.mobile ? 'yes' : 'no'} | ${preset.touch ? 'yes' : 'no'} |`,
  );
  return [heading, '', ...table, ...rows, ''].join('\n');
}

function render(lang) {
  const l = L[lang];
  const sections = tools.map((tool) => ({
    name: tool.name,
    text: [
      `## ${tool.annotations?.title ? `${tool.annotations.title} (\`${tool.name}\`)` : `\`${tool.name}\``}`,
      '',
      tool.description ?? '',
      annotationsLine(tool.annotations, lang),
      '',
      paramTable(tool.inputSchema, lang),
    ].join('\n'),
  }));
  const emulateIndex = sections.findIndex((section) => section.name === 'chrome_emulate');
  if (emulateIndex >= 0) {
    sections[emulateIndex].text += `\n${devicePresetTable(lang)}`;
  }
  return (
    l.header().join('\n') + sections.map((section) => section.text).join('\n---\n\n')
  ).replace(/\n+$/, '\n');
}

mkdirSync(join(root, 'docs'), { recursive: true });
for (const [lang, file] of [
  ['en', 'TOOLS.md'],
  ['zh', 'TOOLS_zh.md'],
]) {
  const out = join(root, 'docs', file);
  // Keep generated docs byte-identical to a fresh `prettier --write`, so a
  // generator rerun never fights the formatter check.
  const formatted = await prettier.format(render(lang), { parser: 'markdown', filepath: out });
  writeFileSync(out, formatted);
  console.log(`Wrote ${out} (${tools.length} tools)`);
}
