import { createErrorResponse, ToolResult } from '@/common/tool-handler';
import { BaseBrowserToolExecutor } from '../base-browser';
import { TOOL_NAMES } from 'chromabridge-shared';

interface CookieParams {
  action: 'get' | 'set' | 'remove' | 'clear';
  url?: string;
  domain?: string;
  name?: string;
  value?: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  sameSite?: chrome.cookies.SameSiteStatus;
  expirationDate?: number;
  storeId?: string;
  // Required confirmation for an unfiltered clear.
  all?: boolean;
  // Optional storage partition (CHIPS) filter/target.
  partitionKey?: { topLevelSite?: string; hasCrossSiteAncestor?: boolean };
  // get-only output controls.
  details?: boolean;
  includeValues?: boolean;
  limit?: number;
  offset?: number;
}

const DEFAULT_COOKIE_LIMIT = 100;
const MAX_COOKIE_LIMIT = 5000;

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

/**
 * Compact cookie projection: metadata only unless values are explicitly asked
 * for. Cookie values are often session tokens, so they stay opt-in.
 */
function projectCookie(
  cookie: chrome.cookies.Cookie,
  includeValues: boolean,
): Record<string, unknown> {
  const projected: Record<string, unknown> = {
    name: cookie.name,
    domain: cookie.domain,
    path: cookie.path,
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    sameSite: cookie.sameSite,
    session: cookie.session,
  };
  if (typeof cookie.expirationDate === 'number') {
    projected.expirationDate = cookie.expirationDate;
  }
  if (cookie.partitionKey) {
    projected.partitionKey = cookie.partitionKey;
  }
  if (includeValues) {
    projected.value = cookie.value;
  }
  return projected;
}

function buildRemovalUrl(cookie: chrome.cookies.Cookie): string {
  const host = cookie.domain.replace(/^\./, '');
  const scheme = cookie.secure ? 'https' : 'http';
  const path = cookie.path || '/';
  return `${scheme}://${host}${path}`;
}

class CookiesTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.COOKIES;

  async execute(args: CookieParams): Promise<ToolResult> {
    const { action } = args || ({} as CookieParams);
    if (!['get', 'set', 'remove', 'clear'].includes(action)) {
      return createErrorResponse('action must be one of: get, set, remove, clear');
    }

    try {
      if (action === 'get') {
        const cookies = await chrome.cookies.getAll({
          url: args.url,
          domain: args.domain,
          name: args.name,
          storeId: args.storeId,
          ...(args.partitionKey ? { partitionKey: args.partitionKey } : {}),
        } as chrome.cookies.GetAllDetails);

        const totalMatched = cookies.length;
        const limit = clampInt(args.limit, DEFAULT_COOKIE_LIMIT, 1, MAX_COOKIE_LIMIT);
        const offset = clampInt(args.offset, 0, 0, Number.MAX_SAFE_INTEGER);
        const page = cookies.slice(offset, offset + limit);
        const truncated = offset + page.length < totalMatched;
        const nextOffset = truncated ? offset + page.length : null;
        const returned =
          args.details === true
            ? page
            : page.map((cookie) => projectCookie(cookie, args.includeValues === true));

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                success: true,
                // count = cookies returned in this page (not the total match set)
                count: returned.length,
                totalMatched,
                offset,
                limit,
                truncated,
                nextOffset,
                cookies: returned,
              }),
            },
          ],
          isError: false,
        };
      }

      if (action === 'set') {
        if (!args.url || !args.name) {
          return createErrorResponse('url and name are required for action=set');
        }
        const cookie = await chrome.cookies.set({
          url: args.url,
          name: args.name,
          value: args.value ?? '',
          domain: args.domain,
          path: args.path,
          secure: args.secure,
          httpOnly: args.httpOnly,
          sameSite: args.sameSite,
          expirationDate: args.expirationDate,
          storeId: args.storeId,
        });
        if (!cookie) return createErrorResponse('Failed to set cookie');
        return {
          content: [{ type: 'text', text: JSON.stringify({ success: true, cookie }) }],
          isError: false,
        };
      }

      if (action === 'remove') {
        if (!args.url || !args.name) {
          return createErrorResponse('url and name are required for action=remove');
        }
        const details = await chrome.cookies.remove({
          url: args.url,
          name: args.name,
          storeId: args.storeId,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify({ success: !!details, details }) }],
          isError: false,
        };
      }

      // clear
      // An unfiltered clear wipes every cookie in the profile; require an
      // explicit url/domain filter or all:true confirmation.
      if (!args.url && !args.domain && args.all !== true) {
        return createErrorResponse(
          'action=clear requires a url or domain filter, or all:true to confirm clearing all cookies',
        );
      }
      const cookies = await chrome.cookies.getAll({
        url: args.url,
        domain: args.domain,
        name: args.name,
        storeId: args.storeId,
        ...(args.partitionKey ? { partitionKey: args.partitionKey } : {}),
      } as chrome.cookies.GetAllDetails);
      let removed = 0;
      for (const cookie of cookies) {
        try {
          const details = await chrome.cookies.remove({
            url: buildRemovalUrl(cookie),
            name: cookie.name,
            storeId: cookie.storeId,
            ...(cookie.partitionKey ? { partitionKey: cookie.partitionKey } : {}),
          } as chrome.cookies.CookieDetails);
          // remove() resolves to null when nothing was deleted.
          if (details) removed++;
        } catch {
          // Best effort: continue clearing the rest.
        }
      }
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ success: true, matched: cookies.length, removed }),
          },
        ],
        isError: false,
      };
    } catch (error) {
      return createErrorResponse(
        `Cookie operation failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

export const cookiesTool = new CookiesTool();
