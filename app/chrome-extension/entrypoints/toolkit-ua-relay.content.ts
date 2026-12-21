import { hostMatchesTargets } from 'chromabridge-shared';
import { STORAGE_KEYS } from '@/common/constants';

interface UaGroupConfig {
  id?: string;
  enabled?: boolean;
  targets?: string[];
  ua?: string;
}

interface UaConfig {
  enabled?: boolean;
  globalUa?: string;
  groups?: UaGroupConfig[];
  patchNavigator?: boolean;
}

interface NetworkProfileConfig {
  id?: string;
  enabled?: boolean;
  groupIds?: string[];
  request?: Array<{ enabled?: boolean; name?: string; value?: string; operation?: string }>;
  excludeDomains?: string[];
  includeLocalhost?: boolean;
  urlFilter?: string;
  resourceTypes?: string[];
}

interface NetworkConfig {
  enabled?: boolean;
  activeProfileId?: string | null;
  profiles?: NetworkProfileConfig[];
}

interface ToolkitCore {
  pauseAll?: boolean;
}

function pickUa(config: UaConfig | undefined, host: string): string {
  if (!config?.enabled) return '';
  const fallback = String(config.globalUa || '').trim();
  for (const group of config.groups || []) {
    if (group.enabled === false) continue;
    // CIDR cannot be expressed in the DNR UA rules; do not patch navigator for
    // a scope the wire header cannot cover.
    const targets = (group.targets || []).filter((target) => !target.includes('/'));
    if (hostMatchesTargets(host, targets)) return String(group.ua || fallback);
  }
  return fallback;
}

function isLoopback(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

const URL_FILTER_ESCAPE = '.+?${}()|[]\\';

/**
 * Translate a DNR urlFilter into a RegExp so navigator patching follows the
 * same rules as the wire header (wildcards, anchors and the `^` separator),
 * not a simplified prefix/substring approximation.
 */
function urlFilterRegExp(filter: string): RegExp | null {
  let value = filter.trim();
  if (!value) return null;
  let prefix = '';
  if (value.startsWith('||')) {
    // Domain anchor: scheme, optional userinfo, then the domain at a label
    // boundary (so `||a.com` matches `a.com` and `x.a.com` only).
    prefix = '^[a-z][a-z0-9+.-]*:\\/\\/(?:[^\\/?#@]*@)?(?:[^\\/?#]*\\.)?';
    value = value.slice(2);
  } else if (value.startsWith('|')) {
    prefix = '^';
    value = value.slice(1);
  }
  let suffix = '';
  if (value.endsWith('|')) {
    suffix = '$';
    value = value.slice(0, -1);
  }
  let body = '';
  for (const ch of value) {
    if (ch === '*') body += '.*';
    else if (ch === '^') body += '(?:[^A-Za-z0-9_\\-.%]|$)';
    else if (URL_FILTER_ESCAPE.includes(ch)) body += `\\${ch}`;
    else body += ch;
  }
  try {
    return new RegExp(`${prefix}${body}${suffix}`, 'i');
  } catch {
    return null;
  }
}

function urlFilterMatches(filter: string, href: string): boolean {
  const value = filter.trim();
  if (!value) return true;
  const re = urlFilterRegExp(value);
  return re ? re.test(href) : false;
}

/**
 * Resolve the network profile's User-Agent for this host. Returns null when the
 * profile header does not apply; `{ value: '' }` means the header removes UA.
 */
function networkUaForHost(
  network: NetworkConfig | undefined,
  ua: UaConfig | undefined,
  host: string,
  href: string,
  core: ToolkitCore | undefined,
): { applies: boolean; value: string } | null {
  if (core?.pauseAll || !network?.enabled) return null;
  const profile = (network.profiles || []).find(
    (item) => item.id === network.activeProfileId && item.enabled !== false,
  );
  if (!profile) return null;
  const header = (profile.request || []).find(
    (op) =>
      op.enabled !== false &&
      String(op.name || '')
        .trim()
        .toLowerCase() === 'user-agent',
  );
  if (!header) return null;
  if (isLoopback(host) && profile.includeLocalhost !== true) return null;
  if (hostMatchesTargets(host, profile.excludeDomains || [])) return null;
  const frameType = window.top === window ? 'main_frame' : 'sub_frame';
  if (profile.resourceTypes?.length && !profile.resourceTypes.includes(frameType)) return null;
  if (!urlFilterMatches(profile.urlFilter || '', href)) return null;
  if (profile.groupIds?.length) {
    const groups = ua?.groups || [];
    const selected = groups.filter(
      (group) => group.enabled !== false && profile.groupIds?.includes(group.id || ''),
    );
    const matched = selected.some((group) =>
      hostMatchesTargets(
        host,
        (group.targets || []).filter((target) => !target.includes('/')),
      ),
    );
    if (!matched) return null;
  }
  if (header.operation === 'remove') return { applies: true, value: '' };
  if (header.operation === 'append') {
    return { applies: true, value: `${navigator.userAgent} ${String(header.value || '')}`.trim() };
  }
  if (header.operation !== 'set' || !header.value) return null;
  return { applies: true, value: String(header.value).trim() };
}

export default defineContentScript({
  matches: ['<all_urls>'],
  runAt: 'document_start',
  allFrames: true,
  registration: 'runtime',
  async main() {
    const host = location.hostname.toLowerCase();
    let config: UaConfig | undefined;

    const post = () => {
      window.postMessage(
        {
          __cmpTkUa: 'config',
          ua: pickUa(config, host),
          patchNavigator: config?.patchNavigator !== false,
        },
        '*',
      );
    };

    const read = async () => {
      try {
        const stored = await chrome.storage.local.get(STORAGE_KEYS.WEB_TOOLKIT_SETTINGS);
        const settings = stored[STORAGE_KEYS.WEB_TOOLKIT_SETTINGS] as
          { ua?: UaConfig; network?: NetworkConfig; core?: ToolkitCore } | undefined;
        const networkUa = networkUaForHost(
          settings?.network,
          settings?.ua,
          host,
          location.href,
          settings?.core,
        );
        if (networkUa) {
          config = networkUa.value
            ? {
                ...(settings?.ua || {}),
                enabled: true,
                globalUa: networkUa.value,
                groups: [],
                patchNavigator: settings?.ua?.patchNavigator !== false,
              }
            : { ...(settings?.ua || {}), enabled: false };
        } else {
          config = settings?.core?.pauseAll
            ? { ...(settings?.ua || {}), enabled: false }
            : settings?.ua;
        }
      } catch {
        config = undefined;
      }
      post();
    };

    window.addEventListener('message', (event) => {
      if (event.source !== window) return;
      const data = event.data;
      if (data && data.__cmpTkUa === 'hello') post();
    });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes[STORAGE_KEYS.WEB_TOOLKIT_SETTINGS]) return;
      void read();
    });
    await read();
  },
});
