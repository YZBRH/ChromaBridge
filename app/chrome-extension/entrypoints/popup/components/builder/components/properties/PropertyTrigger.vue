<template>
  <div class="form-section">
    <div class="form-group checkbox-group">
      <label class="checkbox-label"
        ><input type="checkbox" v-model="cfg.enabled" />
        {{ t('popup.triggerProperty.enabled') }}</label
      >
    </div>
    <div class="form-group">
      <label class="form-label">{{ t('popup.triggerProperty.descriptionOptional') }}</label>
      <input
        class="form-input"
        v-model="cfg.description"
        :placeholder="t('popup.triggerProperty.descriptionPlaceholder')"
      />
    </div>
  </div>

  <div class="divider"></div>

  <div class="form-section">
    <div class="section-header">
      <span class="section-title">{{ t('popup.triggerProperty.modes') }}</span>
    </div>
    <div class="form-group checkbox-group">
      <label class="checkbox-label"
        ><input type="checkbox" v-model="cfg.modes.manual" />
        {{ t('popup.triggerProperty.modeManual') }}</label
      >
      <label class="checkbox-label"
        ><input type="checkbox" v-model="cfg.modes.url" />
        {{ t('popup.triggerProperty.modeUrl') }}</label
      >
      <label class="checkbox-label"
        ><input type="checkbox" v-model="cfg.modes.contextMenu" />
        {{ t('popup.triggerProperty.modeContextMenu') }}</label
      >
      <label class="checkbox-label"
        ><input type="checkbox" v-model="cfg.modes.command" />
        {{ t('popup.triggerProperty.modeCommand') }}</label
      >
      <label class="checkbox-label"
        ><input type="checkbox" v-model="cfg.modes.dom" />
        {{ t('popup.triggerProperty.modeDom') }}</label
      >
      <label class="checkbox-label"
        ><input type="checkbox" v-model="cfg.modes.schedule" />
        {{ t('popup.triggerProperty.modeSchedule') }}</label
      >
    </div>
  </div>

  <div v-if="cfg.modes.url" class="form-section">
    <div class="section-title">{{ t('popup.triggerProperty.urlMatchTitle') }}</div>
    <div class="selector-list">
      <div v-for="(r, i) in urlRules" :key="i" class="selector-item">
        <select class="form-select-sm" v-model="r.kind">
          <option value="url">{{ t('popup.triggerProperty.matchUrlPrefix') }}</option>
          <option value="domain">{{ t('popup.triggerProperty.matchDomain') }}</option>
          <option value="path">{{ t('popup.triggerProperty.matchPathPrefix') }}</option>
        </select>
        <input
          class="form-input-sm flex-1"
          v-model="r.value"
          :placeholder="t('popup.triggerProperty.urlExamplePlaceholder')"
        />
        <button class="btn-icon-sm" @click="move(urlRules, i, -1)" :disabled="i === 0">↑</button>
        <button
          class="btn-icon-sm"
          @click="move(urlRules, i, 1)"
          :disabled="i === urlRules.length - 1"
          >↓</button
        >
        <button class="btn-icon-sm danger" @click="urlRules.splice(i, 1)">×</button>
      </div>
    </div>
    <button class="btn-sm" @click="urlRules.push({ kind: 'url', value: '' })">
      {{ t('popup.triggerProperty.addMatch') }}
    </button>
  </div>

  <div v-if="cfg.modes.contextMenu" class="form-section">
    <div class="section-title">{{ t('popup.triggerProperty.modeContextMenu') }}</div>
    <div class="form-group">
      <label class="form-label">{{ t('popup.triggerProperty.menuTitleLabel') }}</label>
      <input
        class="form-input"
        v-model="cfg.contextMenu.title"
        :placeholder="t('popup.triggerProperty.menuTitlePlaceholder')"
      />
    </div>
    <div class="form-group">
      <label class="form-label">{{ t('popup.triggerProperty.contextsLabel') }}</label>
      <div class="checkbox-group">
        <label class="checkbox-label" v-for="c in menuContexts" :key="c">
          <input type="checkbox" :value="c" v-model="cfg.contextMenu.contexts" /> {{ c }}
        </label>
      </div>
    </div>
  </div>

  <div v-if="cfg.modes.command" class="form-section">
    <div class="section-title">{{ t('popup.triggerProperty.modeCommand') }}</div>
    <div class="form-group">
      <label class="form-label">{{ t('popup.triggerProperty.commandKeyLabel') }}</label>
      <input
        class="form-input"
        v-model="cfg.command.commandKey"
        :placeholder="t('popup.triggerProperty.commandKeyPlaceholder')"
      />
    </div>
    <div class="text-xs text-slate-500" style="padding: 0 20px">
      {{ t('popup.triggerProperty.commandHint') }}
    </div>
  </div>

  <div v-if="cfg.modes.dom" class="form-section">
    <div class="section-title">{{ t('popup.triggerProperty.modeDom') }}</div>
    <div class="form-group">
      <label class="form-label">{{ t('popup.triggerProperty.selectorLabel') }}</label>
      <input class="form-input" v-model="cfg.dom.selector" placeholder="#app .item" />
    </div>
    <div class="form-group checkbox-group">
      <label class="checkbox-label"
        ><input type="checkbox" v-model="cfg.dom.appear" />
        {{ t('popup.triggerProperty.appearLabel') }}</label
      >
      <label class="checkbox-label"
        ><input type="checkbox" v-model="cfg.dom.once" />
        {{ t('popup.triggerProperty.onceLabel') }}</label
      >
    </div>
    <div class="form-group">
      <label class="form-label">{{ t('popup.triggerProperty.debounceMs') }}</label>
      <input class="form-input" type="number" min="0" v-model.number="cfg.dom.debounceMs" />
    </div>
  </div>

  <div v-if="cfg.modes.schedule" class="form-section">
    <div class="section-title">{{ t('popup.triggerProperty.modeSchedule') }}</div>
    <div class="selector-list">
      <div v-for="(s, i) in schedules" :key="i" class="selector-item">
        <select class="form-select-sm" v-model="s.type">
          <option value="interval">{{ t('popup.triggerProperty.scheduleInterval') }}</option>
          <option value="daily">{{ t('popup.triggerProperty.scheduleDaily') }}</option>
          <option value="once">{{ t('popup.triggerProperty.scheduleOnce') }}</option>
        </select>
        <input
          class="form-input-sm flex-1"
          v-model="s.when"
          :placeholder="t('popup.triggerProperty.schedulePlaceholder')"
        />
        <label class="checkbox-label"
          ><input type="checkbox" v-model="s.enabled" />
          {{ t('popup.triggerProperty.scheduleEnabled') }}</label
        >
        <button class="btn-icon-sm" @click="move(schedules, i, -1)" :disabled="i === 0">↑</button>
        <button
          class="btn-icon-sm"
          @click="move(schedules, i, 1)"
          :disabled="i === schedules.length - 1"
          >↓</button
        >
        <button class="btn-icon-sm danger" @click="schedules.splice(i, 1)">×</button>
      </div>
    </div>
    <button class="btn-sm" @click="schedules.push({ type: 'interval', when: '5', enabled: true })">
      {{ t('popup.triggerProperty.addSchedule') }}
    </button>
  </div>

  <div class="divider"></div>
  <div class="form-section">
    <div class="text-xs text-slate-500" style="padding: 0 20px">
      {{ t('popup.triggerProperty.footerNote') }}
    </div>
  </div>
</template>

<script lang="ts" setup>
import { computed } from 'vue';
import type { NodeBase } from '@/entrypoints/background/record-replay/types';
import { useUiLocale } from '@/entrypoints/shared/composables';

const { t } = useUiLocale();
const props = defineProps<{ node: NodeBase }>();

function ensure() {
  const n: any = props.node;
  if (!n.config) n.config = {};
  if (!n.config.modes)
    n.config.modes = {
      manual: true,
      url: false,
      contextMenu: false,
      command: false,
      dom: false,
      schedule: false,
    };
  if (!n.config.url) n.config.url = { rules: [] };
  if (!n.config.contextMenu)
    n.config.contextMenu = {
      title: t('popup.triggerProperty.defaultMenuTitle'),
      contexts: ['all'],
      enabled: false,
    };
  if (!n.config.command) n.config.command = { commandKey: '', enabled: false };
  if (!n.config.dom)
    n.config.dom = { selector: '', appear: true, once: true, debounceMs: 800, enabled: false };
  if (!Array.isArray(n.config.schedules)) n.config.schedules = [];
}

const cfg = computed<any>({
  get() {
    ensure();
    return (props.node as any).config;
  },
  set(v) {
    (props.node as any).config = v;
  },
});

const urlRules = computed({
  get() {
    ensure();
    return (props.node as any).config.url.rules as Array<any>;
  },
  set(v) {
    (props.node as any).config.url.rules = v;
  },
});

const schedules = computed({
  get() {
    ensure();
    return (props.node as any).config.schedules as Array<any>;
  },
  set(v) {
    (props.node as any).config.schedules = v;
  },
});

const menuContexts = ['all', 'page', 'selection', 'image', 'link', 'video', 'audio'];

function move(arr: any[], i: number, d: number) {
  const j = i + d;
  if (j < 0 || j >= arr.length) return;
  const t = arr[i];
  arr[i] = arr[j];
  arr[j] = t;
}
</script>

<style scoped></style>
