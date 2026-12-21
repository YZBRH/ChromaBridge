/**
 * Persistent UA override, MAIN world. Receives {ua, patchNavigator} from the
 * isolated relay and patches navigator getters so page scripts see the same UA
 * that DNR sends on the wire.
 */
export default defineContentScript({
  matches: ['<all_urls>'],
  runAt: 'document_start',
  allFrames: true,
  world: 'MAIN',
  registration: 'runtime',
  main() {
    const native = {
      userAgent: navigator.userAgent,
      appVersion: navigator.appVersion,
      platform: navigator.platform,
      vendor: navigator.vendor,
      productSub: navigator.productSub,
      userAgentData: (navigator as any).userAgentData,
    };
    let ua = '';
    let patchNavigator = false;

    const platformFor = (value: string): string => {
      if (/Windows/i.test(value)) return 'Win32';
      if (/Macintosh|Mac OS X/i.test(value)) return 'MacIntel';
      if (/Android/i.test(value)) return 'Linux armv8l';
      if (/iPhone|iPad|iPod/i.test(value)) return 'iPhone';
      if (/Linux/i.test(value)) return 'Linux x86_64';
      return native.platform;
    };
    const vendorFor = (value: string): string => {
      if (/Firefox\//i.test(value)) return '';
      if (/Edg\//i.test(value) || /Chrome\//i.test(value)) return 'Google Inc.';
      if (/Safari\//i.test(value)) return 'Apple Computer, Inc.';
      return native.vendor;
    };
    const makeUAData = (value: string) => {
      const chrome = /Chrom(?:e|ium)\/(\d+)/.exec(value);
      if (!chrome) return undefined;
      const major = chrome[1] || '';
      const brands = [
        { brand: 'Not_A Brand', version: '99' },
        { brand: 'Chromium', version: major },
        { brand: 'Google Chrome', version: major },
      ];
      const mobile = /Mobile|Android|iPhone|iPad/i.test(value);
      const platform = /Windows/i.test(value)
        ? 'Windows'
        : /Macintosh/i.test(value)
          ? 'macOS'
          : /Android/i.test(value)
            ? 'Android'
            : /iPhone|iPad/i.test(value)
              ? 'iOS'
              : /Linux/i.test(value)
                ? 'Linux'
                : 'Unknown';
      const known: Record<string, unknown> = {
        brands,
        mobile,
        platform,
        architecture: 'x86',
        bitness: '64',
        model: '',
        platformVersion: platform === 'Windows' ? '15.0.0' : '13.0.0',
        uaFullVersion: major ? `${major}.0.0.0` : '',
        fullVersionList: brands.map((brand) => ({
          brand: brand.brand,
          version: `${brand.version}.0.0.0`,
        })),
      };
      return {
        brands,
        mobile,
        platform,
        getHighEntropyValues: (hints: string[]) =>
          Promise.resolve(
            Object.fromEntries(
              ['brands', 'mobile', 'platform', ...hints].map((hint) => [hint, known[hint] ?? '']),
            ),
          ),
        toJSON: () => ({ brands, mobile, platform }),
      };
    };
    const defineGetter = (target: object, prop: string, getter: () => unknown) => {
      try {
        const descriptor = Object.getOwnPropertyDescriptor(target, prop);
        Object.defineProperty(target, prop, {
          configurable: true,
          enumerable: descriptor?.enumerable ?? true,
          get: getter,
        });
      } catch {
        // Ignore frozen navigator implementations.
      }
    };

    let patched = false;
    const install = () => {
      if (patched) return;
      patched = true;
      const active = () => (patchNavigator && ua ? ua : '');
      defineGetter(Navigator.prototype, 'userAgent', () => active() || native.userAgent);
      defineGetter(Navigator.prototype, 'appVersion', () =>
        active() ? active().replace(/^Mozilla\//, '') : native.appVersion,
      );
      defineGetter(Navigator.prototype, 'platform', () =>
        active() ? platformFor(active()) : native.platform,
      );
      defineGetter(Navigator.prototype, 'vendor', () =>
        active() ? vendorFor(active()) : native.vendor,
      );
      defineGetter(Navigator.prototype, 'productSub', () => native.productSub || '20030107');
      if (native.userAgentData || 'userAgentData' in (Navigator.prototype as any)) {
        defineGetter(Navigator.prototype, 'userAgentData', () =>
          active() ? makeUAData(active()) : native.userAgentData,
        );
      }
    };

    install();
    window.addEventListener('message', (event) => {
      if (event.source !== window) return;
      const data = event.data;
      if (!data || data.__cmpTkUa !== 'config') return;
      ua = String(data.ua || '');
      patchNavigator = data.patchNavigator === true;
    });
    window.postMessage({ __cmpTkUa: 'hello' }, '*');
  },
});
