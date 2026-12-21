/**
 * Workbench environment variables: `{{name}}` templating plus persistence.
 *
 * The templating helpers are pure and have no chrome.* dependency so they can
 * be unit tested directly. Storage helpers are thin wrappers around
 * chrome.storage.local and are only called from the side panel.
 */

export const ENVIRONMENTS_KEY = 'cmp.workbench.environments.v1';
export const ACTIVE_ENV_KEY = 'cmp.workbench.activeEnv.v1';

export const MAX_ENVIRONMENTS = 30;
export const MAX_ENV_VARS = 100;
export const MAX_ENV_NAME_LENGTH = 80;
export const MAX_VAR_KEY_LENGTH = 120;
export const MAX_VAR_VALUE_LENGTH = 8 * 1024;
/** Serialized budget for all environments; storage.local is usually 10 MB. */
export const MAX_ENV_TOTAL_BYTES = 512 * 1024;

/** Matches `{{name}}`, tolerating whitespace inside the braces. */
const TEMPLATE_RE = /\{\{\s*([^{}\s]+)\s*\}\}/g;

export interface EnvironmentVariable {
  id: string;
  key: string;
  value: string;
}

export interface WorkbenchEnvironment {
  id: string;
  name: string;
  vars: EnvironmentVariable[];
  createdAt: number;
  updatedAt: number;
}

export interface EnvironmentState {
  environments: WorkbenchEnvironment[];
  activeId: string;
}

export interface SubstitutionResult {
  text: string;
  /** Unique variable names that had no value, in first-seen order. */
  unresolved: string[];
  /** Number of placeholders that were replaced. */
  replaced: number;
}

export interface SubstitutedFields {
  url: string;
  headers: Array<{ key: string; value: string }>;
  body: string;
}

export interface SubstitutedRequest {
  request: SubstitutedFields;
  unresolved: string[];
  replaced: number;
}

export type EnvironmentErrorCode =
  'too-many-environments' | 'too-many-variables' | 'too-large' | 'storage-error';

export class WorkbenchEnvironmentError extends Error {
  readonly code: EnvironmentErrorCode;

  constructor(code: EnvironmentErrorCode, message: string) {
    super(message);
    this.name = 'WorkbenchEnvironmentError';
    this.code = code;
  }
}

let idSeed = 0;
function makeId(prefix = 'env'): string {
  idSeed += 1;
  return `${prefix}-${Date.now().toString(36)}-${idSeed.toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 7)}`;
}

function clampText(value: unknown, maxLength: number): string {
  return String(value ?? '').slice(0, maxLength);
}

export function makeEnvironment(name = '新环境', now = Date.now()): WorkbenchEnvironment {
  return {
    id: makeId(),
    name: clampText(name.trim() || '新环境', MAX_ENV_NAME_LENGTH),
    vars: [],
    createdAt: now,
    updatedAt: now,
  };
}

export function makeEnvironmentVariable(key = '', value = ''): EnvironmentVariable {
  return {
    id: makeId('var'),
    key: clampText(key, MAX_VAR_KEY_LENGTH),
    value: clampText(value, MAX_VAR_VALUE_LENGTH),
  };
}

function normalizeVariable(raw: unknown): EnvironmentVariable | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const key = clampText(record.key, MAX_VAR_KEY_LENGTH).trim();
  if (!key) return null;
  return {
    id: typeof record.id === 'string' && record.id ? record.id : makeId('var'),
    key,
    value: clampText(record.value, MAX_VAR_VALUE_LENGTH),
  };
}

/** Deduplicate keys while keeping the last supplied value (Postman-like). */
function dedupeVariables(vars: EnvironmentVariable[]): EnvironmentVariable[] {
  const seen = new Map<string, EnvironmentVariable>();
  for (const variable of vars) seen.set(variable.key, variable);
  return [...seen.values()].slice(0, MAX_ENV_VARS);
}

function normalizeEnvironment(raw: unknown, now = Date.now()): WorkbenchEnvironment | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const name = clampText(record.name, MAX_ENV_NAME_LENGTH).trim();
  if (!name) return null;
  const rawVars = Array.isArray(record.vars) ? record.vars : [];
  const vars = dedupeVariables(
    rawVars
      .map((item) => normalizeVariable(item))
      .filter((item): item is EnvironmentVariable => item !== null),
  );
  const createdAt = Number.isFinite(record.createdAt) ? Number(record.createdAt) : now;
  const updatedAt = Number.isFinite(record.updatedAt) ? Number(record.updatedAt) : createdAt;
  return {
    id: typeof record.id === 'string' && record.id ? record.id : makeId(),
    name,
    vars,
    createdAt,
    updatedAt,
  };
}

/**
 * Accepts raw storage/import shapes. Invalid entries are dropped rather than
 * failing the whole panel; duplicate ids are disambiguated.
 */
export function normalizeEnvironmentState(
  rawEnvironments: unknown,
  rawActiveId?: unknown,
  now = Date.now(),
): EnvironmentState {
  let list: unknown[] = [];
  if (Array.isArray(rawEnvironments)) list = rawEnvironments;
  else if (rawEnvironments && typeof rawEnvironments === 'object') {
    const record = rawEnvironments as Record<string, unknown>;
    if (Array.isArray(record.environments)) list = record.environments;
    if (rawActiveId === undefined) rawActiveId = record.activeId;
  }
  const environments: WorkbenchEnvironment[] = [];
  const ids = new Set<string>();
  for (const item of list) {
    const environment = normalizeEnvironment(item, now);
    if (!environment) continue;
    if (ids.has(environment.id)) environment.id = makeId();
    ids.add(environment.id);
    environments.push(environment);
    if (environments.length >= MAX_ENVIRONMENTS) break;
  }
  const explicitActive = typeof rawActiveId === 'string';
  const requestedActive = typeof rawActiveId === 'string' ? rawActiveId.trim() : '';
  let activeId = '';
  if (!explicitActive || requestedActive) {
    // Missing key (first run) or a deleted id falls back to the first
    // environment; an explicit empty string means "无环境" and is preserved.
    activeId = environments.some((environment) => environment.id === requestedActive)
      ? requestedActive
      : (environments[0]?.id ?? '');
  }
  return { environments, activeId };
}

export function environmentToVariables(
  environment: WorkbenchEnvironment | null | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!environment) return out;
  for (const variable of environment.vars) {
    const key = String(variable.key ?? '').trim();
    if (key) out[key] = String(variable.value ?? '');
  }
  return out;
}

/**
 * Replace `{{name}}` placeholders in a single piece of text. Unresolved
 * placeholders are reported and left verbatim so the user can see them.
 */
export function substituteText(
  text: string,
  variables: Record<string, string>,
): SubstitutionResult {
  const source = String(text ?? '');
  if (!source) return { text: source, unresolved: [], replaced: 0 };
  const unresolved: string[] = [];
  const seen = new Set<string>();
  let replaced = 0;
  const output = source.replace(TEMPLATE_RE, (match, rawName: string) => {
    const name = String(rawName).trim();
    if (Object.prototype.hasOwnProperty.call(variables, name)) {
      replaced += 1;
      return String(variables[name] ?? '');
    }
    if (!seen.has(name)) {
      seen.add(name);
      unresolved.push(name);
    }
    return match;
  });
  return { text: output, unresolved, replaced };
}

/** Names used in `text` that have no value in `variables`, first-seen order. */
export function collectUnresolvedVariables(
  text: string,
  variables: Record<string, string>,
): string[] {
  return substituteText(text, variables).unresolved;
}

/**
 * Substitute URL + header values + (text) body. Binary bodies must be passed
 * with `bodyBinary: true`; the original bytes stay untouched.
 */
export function substituteRequestFields(
  request: {
    url: string;
    headers: Array<{ key: string; value: string }>;
    body: string;
  },
  variables: Record<string, string>,
  options: { bodyBinary?: boolean } = {},
): SubstitutedRequest {
  const unresolved: string[] = [];
  const seen = new Set<string>();
  const merge = (names: string[]) => {
    for (const name of names) {
      if (seen.has(name)) continue;
      seen.add(name);
      unresolved.push(name);
    }
  };
  let replaced = 0;

  const urlResult = substituteText(request.url, variables);
  merge(urlResult.unresolved);
  replaced += urlResult.replaced;

  const headers = request.headers.map((header) => {
    const result = substituteText(header.value, variables);
    merge(result.unresolved);
    replaced += result.replaced;
    return { key: header.key, value: result.text };
  });

  let body = request.body;
  if (!options.bodyBinary) {
    const result = substituteText(request.body, variables);
    merge(result.unresolved);
    replaced += result.replaced;
    body = result.text;
  }

  return {
    request: { url: urlResult.text, headers, body },
    unresolved,
    replaced,
  };
}

export function environmentSerializedBytes(environments: WorkbenchEnvironment[]): number {
  return new TextEncoder().encode(JSON.stringify(environments)).length;
}

/** Throws a coded error when the environment state cannot be persisted. */
export function assertEnvironmentBudget(environments: WorkbenchEnvironment[]): void {
  if (environments.length > MAX_ENVIRONMENTS) {
    throw new WorkbenchEnvironmentError(
      'too-many-environments',
      `环境数量超过上限（最多 ${MAX_ENVIRONMENTS} 个）。`,
    );
  }
  for (const environment of environments) {
    if (environment.vars.length > MAX_ENV_VARS) {
      throw new WorkbenchEnvironmentError(
        'too-many-variables',
        `环境「${environment.name}」的变量超过上限（最多 ${MAX_ENV_VARS} 个）。`,
      );
    }
  }
  if (environmentSerializedBytes(environments) > MAX_ENV_TOTAL_BYTES) {
    throw new WorkbenchEnvironmentError(
      'too-large',
      `环境变量总大小超过上限（${Math.round(MAX_ENV_TOTAL_BYTES / 1024)} KB）。`,
    );
  }
}

export async function loadEnvironmentState(): Promise<EnvironmentState> {
  try {
    const stored = await chrome.storage.local.get([ENVIRONMENTS_KEY, ACTIVE_ENV_KEY]);
    return normalizeEnvironmentState(stored[ENVIRONMENTS_KEY], stored[ACTIVE_ENV_KEY]);
  } catch {
    return { environments: [], activeId: '' };
  }
}

export async function saveEnvironmentState(state: EnvironmentState): Promise<void> {
  assertEnvironmentBudget(state.environments);
  try {
    await chrome.storage.local.set({
      [ENVIRONMENTS_KEY]: state.environments,
      [ACTIVE_ENV_KEY]: state.activeId,
    });
  } catch (err) {
    throw new WorkbenchEnvironmentError(
      'storage-error',
      `环境变量保存失败，可能超出扩展存储配额：${String((err as Error)?.message || err)}`,
    );
  }
}
