#!/usr/bin/env node
/**
 * Sync local build artifacts into the gitignored `releases/vX.Y.Z/` directory
 * and refresh the matching version section of `releases/README.md`.
 *
 *   node scripts/sync-release.mjs [--version <x.y.z>] [--check] [--no-readme]
 *
 * `releases/` is local-only (gitignored); CI publishes a combined archive to
 * GitHub Releases. This script mirrors the files staged by the release workflow
 * so local testing uses the same layout. It is idempotent: unchanged files are
 * left untouched, checksums and the README table are regenerated deterministically,
 * and `--check` exits non-zero when the local sync has drifted.
 *
 * Prerequisites: run `pnpm build:standalone` and
 * `pnpm --filter chromabridge-extension zip` first.
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const VERSION_PATTERN =
  /^\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?(?:\+[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$/;

export function validateVersion(input) {
  if (typeof input !== 'string') throw new Error(`invalid version: ${String(input)}`);
  const raw = input.startsWith('v') ? input.slice(1) : input;
  if (!VERSION_PATTERN.test(raw)) {
    throw new Error(`invalid version: ${input} (expected x.y.z)`);
  }
  return raw;
}

export function parseArgs(argv) {
  const args = { check: false, readme: true, version: undefined };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') {
      args.check = true;
    } else if (arg === '--no-readme') {
      args.readme = false;
    } else if (arg === '--version') {
      const value = argv[++i];
      if (!value) throw new Error('--version requires a value');
      args.version = validateVersion(value);
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node scripts/sync-release.mjs [--version <x.y.z>] [--check] [--no-readme]',
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return args;
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function sameFile(filePath, buffer) {
  return existsSync(filePath) && sha256(readFileSync(filePath)) === sha256(buffer);
}

function runNode(script, args, rootDir = root) {
  const result = spawnSync(process.execPath, [join(rootDir, 'scripts', script), ...args], {
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    throw new Error(`${script} failed: ${result.stderr || result.stdout || result.status}`);
  }
  return result.stdout;
}

function parseZipStats(zipPath) {
  const buf = readFileSync(zipPath);
  // End of central directory record: signature 0x06054b50, scanned from the end.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const totalEntries = buf.readUInt16LE(eocd + 10);
  const centralOffset = buf.readUInt32LE(eocd + 16);
  let offset = centralOffset;
  let files = 0;
  let unpackedBytes = 0;
  for (let i = 0; i < totalEntries; i += 1) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) return null;
    const uncompressed = buf.readUInt32LE(offset + 24);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const name = buf.toString('utf8', offset + 46, offset + 46 + nameLen);
    if (!name.endsWith('/')) {
      files += 1;
      unpackedBytes += uncompressed;
    }
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return { entries: totalEntries, files, unpackedBytes };
}

function fileSize(targetDir, name) {
  return statSync(join(targetDir, name)).size;
}

export function expectedChecksumFiles(version) {
  return [
    `chromabridge-extension-v${version}.zip`,
    `chromabridge-bridge-v${version}.mjs`,
    '使用说明.md',
    '插件编写手册.md',
    'mcp-config.example.json',
    'RELEASE_NOTES.md',
    'SECURITY.md',
    'TOOLS.md',
    'THIRD_PARTY_NOTICES.md',
    'LICENSE',
    'LICENSES/GPL-3.0.txt',
    'LICENSES/MPL-2.0.txt',
  ];
}

export function buildSources(version, rootDir = root) {
  const zipName = `chromabridge-extension-v${version}.zip`;
  const bridgeName = `chromabridge-bridge-v${version}.mjs`;
  return [
    {
      rel: zipName,
      from: join(rootDir, 'app/chrome-extension/.output', zipName),
      kind: 'copy',
    },
    {
      rel: bridgeName,
      from: join(rootDir, 'app/native-server/dist-standalone/chromabridge-bridge.mjs'),
      kind: 'copy',
    },
    {
      rel: '使用说明.md',
      from: join(rootDir, 'docs/INSTALL_zh.md'),
      kind: 'copy',
    },
    {
      rel: '插件编写手册.md',
      from: join(rootDir, 'docs/USERSCRIPT_GUIDE.md'),
      kind: 'copy',
    },
    { rel: 'TOOLS.md', from: join(rootDir, 'docs/TOOLS.md'), kind: 'copy' },
    {
      rel: 'mcp-config.example.json',
      from: join(rootDir, 'docs/mcp-config.example.json'),
      kind: 'copy',
    },
    {
      rel: 'RELEASE_NOTES.md',
      kind: 'generated',
      render: () => runNode('extract-release-notes.mjs', ['--version', version], rootDir),
    },
    { rel: 'SECURITY.md', from: join(rootDir, 'SECURITY.md'), kind: 'copy' },
    {
      rel: 'THIRD_PARTY_NOTICES.md',
      from: join(rootDir, 'THIRD_PARTY_NOTICES.md'),
      kind: 'copy',
    },
    { rel: 'LICENSE', from: join(rootDir, 'LICENSE'), kind: 'copy' },
    {
      rel: 'LICENSES/GPL-3.0.txt',
      from: join(rootDir, 'LICENSES/GPL-3.0.txt'),
      kind: 'copy',
    },
    {
      rel: 'LICENSES/MPL-2.0.txt',
      from: join(rootDir, 'LICENSES/MPL-2.0.txt'),
      kind: 'copy',
    },
  ];
}

export function requiredSourcePaths(version) {
  return [
    `app/chrome-extension/.output/chromabridge-extension-v${version}.zip`,
    'app/native-server/dist-standalone/chromabridge-bridge.mjs',
    'docs/INSTALL_zh.md',
    'docs/USERSCRIPT_GUIDE.md',
    'docs/TOOLS.md',
    'docs/mcp-config.example.json',
    'SECURITY.md',
    'THIRD_PARTY_NOTICES.md',
    'LICENSE',
    'LICENSES/GPL-3.0.txt',
    'LICENSES/MPL-2.0.txt',
  ];
}

function renderTable(version, targetDir) {
  const zipName = `chromabridge-extension-v${version}.zip`;
  const bridgeName = `chromabridge-bridge-v${version}.mjs`;
  const zipBytes = fileSize(targetDir, zipName);
  const bridgeBytes = fileSize(targetDir, bridgeName);
  const zipStats = parseZipStats(join(targetDir, zipName));
  const mb = (bytes) => (bytes / 1_000_000).toFixed(2);
  const zipDetail = zipStats
    ? `（${zipBytes.toLocaleString('en-US')} B，约 ${mb(zipBytes)} MB；解压后 ${zipStats.unpackedBytes.toLocaleString('en-US')} B，约 ${mb(zipStats.unpackedBytes)} MB / ${zipStats.files} 个文件）`
    : `（${zipBytes.toLocaleString('en-US')} B，约 ${mb(zipBytes)} MB）`;
  const rows = [
    [zipName, `扩展安装包${zipDetail}`],
    [
      bridgeName,
      `单文件转发器（${bridgeBytes.toLocaleString('en-US')} B，约 ${mb(bridgeBytes)} MB；Node 22+）`,
    ],
    ['插件编写手册.md', '用户脚本（插件）编写手册（与 `docs/USERSCRIPT_GUIDE.md` 一致）'],
    ['使用说明.md', '完整安装与配置说明'],
    ['TOOLS.md', '完整工具参考（57 个工具；与 `docs/TOOLS.md` 一致）'],
    ['SECURITY.md', '安全模型与权限说明'],
    ['THIRD_PARTY_NOTICES.md', '第三方许可与 GPL-3.0 源码提供'],
    ['LICENSE', '项目 MIT 许可证'],
    ['LICENSES/GPL-3.0.txt', 'GPL-3.0 完整许可文本（Wappalyzer 技术指纹数据集）'],
    ['LICENSES/MPL-2.0.txt', 'MPL-2.0 完整许可文本（axe-core）'],
    ['RELEASE_NOTES.md', `本版变更（v${version}；从 CHANGELOG.md 提取）`],
    ['mcp-config.example.json', `客户端配置示例（${version} 转发器路径与 \`chromabridge\` 键）`],
    ['SHA256SUMS.txt', '校验和（覆盖其余 12 个发布文件，含 `LICENSES/`、使用说明与变更记录）'],
  ];
  const lines = [`| 文件 | 说明 |`, `| --- | --- |`];
  for (const [name, desc] of rows) {
    lines.push(`| [\`v${version}/${name}\`](v${version}/${name}) | ${desc} |`);
  }
  const volumeNote = zipStats
    ? `- 体积：扩展 zip ${zipBytes.toLocaleString('en-US')} B（${zipStats.entries} 个 zip 条目；解包 ${zipStats.unpackedBytes.toLocaleString('en-US')} B / ${zipStats.files} 文件），转发器 ${bridgeBytes.toLocaleString('en-US')} B。`
    : `- 体积：扩展 zip ${zipBytes.toLocaleString('en-US')} B，转发器 ${bridgeBytes.toLocaleString('en-US')} B。`;
  return { table: lines.join('\n'), volumeNote, zipBytes, bridgeBytes, zipStats };
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function updateReadmeText(readmePath, version, targetDir) {
  const { table, volumeNote, zipBytes, bridgeBytes, zipStats } = renderTable(version, targetDir);
  const marker = `<!-- sync-release:v${version} -->`;
  const generatedSection = [
    marker,
    `## v${version}（最新；本地同步）`,
    '',
    `> 本条目由 \`scripts/sync-release.mjs\` 生成/刷新（\`releases/\` 为 gitignored 本地目录）。`,
    '',
    table,
    '',
    volumeNote,
    '',
  ].join('\n');

  if (!existsSync(readmePath)) {
    const header = [
      '# 霁桥 ChromaBridge — Releases',
      '',
      '> **发布要求**：每个 `releases/vX.Y.Z/` 目录必须附带 `插件编写手册.md`（内容与 [`docs/USERSCRIPT_GUIDE.md`](../docs/USERSCRIPT_GUIDE.md) 一致，发布时复制），并在下方文件表中列出。GM 能力若有增删，先更新手册再打包。',
      '',
      generatedSection,
    ].join('\n');
    return header;
  }

  let text = readFileSync(readmePath, 'utf8');
  const headingRegex = new RegExp(`^##\\s+v${escapeRegExp(version)}(?:\\s|（|$).*$`, 'm');
  const match = headingRegex.exec(text);

  if (!match) {
    // New version: demote any "最新" marker on the previous top version and insert above it.
    text = text.replace(/^(##\s+v\d+\.\d+\.\d+（)最新；/m, '$1');
    const firstVersion = /^##\s+v\d+\.\d+\.\d+/m.exec(text);
    if (firstVersion) {
      const insertAt = firstVersion.index;
      text = `${text.slice(0, insertAt)}${generatedSection}\n${text.slice(insertAt)}`;
    } else {
      const historyIndex = text.indexOf('\n## 历史版本');
      if (historyIndex >= 0) {
        text = `${text.slice(0, historyIndex)}\n${generatedSection}${text.slice(historyIndex)}`;
      } else {
        text = `${text.trimEnd()}\n\n${generatedSection}`;
      }
    }
    return text;
  }

  const sectionStart = match.index;
  const afterHeading = text.indexOf('\n', sectionStart) + 1;
  const nextHeading = text.slice(afterHeading).search(/^##\s/m);
  const sectionEnd = nextHeading >= 0 ? afterHeading + nextHeading : text.length;
  let section = text.slice(sectionStart, sectionEnd);

  const lines = section.split('\n');
  const tableStart = lines.findIndex((line) => /^\|\s*文件\s*\|/.test(line));
  const generatedLines = table.split('\n');
  if (tableStart >= 0) {
    let tableEnd = tableStart;
    while (tableEnd + 1 < lines.length && lines[tableEnd + 1].trim().startsWith('|')) {
      tableEnd += 1;
    }
    lines.splice(tableStart, tableEnd - tableStart + 1, ...generatedLines);
  } else {
    // Insert after the first blockquote/note paragraph (or heading).
    let insertAt = 1;
    while (insertAt < lines.length && !lines[insertAt].trim().startsWith('>')) insertAt += 1;
    while (insertAt < lines.length && lines[insertAt].trim().startsWith('>')) insertAt += 1;
    lines.splice(insertAt, 0, '', ...generatedLines);
  }
  section = lines.join('\n');

  if (zipStats) {
    const volumePrefix = `扩展 zip ${zipBytes.toLocaleString('en-US')} B（${zipStats.entries} 个 zip 条目；解包 ${zipStats.unpackedBytes.toLocaleString('en-US')} B / ${zipStats.files} 文件），转发器 ${bridgeBytes.toLocaleString('en-US')} B`;
    const volumeRegex =
      /- 体积：扩展 zip [\d,]+ B（\d+ 个 zip 条目；解包 [\d,]+ B \/ \d+ 文件），转发器 [\d,]+ B/;
    if (volumeRegex.test(section)) {
      section = section.replace(volumeRegex, `- 体积：${volumePrefix}`);
    }
  } else {
    const fallbackRegex = /- 体积：扩展 zip [\d,]+ B，转发器 [\d,]+ B/;
    if (fallbackRegex.test(section)) {
      section = section.replace(
        fallbackRegex,
        `- 体积：扩展 zip ${zipBytes.toLocaleString('en-US')} B，转发器 ${bridgeBytes.toLocaleString('en-US')} B`,
      );
    }
  }
  return `${text.slice(0, sectionStart)}${section}${text.slice(sectionEnd)}`;
}

export function verifyChecksums(targetDir, version) {
  const expectedFiles = expectedChecksumFiles(version);
  const expected = new Set(expectedFiles);
  const sumsPath = join(targetDir, 'SHA256SUMS.txt');
  if (!existsSync(sumsPath)) throw new Error('missing SHA256SUMS.txt');
  const lines = readFileSync(sumsPath, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.length > 0);
  if (lines.length === 0) throw new Error('SHA256SUMS.txt is empty');
  if (lines.length !== expected.size) {
    throw new Error(`SHA256SUMS.txt has ${lines.length} entries, expected ${expected.size}`);
  }
  const seen = new Set();
  for (const line of lines) {
    const match = /^([0-9a-f]{64}) {2}(.+)$/.exec(line);
    if (!match) throw new Error(`invalid checksum line: ${line}`);
    const [, expectedHash, name] = match;
    if (!expected.has(name)) throw new Error(`unexpected checksum entry: ${name}`);
    if (seen.has(name)) throw new Error(`duplicate checksum entry: ${name}`);
    seen.add(name);
    const filePath = join(targetDir, name);
    if (!existsSync(filePath)) throw new Error(`checksum target missing: ${name}`);
    const actual = sha256(readFileSync(filePath));
    if (actual !== expectedHash) {
      throw new Error(`checksum mismatch for ${name}: expected ${expectedHash}, got ${actual}`);
    }
  }
  for (const name of expectedFiles) {
    if (!seen.has(name)) throw new Error(`missing checksum entry: ${name}`);
  }
  return lines.length;
}

export function runSync(rootDir, version, { readme = true } = {}) {
  const safeVersion = validateVersion(version);
  const targetDir = join(rootDir, 'releases', `v${safeVersion}`);
  const readmePath = join(rootDir, 'releases', 'README.md');

  const missing = requiredSourcePaths(safeVersion).filter((rel) => !existsSync(join(rootDir, rel)));
  if (missing.length > 0) {
    throw new Error(
      `missing build/doc inputs:\n${missing.map((rel) => `  - ${rel}`).join('\n')}\n` +
        'Build first: pnpm build:standalone && pnpm --filter chromabridge-extension zip',
    );
  }
  mkdirSync(join(targetDir, 'LICENSES'), { recursive: true });
  const sources = buildSources(safeVersion, rootDir);
  for (const source of sources) {
    const dest = join(targetDir, source.rel);
    mkdirSync(dirname(dest), { recursive: true });
    const content =
      source.kind === 'copy' ? readFileSync(source.from) : Buffer.from(source.render());
    if (!sameFile(dest, content)) writeFileSync(dest, content);
  }
  runNode('release-checksums.mjs', ['--dir', targetDir], rootDir);
  if (readme) writeFileSync(readmePath, updateReadmeText(readmePath, safeVersion, targetDir));
  const count = verifyChecksums(targetDir, safeVersion);
  console.log(
    `[sync-release] synced v${safeVersion} -> releases/v${safeVersion}/ (${count} checked files)`,
  );
  return count;
}

export function checkRelease(rootDir, version, { readme = true } = {}) {
  const safeVersion = validateVersion(version);
  const targetDir = join(rootDir, 'releases', `v${safeVersion}`);
  const readmePath = join(rootDir, 'releases', 'README.md');
  const problems = [];

  if (existsSync(targetDir)) {
    for (const source of buildSources(safeVersion, rootDir)) {
      const dest = join(targetDir, source.rel);
      let expected;
      try {
        expected =
          source.kind === 'copy' ? readFileSync(source.from) : Buffer.from(source.render());
      } catch (error) {
        problems.push(`cannot verify ${source.rel}: ${error.message}`);
        continue;
      }
      if (!sameFile(dest, expected)) problems.push(`out of date: ${source.rel}`);
    }
    try {
      verifyChecksums(targetDir, safeVersion);
    } catch (error) {
      problems.push(error.message);
    }
  } else {
    problems.push(`missing directory: releases/v${safeVersion}`);
  }

  if (readme) {
    if (!existsSync(readmePath)) {
      problems.push('missing releases/README.md');
    } else {
      try {
        const expectedReadme = updateReadmeText(readmePath, safeVersion, targetDir);
        if (expectedReadme !== readFileSync(readmePath, 'utf8')) {
          problems.push('out of date: releases/README.md');
        }
      } catch (error) {
        problems.push(`cannot verify releases/README.md: ${error.message}`);
      }
    }
  }
  return problems;
}

export function main(argv = process.argv.slice(2), rootDir = root) {
  const args = parseArgs(argv);
  const rootPkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'));
  const version = validateVersion(args.version ?? rootPkg.version);

  if (!args.check) {
    runSync(rootDir, version, { readme: args.readme });
    return 0;
  }

  const problems = checkRelease(rootDir, version, { readme: args.readme });
  if (problems.length > 0) {
    console.error('[sync-release] check failed:');
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exitCode = 1;
    return 1;
  }
  console.log(`[sync-release] releases/v${version}/ is in sync`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`[sync-release] ${error.message}`);
    process.exit(1);
  }
}
