/** Subset of Chrome's runtime manifest used for the popup's version label. */
export interface AppVersionManifest {
  version: string;
  version_name?: string;
}

/**
 * Prefer a non-empty local `version_name` (e.g. `1.0.2(33dedef)`) over the
 * numeric manifest `version`; official builds omit `version_name` and fall
 * back to their package version unchanged.
 */
export function resolveAppVersion(manifest: AppVersionManifest): string {
  const versionName = typeof manifest.version_name === 'string' ? manifest.version_name.trim() : '';
  return versionName || manifest.version;
}
