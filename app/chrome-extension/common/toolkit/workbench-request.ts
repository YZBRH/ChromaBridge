/**
 * Pure basic-mode → raw-request projection shared by the workbench preview,
 * send path and cURL export. Keeping this out of the SFC makes field sync
 * (URL/scheme/params/headers/body/environment variables) directly testable.
 */
import { normalizeWorkbenchUrl, rawRequestFromFields } from './http';
import { substituteText } from './workbench-environments';

export interface WorkbenchFieldRow {
  key: string;
  value: string;
}

export interface WorkbenchRequestFields {
  method: string;
  url: string;
  useHttps?: boolean;
  params?: ReadonlyArray<WorkbenchFieldRow>;
  headers: ReadonlyArray<WorkbenchFieldRow>;
  body: string;
  bodyBinary?: boolean;
  variables?: Record<string, string>;
}

export interface EffectiveWorkbenchRequest {
  method: string;
  /** Normalized URL with substituted params appended; falls back to the normalized URL when invalid. */
  url: string;
  headers: Array<{ key: string; value: string }>;
  body: string;
  /** Unique unresolved variables in URL → params → headers → body order. */
  unresolved: string[];
  urlValid: boolean;
}

/** Append non-empty param rows to an absolute URL, preserving repeated keys. */
export function appendWorkbenchParams(
  baseUrl: string,
  rows: ReadonlyArray<WorkbenchFieldRow>,
): string {
  const target = new URL(baseUrl);
  for (const row of rows) {
    const key = row.key.trim();
    // Append (not set) so repeated keys such as `?tag=a&tag=b` survive.
    if (key) target.searchParams.append(key, row.value);
  }
  return target.toString();
}

/**
 * Resolve environment variables and build the effective basic-mode request the
 * same way the send path does: URL first, params keys/values, header values
 * only, and text bodies (binary bodies are never templated).
 */
export function buildEffectiveWorkbenchRequest(
  fields: WorkbenchRequestFields,
): EffectiveWorkbenchRequest {
  const variables = fields.variables ?? {};
  const scheme = fields.useHttps ? 'https' : 'http';
  const unresolved: string[] = [];
  const seen = new Set<string>();
  const merge = (names: string[]) => {
    for (const name of names) {
      if (seen.has(name)) continue;
      seen.add(name);
      unresolved.push(name);
    }
  };

  const urlResult = substituteText(fields.url, variables);
  merge(urlResult.unresolved);

  const params = (fields.params ?? []).map((row) => {
    const key = substituteText(row.key, variables);
    merge(key.unresolved);
    const value = substituteText(row.value, variables);
    merge(value.unresolved);
    return { key: key.text.trim(), value: value.text };
  });

  const headers = fields.headers.map((row) => {
    // Header names stay literal; only values are templated.
    const value = substituteText(row.value, variables);
    merge(value.unresolved);
    return { key: String(row.key ?? ''), value: value.text };
  });

  let body = String(fields.body ?? '');
  if (!fields.bodyBinary) {
    const bodyResult = substituteText(body, variables);
    merge(bodyResult.unresolved);
    body = bodyResult.text;
  }

  const normalized = normalizeWorkbenchUrl(urlResult.text, scheme);
  let url = normalized;
  let urlValid = false;
  try {
    url = appendWorkbenchParams(normalized, params);
    urlValid = true;
  } catch {
    url = normalized;
  }

  return {
    method: String(fields.method || 'GET'),
    url,
    headers,
    body,
    unresolved,
    urlValid,
  };
}

/** Build the raw HTTP/1.1 preview shown for the current basic-mode fields. */
export function rawRequestFromWorkbenchFields(fields: WorkbenchRequestFields): string {
  const effective = buildEffectiveWorkbenchRequest(fields);
  return rawRequestFromFields(effective.method, effective.url, effective.headers, effective.body);
}
