<template>
  <div class="px-4 py-4 space-y-3">
    <!-- Connection Status -->
    <div
      class="bg-white rounded-lg border border-slate-200 p-3 flex items-center justify-between gap-3"
    >
      <div class="flex items-center gap-2 text-sm text-slate-700 min-w-0">
        <span :class="['inline-flex h-2 w-2 rounded-full shrink-0', connectionDotClass]" />
        <span class="font-semibold shrink-0">{{ t('sidepanel.debugger.title') }}</span>
        <span class="text-slate-400 shrink-0">·</span>
        <span class="text-slate-600 truncate">{{ connectionText }}</span>
      </div>

      <button
        class="shrink-0 inline-flex items-center justify-center rounded-lg px-3 py-1.5 text-xs font-medium transition border bg-white text-slate-700 border-slate-200 hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed"
        :disabled="rpc.connecting.value || rpc.reconnecting.value"
        @click="handleReconnect"
      >
        {{
          rpc.connecting.value || rpc.reconnecting.value
            ? t('sidepanel.debugger.reconnecting')
            : t('sidepanel.debugger.reconnect')
        }}
      </button>
    </div>

    <!-- Debugger State -->
    <div class="bg-white rounded-lg border border-slate-200 p-4 space-y-3">
      <div class="flex items-center justify-between gap-3">
        <div class="text-slate-800 font-semibold">{{ t('sidepanel.debugger.status') }}</div>
        <div class="text-xs text-slate-400">
          <span v-if="debuggerClient.busy.value">{{ t('sidepanel.debugger.working') }}</span>
          <span v-else-if="rpc.pendingCount.value > 0">{{
            t('sidepanel.debugger.pending', { count: rpc.pendingCount.value })
          }}</span>
        </div>
      </div>

      <div class="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
        <div class="text-slate-500">runId</div>
        <div class="font-mono text-xs text-slate-800 break-all">
          {{ runIdDisplay }}
        </div>

        <div class="text-slate-500">status</div>
        <div class="text-slate-800">
          <span
            :class="[
              'inline-flex items-center px-2 py-0.5 rounded text-xs',
              debuggerState?.status === 'attached'
                ? 'bg-emerald-50 text-emerald-700'
                : 'bg-slate-100 text-slate-600',
            ]"
          >
            {{ debuggerState?.status ?? '—' }}
          </span>
        </div>

        <div class="text-slate-500">execution</div>
        <div class="text-slate-800">
          <span
            :class="[
              'inline-flex items-center px-2 py-0.5 rounded text-xs',
              debuggerState?.execution === 'paused'
                ? 'bg-amber-50 text-amber-700'
                : debuggerState?.execution === 'running'
                  ? 'bg-blue-50 text-blue-700'
                  : 'bg-slate-100 text-slate-600',
            ]"
          >
            {{ debuggerState?.execution ?? '—' }}
          </span>
        </div>

        <div class="text-slate-500">currentNodeId</div>
        <div class="font-mono text-xs text-slate-800 break-all">
          {{ debuggerState?.currentNodeId ?? '—' }}
        </div>

        <div class="text-slate-500">pauseReason</div>
        <div class="text-xs text-slate-800">
          {{ pauseReasonDisplay }}
        </div>
      </div>

      <!-- Control Buttons -->
      <div class="pt-3 border-t border-slate-100 flex flex-wrap gap-2">
        <button
          :class="[
            'inline-flex items-center justify-center rounded-lg px-3 py-2 text-sm font-medium transition border',
            canAttach
              ? 'bg-emerald-500 text-white border-emerald-500 hover:bg-emerald-600'
              : 'bg-white text-slate-400 border-slate-200 cursor-not-allowed',
          ]"
          :disabled="!canAttach"
          @click="handleAttach"
        >
          {{ t('sidepanel.debugger.attach') }}
        </button>
        <button
          :class="[
            'inline-flex items-center justify-center rounded-lg px-3 py-2 text-sm font-medium transition border',
            canDetach
              ? 'bg-white text-slate-800 border-slate-200 hover:bg-slate-50'
              : 'bg-white text-slate-400 border-slate-200 cursor-not-allowed',
          ]"
          :disabled="!canDetach"
          @click="handleDetach"
        >
          {{ t('sidepanel.debugger.detach') }}
        </button>
        <button
          :class="[
            'inline-flex items-center justify-center rounded-lg px-3 py-2 text-sm font-medium transition border',
            canPause
              ? 'bg-amber-500 text-white border-amber-500 hover:bg-amber-600'
              : 'bg-white text-slate-400 border-slate-200 cursor-not-allowed',
          ]"
          :disabled="!canPause"
          @click="handlePause"
        >
          {{ t('sidepanel.debugger.pause') }}
        </button>
        <button
          :class="[
            'inline-flex items-center justify-center rounded-lg px-3 py-2 text-sm font-medium transition border',
            canResume
              ? 'bg-blue-500 text-white border-blue-500 hover:bg-blue-600'
              : 'bg-white text-slate-400 border-slate-200 cursor-not-allowed',
          ]"
          :disabled="!canResume"
          @click="handleResume"
        >
          {{ t('sidepanel.debugger.resume') }}
        </button>
        <button
          :class="[
            'inline-flex items-center justify-center rounded-lg px-3 py-2 text-sm font-medium transition border',
            canStepOver
              ? 'bg-white text-slate-800 border-slate-200 hover:bg-slate-50'
              : 'bg-white text-slate-400 border-slate-200 cursor-not-allowed',
          ]"
          :disabled="!canStepOver"
          @click="handleStepOver"
        >
          {{ t('sidepanel.debugger.stepOver') }}
        </button>
      </div>

      <!-- Error Display -->
      <div v-if="errorText" class="text-sm text-red-600 bg-red-50 rounded px-3 py-2">
        {{ errorText }}
      </div>
    </div>

    <!-- Breakpoints -->
    <div class="bg-white rounded-lg border border-slate-200 p-4">
      <div class="flex items-center justify-between gap-3 mb-2">
        <div class="text-slate-800 font-semibold">{{ t('sidepanel.debugger.breakpoints') }}</div>
        <div class="text-xs text-slate-400">
          {{ t('sidepanel.debugger.breakpointTotal', { count: breakpoints.length }) }}
        </div>
      </div>

      <div v-if="breakpoints.length === 0" class="text-sm text-slate-500">
        {{ t('sidepanel.debugger.noBreakpoints') }}
      </div>

      <ul v-else class="divide-y divide-slate-100">
        <li
          v-for="bp in breakpoints"
          :key="bp.nodeId"
          class="py-2 flex items-start justify-between"
        >
          <div class="min-w-0">
            <div class="font-mono text-xs text-slate-800 break-all">{{ bp.nodeId }}</div>
          </div>
          <span
            class="ml-3 inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] whitespace-nowrap"
            :class="
              bp.enabled
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                : 'bg-slate-50 text-slate-600 border-slate-200'
            "
          >
            {{
              bp.enabled ? t('sidepanel.debugger.enabledTag') : t('sidepanel.debugger.disabledTag')
            }}
          </span>
        </li>
      </ul>
    </div>
  </div>
</template>

<script lang="ts" setup>
import { computed, onUnmounted, watch } from 'vue';

import type { DebuggerState } from '@/entrypoints/background/record-replay-v3/domain/debug';
import type { PauseReason } from '@/entrypoints/background/record-replay-v3/domain/events';
import type { RunId } from '@/entrypoints/background/record-replay-v3/domain/ids';

import { useRRV3Debugger, useRRV3Rpc } from '../../composables';
import { useUiLocale } from '@/entrypoints/shared/composables';

const { t } = useUiLocale();

// ==================== Props ====================

const props = defineProps<{
  runId: RunId;
}>();

// ==================== Composables ====================

const normalizedRunId = computed<RunId>(() => String(props.runId ?? '').trim() as RunId);
const hasRunId = computed(() => normalizedRunId.value.length > 0);

const rpc = useRRV3Rpc({ autoConnect: true });
const debuggerClient = useRRV3Debugger({
  rpc,
  getRunId: () => (hasRunId.value ? normalizedRunId.value : null),
  autoRefreshOnEvents: true,
});

// ==================== Computed ====================

const debuggerState = computed<DebuggerState | null>(() => debuggerClient.state.value);
const breakpoints = computed(() => debuggerState.value?.breakpoints ?? []);
const runIdDisplay = computed(() => (hasRunId.value ? normalizedRunId.value : '—'));
const debuggerErrorKeys: Record<string, string> = {
  'Invalid response format': 'sidepanel.debugger.errorInvalidResponse',
  'Invalid DebuggerState in response': 'sidepanel.debugger.errorInvalidState',
  'Unknown error': 'sidepanel.debugger.errorUnknown',
  'Response missing ok field': 'sidepanel.debugger.errorMissingOk',
  'RR V3 RPC: max reconnect attempts reached': 'sidepanel.debugger.errorMaxReconnect',
  'chrome.runtime.connect not available': 'sidepanel.debugger.errorRuntimeUnavailable',
  'RR V3 RPC: not connected': 'sidepanel.debugger.errorNotConnected',
  'RR V3 RPC disconnected': 'sidepanel.debugger.errorDisconnected',
  'RPC request aborted': 'sidepanel.debugger.errorRequestAborted',
  'RPC request already aborted': 'sidepanel.debugger.errorRequestAlreadyAborted',
};
function localizeDebuggerError(raw: string): string {
  const key = debuggerErrorKeys[raw];
  if (key) return t(key);
  const requiresRunId = raw.match(/^(debug\.[A-Za-z]+) requires runId$/);
  if (requiresRunId) {
    return t('sidepanel.debugger.errorRequiresRunId', { command: requiresRunId[1] });
  }
  const disconnectReason = raw.match(/^RR V3 RPC disconnected: ([\s\S]*)$/);
  if (disconnectReason) {
    return t('sidepanel.debugger.errorDisconnectedReason', { reason: disconnectReason[1] });
  }
  const connectionFailed = raw.match(/^Connection failed: ([\s\S]*)$/);
  if (connectionFailed) {
    return t('sidepanel.debugger.errorConnectionFailed', { reason: connectionFailed[1] });
  }
  const rpcTimeout = raw.match(/^RPC timeout \((\d+)ms\): (.+)$/);
  if (rpcTimeout) {
    return t('sidepanel.debugger.errorRpcTimeout', { ms: rpcTimeout[1], method: rpcTimeout[2] });
  }
  const rpcError = raw.match(/^RPC error: (.+)$/);
  if (rpcError) {
    return t('sidepanel.debugger.errorRpc', { method: rpcError[1] });
  }
  const sendFailed = raw.match(/^Failed to send RPC request: ([\s\S]*)$/);
  if (sendFailed) {
    return t('sidepanel.debugger.errorSendFailed', { reason: sendFailed[1] });
  }
  return raw;
}
const errorText = computed(() => {
  const raw = debuggerClient.lastError.value || rpc.lastError.value;
  if (!raw) return '';
  return localizeDebuggerError(raw);
});

/**
 * Format PauseReason for display
 */
function formatPauseReason(reason: PauseReason | undefined): string {
  if (!reason) return '—';
  switch (reason.kind) {
    case 'breakpoint':
      return t('sidepanel.debugger.pauseBreakpoint', { nodeId: reason.nodeId });
    case 'step':
      return t('sidepanel.debugger.pauseStep', { nodeId: reason.nodeId });
    case 'command':
      return t('sidepanel.debugger.pauseManual');
    case 'policy':
      return t('sidepanel.debugger.pausePolicy', {
        reason: reason.reason,
        nodeId: reason.nodeId,
      });
    default:
      return '—';
  }
}

const pauseReasonDisplay = computed(() => formatPauseReason(debuggerState.value?.pauseReason));

const connectionText = computed(() => {
  if (rpc.connected.value) return t('sidepanel.debugger.connected');
  if (rpc.connecting.value) return t('sidepanel.debugger.connecting');
  if (rpc.reconnecting.value) {
    return t('sidepanel.debugger.reconnectingAttempt', { attempt: rpc.reconnectAttempts.value });
  }
  return t('sidepanel.debugger.disconnected');
});

const connectionDotClass = computed(() => {
  if (rpc.connected.value) return 'bg-emerald-500';
  if (rpc.connecting.value || rpc.reconnecting.value) return 'bg-amber-500';
  return 'bg-slate-400';
});

// Button state - require connection for all actions
const isConnected = computed(() => rpc.connected.value);
const canAttach = computed(
  () =>
    isConnected.value &&
    hasRunId.value &&
    !debuggerClient.busy.value &&
    !debuggerClient.isAttached.value,
);
const canDetach = computed(
  () =>
    isConnected.value &&
    hasRunId.value &&
    !debuggerClient.busy.value &&
    debuggerClient.isAttached.value,
);
const canPause = computed(
  () =>
    isConnected.value &&
    hasRunId.value &&
    !debuggerClient.busy.value &&
    debuggerClient.isAttached.value &&
    !debuggerClient.isPaused.value,
);
const canResume = computed(
  () =>
    isConnected.value &&
    hasRunId.value &&
    !debuggerClient.busy.value &&
    debuggerClient.isAttached.value &&
    debuggerClient.isPaused.value,
);
const canStepOver = computed(
  () =>
    isConnected.value &&
    hasRunId.value &&
    !debuggerClient.busy.value &&
    debuggerClient.isAttached.value &&
    debuggerClient.isPaused.value,
);

// ==================== Handlers ====================

async function handleReconnect(): Promise<void> {
  rpc.disconnect('Manual reconnect');
  const connected = await rpc.connect();
  if (!connected) return; // Connection failed, error already displayed

  if (hasRunId.value) {
    await rpc.subscribe(normalizedRunId.value);
    await debuggerClient.attach();
  }
}

async function handleAttach(): Promise<void> {
  const response = await debuggerClient.attach();
  if (response.ok && hasRunId.value) {
    // Subscribe to events for this run
    await rpc.subscribe(normalizedRunId.value);
  }
}

async function handleDetach(): Promise<void> {
  if (hasRunId.value) {
    // Unsubscribe from events
    await rpc.unsubscribe(normalizedRunId.value);
  }
  await debuggerClient.detach();
}

async function handlePause(): Promise<void> {
  await debuggerClient.pause();
}

async function handleResume(): Promise<void> {
  await debuggerClient.resume();
}

async function handleStepOver(): Promise<void> {
  await debuggerClient.stepOver();
}

// ==================== Auto-attach ====================

// Track current subscribed runId for cleanup
let currentSubscribedRunId: RunId | null = null;
let attachToken = 0;

watch(
  normalizedRunId,
  async (next, prev) => {
    const nextId = String(next ?? '').trim();
    if (!nextId) return;

    const token = ++attachToken;

    // Cleanup previous subscription and detach
    const prevId = String(prev ?? '').trim();
    if (prevId && prevId !== nextId) {
      if (currentSubscribedRunId === prevId) {
        await rpc.unsubscribe(prevId as RunId);
        currentSubscribedRunId = null;
      }
      await debuggerClient.detach(prevId as RunId);
      if (token !== attachToken) return; // Cancelled
    }

    // Attach and subscribe to new run
    const response = await debuggerClient.attach(nextId as RunId);
    if (token !== attachToken) return; // Cancelled

    if (response.ok) {
      await rpc.subscribe(nextId as RunId);
      currentSubscribedRunId = nextId as RunId;
    }
  },
  { immediate: true },
);

// Cleanup on unmount
onUnmounted(async () => {
  if (currentSubscribedRunId) {
    await rpc.unsubscribe(currentSubscribedRunId);
  }
});
</script>
