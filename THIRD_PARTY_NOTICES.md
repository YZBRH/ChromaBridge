# Third-Party Notices

The "Web Toolkit" module of ChromaBridge (霁桥) reuses or references the following third-party projects and datasets. Copyright in each original project remains with its respective authors. The English text of this notice is the authoritative version; a Chinese translation is available in [`THIRD_PARTY_NOTICES_zh.md`](THIRD_PARTY_NOTICES_zh.md).

## Technology Stack Fingerprints

- **Wappalyzer technology fingerprint dataset (community-maintained continuation, 7,699 entries)** (`app/chrome-extension/public/toolkit/tech/db.json`)
  - Source: the Wappalyzer dataset and its community-maintained continuation (`oasm-platform/webappanalyzer`, obtained through `simple-wappalyzer` 2.0.4)
  - License: **GPL-3.0** (GNU General Public License, version 3). Full license text: `LICENSES/GPL-3.0.txt` in this repository.
  - Notes: This project bundles the dataset directly for local page technology detection. Distributions containing build artifacts that include this dataset must comply with the applicable obligations of GPL-3.0.
  - Technology icons are not bundled with the extension. They are loaded on demand from `https://www.wappalyzer.com/images/icons/` using the icon filename of each identified technology; if loading fails, a local initial-letter fallback is used.
  - This project additionally includes 8 proprietary fingerprints (Tencent Aegis, Beacon, EWP, Image Statistics and Galileo; Huawei Cloud WAF; Alibaba Cloud WAF; Baidu Cloud Acceleration), which are not part of the Wappalyzer dataset.

## User-Agent Presets

- **User-Agent Switcher and Manager 0.7.3** (`app/chrome-extension/public/toolkit/ua/catalog.json`)
  - Source: <https://webextension.org/listing/useragent-switcher.html>
  - Notes: The User-Agent preset catalog is derived from the data file of this extension.

## Accessibility Auditing

- **axe-core 4.14.1** (dependency of `app/chrome-extension`; `axe-core/axe.min.js` is bundled with the extension as the standalone build asset `axe/axe.min.js`)
  - Source: Deque Systems, <https://github.com/dequelabs/axe-core> (npm `axe-core@4.14.1`)
  - License: **MPL-2.0** (Mozilla Public License, Version 2.0). Full license text: `LICENSES/MPL-2.0.txt` in this repository (upstream: <https://www.mozilla.org/MPL/2.0/>).
  - Notes: For `chrome_page_audit` with `engine:"axe"`, the unmodified build artifact is injected into the isolated world of the target frame through `chrome.scripting.executeScript({files})` only when an accessibility audit is explicitly requested. It is not a persistent content script and is not loaded at extension startup. MPL-2.0 applies only to axe-core and file-level modifications to it (this project makes none) and does not alter the MIT license of this project's own code. The corresponding source code is available from the upstream repository or the npm package referenced above.

## Feature Design References

The following capabilities are independently implemented without copying source code; only their interaction and rule models were used as references:

- **ModHeader 7.0.17**: request header / response header / redirect profile model.
- **FoxyProxy 9.7**: proxy modes (system / direct / fixed / PAC / per-rule) and proxy authentication.
- **WebRTC Protect 0.2.7**: WebRTC IP policy and device-enumeration blocking approach.

## Licenses and GPL-3.0 Source Availability

- This project's own code is released under the **MIT** License; the full text is available in the repository root at `LICENSE`. The combined archive `chromabridge-vX.Y.Z.zip` published with each GitHub Release includes both `LICENSE` and `THIRD_PARTY_NOTICES.md`.
- The Wappalyzer technology fingerprint dataset described above is distributed under **GPL-3.0**. The full GPL-3.0 text is provided with the repository at `LICENSES/GPL-3.0.txt` (upstream: <https://www.gnu.org/licenses/gpl-3.0.txt>); the full MPL-2.0 text is provided at `LICENSES/MPL-2.0.txt`.
- Corresponding source (GPL-3.0 §3): the dataset originates from `oasm-platform/webappanalyzer` (<https://github.com/oasm-platform/webappanalyzer>) and `simple-wappalyzer` 2.0.4. After filtering and derivation by this project, `scripts/build-tech-scan-db.mjs` in this repository generates `app/chrome-extension/public/toolkit/tech/db.json` and `db.scan.json`. These scripts and the source data are publicly available in this repository; for at least three years from the date of this release, the corresponding source code may be obtained through the same repository or by contacting the publisher.
- GPL-3.0 applies only to the third-party dataset described above and its derived data files and does not alter the MIT license of this project's own code.
