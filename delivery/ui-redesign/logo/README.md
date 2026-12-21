# ChromaBridge — logo & extension icons (v3 · Prism Span)

## Concept: Prism Span · 棱镜虹桥

A bold white single-span **arch bridge** is sliced by two crisp radial cuts into three **prism segments**, with a **rising sun** above it. The cuts are real negative space, so the vivid teal→violet tile shines through the arch itself: one silhouette carries **桥** (bridge), **虹** (rainbow) and **霁** (the sky clearing after rain) — the rainbow after rain, made architectural.

The tile is a bright chroma gradient (bright emerald-teal → Bridge Teal anchor → sky cyan → electric blue → violet → orchid violet) with a warm bottom-right sunrise glow, a top-down glass sheen, a cool bottom shade and a 5-unit inner rim. The white mark receives a soft drop shadow inside the tile; nothing paints outside the rounded tile.

- **Distinct from upstream:** the inherited mark was a terracotta pixel-art owl; none of its owl, pixel grid, terracotta palette or white keyline is reused.
- **Distinct from v2:** the flat single-teal tile with two-colour cursor + plus glyph is replaced; the new mark is a multi-tone prism composition with glass rim, glow and soft shadow.
- **Not borrowed:** no Chrome-logo cues (no red/yellow/green/blue four-colour circle, no four-quadrant roundel) and no imitation of other products' marks (no 3D cube, Möbius loop or wordmark).

## Palette & contrast

| Role                                                 | Hex / value                                               | Notes                                                        |
| ---------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------ |
| Tile ramp stop 0 (0.00)                              | `#16BFA6`                                                 | Bright emerald-teal, H171                                    |
| Tile ramp stop 1 (0.22)                              | `#0D9C90`                                                 | **Bridge Teal, old anchor** — dominant upper-left colour     |
| Tile ramp stop 2 (0.46)                              | `#0CA9DF`                                                 | Sky cyan, H195                                               |
| Tile ramp stop 3 (0.68)                              | `#2F63EE`                                                 | Electric blue, H224                                          |
| Tile ramp stop 4 (0.87)                              | `#6A46F2`                                                 | Violet, H253                                                 |
| Tile ramp stop 5 (1.00)                              | `#8A45EE`                                                 | Orchid violet, H264                                          |
| Sunrise glow (radial, bottom-right `(476,470) r236`) | `#FFC25E` 0.96 → `#FF7F4E` 0.58 → `#FF5C86` 0             | Sits only over the blue/violet end                           |
| Glass sheen (top → y 322)                            | `#FFFFFF` 0.30 → 0.05 → 0                                 | Top-down highlight                                           |
| Inner shade (y 300 → 480)                            | `#04102E` 0 → 0.26                                        | Bottom depth                                                 |
| Rim (5 u inner stroke)                               | `#FFFFFF` 0.62 → 0.10 → `#071430` 0.24                    | Light top-left, dark bottom-right                            |
| Glyph ink                                            | `#FFFFFF`                                                 | Arch, deck, sun                                              |
| Glyph drop shadow                                    | `#051B3D` @ 0.32, `dy=9`, `stdDeviation=11`               | `feDropShadow`, optional polish                              |
| `mark.svg` gradient                                  | `#0BA795` → `#0CA2D8` (30%) → `#2B62EA` (62%) → `#7A4BF0` | Tile-free mark, bounds `(70,104)→(442,390)`                  |
| `logo-mono.svg` default ink                          | `#0B3B38` (via `currentColor`)                            | Override with CSS `color`; on dark use `#F6F4EF` / `#FFFFFF` |

Measured WCAG contrast ratios on the **real app surfaces** — light `#F6F4EF` / raised card `#FFFEFB`, dark `#161513` / raised card `#1D1C19`:

| Colour                     | Light `#F6F4EF` | Light card `#FFFEFB` | Dark `#161513` | Dark card `#1D1C19` |
| -------------------------- | --------------- | -------------------- | -------------- | ------------------- |
| Tile stop 0 `#16BFA6`      | 2.11 : 1        | 2.30 : 1             | 7.85 : 1       | 7.33 : 1            |
| Tile anchor `#0D9C90`      | **3.09 : 1**    | **3.37 : 1**         | **5.37 : 1**   | **5.01 : 1**        |
| Tile cyan `#0CA9DF`        | 2.46 : 1        | 2.68 : 1             | 6.74 : 1       | 6.29 : 1            |
| Tile blue `#2F63EE`        | 4.61 : 1        | 5.03 : 1             | 3.60 : 1       | 3.36 : 1            |
| Tile violet `#6A46F2`      | 5.07 : 1        | 5.52 : 1             | 3.28 : 1       | 3.06 : 1            |
| Tile orchid `#8A45EE`      | 4.59 : 1        | 5.00 : 1             | 3.62 : 1       | 3.38 : 1            |
| `mark.svg` `#0BA795`       | 2.74 : 1        | 2.98 : 1             | 6.06 : 1       | 5.66 : 1            |
| `mark.svg` `#0CA2D8`       | 2.66 : 1        | 2.90 : 1             | 6.24 : 1       | 5.82 : 1            |
| `mark.svg` `#2B62EA`       | 4.73 : 1        | 5.16 : 1             | 3.51 : 1       | 3.28 : 1            |
| `mark.svg` `#7A4BF0`       | 4.67 : 1        | 5.09 : 1             | 3.56 : 1       | 3.32 : 1            |
| Mono `#0B3B38`             | 11.26 : 1       | 12.27 : 1            | —              | —                   |
| Mono `#F6F4EF` (dark mode) | —               | —                    | 16.60 : 1      | 15.50 : 1           |

- **White glyph on tile** (sampled from the rendered master): ≈ 3.0 : 1 over the cyan behind the sun/crown, 3.5 : 1 inside the arch opening, and 6.4–6.7 : 1 over the blue/violet behind the deck. The mark is bold decorative geometry (arch stroke 52 u = 1.63 px at 16 px), not body text; the soft drop shadow adds edge separation.
- **Sunrise corner** `#FFC25E`–`#FF7F4E` on dark `#161513`: 11.41–7.30 : 1.
- Bright ramp stops are intentionally vivid fills; they are not used as small text. The saturated tile stays clearly distinct from both warm-neutral themes: against light it separates by hue (teal anchor 3.09 : 1) and on dark the whole ramp stays 7.85–3.06 : 1 with the sunlit corner at up to 11.41 : 1.

## Master geometry & export insets

Master: `app/chrome-extension/assets/logo/logo.svg` (512 × 512 viewBox and intrinsic size, accessible `<title>`/`<desc>`, `<g id="tile">`, `<g id="mark">`).

| Element            | Spec (512-unit grid)                                                                                                                                        |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tile               | `x=32 y=32 width=448 height=448 rx=100` — 32 u margin (6.25 % per side), radius 22.3 % of the tile side                                                     |
| Arch               | half-annulus centred `(256, 342)`, outer R 152, inner R 100 → stroke **52 u**; spans 0°–180°                                                                |
| Prism slits        | two radial negative-space cuts, **24 u** wide at mid-radius, centred at 54° and 126° from +x (radial half-width 5.47°)                                      |
| Deck               | `x=70..442, y=342..390` → 372 × **48 u**, pill ends `r=24`; top edge = arch springing line                                                                  |
| Sun                | circle `(256, 134)` `r=30` → 60 u diameter; 26 u clear gap below it to the arch crown                                                                       |
| Mark bounds        | `x 70–442` (372 u), `y 104–390` (286 u); optical centre `(256, 247)`, 9 u above tile centre                                                                 |
| Mark shadow        | `feDropShadow` `dy=9`, `stdDeviation=11`, `#051B3D` @ 0.32, `color-interpolation-filters="sRGB"`; optional polish, stays inside the tile                    |
| Monochrome variant | bold silhouette: solid arch R 156 / 98 (stroke 58), deck `x=64..448 y=342..394` (52 u, r 26), sun `(256, 126)` r 34; bounds `64–448 × 92–394`; slits closed |

The 32-unit tile margin is exactly **1/16 (6.25 %)** of the canvas, so every exported tile bounds lands on whole pixels and the transparent margin is a whole number of pixels:

| Export | Canvas    | Transparent margin (inset) | Tile size | Tile radius (master `r100`∝) |
| ------ | --------- | -------------------------- | --------- | ---------------------------- |
| 16 px  | 16 × 16   | **1 px**                   | 14 × 14   | 3.125 px                     |
| 32 px  | 32 × 32   | **2 px**                   | 28 × 28   | 6.25 px                      |
| 48 px  | 48 × 48   | **3 px**                   | 42 × 42   | 9.375 px                     |
| 96 px  | 96 × 96   | **6 px**                   | 84 × 84   | 18.75 px                     |
| 128 px | 128 × 128 | **8 px**                   | 112 × 112 | 25 px                        |

Colours are self-contained in the SVG `<defs>` (`cbA-*` gradient, clip-path and filter IDs; `<title>`/`<desc>` IDs `cmp-logo-title` / `cmp-logo-desc` in `logo.svg`, `cmp-mark-title` / `cmp-mark-desc` in `logo-mark.svg`, `cmp-mono-title` / `cmp-mono-desc` in `logo-mono.svg`). `logo.svg` has no external references or fonts.

## Small-size behaviour (16 / 32 px)

- The 16 px export is a 14 px tile with a 1 px transparent inset. The glyph reduces to three clear masses: **arch** (1.6 px stroke) + **deck bar** (1.5 px) + **sun dot** (1.9 px), separated by real negative space (100 u arch opening, 26 u sun gap).
- The two 24 u prism slits are 0.75 px at 16 px, so they soften away instead of turning into noise: at 16 px the icon reads as a clean "sun over arch bridge", while 32 px and above recover the three prism segments.
- The silhouette is asymmetric top-to-bottom (sun above a thick arch resting on a wide deck, 372 u = 83 % of the tile), so it never reads as a plain "O" or "C" at 16 px.
- **Direct 1× Chrome raster was chosen over supersampling.** All sizes (including 16/32 px) are rasterised directly from the full `logo.svg` at 1×. Comparing 1× against 2× and 4× box-downsampled renders at 16 and 32 px showed the direct raster keeps the sun, crown and deck crispest and avoids low-alpha corner specks (supersampled corners dropped to 1–6 / 255 ghost alpha, while direct 16 px stays at 28–49 / 255). No optical radius override or optical glyph is applied; master geometry is preserved at every size.
- `logo-mono.svg` is the explicit one-ink / bold companion (slits closed, strokes +8–13 %, sun 68 u diameter), intended for 16 px single-colour favicons, monochrome contexts, or dark `#F6F4EF` on `#161513`.

## Files

| Path                                               | Purpose                                                                                                                                                                                                                                         |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app/chrome-extension/assets/logo/logo.svg`        | Vector master (gradient tile + white Prism Span mark), 512 × 512                                                                                                                                                                                |
| `app/chrome-extension/assets/logo/logo-mark.svg`   | Tile-free gradient mark on the same 512 grid (transparent background)                                                                                                                                                                           |
| `app/chrome-extension/assets/logo/logo-mono.svg`   | Bold single-colour `currentColor` mark, default `#0B3B38` (16 px / one-ink variant)                                                                                                                                                             |
| `app/chrome-extension/public/icon/16.png`          | 16 × 16 toolbar icon (direct master raster, inset 1 px)                                                                                                                                                                                         |
| `app/chrome-extension/public/icon/32.png`          | 32 × 32 icon (direct master raster, inset 2 px)                                                                                                                                                                                                 |
| `app/chrome-extension/public/icon/48.png`          | 48 × 48 icon (also `ICONS.NOTIFICATION`, inset 3 px)                                                                                                                                                                                            |
| `app/chrome-extension/public/icon/96.png`          | 96 × 96 icon (welcome brand mark, inset 6 px)                                                                                                                                                                                                   |
| `app/chrome-extension/public/icon/128.png`         | 128 × 128 store / list icon (also userscript notification fallback, inset 8 px)                                                                                                                                                                 |
| `delivery/ui-redesign/logo/preview-light-dark.png` | 1400 × 1487 contact sheet: 256 px hero on light/dark, actual 128/96/48/32/16 px on both real surfaces per theme, 16 px ×8 nearest crop, `霁桥 / ChromaBridge` lockup, mark / mono variants, palette swatches, contrast table and geometry notes |
| `delivery/ui-redesign/logo/edges-v2/`              | 6 × 8× nearest-neighbour corner-crop sheets for 16/32/128 px on light `#F6F4EF` and dark `#161513`                                                                                                                                              |
| `scripts/generate-logo-icons.py`                   | Reproducible generator for all five PNGs, the preview sheet and the edge crops, with pixel audit                                                                                                                                                |

`wxt.config.ts` needs no change: WXT auto-discovers `public/icon/{16,32,48,96,128}.png` and keeps the same `icon/16.png` … `icon/128.png` manifest paths. `app/chrome-extension/common/constants.ts` still points `ICONS.NOTIFICATION` at `icon/48.png`.

## Render & audit pipeline (v3)

1. **Render:** headless Chrome loads the complete `logo.svg` (gradients, clip-path, sheen/shade, rim and `feDropShadow`) in a transparent viewport at the exact target size with device scale factor 1 (`--headless=new --no-sandbox --disable-gpu --force-device-scale-factor=1 --window-size=S,S --default-background-color=00000000`). Mark and mono previews are rendered the same way from `logo-mark.svg` / `logo-mono.svg`.
2. **Post-process:** every pixel outside the exact tile rectangle `[inset, size − inset)` is hard-cleared to `(0,0,0,0)` (Chrome's analytic AA can emit 1–4 / 255 bleed pixels just outside straight tile edges at 48 and 96 px), then RGB is zeroed wherever alpha is 0 so edges cannot carry a dark or pale fringe when composited.
3. **Audit (fails loudly):**
   - exact dimensions for 16/32/48/96/128 px;
   - canvas outer ring and four canvas corners fully transparent;
   - alpha bounding box equals the expected tile rectangle (inset 1/2/3/6/8 px);
   - tile-rectangle corner pixels are rounded (not fully opaque);
   - no alpha outside the tile rectangle and no alpha beyond the rounded-rect mask plus 1 px AA tolerance;
   - a single 4-connected alpha shape (no detached stray pixels);
   - partial alpha exists, only on the tile edge adjacent to transparency;
   - zero RGB under alpha 0 and sane alpha range (both 0 and 255 present);
   - non-empty white glyph coverage (3–45 % of opaque pixels) with white anchors present in the sun, crown, arch feet and deck boxes;
   - the gradient tile is genuinely colourful (teal/cyan and blue/violet families both present).

The generator prints, per icon, tile size, inset, radius, glyph pixel coverage, semi-transparent pixel count, partial alpha range and tile-corner alpha values.

## v2 → v3 changes

| Area            | v2                                                                                                                                      | v3 (Prism Span)                                                                                                                                                                                  |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Concept         | Command cursor + plus, flat teal tile, two-colour glyph                                                                                 | White single-span arch bridge split into three prism segments under a rising sun; bright teal→violet gradient tile with sunrise glow, sheen, shade and rim                                       |
| Palette         | Tile `#0D9C90` / ink `#03201F` only                                                                                                     | 6-stop tile ramp (`#16BFA6` … `#8A45EE`), sunrise glow, white glyph, 4-stop mark gradient, mono `#0B3B38`                                                                                        |
| Assets          | `logo.svg`, `logo-mark.svg`                                                                                                             | `logo.svg`, `logo-mark.svg` (gradient) and new `logo-mono.svg` (`currentColor`, bold 16 px / one-ink)                                                                                            |
| Raster pipeline | Analytic tile alpha + white-on-black glyph mask blended between two colours; hand-authored 16/32 px optical glyphs and radii 3.5/7.0 px | Full-SVG direct 1× Chrome render at every size; tile-rect mask + zero RGB under alpha 0; master geometry/r100 kept at all sizes                                                                  |
| Audit           | Two-colour blend-line assertions and 4-fold alpha symmetry                                                                              | Generic checks: dimensions, corner transparency, tile bbox/inset, rounded tile corners, single connected alpha shape, rounded-mask stray test, glyph anchors, palette colour sanity, alpha range |
| Preview & edges | `#F1F3F4` / `#202124` synthetic toolbar backgrounds                                                                                     | Real app surfaces `#F6F4EF` / `#FFFEFB` and `#161513` / `#1D1C19`; 256 px hero, real-size strips, 16 px ×8 nearest crop, lockup, swatches and contrast                                           |

## Regenerate

From the repo root:

```bash
python3 scripts/generate-logo-icons.py
```

Requirements: Python 3 with Pillow + NumPy, and Chrome/Chromium (set `CHROME_BIN` to override the browser executable). The script writes the five `app/chrome-extension/public/icon/*.png` files, re-renders `delivery/ui-redesign/logo/preview-light-dark.png`, refreshes `delivery/ui-redesign/logo/edges-v2/*.png`, and runs the audit above. Intermediate HTML/PNG renders stay under the gitignored `tmp/logo-build/`.

## UI usage

- **Welcome page:** `app/chrome-extension/entrypoints/welcome/App.vue` renders `/icon/96.png` at 40 × 40 (`welcome-logo`), so it picks up the new mark automatically.
- **Popup header:** `app/chrome-extension/entrypoints/popup/App.vue` shows `/icon/48.png` at 24 × 24 beside the `ChromaBridge` title (decorative `alt=""` / `aria-hidden="true"`), aligned with the version badge on both themes.
- **Userscript install page:** `app/chrome-extension/entrypoints/install/App.vue` shows `/icon/48.png` at 18 × 18 beside the `ChromaBridge` brand label (`alt=""` / `aria-hidden="true"`).
- **Notifications / manifest:** `ICONS.NOTIFICATION` remains `icon/48.png`; the userscript notification fallback remains `icon/128.png`; WXT manifest icons are unchanged in path.

`logo-mark.svg` works on both surfaces via its teal→violet gradient (2.66–4.73 : 1 on light, 3.51–6.24 : 1 on dark). For one-ink contexts or 16 px, use `logo-mono.svg` (or inline `logo-mark.svg` and switch its fill to `currentColor`); on dark surfaces set `color: #F6F4EF` or `#FFFFFF`.
