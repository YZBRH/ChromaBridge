import { NATIVE_SERVER_PORT } from '../constant';
import {
  isValidIanaTimezone,
  isValidStealthLocale,
  isValidStealthUserAgent,
  normalizeBackgroundMode,
  type BackgroundBrowserMode,
} from '../background-browser';
import type { SecurityPolicyConfig } from '../security-policy';

function envList(name: string, env: NodeJS.ProcessEnv): string[] | undefined {
  const raw = env[name];
  if (!raw) return undefined;
  const list = raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return list.length > 0 ? list : undefined;
}

export interface CliOptions {
  port: number;
  stdio: boolean;
  /** Explicit opt-in to reuse an already-running hub in --stdio mode. */
  reuseHub: boolean;
  /** Policy/origin/background flags supplied by CLI or environment. */
  policyFlags: string[];
  allowedExtensionIds: string[];
  allowAnyExtensionOrigin: boolean;
  token?: string;
  /** Hub mode: print the full pairing token instead of a fingerprint. */
  showToken: boolean;
  backgroundEnabled: boolean;
  backgroundMode: BackgroundBrowserMode;
  browserPath?: string;
  extensionPath?: string;
  backgroundProfile?: string;
  backgroundRegularProfile?: string;
  backgroundHeaded: boolean;
  backgroundIdleMs?: number;
  /** Anti-detection launch hardening defaults (opt-in). */
  stealth: boolean;
  stealthTimezone?: string;
  stealthLocale?: string;
  stealthUserAgent?: string;
  security: SecurityPolicyConfig;
  securityConfigPath?: string;
  toolProfile?: string;
  help: boolean;
  version: boolean;
  doctor: boolean;
}

function commandValue(argv: string[], index: number, flag: string): string {
  const raw = argv[index];
  if (typeof raw !== 'string' || raw.trim() === '' || raw.startsWith('-')) {
    throw new Error(
      `${flag} requires a value (got ${raw === undefined ? 'nothing' : JSON.stringify(raw)})`,
    );
  }
  return raw;
}

export function parseArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): CliOptions {
  const options: CliOptions = {
    port: NATIVE_SERVER_PORT,
    stdio: false,
    reuseHub: false,
    policyFlags: [],
    allowedExtensionIds: [],
    allowAnyExtensionOrigin: false,
    showToken: false,
    backgroundEnabled: env.CHROME_MCP_BACKGROUND !== '0',
    backgroundMode: normalizeBackgroundMode(env.CHROME_MCP_BACKGROUND_MODE),
    backgroundHeaded: false,
    backgroundIdleMs: (() => {
      const raw = Number.parseInt(env.CHROME_MCP_BACKGROUND_IDLE_MS || '', 10);
      // Omitted: 10 min for private, never for regular (resolved per mode).
      return Number.isFinite(raw) && raw >= 0 ? raw : undefined;
    })(),
    stealth: env.CHROME_MCP_STEALTH === '1' || env.CHROME_MCP_STEALTH === 'true',
    stealthTimezone: env.CHROME_MCP_STEALTH_TIMEZONE?.trim() || undefined,
    stealthLocale: env.CHROME_MCP_STEALTH_LOCALE?.trim() || undefined,
    stealthUserAgent: env.CHROME_MCP_STEALTH_USER_AGENT?.trim() || undefined,
    security: {
      allowedOrigins: envList('CHROME_MCP_ALLOWED_ORIGINS', env),
      blockedOrigins: envList('CHROME_MCP_BLOCKED_ORIGINS', env),
      readOnly: env.CHROME_MCP_READ_ONLY === '1' ? true : undefined,
      allowedTools: envList('CHROME_MCP_ALLOWED_TOOLS', env),
      disabledTools: envList('CHROME_MCP_DISABLED_TOOLS', env),
    },
    securityConfigPath: env.CHROME_MCP_CONFIG,
    toolProfile: env.CHROME_MCP_TOOL_PROFILE,
    help: false,
    version: false,
    doctor: false,
  };

  // Environment-supplied values must fail fast with an actionable message
  // instead of being silently ignored/downgraded by Chrome.
  if (options.stealthTimezone !== undefined && !isValidIanaTimezone(options.stealthTimezone)) {
    throw new Error(
      `Invalid CHROME_MCP_STEALTH_TIMEZONE=${JSON.stringify(env.CHROME_MCP_STEALTH_TIMEZONE)}: ` +
        'expected an IANA timezone (e.g. America/New_York)',
    );
  }
  if (options.stealthLocale !== undefined && !isValidStealthLocale(options.stealthLocale)) {
    throw new Error(
      `Invalid CHROME_MCP_STEALTH_LOCALE=${JSON.stringify(env.CHROME_MCP_STEALTH_LOCALE)}: ` +
        'expected a BCP 47 language tag (e.g. en-US)',
    );
  }
  if (
    options.stealthUserAgent !== undefined &&
    !isValidStealthUserAgent(options.stealthUserAgent)
  ) {
    throw new Error(
      'Invalid CHROME_MCP_STEALTH_USER_AGENT: expected printable ASCII text of at most 512 characters',
    );
  }

  // Environment-supplied policy has the same problem as CLI policy: a reused
  // hub cannot adopt it. Record it so --reuse-hub is required explicitly.
  const envPolicyFlags: Array<[string, string]> = [
    ['CHROME_MCP_READ_ONLY', '--read-only (env)'],
    ['CHROME_MCP_TOOL_PROFILE', '--tool-profile (env)'],
    ['CHROME_MCP_DISABLED_TOOLS', '--disable-tool (env)'],
    ['CHROME_MCP_ALLOWED_TOOLS', '--allow-tool (env)'],
    ['CHROME_MCP_ALLOWED_ORIGINS', '--allow-url (env)'],
    ['CHROME_MCP_BLOCKED_ORIGINS', '--block-url (env)'],
    ['CHROME_MCP_CONFIG', '--config (env)'],
    ['CHROME_MCP_BACKGROUND', '--no-background (env)'],
    ['CHROME_MCP_BROWSER_PATH', '--browser-path (env)'],
    ['CHROME_MCP_EXTENSION_PATH', '--extension-path (env)'],
    ['CHROME_MCP_BACKGROUND_MODE', '--background-mode (env)'],
    ['CHROME_MCP_BACKGROUND_PROFILE', '--background-profile (env)'],
    ['CHROME_MCP_BACKGROUND_REGULAR_PROFILE', '--background-regular-profile (env)'],
    ['CHROME_MCP_BACKGROUND_IDLE_MS', '--background-idle-ms (env)'],
    ['CHROME_MCP_STEALTH', '--stealth (env)'],
    ['CHROME_MCP_STEALTH_TIMEZONE', '--stealth-timezone (env)'],
    ['CHROME_MCP_STEALTH_LOCALE', '--stealth-locale (env)'],
    ['CHROME_MCP_STEALTH_USER_AGENT', '--stealth-user-agent (env)'],
    ['CHROME_MCP_BACKGROUND_NO_SANDBOX', 'CHROME_MCP_BACKGROUND_NO_SANDBOX (env)'],
    ['CHROME_MCP_START_CONCURRENCY', 'CHROME_MCP_START_CONCURRENCY (env)'],
    ['CHROME_MCP_UPLOAD_DIRS', 'CHROME_MCP_UPLOAD_DIRS (env)'],
    ['CHROME_MCP_MAX_RESULT_BYTES', 'CHROME_MCP_MAX_RESULT_BYTES (env)'],
    ['CHROME_MCP_PRETTY_RESULTS', 'CHROME_MCP_PRETTY_RESULTS (env)'],
    ['CHROME_MCP_MAX_IMAGE_BYTES', 'CHROME_MCP_MAX_IMAGE_BYTES (env)'],
    ['CHROME_MCP_MAX_IMAGE_TOTAL_BYTES', 'CHROME_MCP_MAX_IMAGE_TOTAL_BYTES (env)'],
    ['CHROME_MCP_CAP_IMAGE_BLOCKS', 'CHROME_MCP_CAP_IMAGE_BLOCKS (env)'],
    ['CHROME_MCP_LEGACY_BASE64_TEXT', 'CHROME_MCP_LEGACY_BASE64_TEXT (env)'],
  ];
  for (const [envName, label] of envPolicyFlags) {
    const value = env[envName];
    if (!value) continue;
    if (envName === 'CHROME_MCP_BACKGROUND' && value !== '0') continue;
    // Only an actually enabling value changes stealth behavior; =0/false is
    // the default and must not block hub reuse.
    if (envName === 'CHROME_MCP_STEALTH' && value !== '1' && value !== 'true') continue;
    options.policyFlags.push(label);
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case '--port':
      case '-p': {
        const raw = argv[++i];
        const port = Number.parseInt(String(raw), 10);
        if (!Number.isFinite(port) || port <= 0 || port > 65535) {
          throw new Error(`Invalid port: ${raw}`);
        }
        options.port = port;
        break;
      }
      case '--stdio':
        options.stdio = true;
        break;
      case '--reuse-hub':
        options.reuseHub = true;
        break;
      case '--allow-origin': {
        const raw = argv[++i];
        if (!raw) throw new Error('--allow-origin requires a value');
        options.allowedExtensionIds.push(raw);
        break;
      }
      case '--any-origin':
        options.allowAnyExtensionOrigin = true;
        break;
      case '--token': {
        const raw = argv[++i];
        if (!raw) throw new Error('--token requires a value');
        options.token = raw;
        break;
      }
      case '--show-token':
        options.showToken = true;
        break;
      case '--background':
        options.backgroundEnabled = true;
        break;
      case '--no-background':
        options.backgroundEnabled = false;
        break;
      case '--browser-path': {
        const raw = argv[++i];
        if (!raw) throw new Error('--browser-path requires a value');
        options.browserPath = raw;
        break;
      }
      case '--extension-path': {
        const raw = argv[++i];
        if (!raw) throw new Error('--extension-path requires a value');
        options.extensionPath = raw;
        break;
      }
      case '--background-profile': {
        const raw = argv[++i];
        if (!raw) throw new Error('--background-profile requires a value');
        options.backgroundProfile = raw;
        break;
      }
      case '--background-headed':
        options.backgroundHeaded = true;
        break;
      case '--stealth':
        options.stealth = true;
        break;
      case '--no-stealth':
        options.stealth = false;
        break;
      case '--stealth-timezone': {
        const rawArg = argv[++i];
        const raw = typeof rawArg === 'string' ? rawArg.trim() : '';
        if (!isValidIanaTimezone(raw)) {
          throw new Error(
            `--stealth-timezone requires a valid IANA timezone (e.g. America/New_York); got ${
              rawArg === undefined ? 'nothing' : JSON.stringify(rawArg)
            }`,
          );
        }
        options.stealthTimezone = raw;
        break;
      }
      case '--stealth-locale': {
        const rawArg = argv[++i];
        const raw = typeof rawArg === 'string' ? rawArg.trim() : '';
        if (!isValidStealthLocale(raw)) {
          throw new Error(
            `--stealth-locale requires a valid BCP 47 language tag (e.g. en-US); got ${
              rawArg === undefined ? 'nothing' : JSON.stringify(rawArg)
            }`,
          );
        }
        options.stealthLocale = raw;
        break;
      }
      case '--stealth-user-agent': {
        const rawArg = commandValue(argv, ++i, '--stealth-user-agent').trim();
        if (!isValidStealthUserAgent(rawArg)) {
          throw new Error(
            '--stealth-user-agent requires printable ASCII text of at most 512 characters',
          );
        }
        options.stealthUserAgent = rawArg;
        break;
      }
      case '--background-mode': {
        const raw = argv[++i];
        if (raw !== 'private' && raw !== 'regular') {
          throw new Error("--background-mode must be 'private' or 'regular'");
        }
        options.backgroundMode = raw;
        break;
      }
      case '--background-regular-profile': {
        const raw = argv[++i];
        if (!raw) throw new Error('--background-regular-profile requires a value');
        options.backgroundRegularProfile = raw;
        break;
      }
      case '--background-idle-ms': {
        const raw = Number.parseInt(String(argv[++i] ?? ''), 10);
        if (!Number.isFinite(raw) || raw < 0)
          throw new Error('--background-idle-ms requires a non-negative number');
        options.backgroundIdleMs = raw;
        break;
      }
      case '--background-idle-minutes': {
        const raw = Number.parseFloat(String(argv[++i] ?? ''));
        if (!Number.isFinite(raw) || raw < 0) {
          throw new Error('--background-idle-minutes requires a non-negative number');
        }
        options.backgroundIdleMs = Math.round(raw * 60_000);
        break;
      }
      case '--config': {
        const raw = argv[++i];
        if (!raw) throw new Error('--config requires a path');
        options.securityConfigPath = raw;
        break;
      }
      case '--allow-url': {
        const raw = argv[++i];
        if (!raw) throw new Error('--allow-url requires a rule');
        options.security.allowedOrigins = [...(options.security.allowedOrigins ?? []), raw];
        break;
      }
      case '--block-url': {
        const raw = argv[++i];
        if (!raw) throw new Error('--block-url requires a rule');
        options.security.blockedOrigins = [...(options.security.blockedOrigins ?? []), raw];
        break;
      }
      case '--allow-tool': {
        const raw = argv[++i];
        if (!raw) throw new Error('--allow-tool requires a tool name');
        options.security.allowedTools = [...(options.security.allowedTools ?? []), raw];
        break;
      }
      case '--disable-tool': {
        const raw = argv[++i];
        if (!raw) throw new Error('--disable-tool requires a tool name');
        options.security.disabledTools = [...(options.security.disabledTools ?? []), raw];
        break;
      }
      case '--read-only':
        options.security.readOnly = true;
        break;
      case '--tool-profile': {
        const raw = String(argv[++i] ?? '').toLowerCase();
        if (raw !== 'minimal' && raw !== 'core' && raw !== 'full') {
          throw new Error('--tool-profile must be minimal, core or full');
        }
        options.toolProfile = raw;
        break;
      }
      case '--version':
      case '-v':
        options.version = true;
        break;
      case '--help':
      case '-h':
        options.help = true;
        break;
      case 'doctor':
      case '--doctor':
        options.doctor = true;
        break;
      default:
        if (arg.startsWith('-')) throw new Error(`Unknown option: ${arg}`);
    }
  }

  const policyFlagNames = new Map<string, string>([
    ['--allow-origin', '--allow-origin'],
    ['--any-origin', '--any-origin'],
    ['--background', '--background'],
    ['--no-background', '--no-background'],
    ['--browser-path', '--browser-path'],
    ['--extension-path', '--extension-path'],
    ['--background-profile', '--background-profile'],
    ['--background-headed', '--background-headed'],
    ['--stealth', '--stealth'],
    ['--no-stealth', '--no-stealth'],
    ['--stealth-timezone', '--stealth-timezone'],
    ['--stealth-locale', '--stealth-locale'],
    ['--stealth-user-agent', '--stealth-user-agent'],
    ['--background-mode', '--background-mode'],
    ['--background-regular-profile', '--background-regular-profile'],
    ['--background-idle-ms', '--background-idle-ms'],
    ['--background-idle-minutes', '--background-idle-minutes'],
    ['--config', '--config'],
    ['--allow-url', '--allow-url'],
    ['--block-url', '--block-url'],
    ['--allow-tool', '--allow-tool'],
    ['--disable-tool', '--disable-tool'],
    ['--read-only', '--read-only'],
    ['--tool-profile', '--tool-profile'],
  ]);
  for (const arg of argv) {
    const name = arg.startsWith('--') && arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg;
    const label = policyFlagNames.get(name);
    if (label) options.policyFlags.push(label);
  }

  if (options.reuseHub && !options.stdio) {
    throw new Error('--reuse-hub requires --stdio (hub mode never reuses an existing hub)');
  }

  return options;
}
