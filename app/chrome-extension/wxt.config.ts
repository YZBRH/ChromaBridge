import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';
import { viteStaticCopy } from 'vite-plugin-static-copy';
import { config } from 'dotenv';
import { resolve } from 'path';
import Icons from 'unplugin-icons/vite';
import Components from 'unplugin-vue-components/vite';
import IconsResolver from 'unplugin-icons/resolver';
import {
  formatInjectScriptsReport,
  minifyInjectScriptsInDir,
  resolveInjectScriptDirs,
  shouldLogInjectScriptsReport,
  verifyMinifiedInjectScripts,
} from './build/inject-scripts-minify';

config({ path: resolve(process.cwd(), '.env') });
config({ path: resolve(process.cwd(), '.env.local') });

// Fixed key for the ChromaBridge extension id (cdkefhjjhbjddbbgginjcefgiamkkghp).
// Override with the CHROME_EXTENSION_KEY environment variable for dev builds.
const CHROME_EXTENSION_KEY =
  process.env.CHROME_EXTENSION_KEY ||
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA1udSAJF9wg2LBmcUma6TgEy/vcosPBAv+gaegxrAYt6QEs55gAsYNxnfSsqHhmIui6ciPCr5GDmar0KVM5/W2j7+w6LYKUwPC+tc6zuhDPCYk025qyIb5aESJZEN0+VIYhXjqOA3gZl6x9culZFAp0eHqMFcAfHGkLkWMH26Bvq/KY+V+FG+Jft7/Pj3i78SFOMzvRS6k5/9rcck4uEbcQIbNGky3sFpEn4kTjRxz6a6aEedQOYBkSxbcqiFm3X84Mvu1HNpyTd9PMEf/X5ip0mq45wrBVoJdfSZI3x0ynh/2W9jWUK/g+Xavq30RBhdGCwxuLhwDWxuOc70VF60VQIDAQAB';
// Detect dev mode early for manifest-level switches
const IS_DEV = process.env.NODE_ENV !== 'production' && process.env.MODE !== 'production';
// Optional local-only display version (e.g. `1.0.2(33dedef)`), stamped by the
// local post-commit release hook. Official builds leave this unset, keeping
// the generated manifest byte-for-byte identical to package.json's version.
const BUILD_VERSION = process.env.CHROMABRIDGE_BUILD_VERSION?.trim();

/**
 * Production-only post-build step: replace the verbatim `inject-scripts/*.js`
 * copies with deterministic esbuild-minified versions.
 *
 * `apply: 'build'` + the resolved mode check keep `wxt dev` output readable.
 * `enforce: 'post'` makes this run after `viteStaticCopy` has written the
 * originals. It then re-reads the shipped files and fails the build unless each
 * one is byte-for-byte the expected minified output (the artifact guard).
 */
function injectScriptsMinifyPlugin() {
  let isProductionBuild = false;
  let projectRoot = process.cwd();

  return {
    name: 'chromabridge:minify-inject-scripts',
    apply: 'build' as const,
    enforce: 'post' as const,
    configResolved(config: { command: string; mode: string; root: string }) {
      isProductionBuild = config.command === 'build' && config.mode === 'production';
      projectRoot = config.root || projectRoot;
    },
    async writeBundle(options: { dir?: string }) {
      if (!isProductionBuild || !options.dir) return;

      const { sourceDir, outputDir } = resolveInjectScriptDirs(projectRoot, options.dir);
      const report = await minifyInjectScriptsInDir(sourceDir, outputDir);
      // Fail closed if anything (including a later copy step) left unminified or
      // syntactically invalid files in the shipped output.
      await verifyMinifiedInjectScripts(sourceDir, outputDir);

      // WXT runs several bundle passes per build; log the result once.
      if (shouldLogInjectScriptsReport(outputDir)) {
        console.log(formatInjectScriptsReport(report));
      }
    },
  };
}

// See https://wxt.dev/api/config.html
export default defineConfig({
  modules: ['@wxt-dev/module-vue'],
  runner: {
    // 方案1: 禁用自动启动（推荐）
    disabled: true,

    // 方案2: 如果要启用自动启动并使用现有配置，取消注释下面的配置
    // chromiumArgs: [
    //   '--user-data-dir=' + homedir() + (process.platform === 'darwin'
    //     ? '/Library/Application Support/Google/Chrome'
    //     : process.platform === 'win32'
    //     ? '/AppData/Local/Google/Chrome/User Data'
    //     : '/.config/google-chrome'),
    //   '--remote-debugging-port=9222',
    // ],
  },
  zip: {
    // Produces chromabridge-extension-v<version>.zip
    artifactTemplate: 'chromabridge-extension-v{{version}}.zip',
    zipSources: false,
  },
  manifest: {
    // Use environment variable for the key, fallback to undefined if not set
    key: CHROME_EXTENSION_KEY,
    default_locale: 'zh_CN',
    name: '__MSG_extensionName__',
    description: '__MSG_extensionDescription__',
    // Chrome displays `version_name` in place of the numeric `version`; WXT
    // derives `version` via simplifyVersion() so `1.0.2(abc1234)` still emits
    // numeric `version: "1.0.2"`.
    ...(BUILD_VERSION ? { version_name: BUILD_VERSION } : {}),
    // Matches the documented 116+ baseline. `userScripts` (Chrome 120+) is
    // declared below; Chrome <120 ignores the unknown permission, and the
    // userscripts module feature-detects `chrome.userScripts` and falls back to
    // debugger injection. Tradeoff: when a <120 install later upgrades to a
    // Chrome that recognizes `userScripts`, Chrome treats it as a privilege
    // increase and asks the user to re-enable the extension once. Raising
    // minimum_chrome_version to 120 avoids that prompt but drops 116-119
    // support, which the rest of the extension still supports.
    minimum_chrome_version: '116',
    permissions: [
      'tabs',
      'activeTab',
      'scripting',
      'contextMenus',
      'downloads',
      'notifications',
      'cookies',
      'webRequest',
      'webNavigation',
      'debugger',
      'history',
      'bookmarks',
      'offscreen',
      'storage',
      // User script code and @require/@resource caches can exceed the default
      // 10 MB storage quota; unlimitedStorage keeps saves from failing.
      'unlimitedStorage',
      // GM_webRequest uses session rules for cancel/redirect/modifyHeaders;
      // the WithHostAccess variant is required for the latter two.
      'declarativeNetRequestWithHostAccess',
      // Web toolkit proxy module (proxy cannot be an optional permission).
      'proxy',
      'webRequestAuthProvider',
      'alarms',
      // Allow programmatic control of Chrome Side Panel
      'sidePanel',
      // Dynamic user scripts (Chrome 120+; may require the per-extension toggle)
      'userScripts',
    ],
    host_permissions: ['<all_urls>'],
    // WebRTC privacy policy is requested from the Web 工具集 sidepanel only
    // when the user enables that module.
    optional_permissions: ['privacy'],
    action: {
      default_popup: 'popup.html',
      default_title: 'ChromaBridge',
    },
    // Chrome Side Panel entry for workflow management
    // Ref: https://developer.chrome.com/docs/extensions/reference/api/sidePanel
    side_panel: {
      default_path: 'sidepanel.html',
    },
    // Keyboard shortcuts for quick triggers
    commands: {
      // run_quick_trigger_1: {
      //   suggested_key: { default: 'Ctrl+Shift+1' },
      //   description: 'Run quick trigger 1',
      // },
      // run_quick_trigger_2: {
      //   suggested_key: { default: 'Ctrl+Shift+2' },
      //   description: 'Run quick trigger 2',
      // },
      // run_quick_trigger_3: {
      //   suggested_key: { default: 'Ctrl+Shift+3' },
      //   description: 'Run quick trigger 3',
      // },
      // open_workflow_sidepanel: {
      //   suggested_key: { default: 'Ctrl+Shift+O' },
      //   description: 'Open workflow sidepanel',
      // },
      toggle_web_editor: {
        suggested_key: { default: 'Ctrl+Shift+O', mac: 'Command+Shift+O' },
        description: 'Toggle Web Editor mode',
      },
    },
    web_accessible_resources: [
      {
        resources: [
          // Only files that page-scoped code must load directly. The MAIN-world
          // props agent is injected by file path; every other inject-script is
          // injected through scripting.executeScript and does not need a
          // web-accessible URL. Do not widen this back to /inject-scripts/*.
          '/inject-scripts/props-agent.js',
          '/toolkit/tech/*', // 技术栈指纹库由页面侧扫描脚本读取
        ],
        matches: ['<all_urls>'],
      },
    ],
    // 注意：以下安全策略在开发环境会阻断 dev server 的资源加载，
    // 只在生产环境启用，开发环境交由 WXT 默认策略处理。
    ...(IS_DEV
      ? {}
      : {
          cross_origin_embedder_policy: { value: 'require-corp' as const },
          cross_origin_opener_policy: { value: 'same-origin' as const },
          content_security_policy: {
            // Allow inline styles injected by Vite (compiled CSS) and data images used in UI thumbnails
            extension_pages:
              "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:;",
          },
        }),
  },
  vite: (env) => ({
    plugins: [
      // TailwindCSS v4 Vite plugin – no PostCSS config required
      tailwindcss(),
      // Auto-register SVG icons as Vue components; all icons are bundled locally
      Components({
        dts: false,
        resolvers: [IconsResolver({ prefix: 'i', enabledCollections: ['lucide', 'mdi', 'ri'] })],
      }) as any,
      Icons({ compiler: 'vue3', autoInstall: false }) as any,
      // Production-only: minify inject-scripts after viteStaticCopy writes them.
      injectScriptsMinifyPlugin() as any,
      // Ensure static assets are available as early as possible to avoid race conditions in dev
      // Copy workers/_locales/inject-scripts into the build output before other steps
      viteStaticCopy({
        targets: [
          {
            src: 'inject-scripts/*.js',
            dest: 'inject-scripts',
          },
          {
            src: '_locales/**/*',
            dest: '_locales',
          },
          {
            // Full axe-core engine: copied as a standalone asset and injected
            // lazily by chrome_page_audit only for action:"a11y" + engine:"axe".
            src: 'node_modules/axe-core/axe.min.js',
            dest: 'axe',
          },
        ],
        // Use writeBundle so outDir exists for dev and prod
        hook: 'writeBundle',
        // Enable watch so changes to these files are reflected during dev
        watch: {
          // Use default patterns inferred from targets; explicit true enables watching
          // Vite plugin will watch src patterns and re-copy on change
        } as any,
      }) as any,
    ],
    build: {
      // Chrome 116+ is the documented baseline; targeting it avoids the
      // async/optional-chaining/nullish/spread downlevel transforms that the
      // old es2015 target injected into every bundle.
      target: 'chrome116',
      // 非生产环境下生成sourcemap（dev 保留可读性）
      sourcemap: env.mode !== 'production',
      // 禁用gzip 压缩大小报告，因为压缩大型文件可能会很慢
      reportCompressedSize: false,
      // chunk大小超过1500kb是触发警告
      chunkSizeWarningLimit: 1500,
      // Minify JS and CSS only for production builds; dev stays readable and
      // debuggable.
      minify: env.mode === 'production' ? 'esbuild' : false,
      cssMinify: env.mode === 'production',
    },
  }),
});
