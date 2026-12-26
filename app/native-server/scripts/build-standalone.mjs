#!/usr/bin/env node
/**
 * Build the standalone, dependency-free bridge bundle.
 *
 * Output: dist-standalone/chromabridge-bridge.mjs
 *
 * The bundle inlines every JavaScript dependency; the extension and bridge
 * contain no LLM/agent features.
 */
import { build } from 'esbuild';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(here, '..');
const outDir = path.join(packageRoot, 'dist-standalone');
const outfile = path.join(outDir, 'chromabridge-bridge.mjs');

/**
 * Optional local-only display version (e.g. `1.0.2(33dedef)`) stamped by the
 * local post-commit release hook. Official builds leave it unset so the
 * bundle falls back to PRODUCT_VERSION and stays unchanged.
 */
const buildVersion = process.env.CHROMABRIDGE_BUILD_VERSION?.trim();

/**
 * `iconv-lite` (pulled in by `raw-body`, used by the MCP SDK's legacy SSE
 * server) ships every CJK/locale table and adds ~490 KB to the bundle. MCP
 * JSON bodies are UTF-8 by specification, so the standalone bundle resolves
 * `iconv-lite` to a tiny UTF-8-only decoder. Unknown charsets throw the same
 * `Encoding not recognized: ...` error raw-body maps to HTTP 415, so a
 * non-UTF-8 request is rejected rather than mis-decoded.
 */
const ICONV_LITE_UTF8_SHIM = `
import { StringDecoder } from 'node:string_decoder';

const SUPPORTED = new Set(['utf-8', 'utf8']);

function normalize(encoding) {
  return String(encoding || 'utf-8').trim().toLowerCase().replace(/_/g, '-');
}

export function encodingExists(encoding) {
  return SUPPORTED.has(normalize(encoding));
}

export function getDecoder(encoding) {
  if (!encodingExists(encoding)) {
    throw new Error("Encoding not recognized: '" + encoding + "'");
  }
  return new StringDecoder('utf8');
}

export function decode(buffer, encoding) {
  if (!encodingExists(encoding)) {
    throw new Error("Encoding not recognized: '" + encoding + "'");
  }
  return Buffer.from(buffer).toString('utf8');
}

export function encode(text, encoding) {
  if (!encodingExists(encoding)) {
    throw new Error("Encoding not recognized: '" + encoding + "'");
  }
  return Buffer.from(String(text), 'utf8');
}

export default { encodingExists, getDecoder, decode, encode };
`;

const iconvLiteUtf8Shim = {
  name: 'utf8-decoder-shim',
  setup(build) {
    // raw-body (via the MCP SDK's SSE server) is the only importer. Rewrite its
    // specifier before parsing so neither the bundle nor the metafile retains
    // the original dependency name.
    build.onLoad({ filter: /raw-body[\\/]index\.js$/ }, (args) => ({
      contents: readFileSync(args.path, 'utf8').replace(
        /require\((['"])iconv-lite\1\)/g,
        "require('utf8-decoder-shim')",
      ),
      loader: 'js',
    }));
    build.onResolve({ filter: /^(iconv-lite|utf8-decoder-shim)$/ }, () => ({
      path: 'utf8-decoder-shim',
      namespace: 'utf8-decoder-shim',
    }));
    build.onLoad({ filter: /.*/, namespace: 'utf8-decoder-shim' }, () => ({
      contents: ICONV_LITE_UTF8_SHIM,
      loader: 'js',
    }));
  },
};

mkdirSync(outDir, { recursive: true });

const result = await build({
  entryPoints: [path.join(packageRoot, 'src/standalone/entry.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile,
  absWorkingDir: packageRoot,
  banner: {
    js: [
      "import { createRequire as __mcpCreateRequire } from 'node:module';",
      'const require = __mcpCreateRequire(import.meta.url);',
    ].join('\n'),
  },
  ...(buildVersion
    ? { define: { __CHROMABRIDGE_BUILD_VERSION__: JSON.stringify(buildVersion) } }
    : {}),
  legalComments: 'none',
  sourcemap: false,
  minify: process.env.MINIFY !== 'false',
  metafile: process.env.BRIDGE_METAFILE === '1',
  plugins: [iconvLiteUtf8Shim],
  logLevel: 'info',
});

if (result.metafile && process.env.BRIDGE_METAFILE === '1') {
  writeFileSync(`${outfile}.meta.json`, JSON.stringify(result.metafile));
}

const size = statSync(outfile).size;
console.log(`[standalone] ${outfile} (${(size / 1024 / 1024).toFixed(2)} MB)`);
