# Contributing to ChromaBridge

This document describes the development environment, contribution workflow, testing
requirements, release process, and community resources for ChromaBridge.

## Ways to Contribute

Contributions are accepted in the following forms:

- Bug reports and fixes
- New features and tools
- Documentation improvements
- Tests and performance optimizations
- Translations and internationalization
- Ideas and proposals

## Getting Started

### Prerequisites

- **Node.js 22+** and **pnpm** (latest version) for building and testing from source. The
  packaged standalone bridge runs on **Node.js 22+** (runtime gate), and CI tests Node.js 22
  and 24.
- **Chrome/Chromium 116+** for testing. Use Chromium or Chrome for Testing for the managed
  background browser; branded Chrome may ignore `--load-extension`.
- **Git** for version control.
- Working knowledge of **TypeScript**.

### Development Setup

1. **Fork and clone the repository**

```bash
git clone https://github.com/YZBRH/ChromaBridge.git
cd ChromaBridge
```

2. **Install dependencies**

```bash
pnpm install
```

3. **Build the standalone extension and bridge**

```bash
pnpm build:standalone
```

This command builds `shared`, bundles the bridge, copies the bridge into the extension, and
builds the extension. The outputs are `app/chrome-extension/.output/chrome-mv3` and
`app/native-server/dist-standalone/chromabridge-bridge.mjs`.

4. **Load the extension in Chrome**
   - Open `chrome://extensions/`.
   - Enable "Developer mode".
   - Click "Load unpacked" and select `app/chrome-extension/.output/chrome-mv3` (the
     directory containing `manifest.json`; `pnpm dev` prints the development output
     directory).

## Project Structure

```text
chromabridge/
├── app/
│   ├── chrome-extension/     # Chrome extension (WXT + Vue 3)
│   │   ├── entrypoints/      # Background service worker, popup, sidepanel, content scripts, offscreen
│   │   ├── inject-scripts/   # Page-side helpers (actionability, a11y, web fetcher)
│   │   └── tests/            # Vitest tests
│   └── native-server/        # Standalone bridge (Fastify + TypeScript)
│       ├── src/mcp/          # MCP tools, policy, result budgeting
│       ├── src/server/       # HTTP/SSE MCP server
│       ├── src/standalone/   # Single-file entrypoint, stdio proxy, hub reuse/identity
│       └── src/bridge-host.ts # Extension WebSocket hub + instance routing
├── packages/
│   └── shared/               # Shared tool schemas, profiles, types, GM crypto
├── scripts/                  # Build/doc/version/agent-guide/release scripts
├── tests/e2e/                # Real-Chrome E2E smoke suite
└── docs/                     # Documentation
```

## Development Workflow

### Adding New Tools

1. **Define the tool schema in `packages/shared/src/tools.ts`**:

```typescript
{
  name: 'your_new_tool',
  description: 'Description of what your tool does',
  inputSchema: {
    type: 'object',
    properties: {
      // Define parameters
    },
    required: ['param1']
  }
}
```

2. **Implement the tool in `app/chrome-extension/entrypoints/background/tools/browser/`**:

```typescript
class YourNewTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.YOUR_NEW_TOOL;

  async execute(args: YourToolParams): Promise<ToolResult> {
    // Implementation
  }
}
```

3. **Export the tool in `app/chrome-extension/entrypoints/background/tools/browser/index.ts`**.

4. **Add tests in the appropriate test directory**.

5. **Update the tool documentation**: after building `chromabridge-shared`, run
   `node scripts/generate-tools-doc.mjs` to generate `docs/TOOLS.md` and
   `docs/TOOLS_zh.md`. Do not edit these files manually.

### Running Tests

```bash
pnpm test              # functional run (no coverage) + per-suite runtime
pnpm test:coverage     # per-suite coverage run with thresholds + runtime
pnpm test:extension    # Vitest only
pnpm test:native       # Jest only (no coverage)
pnpm test:agent-guide  # agent-guide installer tests
pnpm test:e2e          # real-Chrome E2E smoke suite (see below)
pnpm test:e2e:ui       # real-Chrome UI interaction scenarios
node --test scripts/check-manifest-version.test.mjs  # version-check script tests
```

- Extension coverage uses the Vitest `v8` provider and writes `text`, `json`,
  `json-summary`, and `lcov` reports to `app/chrome-extension/coverage/`. Initial thresholds
  are set from the current baseline (statements/lines 34, branches 66, functions 60; Vue
  SFCs are included in coverage). Raise them as tests are added; do not lower them.
- Native coverage is emitted to `app/native-server/coverage/` and enforced only when
  coverage is requested (`jest --coverage`). Thresholds are likewise set just below the
  measured baseline.
- Both runners print per-suite wall-clock time, and CI appends the same table to the job
  summary. A full extension and native coverage run is expected to stay under ~60s on a
  developer machine; the CI test step is kept under 90s.
- `pnpm --filter chromabridge-extension compile` runs `vue-tsc --noEmit` over the Vue SFCs
  (the root `pnpm typecheck` covers plain TypeScript only). Both are CI gates.
- **Production minify guard:** production builds deterministically minify
  `app/chrome-extension/inject-scripts/**` and fail if the built
  `.output/chrome-mv3/inject-scripts` artifacts are not the expected minified output within
  the 272 KiB total budget. CI enforces this after `pnpm build:standalone` with
  `CHROME_MCP_VERIFY_PRODUCTION_OUTPUT=1 pnpm --filter chromabridge-extension exec vitest run tests/build/inject-scripts-minify.test.ts --coverage=false`.

### Real-Chrome E2E Suite

`pnpm test:e2e` runs `tests/e2e/browser-smoke.mjs` against a real Chromium build. It starts
its own stdio bridge, fixture HTTP server, and temporary Chromium profiles, and cleans up
processes and temporary profiles afterwards. It covers:

- Bridge `initialize` and `tools/list`, plus `chrome_page_audit` `report`/`frames`/`focus`.
- Annotated `chrome_screenshot`.
- Multi-instance `start count:2`, localStorage isolation, and temporary-profile cleanup.
- Fail-fast background startup when the extension directory is missing.

`pnpm test:e2e:ui` runs `tests/e2e/ui-scenarios.mjs` with the same prerequisites and
environment variables. It covers interactive UI flows against a fixture page:
`chrome_read_page` refs, `chrome_fill_form` (text/select/checkbox/textarea),
`chrome_click_element` by label, `chrome_keyboard`, and `chrome_emulate` viewport override
and reset.

Prerequisites: run `pnpm build:standalone` first, and install Chromium/Chrome for Testing
(116+). Configure with environment variables if discovery does not find them:

| Variable                        | Meaning                                                                                |
| ------------------------------- | -------------------------------------------------------------------------------------- |
| `CHROME_MCP_E2E_CHROMIUM`       | Chrome/Chromium executable path (falls back to `CHROME_MCP_BROWSER_PATH`, PATH/system) |
| `CHROME_MCP_E2E_EXTENSION_PATH` | Unpacked extension dir (default `app/chrome-extension/.output/chrome-mv3`)             |
| `CHROME_MCP_E2E_BRIDGE_PATH`    | Single-file bridge (default built bundle, or set `CHROME_MCP_E2E_BRIDGE_PATH`)         |
| `CHROME_MCP_E2E_REQUIRE=1`      | Fail instead of skipping when prerequisites are missing                                |
| `CHROME_MCP_E2E_SKIP=1`         | Skip unconditionally                                                                   |
| `CHROME_MCP_E2E_KEEP_TMP=1`     | Keep temp dir for debugging                                                            |
| `CHROME_MCP_E2E_TIMEOUT_MS`     | Per-request timeout (default 120000)                                                   |

When Chromium or the extension/bridge build is absent, the suite prints an `E2E SKIP`
message and exits 0 (unless `CHROME_MCP_E2E_REQUIRE=1`). CI builds first and sets
`REQUIRE=1`, so a missing prerequisite fails the job.

### CI Jobs

- **Quality gate (Node 22 and 24)** — install, build shared, verify generated tool docs are
  current (`generate-tools-doc.mjs` + `git diff --exit-code`), typecheck, Vue SFC
  typecheck, lint all packages (shared/native/extension), Prettier checks (docs, scripts,
  E2E, native source, plus changed files across all packages), tests with coverage, agent
  guide tests, version-check script tests, build standalone, production minify guard, and,
  on Node 22, packaging/checksum verification.
- **Real-Chrome E2E (Linux)** — installs Chrome for Testing and Xvfb with Node 22, runs
  `pnpm build:standalone`, then `pnpm test:e2e` and `pnpm test:e2e:ui`.
- **OS smoke (Windows, macOS)** — Node 22 install, shared build, typecheck, agent-guide and
  version-check tests.

### Formatting (Prettier)

Formatting is owned by Prettier, configured in `.prettierrc.json` with ignore rules in
`.prettierignore`. The ESLint config ends with `eslint-config-prettier` so lint and format
do not conflict.

- Format everything: `pnpm format` (runs each package's `prettier --write` script).
- Format one file: `pnpm exec prettier --write <path>`; verify with
  `pnpm exec prettier --check <path>`.
- CI checks all docs/notices/workflows/check scripts/E2E tests plus `packages/shared/src`,
  `app/native-server/src`, and `app/chrome-extension/**` (except generated output). Some
  legacy source files are not yet Prettier-clean, so CI checks changed files across all
  packages. Format any modified file before opening a PR.

### Firefox Builds (Experimental)

`dev:firefox`, `build:firefox`, and `zip:firefox` in `app/chrome-extension/package.json`
select WXT's Firefox target. These targets are **experimental and unverified**: CI, release
packaging, and documentation cover Chrome/Chromium 116+ only. Do not publish Firefox output
as part of a release.

### Release Process

Releases are driven by `.github/workflows/release.yml` and mirrored locally for testing.

1. **Bump the version everywhere.** Use one version (`X.Y.Z`) in `package.json`,
   `app/chrome-extension/package.json`, `app/native-server/package.json`,
   `packages/shared/package.json`, and `PRODUCT_VERSION` in
   `app/native-server/src/constant/index.ts`. Add a matching top section
   `## [X.Y.Z] - YYYY-MM-DD` to `CHANGELOG.md`. Update the version badge, release table
   links, and test-result numbers in `README.md` / `README_zh.md`, as well as
   `releases/README.md`.
2. **Build and verify.** Run `pnpm install`, `pnpm build:standalone`,
   `pnpm --filter chromabridge-extension zip`, `pnpm test`, `pnpm typecheck`, `pnpm lint`,
   and `pnpm --filter chromabridge-extension compile`. `pnpm check:version` validates every
   package version, the built manifest, `PRODUCT_VERSION`, and the latest `CHANGELOG.md`
   version against the root `package.json`.
3. **CI release packaging.** Pushing a `vX.Y.Z` tag (or manually dispatching the workflow
   with an existing tag) runs the release workflow. It checks that the tag matches the
   package version, re-runs typecheck/lint/tests, and builds the standalone bundle and
   extension zip. It then stages 12 files into `release-staging/`:
   `chromabridge-extension-vX.Y.Z.zip`, `chromabridge-bridge-vX.Y.Z.mjs`, `使用说明.md`
   (from `docs/INSTALL_zh.md`), `插件编写手册.md` (from `docs/USERSCRIPT_GUIDE_zh.md`),
   `TOOLS.md`, `mcp-config.example.json`, `RELEASE_NOTES.md` (extracted from `CHANGELOG.md`
   by `scripts/extract-release-notes.mjs`), `SECURITY.md`, `THIRD_PARTY_NOTICES.md`,
   `LICENSE`, `LICENSES/GPL-3.0.txt`, and `LICENSES/MPL-2.0.txt`. It generates
   `SHA256SUMS.txt` with `scripts/release-checksums.mjs`, verifies it with `sha256sum -c`,
   wraps the directory in `chromabridge-vX.Y.Z.zip`, and publishes that combined archive as
   the single GitHub Release asset, with `RELEASE_NOTES.md` as the release body.
4. **Local `releases/` sync.** `releases/` is **gitignored** and local-only for testing;
   never commit it. After a local build, run `pnpm sync:release`
   (`scripts/sync-release.mjs`) to copy the same staged artifacts into `releases/vX.Y.Z/`,
   regenerate `SHA256SUMS.txt`, and refresh the per-version file table in
   `releases/README.md`. The script is idempotent, leaves historical version directories
   untouched, and verifies checksums. See `releases/README.md` for the convention that every
   release directory includes `插件编写手册.md`.

### Code Style Guidelines

- **TypeScript**: Use strict TypeScript with appropriate types.
- **ESLint**: Follow the configured ESLint rules (`pnpm lint`).
- **Prettier**: Format code with Prettier (`pnpm format`).
- **Naming**: Use descriptive names and follow existing patterns.
- **Comments**: Add JSDoc comments for public APIs.
- **Error Handling**: Handle errors explicitly and gracefully.

## Pull Request Process

1. **Create a feature branch**

```bash
git checkout -b feature/your-feature-name
```

2. **Apply changes**
   - Follow the code style guidelines.
   - Add tests for new functionality.
   - Update documentation as needed.

3. **Test changes**
   - Ensure all existing tests pass.
   - Test the Chrome extension manually.
   - Verify MCP protocol compatibility.

4. **Commit changes**

```bash
git add .
git commit -m "feat: add your feature description"
```

Use [Conventional Commits](https://www.conventionalcommits.org/):

- `feat:` for new features
- `fix:` for bug fixes
- `docs:` for documentation changes
- `test:` for adding tests
- `refactor:` for code refactoring

5. **Push and create a Pull Request**

```bash
git push origin feature/your-feature-name
```

## Bug Reports

Include the following in bug reports:

- **Environment**: OS, Chrome version, Node.js version.
- **Steps to reproduce**: Clear, step-by-step instructions.
- **Expected behavior**: What should happen.
- **Actual behavior**: What actually happens.
- **Screenshots/logs**: If applicable.
- **MCP client**: The MCP client in use (Claude Desktop, etc.).

## Feature Requests

Include the following in feature requests:

- **Use case**: Why the feature is needed.
- **Proposed solution**: How it should work.
- **Alternatives**: Any alternative solutions considered.
- **Additional context**: Screenshots, examples, etc.

## Development Tips

### Debugging the Chrome Extension

- Use Chrome DevTools to debug the extension popup and background scripts.
- Check `chrome://extensions/` for extension errors and reload after rebuilding (Chrome may
  cache the old service worker).
- Use `console.log` statements for debugging.
- Inspect bridge stderr for pairing, hub, and background-browser logs, including
  `Extension authenticated` and `[BackgroundBrowser]`. The standalone bridge has no
  native-messaging connection and no log directory.
- Use `chrome://extensions` and the popup pairing status to verify that the extension is
  paired with the same token and port.

### Testing the MCP Protocol

- Use MCP Inspector for protocol debugging.
- Test with different MCP clients (Claude Desktop, custom clients).
- Verify that tool schemas and responses match the MCP specification.
- Regenerate `docs/TOOLS.md` and `docs/TOOLS_zh.md` with
  `node scripts/generate-tools-doc.mjs` after changing tool schemas; do not edit them by
  hand.
- Run `pnpm check:version` after version-related changes and `pnpm test:agent-guide` after
  editing `docs/AGENT_GUIDE.md`; the installer tests cover the guide installation flow.

### Licenses and Third-Party Notices

The project is MIT-licensed (`LICENSE`). Third-party data and assets (the Wappalyzer
dataset under GPL-3.0, axe-core under MPL-2.0, UA presets, etc.) are documented in
`THIRD_PARTY_NOTICES.md`, with full GPL-3.0 and MPL-2.0 texts under `LICENSES/`. When adding
a third-party dependency, asset, or dataset, update `THIRD_PARTY_NOTICES.md` and add the
license text under `LICENSES/` when required.

## Resources

- [Model Context Protocol Specification](https://modelcontextprotocol.io/)
- [Chrome Extension Development](https://developer.chrome.com/docs/extensions/)
- [WXT Framework Documentation](https://wxt.dev/)
- [TypeScript Handbook](https://www.typescriptlang.org/docs/)

## Community

- **GitHub Issues**: Bug reports and feature requests.
- **GitHub Discussions**: Questions and general discussion.
- **Pull Requests**: Code contributions.

## License

Contributions to ChromaBridge are accepted under the MIT License.

## Contributor Guidance

### New Contributors

Contributors new to open source can use the following starting points:

1. **Start with a small scope**: Look for issues labeled `good first issue`.
2. **Read the code**: Familiarize yourself with the project structure and coding style.
3. **Ask questions**: Use GitHub Discussions for questions.
4. **Learn the tools**: Get familiar with Git, GitHub, TypeScript, and related tools.

### Experienced Contributors

- **Architecture improvements**: Propose system-level improvements.
- **Performance optimization**: Identify and fix performance bottlenecks.
- **New features**: Design and implement complex new features.
- **New contributor support**: Help new contributors get started.

### Documentation Contributions

- **API documentation**: Improve tool documentation and examples.
- **Tutorials**: Create usage guides and best practices.
- **Translations**: Translate documentation into other languages.
- **Video content**: Create demonstration videos and tutorials.

### Testing Contributions

- **Unit tests**: Write tests for new features.
- **Integration tests**: Test interactions between components.
- **Performance tests**: Benchmark performance and detect regressions.
- **User testing**: Perform functional testing in real-world scenarios.

## Contributor Recognition

Contributions are recognized through the following channels:

- **README acknowledgments**: Contributors are listed in the project README.
- **Release notes**: Contributors are acknowledged in version release notes.
- **Contributor badges**: Contributor badges are displayed on GitHub profiles.
- **Community recognition**: Contributions are acknowledged in community discussions.
