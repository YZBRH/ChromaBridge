<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import type { WebToolkitSettings } from 'chromabridge-shared';
import type { ToolkitStatus } from '@/entrypoints/background/toolkit';
import { useUiLocale } from '@/entrypoints/shared/composables';
import { useLiveText } from './toolkit-messages';
import './toolkit-ui.css';

const { t } = useUiLocale();

const props = defineProps<{
  settings: WebToolkitSettings;
  status: ToolkitStatus | null;
  busy: boolean;
}>();
const emit = defineEmits<{
  (event: 'save', text?: string, kind?: 'ok' | 'warn'): void;
}>();

interface LeakCandidate {
  address: string;
  type: string;
  scope: 'private' | 'public' | 'hidden';
}

const hasPermission = ref(false);
const note = useLiveText();
const leakChecking = ref(false);
const leakError = useLiveText();
const leakCandidates = ref<LeakCandidate[]>([]);
const leakEgress = ref('');
const leakChecked = ref(false);

const webrtc = computed(() => props.settings.webrtc);

async function refreshPermission(): Promise<void> {
  try {
    hasPermission.value = await chrome.permissions.contains({ permissions: ['privacy'] });
  } catch {
    hasPermission.value = false;
  }
}

async function requestPermission(): Promise<void> {
  try {
    const granted = await chrome.permissions.request({ permissions: ['privacy'] });
    hasPermission.value = granted;
    if (granted) note.set('toolkitNetwork.privacy.permissionGrantedNote');
    else note.set('toolkitNetwork.privacy.permissionDeniedNote');
  } catch (error: any) {
    note.setRaw(error?.message || error);
  }
}

async function openWebRtcTest(): Promise<void> {
  const url = 'https://browserleaks.com/webrtc';
  try {
    await chrome.tabs.create({ url, active: true });
  } catch {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

function isPrivateAddress(address: string): boolean {
  if (!address) return false;
  if (address.startsWith('10.') || address.startsWith('127.') || address.startsWith('169.254.')) {
    return true;
  }
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(address)) return true;
  if (/^192\.168\./.test(address)) return true;
  if (address.startsWith('fc') || address.startsWith('fd') || address === '::1') return true;
  if (address.startsWith('fe80:')) return true;
  return false;
}

function parseCandidate(raw: string): LeakCandidate | null {
  const tokens = raw.split(/\s+/);
  if (tokens.length < 8 || tokens[6] !== 'typ') return null;
  const address = tokens[4];
  const type = tokens[7] || 'unknown';
  if (!address) return null;
  const hidden = /\.local$/i.test(address);
  return {
    address,
    type,
    scope: hidden ? 'hidden' : isPrivateAddress(address) ? 'private' : 'public',
  };
}

async function detectLeak(): Promise<void> {
  if (leakChecking.value) return;
  leakChecking.value = true;
  leakError.clear();
  leakCandidates.value = [];
  leakEgress.value = '';
  const candidates = new Map<string, LeakCandidate>();
  let pc: RTCPeerConnection | null = null;
  try {
    pc = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    });
    pc.onicecandidate = (event) => {
      const raw = event.candidate?.candidate;
      if (!raw) return;
      const parsed = parseCandidate(raw);
      if (parsed) candidates.set(`${parsed.type}:${parsed.address}`, parsed);
    };
    pc.createDataChannel('cmp-webrtc-check');
    await pc.setLocalDescription(await pc.createOffer());
    await new Promise((resolve) => setTimeout(resolve, 3500));
    leakCandidates.value = [...candidates.values()];
    leakChecked.value = true;
    try {
      const response = await fetch('https://api.ipify.org?format=json', {
        cache: 'no-store',
        credentials: 'omit',
        signal: AbortSignal.timeout(8000),
      });
      const data = await response.json();
      leakEgress.value = String(data?.ip || '');
    } catch {
      // Egress lookup is optional.
    }
  } catch (error: any) {
    leakError.setRaw(error?.message || error);
  } finally {
    try {
      pc?.close();
    } catch {
      // ignore
    }
    leakChecking.value = false;
  }
}

function save(): void {
  if (webrtc.value.enabled && !hasPermission.value) {
    emit('save', t('toolkitNetwork.privacy.saveWithoutPermission'), 'warn');
    return;
  }
  emit('save', t('toolkitNetwork.privacy.saveApplied'));
}

onMounted(() => {
  void refreshPermission();
});
</script>

<template>
  <div class="tk-form">
    <section class="tk-section">
      <div class="tk-row">
        <label class="tk-switch">
          <input v-model="webrtc.enabled" type="checkbox" />
          {{ t('toolkitNetwork.privacy.enablePolicy') }}
        </label>
        <span class="tk-hint">{{
          hasPermission
            ? t('toolkitNetwork.privacy.permissionGranted')
            : t('toolkitNetwork.privacy.permissionRequired')
        }}</span>
      </div>
      <div v-if="!hasPermission" class="tk-row perm-row">
        <button class="tk-btn small perm-btn" type="button" @click="requestPermission">
          {{ t('toolkitNetwork.privacy.requestPermission') }}
        </button>
        <span class="tk-hint">{{ t('toolkitNetwork.privacy.permissionHint') }}</span>
      </div>
      <div class="tk-field" style="margin-top: 8px">
        <label>{{ t('toolkitNetwork.privacy.ipPolicyLabel') }}</label>
        <select v-model="webrtc.policy" :aria-label="t('toolkitNetwork.privacy.ipPolicyLabel')">
          <option value="disable_non_proxied_udp">
            {{ t('toolkitNetwork.privacy.policyDisableNonProxiedUdp') }}
          </option>
          <option value="default_public_interface_only">
            {{ t('toolkitNetwork.privacy.policyDefaultPublicInterfaceOnly') }}
          </option>
          <option value="default">{{ t('toolkitNetwork.privacy.policyDefault') }}</option>
        </select>
      </div>
      <p class="tk-hint">{{ t('toolkitNetwork.privacy.ipPolicyHint') }}</p>
      <p v-if="note" class="tk-hint">{{ note }}</p>
    </section>

    <section class="tk-section">
      <h3>{{ t('toolkitNetwork.privacy.pageProtection') }}</h3>
      <label class="tk-switch" style="margin-top: 8px">
        <input v-model="webrtc.blockSupport" type="checkbox" />
        {{ t('toolkitNetwork.privacy.blockSupport') }}
      </label>
      <label class="tk-switch" style="margin-top: 8px">
        <input v-model="webrtc.blockEnumeration" type="checkbox" />
        {{ t('toolkitNetwork.privacy.blockEnumeration') }}
      </label>
      <label class="tk-switch" style="margin-top: 8px">
        <input v-model="webrtc.blockAdditional" type="checkbox" />
        {{ t('toolkitNetwork.privacy.blockAdditional') }}
      </label>
      <p class="tk-hint">{{ t('toolkitNetwork.privacy.pageProtectionHint') }}</p>
    </section>

    <section class="tk-section">
      <div class="tk-row leak-head">
        <h3 style="margin: 0">{{ t('toolkitNetwork.privacy.detectLeak') }}</h3>
        <div class="leak-actions">
          <button class="tk-btn small" type="button" :disabled="leakChecking" @click="detectLeak">
            {{
              leakChecking
                ? t('toolkitNetwork.privacy.detecting')
                : t('toolkitNetwork.privacy.detectLeak')
            }}
          </button>
          <button class="tk-btn small ghost" type="button" @click="openWebRtcTest">
            browserleaks.com/webrtc ↗
          </button>
        </div>
      </div>
      <div v-if="leakChecked || leakError" class="leak-result" role="status" aria-live="polite">
        <p v-if="leakError" class="tk-warn">{{ leakError }}</p>
        <template v-else>
          <p v-if="leakEgress" class="tk-hint">
            {{ t('toolkitNetwork.privacy.currentEgressIp', { ip: leakEgress }) }}
          </p>
          <div v-if="leakCandidates.length" class="leak-list">
            <div
              v-for="item in leakCandidates"
              :key="`${item.type}:${item.address}`"
              class="leak-row"
            >
              <span class="leak-addr">{{ item.address }}</span>
              <span class="leak-tag">{{ item.type }}</span>
              <span class="leak-scope" :class="item.scope">
                {{
                  item.scope === 'private'
                    ? t('toolkitNetwork.privacy.scopePrivate')
                    : item.scope === 'hidden'
                      ? t('toolkitNetwork.privacy.scopeHidden')
                      : t('toolkitNetwork.privacy.scopePublic')
                }}
              </span>
            </div>
          </div>
          <p v-else class="tk-hint">{{ t('toolkitNetwork.privacy.noCandidates') }}</p>
        </template>
      </div>
      <p class="tk-hint">{{ t('toolkitNetwork.privacy.leakHint') }}</p>
    </section>

    <section class="tk-section">
      <div class="tk-row">
        <span class="tk-hint tk-row-label">{{ t('toolkitNetwork.privacy.status') }}</span>
        <span class="tk-hint">
          {{
            status?.webrtc.available
              ? `${status.webrtc.policy} · ${status.webrtc.levelOfControl}`
              : t('toolkitNetwork.privacy.unavailable')
          }}
        </span>
      </div>
    </section>

    <div class="tk-actions">
      <button class="tk-btn primary" type="button" :disabled="busy" @click="save">
        {{ busy ? t('toolkitNetwork.common.applying') : t('toolkitNetwork.common.saveAndApply') }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.perm-row {
  flex-wrap: wrap;
  row-gap: 6px;
}
.perm-btn {
  flex: none;
  white-space: nowrap;
}
.leak-head {
  row-gap: 6px;
}
.leak-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  margin-left: auto;
  min-width: 0;
  max-width: 100%;
}
.leak-actions .tk-btn {
  flex: none;
  white-space: nowrap;
}
.leak-result {
  margin-top: 8px;
}
.leak-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 6px;
}
.leak-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 7px;
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-inner, 8px);
  background: var(--ac-surface-inset, #f4f1ea);
  font-size: 11.5px;
}
.leak-addr {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
.leak-tag {
  flex: none;
  color: var(--ac-text-muted, #5d574d);
  font-size: 10px;
}
.leak-scope {
  flex: none;
  padding: 0 6px;
  border-radius: var(--ac-radius-pill, 999px);
  font-size: 10px;
  line-height: 1.7;
  background: var(--ac-surface-muted, #efebe3);
  color: var(--ac-text-muted, #5d574d);
}
.leak-scope.private {
  background: var(--ac-warning-bg, #f7eed8);
  color: var(--ac-warning, #85560f);
}
.leak-scope.public {
  background: var(--ac-success-bg, #e3f2e9);
  color: var(--ac-success, #1b7046);
}
.leak-scope.hidden {
  background: var(--ac-info-bg, #dbeafe);
  color: var(--ac-info, #2563a8);
}
</style>
