import { createErrorResponse, ToolResult } from '@/common/tool-handler';
import { BaseBrowserToolExecutor } from '../base-browser';
import { TOOL_NAMES } from 'chromabridge-shared';
import { cdpSessionManager } from '@/utils/cdp-session-manager';

interface CssStylesParams {
  selector: string;
  computedProperties?: string[];
  fullComputed?: boolean;
  includeInherited?: boolean;
  includeUserAgent?: boolean;
  includeRuleProperties?: boolean;
  maxRules?: number;
  tabId?: number;
  windowId?: number;
}

interface CssProperty {
  name: string;
  value: string;
  important?: boolean;
  disabled?: boolean;
}

interface CssStyleLike {
  cssProperties?: CssProperty[];
}

interface MatchedRuleEntry {
  rule?: {
    origin?: string;
    selectorList?: { selectors?: Array<{ text?: string }> };
    style?: CssStyleLike;
  };
  matchingSelectors?: number[];
}

const COMMON_COMPUTED = [
  'display',
  'position',
  'top',
  'right',
  'bottom',
  'left',
  'width',
  'height',
  'min-width',
  'min-height',
  'max-width',
  'max-height',
  'margin',
  'padding',
  'box-sizing',
  'overflow',
  'flex-direction',
  'justify-content',
  'align-items',
  'gap',
  'grid-template-columns',
  'grid-template-rows',
  'z-index',
  'opacity',
  'visibility',
  'color',
  'background-color',
  'background-image',
  'border',
  'border-radius',
  'box-shadow',
  'font-family',
  'font-size',
  'font-weight',
  'line-height',
  'letter-spacing',
  'text-align',
  'text-decoration',
  'white-space',
  'cursor',
  'transform',
  'transition',
];

function styleProperties(style?: CssStyleLike): CssProperty[] {
  const seen = new Set<string>();
  const out: CssProperty[] = [];
  for (const p of style?.cssProperties || []) {
    if (p.disabled) continue;
    const key = `${p.name}:${p.value}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name: p.name, value: p.value, ...(p.important ? { important: true } : {}) });
  }
  return out;
}

export function ruleSummary(entry: MatchedRuleEntry, inherited = false, includeProperties = false) {
  const rule = entry.rule;
  const selectors = (rule?.selectorList?.selectors || [])
    .map((s) => s.text || '')
    .filter(Boolean)
    .join(', ');
  const properties = styleProperties(rule?.style);
  return {
    selector: selectors,
    origin: rule?.origin || 'regular',
    ...(inherited ? { inherited: true } : {}),
    propertyCount: properties.length,
    ...(includeProperties ? { properties } : {}),
  };
}

class GetCssStylesTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.GET_CSS_STYLES as any;

  async execute(args: CssStylesParams): Promise<ToolResult> {
    const selector = String(args?.selector || '').trim();
    if (!selector) return createErrorResponse('selector is required');

    const maxRules = Math.max(1, Math.min(Number(args?.maxRules ?? 20), 500));

    try {
      const explicit = await this.tryGetTab(args.tabId);
      const tab = explicit || (await this.getActiveTabOrThrowInWindow(args.windowId));
      if (!tab.id) return createErrorResponse('No target tab found');
      const tabId = tab.id;

      const payload = await cdpSessionManager.withSession(tabId, 'css-styles', async () => {
        await cdpSessionManager.sendCommand(tabId, 'DOM.enable');
        await cdpSessionManager.sendCommand(tabId, 'CSS.enable');

        const { root } = (await cdpSessionManager.sendCommand(tabId, 'DOM.getDocument', {
          depth: 1,
        })) as { root: { nodeId: number } };

        const { nodeId } = (await cdpSessionManager.sendCommand(tabId, 'DOM.querySelector', {
          nodeId: root.nodeId,
          selector,
        })) as { nodeId: number };

        if (!nodeId) throw new Error(`Element not found for selector: ${selector}`);

        const computedRes = (await cdpSessionManager.sendCommand(
          tabId,
          'CSS.getComputedStyleForNode',
          { nodeId },
        )) as { computedStyle?: Array<{ name: string; value: string }> };

        const computedAll = computedRes.computedStyle || [];
        let computed: Record<string, string>;
        if (args?.fullComputed) {
          computed = Object.fromEntries(computedAll.map((p) => [p.name, p.value]));
        } else {
          const wanted = (
            args?.computedProperties?.length
              ? args.computedProperties.map((p) => p.toLowerCase())
              : COMMON_COMPUTED
          ) as string[];
          const set = new Set(wanted);
          computed = Object.fromEntries(
            computedAll.filter((p) => set.has(p.name)).map((p) => [p.name, p.value]),
          );
        }

        const matchedRes = (await cdpSessionManager.sendCommand(
          tabId,
          'CSS.getMatchedStylesForNode',
          { nodeId },
        )) as {
          inlineStyle?: CssStyleLike;
          matchedCSSRules?: MatchedRuleEntry[];
          inherited?: Array<{ matchedCSSRules?: MatchedRuleEntry[]; inlineStyle?: CssStyleLike }>;
        };

        let matched = (matchedRes.matchedCSSRules || [])
          .filter((entry) => {
            const origin = entry.rule?.origin;
            return args?.includeUserAgent || origin !== 'user-agent';
          })
          .map((entry) => ruleSummary(entry, false, args?.includeRuleProperties === true));

        if (args?.includeInherited) {
          const inherited = (matchedRes.inherited || []).flatMap((item) =>
            (item.matchedCSSRules || [])
              .filter((entry) => args?.includeUserAgent || entry.rule?.origin !== 'user-agent')
              .map((entry) => ruleSummary(entry, true, args?.includeRuleProperties === true)),
          );
          matched = matched.concat(inherited);
        }

        matched = matched.slice(0, maxRules);

        const { node } = (await cdpSessionManager.sendCommand(tabId, 'DOM.describeNode', {
          nodeId,
        })) as {
          node: { nodeName?: string; attributes?: string[] };
        };
        const attrs: Record<string, string> = {};
        const rawAttrs = node?.attributes || [];
        for (let i = 0; i + 1 < rawAttrs.length; i += 2) attrs[rawAttrs[i]] = rawAttrs[i + 1];

        return {
          success: true,
          tabId,
          url: tab.url || '',
          selector,
          element: {
            tagName: (node?.nodeName || '').toLowerCase(),
            id: attrs.id || '',
            classList: (attrs.class || '').split(/\s+/).filter(Boolean),
          },
          computed,
          inlineStyle: styleProperties(matchedRes.inlineStyle),
          matchedRules: matched,
          matchedRuleCount: matched.length,
        };
      });

      return {
        content: [{ type: 'text', text: JSON.stringify(payload) }],
        isError: false,
      };
    } catch (error: any) {
      return createErrorResponse(`Failed to get CSS styles: ${error?.message || String(error)}`);
    }
  }
}

export const getCssStylesTool = new GetCssStylesTool();
