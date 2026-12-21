<script setup lang="ts">
import { computed, ref } from 'vue';
import { NATIVE_HOST } from '@/common/constants';
import LanguageToggle from '../shared/components/LanguageToggle.vue';
import { useDocumentTitle, useUiLocale } from '../shared/composables/useUiLocale';

const COMMANDS = {
  run: 'CHROME_MCP_BRIDGE_TOKEN=<token> node ~/Downloads/chromabridge-bridge.mjs',
  claudeAdd:
    'claude mcp add chromabridge -e CHROME_MCP_BRIDGE_TOKEN=<token> -- node ~/Downloads/chromabridge-bridge.mjs --stdio',
  mcpUrl: 'http://127.0.0.1:' + NATIVE_HOST.DEFAULT_PORT + '/mcp',
  help: 'node ~/Downloads/chromabridge-bridge.mjs --help',
  stdio: 'CHROME_MCP_BRIDGE_TOKEN=<token> node ~/Downloads/chromabridge-bridge.mjs --stdio',
} as const;

type CommandKey = keyof typeof COMMANDS;

const agentTheme = document.documentElement.dataset.agentTheme || 'warm-editorial';
const { t } = useUiLocale();
useDocumentTitle(() => t('pages.welcome.title'));
const copiedKey = ref<CommandKey | null>(null);

const DIAGNOSTICS = computed<ReadonlyArray<{ label: string; key: CommandKey }>>(() => [
  { label: t('pages.welcome.diagHelp'), key: 'help' },
  { label: t('pages.welcome.diagStdio'), key: 'stdio' },
]);

function copyLabel(key: CommandKey): string {
  return copiedKey.value === key ? t('pages.welcome.copied') : t('pages.welcome.copy');
}

function copyColor(key: CommandKey): string {
  return copiedKey.value === key ? 'var(--ac-success)' : 'var(--ac-text-muted)';
}

async function copyCommand(key: CommandKey): Promise<void> {
  try {
    await navigator.clipboard.writeText(COMMANDS[key]);
    copiedKey.value = key;
    window.setTimeout(() => {
      if (copiedKey.value === key) copiedKey.value = null;
    }, 2000);
  } catch (err) {
    console.error('Failed to copy:', err);
    copiedKey.value = null;
  }
}

async function downloadBridge(): Promise<void> {
  try {
    await chrome.downloads.download({
      url: chrome.runtime.getURL('bridge/chromabridge-bridge.mjs'),
      filename: 'chromabridge-bridge.mjs',
      saveAs: true,
    });
  } catch (err) {
    console.error('Failed to download bridge:', err);
  }
}

function openDocs(): void {
  const section = document.getElementById('troubleshooting');
  if (section instanceof HTMLDetailsElement) section.open = true;
  section?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
</script>

<template>
  <div class="agent-theme welcome-root" :data-agent-theme="agentTheme">
    <div class="min-h-screen flex flex-col">
      <header class="welcome-header flex-none px-6 py-5">
        <div
          class="max-w-3xl mx-auto flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
        >
          <div class="flex items-center gap-3 min-w-0">
            <div class="welcome-icon flex items-center justify-center flex-shrink-0">
              <img
                class="welcome-logo"
                src="/icon/96.png"
                width="40"
                height="40"
                alt=""
                aria-hidden="true"
              />
            </div>
            <div class="min-w-0">
              <h1 class="welcome-title text-lg font-medium tracking-tight">
                {{ t('pages.welcome.title') }}
              </h1>
              <p class="welcome-muted text-sm">{{ t('pages.welcome.subtitle') }}</p>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-2 sm:flex-shrink-0">
            <LanguageToggle />
            <button class="welcome-button px-3 py-2 text-xs font-medium ac-btn" @click="openDocs">
              {{ t('pages.welcome.docsButton') }}
            </button>
          </div>
        </div>
      </header>

      <main class="flex-1 px-6 py-8">
        <div class="max-w-3xl mx-auto space-y-6">
          <section class="welcome-card welcome-card--primary p-6">
            <h2 class="welcome-title text-xl font-medium">
              {{ t('pages.welcome.bridgeTitle') }}
            </h2>
            <p class="welcome-muted text-sm mt-2">
              {{ t('pages.welcome.bridgeDesc') }}
            </p>
            <p class="welcome-muted text-sm mt-2">
              {{ t('pages.welcome.tokenHint')
              }}<code class="welcome-code"
                >node -e "console.log(require('crypto').randomBytes(16).toString('hex'))"</code
              >
            </p>

            <div class="mt-4 space-y-3">
              <button class="ac-btn px-4 py-2 text-sm font-medium" @click="downloadBridge">
                {{ t('pages.welcome.downloadBridge') }}
              </button>

              <div class="welcome-command-row flex items-center justify-between gap-3 px-4 py-3">
                <code class="welcome-code text-sm break-all">{{ COMMANDS.claudeAdd }}</code>
                <button
                  class="welcome-mono px-2 py-1 text-xs font-medium ac-btn flex-shrink-0"
                  :style="{ color: copyColor('claudeAdd') }"
                  @click="copyCommand('claudeAdd')"
                >
                  {{ copyLabel('claudeAdd') }}
                </button>
              </div>

              <div class="welcome-command-row flex items-center justify-between gap-3 px-4 py-3">
                <code class="welcome-code text-sm break-all">{{ COMMANDS.run }}</code>
                <button
                  class="welcome-mono px-2 py-1 text-xs font-medium ac-btn flex-shrink-0"
                  :style="{ color: copyColor('run') }"
                  @click="copyCommand('run')"
                >
                  {{ copyLabel('run') }}
                </button>
              </div>

              <div class="welcome-alt-row welcome-muted px-4 py-3 text-xs">
                {{ t('pages.welcome.nodeRequirement') }}
              </div>
            </div>

            <div
              class="mt-6 pt-5"
              :style="{ borderTop: 'var(--ac-border-width) solid var(--ac-border)' }"
            >
              <h3 class="welcome-title text-sm font-medium">
                {{ t('pages.welcome.mcpUrlTitle') }}
              </h3>
              <p class="welcome-muted text-sm mt-1">
                {{ t('pages.welcome.mcpUrlDesc')
                }}<code class="welcome-code">Authorization: Bearer &lt;token&gt;</code
                >{{ t('pages.welcome.sentencePeriod') }}
              </p>

              <div
                class="welcome-command-row mt-3 flex items-center justify-between gap-3 px-4 py-3"
              >
                <code class="welcome-code text-sm break-all">{{ COMMANDS.mcpUrl }}</code>
                <button
                  class="welcome-mono px-2 py-1 text-xs font-medium ac-btn flex-shrink-0"
                  :style="{ color: copyColor('mcpUrl') }"
                  @click="copyCommand('mcpUrl')"
                >
                  {{ copyLabel('mcpUrl') }}
                </button>
              </div>

              <p class="welcome-subtle text-xs mt-3">
                {{ t('pages.welcome.mcpUrlTip') }}
              </p>
            </div>
          </section>

          <details id="troubleshooting" class="welcome-card overflow-hidden">
            <summary
              class="px-6 py-4 cursor-pointer select-none flex items-center justify-between gap-4"
            >
              <div class="min-w-0">
                <div class="welcome-title text-sm font-medium">
                  {{ t('pages.welcome.troubleshootingTitle') }}
                </div>
                <div class="welcome-muted text-xs">
                  {{ t('pages.welcome.troubleshootingSummary') }}
                </div>
              </div>
              <span class="welcome-mono welcome-subtle text-xs flex-shrink-0"
                >--help · --stdio</span
              >
            </summary>

            <div class="px-6 pb-6 space-y-4">
              <div class="welcome-alt-row p-4">
                <div class="text-sm font-medium">{{ t('pages.welcome.diagnosticsTitle') }}</div>
                <p class="welcome-muted text-sm mt-1">
                  <code class="welcome-code">--help</code>{{ t('pages.welcome.diagnosticsHelp')
                  }}<code class="welcome-code">--stdio</code>{{ t('pages.welcome.sentencePeriod') }}
                </p>

                <div class="mt-3 space-y-2">
                  <div
                    v-for="item in DIAGNOSTICS"
                    :key="item.key"
                    class="welcome-command-row flex items-center justify-between gap-3 px-3 py-2"
                  >
                    <div class="min-w-0">
                      <div
                        class="welcome-mono welcome-subtle text-[10px] uppercase tracking-widest font-medium"
                      >
                        {{ item.label }}
                      </div>
                      <code class="welcome-code text-xs break-all">{{ COMMANDS[item.key] }}</code>
                    </div>
                    <button
                      class="welcome-mono px-2 py-1 text-xs font-medium ac-btn flex-shrink-0"
                      :style="{ color: copyColor(item.key) }"
                      @click="copyCommand(item.key)"
                    >
                      {{ copyLabel(item.key) }}
                    </button>
                  </div>
                </div>
              </div>

              <div class="flex">
                <button
                  class="welcome-button px-3 py-2 text-xs font-medium ac-btn"
                  @click="openDocs"
                >
                  {{ t('pages.welcome.openDocsButton') }}
                </button>
              </div>
            </div>
          </details>
        </div>
      </main>
    </div>
  </div>
</template>

<style scoped>
.welcome-root {
  min-height: 100%;
  background: var(--ac-bg);
  background-image: var(--ac-bg-pattern);
  background-size: var(--ac-bg-pattern-size);
  color: var(--ac-text);
  font-family: var(--ac-font-body);
}

.welcome-header {
  background: var(--ac-header-bg);
  border-bottom: var(--ac-border-width) solid var(--ac-header-border);
  backdrop-filter: blur(8px);
}

.welcome-card {
  background: var(--ac-surface);
  border: var(--ac-border-width) solid var(--ac-border);
  border-radius: var(--ac-radius-card);
  box-shadow: var(--ac-shadow-card);
}

.welcome-card--primary {
  box-shadow: var(--ac-shadow-float);
}

.welcome-icon {
  width: 40px;
  height: 40px;
  border-radius: var(--ac-radius-card, 12px);
  overflow: hidden;
  background: transparent;
  flex: none;
}

.welcome-logo {
  display: block;
  width: 40px;
  height: 40px;
  object-fit: contain;
}

.welcome-title {
  font-family: var(--ac-font-heading);
  color: var(--ac-text);
}

.welcome-muted {
  color: var(--ac-text-muted);
}

.welcome-subtle {
  color: var(--ac-text-subtle);
}

.welcome-mono {
  font-family: var(--ac-font-mono);
}

.welcome-code {
  font-family: var(--ac-font-code);
  overflow-wrap: anywhere;
  word-break: break-word;
}

.welcome-button {
  font-family: var(--ac-font-mono);
  color: var(--ac-text-muted);
  background: var(--ac-surface);
  border: var(--ac-border-width) solid var(--ac-border);
  border-radius: var(--ac-radius-button);
  cursor: pointer;
  transition:
    background-color 0.2s ease,
    color 0.2s ease,
    border-color 0.2s ease,
    box-shadow 0.2s ease,
    opacity 0.2s ease,
    transform 0.2s ease,
    outline-color 0.2s ease;
}

.welcome-button:hover {
  background: var(--ac-hover-bg-subtle);
}

.welcome-command-row {
  background: var(--ac-code-bg);
  border: var(--ac-border-width) solid var(--ac-code-border);
  border-radius: var(--ac-radius-inner);
}

.welcome-alt-row {
  background: var(--ac-surface-muted);
  border: var(--ac-border-width) solid var(--ac-border);
  border-radius: var(--ac-radius-inner);
}

.welcome-report-card {
  background: var(--ac-diff-del-bg);
  border: var(--ac-border-width) solid var(--ac-diff-del-border);
  border-radius: var(--ac-radius-inner);
}

.welcome-code-inline {
  background: var(--ac-hover-bg-subtle);
  border: var(--ac-border-width) solid var(--ac-border);
  border-radius: var(--ac-radius-inner, 8px);
}

.ac-btn {
  cursor: pointer;
  transition:
    background-color 0.2s ease,
    color 0.2s ease,
    border-color 0.2s ease,
    box-shadow 0.2s ease,
    opacity 0.2s ease,
    transform 0.2s ease,
    outline-color 0.2s ease;
}

.ac-btn:hover {
  opacity: 0.8;
}

summary {
  list-style: none;
}

.welcome-card > summary:focus-visible {
  outline-offset: -2px;
  border-radius: var(--ac-radius-card, 12px);
}

summary::-webkit-details-marker {
  display: none;
}
</style>
