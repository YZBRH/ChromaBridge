/**
 * Pure display-layer localization rules for toolkit backend messages.
 *
 * Kept free of Vue/runtime imports so lightweight pages such as the response
 * viewer can reuse the exact same warning translations.
 */
import type { MessageParams } from '@/common/i18n';

export type MessageTranslator = (key: string, params?: MessageParams) => string;

type Rule = {
  pattern: RegExp;
  key: string;
  params?: (match: RegExpExecArray, t: MessageTranslator) => MessageParams;
};

function splitNames(raw: string, t: MessageTranslator): string {
  return raw
    .split(/[、,]/)
    .map((name) => name.trim())
    .filter(Boolean)
    .join(t('toolkitNetwork.common.listSeparator'));
}

function routeRuleName(raw: string, t: MessageTranslator): string {
  return raw === '未命名' ? t('toolkitNetwork.common.unnamed') : raw;
}

const RULES: Rule[] = [
  // Raw HTTP request/response editors (common/toolkit/http.ts).
  {
    pattern: /^无法解析请求行，应为 METHOD URL HTTP\/1\.1$/,
    key: 'toolkitNetwork.errors.parseRequestLine',
  },
  {
    pattern: /^请求头与包体之间缺少空行：.*$/,
    key: 'toolkitNetwork.errors.parseRequestHeaders',
  },
  {
    pattern: /^请求行只有路径，缺少 Host 请求头，无法拼接完整 URL$/,
    key: 'toolkitNetwork.errors.parseRequestMissingHost',
  },
  {
    pattern: /^请求行中的 URL 必须是完整地址或以 \/ 开头的路径$/,
    key: 'toolkitNetwork.errors.parseRequestUrl',
  },
  {
    pattern: /^无法解析状态行，应为 HTTP\/1\.1 200 OK$/,
    key: 'toolkitNetwork.errors.parseResponseLine',
  },
  {
    pattern: /^响应状态码需为 100[–-]599 的整数$/,
    key: 'toolkitNetwork.errors.parseResponseStatus',
  },
  {
    pattern: /^响应头与包体之间缺少空行，或响应头格式不正确$/,
    key: 'toolkitNetwork.errors.parseResponseHeaders',
  },
  // Workbench request errors (entrypoints/background/toolkit/workbench.ts).
  {
    pattern: /^URL 必须以 http:\/\/ 或 https:\/\/ 开头$/,
    key: 'toolkitWorkbench.errors.urlScheme',
  },
  {
    pattern: /^请求头名称无效：(.+)$/,
    key: 'toolkitWorkbench.invalidHeaderNames',
    params: (m, t) => ({
      names: splitNames(m[1], t),
    }),
  },
  { pattern: /^请求已取消$/, key: 'toolkitWorkbench.errors.requestCancelled' },
  {
    pattern: /^请求超时（(\d+)s）$/,
    key: 'toolkitWorkbench.errors.timeout',
    params: (m) => ({ seconds: m[1] }),
  },
  {
    pattern: /^已阻止重定向：未能读取重定向信息，请开启「跟随重定向」后再试$/,
    key: 'toolkitWorkbench.errors.redirectBlocked',
  },
  { pattern: /^没有可用标签页$/, key: 'toolkitWorkbench.noUsableTab' },
  {
    pattern: /^拒绝跨标签页读取请求数据$/,
    key: 'toolkitWorkbench.errors.crossTabDenied',
  },
  { pattern: /^未授权的调用来源$/, key: 'toolkitWorkbench.errors.unauthorizedCaller' },
  // Workbench response warnings (entrypoints/background/toolkit/workbench.ts).
  {
    pattern:
      /^浏览器禁止页面脚本设置 (.+?)，这些请求头会被忽略（Cookie 使用浏览器自身的 Cookie 存储）。$/,
    key: 'toolkitWorkbench.warnings.forbiddenHeaders',
    params: (m, t) => ({ names: splitNames(m[1], t) }),
  },
  {
    pattern:
      /^已按「不跟随重定向」返回 (\d+)(?: → ([\s\S]+?))?；浏览器不暴露 3xx 响应体，响应头来自 webRequest。$/,
    key: 'toolkitWorkbench.warnings.manualRedirect',
    params: (m) => ({ status: m[1], location: m[2] ? ` → ${m[2]}` : '' }),
  },
  {
    pattern: /^无法识别响应字符集 (.+?)，已按 UTF-8 显示。$/,
    key: 'toolkitWorkbench.warnings.unknownCharset',
    params: (m) => ({ charset: m[1] }),
  },
  {
    pattern: /^响应头未声明字符集，已按页面声明的 (.+?) 解码。$/,
    key: 'toolkitWorkbench.warnings.missingCharset',
    params: (m) => ({ charset: m[1] }),
  },
  {
    pattern: /^响应包含二进制内容，正文按文本显示可能不完整。$/,
    key: 'toolkitWorkbench.warnings.binaryBody',
  },
  // Intercept errors (entrypoints/background/toolkit/intercept.ts).
  { pattern: /^只支持 http\/https 页面$/, key: 'toolkitNetwork.errors.onlyHttpPage' },
  {
    pattern: /^请求已不在队列中（可能已超时或拦截已停止）$/,
    key: 'toolkitNetwork.errors.requestNotQueued',
  },
  {
    pattern: /^未知的拦截动作：(.+)$/,
    key: 'toolkitNetwork.errors.unknownInterceptAction',
    params: (m) => ({ action: m[1] }),
  },
  // Proxy pool errors (entrypoints/background/toolkit/proxy-pool.ts).
  { pattern: /^请填写 FOFA API Key$/, key: 'toolkitNetwork.proxyPool.fofaKeyRequired' },
  {
    pattern:
      /^FOFA 请求过于频繁（免费账号有限流），请稍等几十秒再拉取；本次未推进分页游标，重试仍从同一页开始。$/,
    key: 'toolkitNetwork.proxyPool.fofaRateLimited',
  },
  { pattern: /^代理地址无效$/, key: 'toolkitNetwork.errors.invalidProxyAddress' },
  {
    pattern: /^认证 SOCKS 经转发器中继生效，Chrome 无法直接测活；保留原测活状态。$/,
    key: 'toolkitNetwork.errors.socksRelayTest',
  },
  { pattern: /^代理 API 不可用$/, key: 'toolkitNetwork.errors.proxyApiUnavailable' },
  { pattern: /^代理设置不可控$/, key: 'toolkitNetwork.errors.proxyUncontrollable' },
  { pattern: /^FOFA 查询失败$/, key: 'toolkitNetwork.errors.fofaQueryFailed' },
  // Tech detection.
  { pattern: /^无法解析主机名$/, key: 'toolkitNetwork.errors.hostResolveFailed' },
  { pattern: /^工具集已暂停$/, key: 'toolkitNetwork.tech.paused' },
  { pattern: /^技术识别已关闭$/, key: 'toolkitNetwork.tech.disabled' },
  { pattern: /^技术识别已关闭或站点已排除$/, key: 'toolkitNetwork.tech.disabledOrExcluded' },
  { pattern: /^仅支持 http\/https 页面$/, key: 'toolkitNetwork.tech.onlyHttpPage' },
  { pattern: /^该站点已被排除$/, key: 'toolkitNetwork.tech.siteExcluded' },
  // Workbench environment errors (common/toolkit/workbench-environments.ts).
  {
    pattern: /^环境数量超过上限（最多 (\d+) 个）。$/,
    key: 'toolkitNetwork.errors.envLimitReached',
    params: (m) => ({ max: m[1] }),
  },
  {
    pattern: /^环境「(.+)」的变量超过上限（最多 (\d+) 个）。$/,
    key: 'toolkitNetwork.errors.envVarLimitExceeded',
    params: (m) => ({ name: m[1], max: m[2] }),
  },
  {
    pattern: /^环境变量总大小超过上限（(\d+) KB）。$/,
    key: 'toolkitNetwork.errors.envTotalTooLarge',
    params: (m) => ({ kb: m[1] }),
  },
  {
    pattern: /^环境变量保存失败，可能超出扩展存储配额：([\s\S]*)$/,
    key: 'toolkitNetwork.errors.envSaveFailed',
    params: (m) => ({ detail: m[1] }),
  },
  // DNR + proxy status notes (entrypoints/background/toolkit/dnr.ts, proxy.ts, proxy-chain-sync.ts).
  {
    pattern: /^读取动态规则失败：([\s\S]*)$/,
    key: 'toolkitNetwork.errors.dnrReadFailed',
    params: (m) => ({ detail: m[1] }),
  },
  {
    pattern: /^清理规则失败：([\s\S]*)$/,
    key: 'toolkitNetwork.errors.dnrClearFailed',
    params: (m) => ({ detail: m[1] }),
  },
  {
    pattern: /^请求头 ([\s\S]+?) 被拒绝：([\s\S]*)$/,
    key: 'toolkitNetwork.errors.dnrHeaderRejected',
    params: (m) => ({ headers: m[1], detail: m[2] }),
  },
  {
    pattern: /^重定向 ([\s\S]+?) 被拒绝：([\s\S]*)$/,
    key: 'toolkitNetwork.errors.dnrRedirectRejected',
    params: (m) => ({ pattern: m[1], detail: m[2] }),
  },
  {
    pattern: /^规则 (\d+) 被拒绝：([\s\S]*)$/,
    key: 'toolkitNetwork.errors.dnrRuleRejected',
    params: (m) => ({ id: m[1], detail: m[2] }),
  },
  {
    pattern: /^代理设置已启用但由其他扩展或系统策略控制，当前切换可能不生效。$/,
    key: 'toolkitNetwork.errors.proxySettingsControlledEnabled',
  },
  {
    pattern: /^代理设置由其他扩展或系统策略控制，当前切换可能不生效。$/,
    key: 'toolkitNetwork.errors.proxySettingsControlled',
  },
  {
    pattern: /^当前代理池成员使用 SOCKS 用户名\/密码；正在通过转发器中继，未连接转发器时已熔断。$/,
    key: 'toolkitNetwork.errors.proxyPoolSocksRelayNote',
  },
  {
    pattern:
      /^当前默认服务器使用 SOCKS 用户名\/密码；Chrome 不支持 SOCKS 认证，正在通过转发器中继，未连接转发器时已熔断。$/,
    key: 'toolkitNetwork.errors.proxySocksRelayNote',
  },
  {
    pattern:
      /^规则「(.+?)」\s*(等)?的代理目标不可用，这些请求已被阻断（直连熔断），不会泄露真实 IP。$/,
    key: 'toolkitNetwork.errors.egressBlockedNote',
    params: (m, t) => ({
      names: splitNames(m[1], t),
      more: m[2] ? t('toolkitNetwork.common.etcSuffix') : '',
    }),
  },
  {
    pattern: /^链式代理需要先完成转发器配对；未配对时引用它的规则会熔断阻断，不会退回直连。$/,
    key: 'toolkitNetwork.errors.chainPairingRequired',
  },
  {
    pattern: /^代理链「(.+?)」的节点不可用或存在循环引用，已熔断。$/,
    key: 'toolkitNetwork.errors.chainNodesUnavailable',
    params: (m, t) => ({ names: splitNames(m[1], t) }),
  },
  {
    pattern:
      /^链式代理中继启动失败：([\s\S]+?) (代理链「(.+?)」的节点不可用或存在循环引用，已熔断。)$/,
    key: 'toolkitNetwork.errors.chainRelayStartFailedWithBroken',
    params: (m, t) => ({ detail: m[1], names: splitNames(m[3], t) }),
  },
  {
    pattern: /^链式代理中继启动失败：([\s\S]*)$/,
    key: 'toolkitNetwork.errors.chainRelayStartFailed',
    params: (m) => ({ detail: m[1] }),
  },
  {
    pattern: /^无法验证转发器身份（\/ping 证明校验失败），已阻止发送配对令牌，链式代理暂不可用。$/,
    key: 'toolkitNetwork.errors.chainRelayIdentityFailed',
  },
  {
    pattern: /^无法连接转发器，链式代理暂不可用（([\s\S]*)）。$/,
    key: 'toolkitNetwork.errors.chainRelayConnectFailed',
    params: (m) => ({ detail: m[1] }),
  },
  // Proxy exit test route notes (entrypoints/background/toolkit/proxy.ts).
  {
    pattern: /^代理当前未启用，测到的是直连出口。$/,
    key: 'toolkitNetwork.proxy.routeDisabled',
  },
  {
    pattern: /^测试地址是本地回环，代理规则始终直连它，测到的是直连出口。$/,
    key: 'toolkitNetwork.proxy.routeLocalhost',
  },
  {
    pattern: /^代理已启用但没有可用的代理服务器或代理池，浏览器仍为直连，测到的是直连出口。$/,
    key: 'toolkitNetwork.proxy.routeNoServer',
  },
  {
    pattern:
      /^测试地址未命中任何分流规则（默认直连），测到的是直连出口；请把测试端点加进代理规则。$/,
    key: 'toolkitNetwork.proxy.routeNoRuleMatch',
  },
  {
    pattern: /^测试地址命中直连规则「(.+?)」，测到的是直连出口。$/,
    key: 'toolkitNetwork.proxy.routeDirectRule',
    params: (m, t) => ({ name: routeRuleName(m[1], t) }),
  },
  {
    pattern: /^测试地址命中的规则「(.+?)」代理目标不可用，请求会被阻断。$/,
    key: 'toolkitNetwork.proxy.routeBrokenRule',
    params: (m, t) => ({ name: routeRuleName(m[1], t) }),
  },
  {
    pattern: /^会话存储写入失败：([\s\S]+)$/,
    key: 'toolkitNetwork.errors.sessionWriteFailedDetail',
    params: (m) => ({ detail: m[1] }),
  },
  { pattern: /^会话存储写入失败$/, key: 'toolkitNetwork.errors.sessionWriteFailed' },
  {
    pattern: /^会话存储读取失败：([\s\S]+)$/,
    key: 'toolkitNetwork.errors.sessionReadFailedDetail',
    params: (m) => ({ detail: m[1] }),
  },
  { pattern: /^无效的标签页$/, key: 'toolkitNetwork.errors.invalidTab' },
  {
    pattern: /^未知的 Web 工具集消息：([\s\S]+)$/,
    key: 'toolkitNetwork.errors.unknownToolkitMessage',
    params: (m) => ({ type: m[1] }),
  },
  // Workbench collection errors (common/toolkit/workbench-collections.ts).
  {
    pattern: /^收藏集数量超过上限（最多 (\d+) 个）。$/,
    key: 'toolkitWorkbench.collection.tooManyCollections',
    params: (m) => ({ max: m[1] }),
  },
  {
    pattern: /^收藏集「(.+)」的请求数超过上限（最多 (\d+) 条）。$/,
    key: 'toolkitWorkbench.collection.tooManyItems',
    params: (m) => ({ name: m[1], max: m[2] }),
  },
  {
    pattern: /^请求「(.+)」的包体超过 (\d+) KB，无法保存。$/,
    key: 'toolkitWorkbench.collection.itemBodyTooLarge',
    params: (m) => ({ name: m[1], kb: m[2] }),
  },
  {
    pattern: /^收藏集总大小超过上限（(\d+) KB），请删除部分条目。$/,
    key: 'toolkitWorkbench.collection.totalTooLarge',
    params: (m) => ({ kb: m[1] }),
  },
  {
    pattern: /^导入文件超过 (\d+) KB，已拒绝。$/,
    key: 'toolkitWorkbench.collection.importTooLarge',
    params: (m) => ({ kb: m[1] }),
  },
  { pattern: /^导入文件不是有效的 JSON。$/, key: 'toolkitWorkbench.collection.invalidJson' },
  {
    pattern: /^不是工作台收藏集文件（format 不匹配）。$/,
    key: 'toolkitWorkbench.collection.invalidFormat',
  },
  {
    pattern: /^导入文件缺少 collections 数组。$/,
    key: 'toolkitWorkbench.collection.missingCollections',
  },
  {
    pattern: /^导入文件中没有可用的收藏集。$/,
    key: 'toolkitWorkbench.collection.noUsableCollections',
  },
  {
    pattern: /^收藏集数量超过 (\d+)，多余部分已忽略。$/,
    key: 'toolkitWorkbench.collection.importManyCollectionsWarning',
    params: (m) => ({ max: m[1] }),
  },
  {
    pattern: /^(\d+) 个收藏集的请求数超过 (\d+)，多余条目已忽略。$/,
    key: 'toolkitWorkbench.collection.importOversizedItemsWarning',
    params: (m) => ({ collections: m[1], max: m[2] }),
  },
  {
    pattern: /^(\d+) 条请求的包体超过 (\d+) KB，导入时已截断。$/,
    key: 'toolkitWorkbench.collection.importOversizedBodiesWarning',
    params: (m) => ({ count: m[1], kb: m[2] }),
  },
  {
    pattern: /^已导入 (\d+) 个收藏集、(\d+) 条请求。$/,
    key: 'toolkitWorkbench.collection.importSummary',
    params: (m) => ({ collections: m[1], items: m[2] }),
  },
  { pattern: /^已按原始值导出。$/, key: 'toolkitWorkbench.collection.exportRawWarning' },
  {
    pattern: /^收藏集保存失败：扩展存储配额不足，请删除部分条目或导出备份后清理。$/,
    key: 'toolkitWorkbench.collection.storageQuotaError',
  },
  {
    pattern: /^收藏集保存失败：([\s\S]+)$/,
    key: 'toolkitWorkbench.collection.storageSaveFailed',
    params: (m) => ({ error: m[1] }),
  },
  {
    pattern:
      /^收藏集读取失败，已阻止覆盖写入：([\s\S]+?)。请重试读取，或以 merge 方式合并后再保存。$/,
    key: 'toolkitWorkbench.collection.saveBlockedWithDetail',
    params: (m) => ({ error: m[1] }),
  },
  {
    pattern: /^收藏集读取失败，已阻止覆盖写入。请重试读取，或以 merge 方式合并后再保存。$/,
    key: 'toolkitWorkbench.collection.saveBlocked',
  },
  {
    pattern: /^收藏集重新读取失败，无法合并保存：([\s\S]+)$/,
    key: 'toolkitWorkbench.collection.rereadFailed',
    params: (m) => ({ error: m[1] }),
  },
  {
    pattern: /^收藏集读取失败：([\s\S]+?)。为避免覆盖已有数据，保存已暂时禁用，请重试读取。$/,
    key: 'toolkitWorkbench.collectionsLoadFailed',
    params: (m) => ({ error: m[1] }),
  },
];

function matchRule(trimmed: string, t: MessageTranslator): string | null {
  if (!trimmed) return null;
  for (const rule of RULES) {
    const match = rule.pattern.exec(trimmed);
    if (!match) continue;
    return t(rule.key, rule.params ? rule.params(match, t) : undefined);
  }
  return null;
}

export function localizeToolkitMessage(raw: unknown, t: MessageTranslator): string {
  const text = raw == null ? '' : String(raw);
  if (!text) return '';
  const direct = matchRule(text.trim(), t);
  if (direct != null) return direct;
  // Backend status notes may join several known sentences with spaces; map
  // each sentence independently while leaving unknown text untouched.
  if (!/[。！？]/.test(text)) return text;
  const chunks = text.match(/\s+|[^。！？]+[。！？]?/g);
  if (!chunks) return text;
  let changed = false;
  const localized = chunks
    .map((chunk) => {
      if (/^\s+$/.test(chunk)) return chunk;
      const result = matchRule(chunk.trim(), t);
      if (result == null) return chunk;
      changed = true;
      const lead = /^\s*/.exec(chunk)?.[0] ?? '';
      const trail = /\s*$/.exec(chunk)?.[0] ?? '';
      return `${lead}${result}${trail}`;
    })
    .join('');
  return changed ? localized : text;
}
