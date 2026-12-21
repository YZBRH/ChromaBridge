import {
  DEFAULT_UI_LOCALE,
  getStoredUiLocale,
  normalizeUiLocale,
  onUiLocaleChanged,
  translate,
  type UiLocale,
} from '@/common/i18n';

/**
 * Small "traffic is proxied" banner shown on pages while the Web Toolkit proxy
 * module is active, so users know other sites are going through it too.
 */
export default defineContentScript({
  matches: ['http://*/*', 'https://*/*'],
  runAt: 'document_idle',
  registration: 'runtime',
  main() {
    const HOST_ID = '__cmpProxyNotice';
    if (document.getElementById(HOST_ID)) return;
    // Loopback is always bypassed by the proxy rules, so a banner there is false.
    const hostname = location.hostname.toLowerCase();
    if (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '[::1]' ||
      hostname === '::1'
    ) {
      return;
    }
    const host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText =
      'all:initial;box-sizing:border-box;position:fixed;right:12px;bottom:12px;z-index:2147483646;max-width:min(360px,calc(100vw - 24px));';
    const shadow = host.attachShadow({ mode: 'open' });
    const bar = document.createElement('div');
    bar.style.cssText = [
      'box-sizing:border-box',
      'display:flex;align-items:center;gap:8px',
      'padding:5px 10px',
      'font:12px/1.4 system-ui,sans-serif',
      'color:#fef3c7',
      'background:rgba(120,53,15,.94)',
      'border:1px solid rgba(251,191,36,.35)',
      'border-radius:12px',
      'box-shadow:0 4px 14px rgba(0,0,0,.28)',
    ].join(';');
    const dot = document.createElement('span');
    dot.textContent = '●';
    dot.style.cssText = 'color:#fbbf24;font-size:10px;flex:none';
    const text = document.createElement('span');
    text.style.cssText =
      'flex:1;min-width:0;white-space:normal;line-height:1.35;overflow-wrap:anywhere';
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '×';
    close.style.cssText =
      'flex:none;border:0;background:transparent;color:inherit;font-size:16px;line-height:1;cursor:pointer;padding:0 2px';

    let uiLocale: UiLocale = DEFAULT_UI_LOCALE;
    const applyLocale = (): void => {
      const message = translate(uiLocale, 'overlays.proxyIndicator.message');
      text.textContent = message;
      text.title = message;
      bar.title = message;
      close.title = translate(uiLocale, 'overlays.proxyIndicator.closeTitle');
      close.setAttribute('aria-label', translate(uiLocale, 'overlays.proxyIndicator.closeAria'));
    };
    applyLocale();

    onUiLocaleChanged((next) => {
      const normalized = normalizeUiLocale(next);
      if (normalized === uiLocale) return;
      uiLocale = normalized;
      applyLocale();
    });
    void getStoredUiLocale()
      .then((stored) => {
        const normalized = normalizeUiLocale(stored);
        if (normalized === uiLocale) return;
        uiLocale = normalized;
        applyLocale();
      })
      .catch(() => {});

    close.addEventListener('click', () => host.remove());
    bar.append(dot, text, close);
    shadow.appendChild(bar);
    (document.body || document.documentElement).appendChild(host);
  },
});
