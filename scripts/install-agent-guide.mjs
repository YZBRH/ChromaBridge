#!/usr/bin/env node
/**
 * Install the ChromaBridge agent guide into a project.
 *
 *   node scripts/install-agent-guide.mjs --dir /path/to/project
 *
 * Writes `.claude/chromabridge.md` (or --out) and upserts a marker-fenced
 * block into existing CLAUDE.md / AGENTS.md. Legacy chrome-mcp-plus installs
 * (old guide file and/or old markers) are migrated in place. No network
 * access; all writes stay inside the project directory. Re-running is
 * byte-idempotent.
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..');
const GUIDE_SOURCE = join(REPO_ROOT, 'docs', 'AGENT_GUIDE.md');
const DEFAULT_GUIDE = join('.claude', 'chromabridge.md');
const LEGACY_GUIDE = join('.claude', 'chrome-mcp-plus.md');
const BEGIN = '<!-- chromabridge:begin -->';
const END = '<!-- chromabridge:end -->';
const LEGACY_BEGIN = '<!-- chrome-mcp-plus:begin -->';
const LEGACY_END = '<!-- chrome-mcp-plus:end -->';
const PROJECT_MARKERS = ['.git', 'package.json', 'CLAUDE.md', 'AGENTS.md'];

const USAGE = `Usage: node scripts/install-agent-guide.mjs [options]

Writes the ChromaBridge agent guide into a project and updates agent files.
A legacy .claude/chrome-mcp-plus.md guide and chrome-mcp-plus marker blocks are
migrated to the new path and markers automatically.

Options:
  --dir <project>  Project root (default: current directory)
  --out <path>     Guide path inside the project (default: .claude/chromabridge.md)
  --init           Create CLAUDE.md when it does not exist
  --no-claude      Do not modify CLAUDE.md/AGENTS.md; print the marker block
  --print          Print the guide and exit without writing anything
  --force          Allow a non-project directory or the home directory
  -h, --help       Show this help
`;

class UsageError extends Error {}

function parseArgs(argv) {
  const opts = {
    dir: process.cwd(),
    out: null,
    init: false,
    noClaude: false,
    print: false,
    force: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i];
    if (raw === '--') continue;
    const eq = raw.indexOf('=');
    const flag = raw.startsWith('--') && eq !== -1 ? raw.slice(0, eq) : raw;
    const inline = raw.startsWith('--') && eq !== -1 ? raw.slice(eq + 1) : undefined;

    const value = () => {
      if (inline !== undefined) return inline;
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('-')) {
        throw new UsageError(`${flag} requires a value`);
      }
      i += 1;
      return next;
    };

    switch (flag) {
      case '--dir':
        opts.dir = value();
        break;
      case '--out':
        opts.out = value();
        break;
      case '--init':
        opts.init = true;
        break;
      case '--no-claude':
        opts.noClaude = true;
        break;
      case '--print':
        opts.print = true;
        break;
      case '--force':
        opts.force = true;
        break;
      case '-h':
      case '--help':
        opts.help = true;
        break;
      default:
        throw new UsageError(`Unknown option: ${raw}`);
    }
  }

  return opts;
}

function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function canonical(path) {
  const absolute = resolve(path);
  try {
    return realpathSync.native(absolute);
  } catch {
    return absolute;
  }
}

function isInside(parent, child) {
  const rel = relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/**
 * Resolve the nearest existing ancestor, then re-attach the missing segments, so
 * a symlinked parent cannot redirect a write outside the project.
 */
function assertRealInside(projectReal, target) {
  let probe = resolve(target);
  const missing = [];
  while (!existsSync(probe)) {
    const parent = dirname(probe);
    if (parent === probe) break;
    missing.unshift(basename(probe));
    probe = parent;
  }
  const resolved = join(canonical(probe), ...missing);
  if (!isInside(projectReal, resolved)) {
    throw new UsageError(`Refusing to write outside the project directory: ${target}`);
  }
}

function isProjectRoot(dir) {
  return PROJECT_MARKERS.some((marker) => existsSync(join(dir, marker)));
}

function normalizeGuide(text) {
  return text.replace(/\r\n?/g, '\n').replace(/\n*$/, '\n');
}

function detectEol(text) {
  const match = text.match(/\r\n|\n|\r/);
  return match ? match[0] : '\n';
}

function toPosix(path) {
  return path.split(sep).join('/');
}

function buildBlock(guideRelativePath) {
  return [
    BEGIN,
    '## Browser automation (ChromaBridge)',
    '',
    'This project uses the `chromabridge` MCP server for live browser work.',
    `Read \`${guideRelativePath}\` before driving Chrome.`,
    '',
    '- Start the managed browser with `chrome_background_browser` (private by default).',
    '- Omit `instanceId` for the managed browser; pass `tabId` explicitly in silent runs.',
    '- `chrome_read_page` first for refs, then `chrome_computer` for clicks and typing.',
    '- For page/element/full-page images always use `chrome_screenshot`;',
    '  never script page JS canvas/blob/data-URL downloads or click page "save image" controls.',
    '  `savePng:true` is opt-in; report if `chrome_screenshot` is unavailable.',
    '- Keep results compact; request `full`/`limit` only when needed.',
    '- On failure, retry once with an explicit `tabId`; do not switch browser drivers blindly.',
    '',
    END,
  ].join('\n');
}

const MARKER_RE = /<!-- (chromabridge|chrome-mcp-plus):(begin|end) -->/g;
const MARKER_OPEN = {
  chromabridge: BEGIN,
  'chrome-mcp-plus': LEGACY_BEGIN,
};
const MARKER_CLOSE = {
  chromabridge: END,
  'chrome-mcp-plus': LEGACY_END,
};

/**
 * Collect every complete fenced block, including legacy chrome-mcp-plus
 * markers so an existing install migrates to the new markers on re-run.
 */
function collectMarkerRanges(content) {
  const ranges = [];
  let open = null;
  for (const match of content.matchAll(MARKER_RE)) {
    const kind = match[1];
    const type = match[2];
    if (type === 'begin') {
      if (open) {
        throw new UsageError(
          `Found ${MARKER_OPEN[open.kind]} without a matching ${MARKER_CLOSE[open.kind]}`,
        );
      }
      open = { kind, start: match.index };
    } else {
      if (!open) {
        throw new UsageError(
          `Found ${MARKER_CLOSE[kind]} without a preceding ${MARKER_OPEN[kind]}`,
        );
      }
      if (open.kind !== kind) {
        throw new UsageError(`Found ${MARKER_CLOSE[kind]} without a matching ${MARKER_OPEN[kind]}`);
      }
      ranges.push([open.start, match.index + match[0].length]);
      open = null;
    }
  }
  if (open) {
    throw new UsageError(
      `Found ${MARKER_OPEN[open.kind]} without a matching ${MARKER_CLOSE[open.kind]}`,
    );
  }
  return ranges;
}

/**
 * Insert or replace the marker block without touching bytes outside it. Extra
 * complete blocks (new or legacy) are collapsed into the first one.
 */
function upsertBlock(content, block) {
  const eol = detectEol(content);
  const newBlock = block.replace(/\n/g, eol);
  const ranges = collectMarkerRanges(content);

  if (ranges.length === 0) {
    if (content.length === 0) return `${newBlock}${eol}`;
    let prefix = content;
    if (!/[\r\n]$/.test(prefix)) prefix += eol;
    if (!/(?:\r?\n){2}$/.test(prefix)) prefix += eol;
    return `${prefix}${newBlock}${eol}`;
  }

  let output = '';
  let last = 0;
  ranges.forEach(([start, end], index) => {
    output += content.slice(last, start);
    if (index === 0) output += newBlock;
    last = end;
  });
  return output + content.slice(last);
}

function writeIfChanged(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path) && readFileSync(path, 'utf8') === data) {
    return false;
  }

  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
  try {
    writeFileSync(tmp, data);
    renameSync(tmp, path);
  } finally {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // Best effort cleanup; the rename either succeeded or raised above.
    }
  }
  return true;
}

function fail(message, code = 1) {
  process.stderr.write(`chromabridge: ${message}\n`);
  process.exit(code);
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (error) {
    fail(error.message, 2);
  }

  if (opts.help) {
    process.stdout.write(USAGE);
    return;
  }

  const dir = resolve(opts.dir);
  if (!isDirectory(dir)) {
    fail(`Project directory not found: ${dir}`, 2);
  }

  const dirReal = canonical(dir);
  const homeReal = canonical(homedir());
  if (!opts.force && dirReal === homeReal) {
    fail(`Refusing to install into the home directory (${dir}); pass --force to override.`, 2);
  }
  if (!opts.force && !isProjectRoot(dir)) {
    fail(
      `Not a project root (no .git, package.json, CLAUDE.md, or AGENTS.md): ${dir}; ` +
        'pass --force to override.',
      2,
    );
  }

  let guide;
  try {
    guide = normalizeGuide(readFileSync(GUIDE_SOURCE, 'utf8'));
  } catch {
    fail(`Guide source not found: ${GUIDE_SOURCE}`);
  }

  if (opts.print) {
    process.stdout.write(guide);
    return;
  }

  const guidePath = opts.out ? resolve(dir, opts.out) : join(dir, DEFAULT_GUIDE);
  try {
    assertRealInside(dirReal, guidePath);
  } catch (error) {
    fail(error.message, 2);
  }

  writeIfChanged(guidePath, guide);
  process.stderr.write(`Guide written to ${guidePath}\n`);

  // Migrate the legacy guide file when using the default target. Only remove
  // it after the new guide is written, and never follow a symlink outside the
  // project.
  if (!opts.out) {
    const legacyGuidePath = join(dir, LEGACY_GUIDE);
    if (existsSync(legacyGuidePath)) {
      try {
        assertRealInside(dirReal, legacyGuidePath);
        rmSync(legacyGuidePath, { force: true });
        process.stderr.write(`Removed legacy guide ${legacyGuidePath}\n`);
      } catch {
        // Leave anything that resolves outside the project untouched.
      }
    }
  }

  const guideRelative = toPosix(relative(dir, guidePath)) || basename(guidePath);
  const block = buildBlock(guideRelative);

  if (opts.noClaude) {
    process.stdout.write(`${block}\n`);
    return;
  }

  const updated = [];
  for (const name of ['CLAUDE.md', 'AGENTS.md']) {
    const target = join(dir, name);
    if (!existsSync(target)) continue;
    const before = readFileSync(target, 'utf8');
    const after = upsertBlock(before, block);
    writeIfChanged(target, after);
    updated.push(name);
  }

  const claudePath = join(dir, 'CLAUDE.md');
  if (opts.init && !existsSync(claudePath)) {
    writeIfChanged(claudePath, `${block}\n`);
    updated.push('CLAUDE.md (created)');
  }

  process.stderr.write(
    updated.length > 0
      ? `Updated: ${updated.join(', ')}\n`
      : 'No CLAUDE.md or AGENTS.md found; use --init to create CLAUDE.md.\n',
  );
}

try {
  main();
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
