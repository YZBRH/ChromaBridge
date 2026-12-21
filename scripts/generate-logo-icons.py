#!/usr/bin/env python3
"""Regenerate the ChromaBridge extension icons and the Prism Span preview sheets.

Source of truth: app/chrome-extension/assets/logo/logo.svg (512 x 512 master:
rounded teal-to-violet gradient tile + white 'Prism Span' arch / deck / sun mark).
Companions: logo-mark.svg (tile-free gradient mark) and logo-mono.svg (bold
single-colour currentColor mark for 16 px / one-ink use).

Outputs:
  app/chrome-extension/public/icon/{16,32,48,96,128}.png
  delivery/ui-redesign/logo/preview-light-dark.png
  delivery/ui-redesign/logo/edges-v2/{16,32,128}-{light,dark}.png
  tmp/logo-build/... (intermediate HTML/PNG renders, gitignored)

Pipeline (v3, Prism Span):
  * Each target size renders the complete logo.svg (gradients, clip-path, rim,
    sheen / shade, feDropShadow) in headless Chrome on a transparent viewport
    at 1x. Direct 1x was compared against 2x and 4x box-downsampled renders at
    16 / 32 px: the direct raster keeps the arch, sun and deck crispest and
    avoids low-alpha corner specks, so no supersampling or optical glyph is used.
  * Post-process in NumPy / Pillow: hard-clear every pixel outside the exact
    tile rectangle (inset = size / 16 -> 1 / 2 / 3 / 6 / 8 px at 16 / 32 / 48 /
    96 / 128 px; this drops 1-4 / 255 analytic-AA bleed just outside straight
    tile edges at 48 / 96 px), then zero RGB wherever alpha == 0 (no halo).
  * Audit (fails loudly): exact dimensions; transparent outer ring and canvas
    corners; alpha bbox == tile rectangle; tile rectangle corners rounded (not
    opaque); single connected alpha shape; no alpha outside the rounded-rect
    mask (+1 px AA tolerance); partial alpha only touching transparency; zero
    RGB under alpha == 0; non-empty white glyph coverage with sun / crown /
    arch feet / deck anchors; colourful gradient tile; sane alpha range.

Usage:
  python3 scripts/generate-logo-icons.py

Requirements: Python 3 + Pillow + NumPy, and Chrome/Chromium (override with
CHROME_BIN).
"""
from __future__ import annotations

import base64
import io
import os
import shutil
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
LOGO_SVG = ROOT / "app/chrome-extension/assets/logo/logo.svg"
MARK_SVG = ROOT / "app/chrome-extension/assets/logo/logo-mark.svg"
MONO_SVG = ROOT / "app/chrome-extension/assets/logo/logo-mono.svg"
ICON_DIR = ROOT / "app/chrome-extension/public/icon"
PREVIEW_DIR = ROOT / "delivery/ui-redesign/logo"
PREVIEW_PNG = PREVIEW_DIR / "preview-light-dark.png"
EDGES_DIR = PREVIEW_DIR / "edges-v2"
WORK_DIR = ROOT / "tmp/logo-build"

SIZES = (16, 32, 48, 96, 128)
SIZE_ORDER = (128, 96, 48, 32, 16)
PREVIEW_WIDTH = 1400
PREVIEW_HEIGHT = 1760
PREVIEW_BG = "#EAE5DC"
PREVIEW_BG_RGB = (234, 229, 220)

# Real app surfaces (warm-neutral light / dark themes).
LIGHT_SURFACE = "#F6F4EF"
LIGHT_CARD = "#FFFEFB"
DARK_SURFACE = "#161513"
DARK_CARD = "#1D1C19"
LIGHT_RGB = (246, 244, 239)
DARK_RGB = (22, 21, 19)

# Prism Span palette (see tmp/logo-candidates/direction-bright/concept-a/spec.md).
TILE_STOPS = (
    (0.00, "#16BFA6", "Emerald-teal"),
    (0.22, "#0D9C90", "Bridge Teal anchor"),
    (0.46, "#0CA9DF", "Sky cyan"),
    (0.68, "#2F63EE", "Electric blue"),
    (0.87, "#6A46F2", "Violet"),
    (1.00, "#8A45EE", "Orchid violet"),
)
MARK_STOPS = ("#0BA795", "#0CA2D8", "#2B62EA", "#7A4BF0")
MONO_INK = "#0B3B38"
MONO_DARK_INK = "#F6F4EF"
GLYPH_INK = "#FFFFFF"

# Geometry (512-unit master grid).
TILE_MARGIN_RATIO = 32 / 512  # 6.25% -> inset 1/2/3/6/8 px at 16/32/48/96/128
TILE_RADIUS_RATIO = 100 / 512  # 25 px at 128, 3.125 px at 16

# Glyph anchor boxes in 512-unit coordinates: name -> (cx, cy, half_w, half_h).
GLYPH_ANCHORS = (
    ("sun", 256, 134, 40, 40),
    ("crown", 256, 216, 40, 26),
    ("arch-left", 136.2, 303.1, 34, 40),
    ("arch-right", 375.8, 303.1, 34, 40),
    ("deck", 256, 366, 100, 24),
)


def find_browser() -> str:
    candidates = [os.environ.get("CHROME_BIN"), "google-chrome", "chromium", "chromium-browser", "chrome"]
    for candidate in candidates:
        if candidate and shutil.which(candidate):
            return candidate
    raise SystemExit("Chrome/Chromium not found. Set CHROME_BIN to the browser executable.")


def screenshot(browser: str, html: str, width: int, height: int, out_png: Path, transparent: bool) -> None:
    WORK_DIR.mkdir(parents=True, exist_ok=True)
    html_path = WORK_DIR / f"{out_png.stem}.html"
    html_path.write_text(html, encoding="utf-8")
    cmd = [
        browser,
        "--headless=new",
        "--no-sandbox",
        "--disable-gpu",
        "--hide-scrollbars",
        "--force-device-scale-factor=1",
        "--no-first-run",
        "--no-default-browser-check",
        f"--window-size={width},{height}",
        f"--screenshot={out_png}",
    ]
    if transparent:
        cmd.append("--default-background-color=00000000")
    cmd.append(f"file://{html_path}")
    subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def render_svg(browser: str, svg_text: str, size: int, name: str, color: str | None = None) -> Image.Image:
    """Rasterise an inline SVG at size x size on a transparent viewport."""
    if color is not None:
        if 'color="#0B3B38"' not in svg_text:
            raise SystemExit("Color override requested but the SVG has no default color attribute to replace")
        svg_text = svg_text.replace('color="#0B3B38"', f'color="{color}"', 1)
    html = (
        '<!doctype html><meta charset="utf-8">'
        "<style>html,body{margin:0;padding:0;background:transparent;overflow:hidden}"
        f"svg{{display:block;width:{size}px;height:{size}px}}</style>"
        f"{svg_text}"
    )
    out_png = WORK_DIR / f"{name}.png"
    screenshot(browser, html, size, size, out_png, transparent=True)
    image = Image.open(out_png).convert("RGBA")
    if image.size != (size, size):
        raise SystemExit(f"Chrome rendered {name} at {image.size}, expected {(size, size)}")
    return image


def clean_master(image: Image.Image, size: int) -> Image.Image:
    """Hard-clear outside the tile rectangle and zero RGB under alpha == 0."""
    if size % 16 != 0:
        raise SystemExit(f"Unsupported render size {size}: must be a multiple of 16")
    inset = size // 16
    arr = np.asarray(image, dtype=np.uint8).copy()
    rect = np.zeros((size, size), dtype=bool)
    rect[inset:size - inset, inset:size - inset] = True
    arr[~rect] = 0
    arr[arr[:, :, 3] == 0, :3] = 0
    return Image.fromarray(arr, "RGBA")


def render_master(browser: str, size: int, name: str) -> Image.Image:
    svg_text = LOGO_SVG.read_text(encoding="utf-8")
    return clean_master(render_svg(browser, svg_text, size, name), size)


def render_icons(browser: str) -> None:
    ICON_DIR.mkdir(parents=True, exist_ok=True)
    for size in SIZES:
        icon = render_master(browser, size, f"icon-{size}")
        icon.save(ICON_DIR / f"{size}.png", format="PNG", optimize=True)


def png_data_uri(image: Image.Image) -> str:
    buf = io.BytesIO()
    image.save(buf, format="PNG", optimize=True)
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def file_data_uri(path: Path) -> str:
    return "data:image/png;base64," + base64.b64encode(path.read_bytes()).decode("ascii")


def nearest_zoom(image: Image.Image, factor: int) -> Image.Image:
    return image.resize((image.width * factor, image.height * factor), Image.Resampling.NEAREST)


def relative_luminance(hex_color: str) -> float:
    h = hex_color.lstrip("#")
    channels = [int(h[i:i + 2], 16) / 255.0 for i in (0, 2, 4)]

    def linear(channel: float) -> float:
        return channel / 12.92 if channel <= 0.04045 else ((channel + 0.055) / 1.055) ** 2.4

    r, g, b = (linear(c) for c in channels)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def contrast(a: str, b: str) -> float:
    la, lb = relative_luminance(a), relative_luminance(b)
    hi, lo = max(la, lb), min(la, lb)
    return (hi + 0.05) / (lo + 0.05)


def contrast_range(colors: tuple[str, ...] | list[str], surface: str) -> tuple[float, float]:
    values = [contrast(c, surface) for c in colors]
    return min(values), max(values)


PREVIEW_CSS = """
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: #EAE5DC; color: #211F1B;
  font-family: "Lato", "Droid Sans Fallback", system-ui, -apple-system, "Segoe UI", sans-serif; }
.sheet { width: 1400px; padding: 28px 40px 22px; }
.top { display: flex; align-items: flex-start; justify-content: space-between; gap: 28px; margin-bottom: 16px; }
.eyebrow { font-size: 11px; font-weight: 700; letter-spacing: .15em; color: #0A7F76; margin-bottom: 6px; }
h1 { font-size: 34px; line-height: 1.08; margin: 0 0 7px; letter-spacing: -.025em; font-weight: 900; }
h1 .cj { font-family: "Droid Sans Fallback", sans-serif; font-weight: 700; font-size: 27px; letter-spacing: .02em; margin-left: 6px; color: #2C3B39; }
.lede { margin: 0; font-size: 12.5px; line-height: 1.5; color: #4E5D59; max-width: 760px; }
.meta { display: flex; gap: 10px; flex: none; padding-top: 4px; }
.chip { background: #FFFEFB; border: 1px solid #D9D1C4; border-radius: 12px; padding: 8px 12px; min-width: 106px; }
.chip small { display: block; font-size: 8.5px; font-weight: 700; letter-spacing: .11em; text-transform: uppercase; color: #8A8174; margin-bottom: 3px; }
.chip strong { font-size: 12px; font-weight: 700; color: #211F1B; }
.panel { border-radius: 20px; padding: 14px 20px 18px; margin-bottom: 12px; }
.panel.light { background: #F6F4EF; color: #211F1B; border: 1px solid #D9D1C4; }
.panel.dark { background: #161513; color: #F0ECE4; border: 1px solid #2D2A25; }
.panel-head { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 10px; }
.panel-title { display: flex; align-items: center; gap: 8px; font-size: 11px; font-weight: 700; letter-spacing: .09em; text-transform: uppercase; }
.dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; flex: none; }
.panel.light .dot { background: #0D9C90; }
.panel.dark .dot { background: #0CA9DF; }
.surf-codes { font-weight: 400; letter-spacing: .02em; text-transform: none; opacity: .72; margin-left: 4px; }
.panel-sub { font-size: 10px; letter-spacing: .04em; opacity: .55; text-transform: uppercase; }
.theme-body { display: grid; grid-template-columns: 256px 1fr; gap: 26px; align-items: start; }
.hero { margin: 0; }
.hero img { display: block; width: 256px; height: 256px; }
.hero figcaption { margin-top: 8px; font-size: 10.5px; line-height: 1.35; opacity: .65; }
.hero figcaption b { font-weight: 700; opacity: 1; }
.surface-cards { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.surface-card { border-radius: 16px; padding: 12px 14px 10px; min-width: 0; }
.panel.light .surface-card.base { background: #F6F4EF; border: 1px solid #DDD6CA; }
.panel.light .surface-card.card { background: #FFFEFB; border: 1px solid #E4DDD1; }
.panel.dark .surface-card.base { background: #161513; border: 1px solid #2C2924; }
.panel.dark .surface-card.card { background: #1D1C19; border: 1px solid #33302A; }
.surface-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; margin-bottom: 4px; font-size: 9px; font-weight: 700; letter-spacing: .1em; text-transform: uppercase; opacity: .9; }
.surface-head code { font-family: "DejaVu Sans Mono", monospace; font-weight: 400; font-size: 9.5px; letter-spacing: 0; opacity: .8; }
.sizes { display: flex; align-items: flex-end; justify-content: space-between; gap: 6px; padding: 0 4px; }
.sz { margin: 0; display: flex; flex-direction: column; align-items: center; gap: 6px; }
.stage { height: 128px; display: flex; align-items: flex-end; justify-content: center; }
.stage img { display: block; }
.sz figcaption, .zoom-grid figcaption { font-family: "DejaVu Sans Mono", monospace; font-size: 9.5px; opacity: .68; white-space: nowrap; }
.lower { display: grid; grid-template-columns: 1.08fr 0.86fr 1.14fr; gap: 12px; margin-bottom: 12px; }
.card { background: #FFFEFB; border: 1px solid #D9D1C4; border-radius: 18px; padding: 15px 18px 16px; min-width: 0; }
.card h2 { font-size: 14.5px; margin: 0 0 4px; letter-spacing: -.01em; font-weight: 900; }
.card .sub { font-size: 10.5px; line-height: 1.45; color: #6A6257; margin: 0 0 10px; }
.lockups { display: grid; gap: 8px; margin-bottom: 12px; }
.lockup { display: flex; align-items: center; gap: 10px; border-radius: 12px; padding: 8px 12px; }
.lockup.light-lock { background: #F6F4EF; border: 1px solid #E3DCD0; color: #161513; }
.lockup.dark-lock { background: #161513; border: 1px solid #2C2924; color: #F6F4EF; }
.lockup img { display: block; width: 44px; height: 44px; flex: none; }
.lock-cj { font-family: "Droid Sans Fallback", sans-serif; font-weight: 700; font-size: 24px; letter-spacing: .02em; }
.lock-en { font-family: "Lato", sans-serif; font-weight: 900; font-size: 25px; letter-spacing: -.02em; }
.mark-row { display: flex; align-items: flex-end; justify-content: space-between; gap: 8px; }
.mark-row figure { margin: 0; display: flex; flex-direction: column; align-items: center; gap: 5px; }
.mini { width: 74px; height: 64px; border-radius: 12px; display: flex; align-items: center; justify-content: center; }
.light-bg { background: #F6F4EF; border: 1px solid #E3DCD0; }
.dark-bg { background: #161513; border: 1px solid #2C2924; }
.mark-row img { display: block; }
.mark-row figcaption { font-family: "DejaVu Sans Mono", monospace; font-size: 8.5px; color: #6A6257; white-space: nowrap; }
.dark-cap { color: #A9A399 !important; }
.zoom-grid { display: flex; gap: 12px; justify-content: space-between; }
.zoom-grid figure { margin: 0; display: flex; flex-direction: column; align-items: center; gap: 6px; }
.zoom-stage { width: 140px; height: 140px; border-radius: 14px; display: flex; align-items: center; justify-content: center; }
.zoom-stage img { width: 128px; height: 128px; display: block; image-rendering: pixelated; }
.zoom-grid .dark-cap { font-family: "DejaVu Sans Mono", monospace; font-size: 9.5px; }
.note { margin: 11px 0 0; border-top: 1px solid #E6DFD3; padding-top: 9px; font-size: 10px; line-height: 1.5; color: #6A6257; }
.note b { color: #211F1B; }
.note code, .geo-row code, .contrast code { font-family: "DejaVu Sans Mono", monospace; }
.ramp { height: 18px; border-radius: 9px; border: 1px solid rgba(0,0,0,.08); margin-bottom: 9px;
  background: linear-gradient(90deg, #16BFA6 0%, #0D9C90 22%, #0CA9DF 46%, #2F63EE 68%, #6A46F2 87%, #8A45EE 100%); }
.swatches { display: grid; grid-template-columns: 1fr 1fr; gap: 6px 12px; }
.sw { display: flex; align-items: center; gap: 8px; padding: 4px 6px; border-radius: 8px; background: #F8F5EF; border: 1px solid #ECE5D9; }
.sw .chip { width: 26px; height: 26px; border-radius: 7px; border: 1px solid rgba(0,0,0,.08); flex: none; padding: 0; }
.sw b { display: block; font-size: 9.5px; line-height: 1.15; }
.sw code { display: block; font-family: "DejaVu Sans Mono", monospace; font-size: 8.5px; color: #6A6257; }
.mark-grad { margin-top: 9px; }
.mark-grad-bar { height: 12px; border-radius: 6px; border: 1px solid rgba(0,0,0,.08); background: linear-gradient(90deg, #0BA795 0%, #0CA2D8 30%, #2B62EA 62%, #7A4BF0 100%); }
.mark-grad-label { display: flex; justify-content: space-between; gap: 8px; font-family: "DejaVu Sans Mono", monospace; font-size: 8px; color: #6A6257; margin-top: 4px; }
.contrast { margin-top: 11px; border-top: 1px solid #E6DFD3; padding-top: 9px; display: grid; gap: 3px; font-size: 9.5px; line-height: 1.35; color: #6A6257; }
.contrast div { display: flex; justify-content: space-between; align-items: baseline; gap: 10px; }
.contrast b { color: #211F1B; font-weight: 700; font-family: "DejaVu Sans Mono", monospace; font-size: 9px; white-space: nowrap; }
.contrast span { min-width: 0; }
.contrast code { font-size: 8.5px; }
.geo-card { padding-bottom: 13px; }
.geo-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 4px 26px; margin-top: 7px; }
.geo-row { display: grid; grid-template-columns: 54px 1fr; gap: 8px; align-items: baseline; font-size: 10px; line-height: 1.45; padding: 3px 0; border-bottom: 1px dashed #EAE3D7; }
.geo-row span { font-weight: 700; font-size: 9px; letter-spacing: .08em; text-transform: uppercase; color: #8A8174; }
.geo-row code { font-size: 9.5px; color: #3B3832; }
footer { display: flex; justify-content: space-between; gap: 20px; padding: 4px 4px 0; font-size: 9.5px; color: #7A7164; }
footer code { font-family: "DejaVu Sans Mono", monospace; }
"""


def make_preview(browser: str) -> tuple[int, int]:
    icons = {size: file_data_uri(ICON_DIR / f"{size}.png") for size in SIZES}
    hero_256 = render_master(browser, 256, "preview-hero-256")

    mark_svg = MARK_SVG.read_text(encoding="utf-8")
    mono_svg = MONO_SVG.read_text(encoding="utf-8")
    mark_64 = render_svg(browser, mark_svg, 64, "preview-mark-64")
    mono_64 = render_svg(browser, mono_svg, 64, "preview-mono-64")
    mono_64_dark = render_svg(browser, mono_svg, 64, "preview-mono-64-dark", color=MONO_DARK_INK)
    mono_16 = render_svg(browser, mono_svg, 16, "preview-mono-16")

    zoom_16 = nearest_zoom(Image.open(ICON_DIR / "16.png").convert("RGBA"), 8)
    uri_hero = png_data_uri(hero_256)
    uri_mark = png_data_uri(mark_64)
    uri_mono = png_data_uri(mono_64)
    uri_mono_dark = png_data_uri(mono_64_dark)
    uri_mono_16 = png_data_uri(mono_16)
    uri_zoom_16 = png_data_uri(zoom_16)

    def sizes_row() -> str:
        cells = []
        for size in SIZE_ORDER:
            cells.append(
                f'<figure class="sz"><div class="stage"><img src="{icons[size]}" width="{size}" height="{size}" '
                f'alt="{size} px Prism Span icon"></div><figcaption>{size} px</figcaption></figure>'
            )
        return "".join(cells)

    def surface_panel(theme: str) -> str:
        if theme == "light":
            cls, base, card, label = "light", LIGHT_SURFACE, LIGHT_CARD, "LIGHT THEME"
        else:
            cls, base, card, label = "dark", DARK_SURFACE, DARK_CARD, "DARK THEME"
        return f"""
  <section class="panel {cls}">
    <div class="panel-head">
      <div class="panel-title"><span class="dot"></span> {label}
        <span class="surf-codes">real surfaces <code>{base}</code> · <code>{card}</code></span>
      </div>
      <div class="panel-sub">base surface / raised card · actual pixel sizes</div>
    </div>
    <div class="theme-body">
      <figure class="hero">
        <img src="{uri_hero}" width="256" height="256" alt="Prism Span icon at 256 px">
        <figcaption><b>256 px</b> hero · master render · tile 448 / rx100</figcaption>
      </figure>
      <div class="surface-cards">
        <div class="surface-card base">
          <div class="surface-head"><span>Base surface</span><code>{base}</code></div>
          <div class="sizes">{sizes_row()}</div>
        </div>
        <div class="surface-card card">
          <div class="surface-head"><span>Raised card</span><code>{card}</code></div>
          <div class="sizes">{sizes_row()}</div>
        </div>
      </div>
    </div>
  </section>"""

    tile_hexes = [c[1] for c in TILE_STOPS]
    anchor = "#0D9C90"
    light_range_base = contrast_range(tile_hexes, LIGHT_SURFACE)
    light_range_card = contrast_range(tile_hexes, LIGHT_CARD)
    dark_range_base = contrast_range(tile_hexes, DARK_SURFACE)
    dark_range_card = contrast_range(tile_hexes, DARK_CARD)
    mark_light = contrast_range(MARK_STOPS, LIGHT_SURFACE)
    mark_dark = contrast_range(MARK_STOPS, DARK_SURFACE)

    def pair(a: str, b: str) -> str:
        return f"{contrast(a, b):.2f} : 1"

    def pair_compact(a: str, b1: str, b2: str) -> str:
        return f"{contrast(a, b1):.2f} / {contrast(a, b2):.2f} : 1"

    def range_compact(r1: tuple[float, float], r2: tuple[float, float]) -> str:
        return f"{r1[0]:.2f}–{r1[1]:.2f} / {r2[0]:.2f}–{r2[1]:.2f} : 1"

    swatches = "".join(
        f'<div class="sw"><span class="chip" style="background:{hexv}"></span>'
        f'<div><b>{name}</b><code>{hexv} · {offset:.2f}</code></div></div>'
        for offset, hexv, name in TILE_STOPS
    )
    mark_labels = "".join(f"<span>{c}</span>" for c in MARK_STOPS)

    html = f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>ChromaBridge — Prism Span logo preview</title>
<style>{PREVIEW_CSS}</style></head>
<body><div class="sheet">
  <header class="top">
    <div>
      <div class="eyebrow">CHROMABRIDGE · 霁桥 — LOGO v3 · DIRECTION BRIGHT CHROMA / PRISM GEOMETRY</div>
      <h1>Prism Span <span class="cj">棱镜虹桥</span></h1>
      <p class="lede">A bold white single-span arch bridge sliced by two crisp radial cuts into three prism segments, with a rising sun above it. The cuts let the vivid teal→violet tile shine through the arch itself, so one shape carries 桥 (bridge), 虹 (rainbow) and 霁 (clearing sky) — the rainbow after rain, made architectural.</p>
    </div>
    <div class="meta">
      <div class="chip"><small>Master grid</small><strong>512 × 512</strong></div>
      <div class="chip"><small>Tile / radius</small><strong>448 / r100</strong></div>
      <div class="chip"><small>Transparent inset</small><strong>6.25% · 1–8 px</strong></div>
    </div>
  </header>
  {surface_panel("light")}
  {surface_panel("dark")}

  <div class="lower">
    <div class="card">
      <h2>Mark companions &amp; lockup</h2>
      <p class="sub">Gradient mark for tile-free use, bold currentColor mono for one-ink / 16 px, and the 霁桥 · ChromaBridge lockup.</p>
      <div class="lockups">
        <div class="lockup light-lock">
          <img src="{uri_mark}" width="44" height="44" alt="">
          <span class="lock-cj">霁桥</span><span class="lock-en">ChromaBridge</span>
        </div>
        <div class="lockup dark-lock">
          <img src="{uri_mark}" width="44" height="44" alt="">
          <span class="lock-cj">霁桥</span><span class="lock-en">ChromaBridge</span>
        </div>
      </div>
      <div class="mark-row">
        <figure><div class="mini light-bg"><img src="{uri_mark}" width="56" height="56" alt="logo-mark.svg gradient mark on light"></div><figcaption>mark.svg · gradient</figcaption></figure>
        <figure><div class="mini light-bg"><img src="{uri_mono}" width="56" height="56" alt="logo-mono.svg on light"></div><figcaption>mono · #0B3B38</figcaption></figure>
        <figure><div class="mini dark-bg"><img src="{uri_mono_dark}" width="56" height="56" alt="logo-mono.svg on dark"></div><figcaption class="dark-cap">mono · #F6F4EF</figcaption></figure>
        <figure><div class="mini light-bg"><img src="{uri_mono_16}" width="16" height="16" alt="logo-mono.svg at 16 px"></div><figcaption>mono 16 px</figcaption></figure>
      </div>
    </div>

    <div class="card">
      <h2>16 px ×8 nearest · edge check</h2>
      <p class="sub">Generated 16 × 16 icon scaled with nearest-neighbour on both real light and dark surfaces.</p>
      <div class="zoom-grid">
        <figure>
          <div class="zoom-stage light-bg"><img src="{uri_zoom_16}" width="128" height="128" alt="16 px Prism Span icon enlarged 8x on light"></div>
          <figcaption>16 px ×8 · #f6f4ef</figcaption>
        </figure>
        <figure>
          <div class="zoom-stage dark-bg"><img src="{uri_zoom_16}" width="128" height="128" alt="16 px Prism Span icon enlarged 8x on dark"></div>
          <figcaption class="dark-cap">16 px ×8 · #161513</figcaption>
        </figure>
      </div>
      <p class="note"><b>Edge contract:</b> tile inset 1 px, radius 3.125 px; white arch + deck + sun stay crisp, prism slits soften away. Canvas ring is fully transparent, RGB is zero under alpha 0, and no pixel sits outside the tile rect. 32 / 128 px corner crops: <code>edges-v2/</code>.</p>
    </div>

    <div class="card">
      <h2>Palette &amp; contrast</h2>
      <p class="sub">Teal→violet tile ramp with bottom-right sunrise glow, white mark, and contrast measured on the real app surfaces.</p>
      <div class="ramp"></div>
      <div class="swatches">{swatches}</div>
      <div class="mark-grad">
        <div class="mark-grad-bar"></div>
        <div class="mark-grad-label">{mark_labels}</div>
      </div>
      <div class="contrast">
        <div><span>Tile anchor <code>{anchor}</code> on light <code>#f6f4ef</code> / <code>#fffefb</code></span><b>{pair_compact(anchor, LIGHT_SURFACE, LIGHT_CARD)}</b></div>
        <div><span>Tile anchor on dark <code>#161513</code> / <code>#1d1c19</code></span><b>{pair_compact(anchor, DARK_SURFACE, DARK_CARD)}</b></div>
        <div><span>Tile ramp (6 stops) on light <code>#f6f4ef</code> / <code>#fffefb</code></span><b>{range_compact(light_range_base, light_range_card)}</b></div>
        <div><span>Tile ramp (6 stops) on dark <code>#161513</code> / <code>#1d1c19</code></span><b>{range_compact(dark_range_base, dark_range_card)}</b></div>
        <div><span>White mark on tile (sampled master)</span><b>≈ 3.0–6.7 : 1</b></div>
        <div><span>mark.svg on light / dark <code>#f6f4ef</code> / <code>#161513</code></span><b>{range_compact(mark_light, mark_dark)}</b></div>
        <div><span>Mono <code>{MONO_INK}</code> on <code>#f6f4ef</code> · <code>{MONO_DARK_INK}</code> on <code>#161513</code></span><b>{pair(MONO_INK, LIGHT_SURFACE)} / {contrast(MONO_DARK_INK, DARK_SURFACE):.2f} : 1</b></div>
      </div>
    </div>
  </div>

  <div class="card geo-card">
    <h2>Geometry &amp; export contract</h2>
    <div class="geo-grid">
      <div>
        <div class="geo-row"><span>Tile</span><code>x=32 y=32 w=448 h=448 rx=100 · 6.25% margin · radius 22.3% of tile side</code></div>
        <div class="geo-row"><span>Inset</span><code>16→1 · 32→2 · 48→3 · 96→6 · 128→8 px transparent margin (tile 14/28/42/84/112 px)</code></div>
        <div class="geo-row"><span>Arch</span><code>centre (256, 342) · outer R 152 · inner R 100 → stroke 52 · 0–180°</code></div>
        <div class="geo-row"><span>Slits</span><code>two radial negative-space cuts, 24 u wide at mid-radius · centred 54° / 126°</code></div>
        <div class="geo-row"><span>Deck</span><code>x=70..442 y=342..390 (372 × 48, r24) · top edge = arch springing line</code></div>
      </div>
      <div>
        <div class="geo-row"><span>Sun</span><code>(256, 134) r=30 · mark bounds x 70..442, y 104..390 · optical centre (256, 247)</code></div>
        <div class="geo-row"><span>Shadow</span><code>feDropShadow dy 9 · stdDeviation 11 · #051B3D 32% (optional polish, inside tile)</code></div>
        <div class="geo-row"><span>Raster</span><code>logo.svg → direct 1× transparent Chrome render → hard-clear outside tile rect → zero RGB under α 0</code></div>
        <div class="geo-row"><span>Why 1×</span><code>direct 1× beat 2× / 4× box-downsample at 16 &amp; 32 px: crisper sun + arch, no low-α corner specks</code></div>
        <div class="geo-row"><span>Audit</span><code>size · outer ring α 0 · bbox = tile inset · rounded tile corners · single connected shape · glyph anchors · α range</code></div>
      </div>
    </div>
  </div>

  <footer>
    <span>Files: <code>assets/logo/logo.svg</code> · <code>logo-mark.svg</code> · <code>logo-mono.svg</code> · <code>public/icon/{{16,32,48,96,128}}.png</code></span>
    <span>Regenerate: <code>python3 scripts/generate-logo-icons.py</code></span>
  </footer>
</div></body></html>"""

    PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
    screenshot(browser, html, PREVIEW_WIDTH, PREVIEW_HEIGHT, PREVIEW_PNG, transparent=False)
    preview = Image.open(PREVIEW_PNG).convert("RGB")
    if preview.width != PREVIEW_WIDTH:
        raise SystemExit(f"Preview width {preview.width} != {PREVIEW_WIDTH}")
    arr = np.asarray(preview)
    bg = np.array(PREVIEW_BG_RGB, dtype=np.int16)
    differs = np.abs(arr.astype(np.int16) - bg).max(axis=2) > 1
    rows = np.where(differs.any(axis=1))[0]
    if len(rows) == 0:
        raise SystemExit("Preview sheet is empty")
    if rows[-1] >= arr.shape[0] - 1:
        raise SystemExit("Preview content hit the bottom of the viewport; increase PREVIEW_HEIGHT")
    bottom = min(arr.shape[0], int(rows[-1]) + 1 + 24)
    preview = preview.crop((0, 0, PREVIEW_WIDTH, bottom))
    preview.save(PREVIEW_PNG, format="PNG", optimize=True)
    return preview.size


def make_edge_crops() -> None:
    """8x nearest-neighbour corner-crop sheets (all four corners) for 16/32/128."""
    EDGES_DIR.mkdir(parents=True, exist_ok=True)
    backgrounds = {"light": LIGHT_RGB, "dark": DARK_RGB}
    crop_sizes = {16: 5, 32: 10, 128: 36}
    for size in (16, 32, 128):
        icon = Image.open(ICON_DIR / f"{size}.png").convert("RGBA")
        crop = crop_sizes[size]
        boxes = (
            (0, 0, crop, crop),
            (size - crop, 0, size, crop),
            (0, size - crop, crop, size),
            (size - crop, size - crop, size, size),
        )
        cell = crop * 8
        gap = 8
        sheet_size = cell * 2 + gap * 3
        for name, bg in backgrounds.items():
            sheet = Image.new("RGBA", (sheet_size, sheet_size), bg + (255,))
            for index, box in enumerate(boxes):
                corner = icon.crop(box).resize((cell, cell), Image.Resampling.NEAREST)
                col, row = index % 2, index // 2
                x = gap + col * (cell + gap)
                y = gap + row * (cell + gap)
                sheet.alpha_composite(corner, (x, y))
            sheet.convert("RGB").save(EDGES_DIR / f"{size}-{name}.png", format="PNG", optimize=True)


def count_components(mask: np.ndarray) -> tuple[int, list[int]]:
    """4-connected components of a boolean mask."""
    height, width = mask.shape
    seen = np.zeros_like(mask, dtype=bool)
    sizes: list[int] = []
    for y in range(height):
        for x in range(width):
            if not mask[y, x] or seen[y, x]:
                continue
            stack = [(y, x)]
            seen[y, x] = True
            count = 0
            while stack:
                cy, cx = stack.pop()
                count += 1
                for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                    ny, nx = cy + dy, cx + dx
                    if 0 <= ny < height and 0 <= nx < width and mask[ny, nx] and not seen[ny, nx]:
                        seen[ny, nx] = True
                        stack.append((ny, nx))
            sizes.append(count)
    return len(sizes), sizes


def audit() -> None:
    yy, xx = None, None
    for size in SIZES:
        path = ICON_DIR / f"{size}.png"
        image = Image.open(path).convert("RGBA")
        if image.size != (size, size):
            raise SystemExit(f"{path}: size {image.size} != expected {(size, size)}")
        arr = np.asarray(image, dtype=np.uint8)
        alpha = arr[:, :, 3]
        rgb = arr[:, :, :3]
        inset = size // 16
        expected_bbox = (inset, inset, size - inset, size - inset)

        # 1. Canvas outer ring and corners fully transparent.
        if alpha[0, :].any() or alpha[-1, :].any() or alpha[:, 0].any() or alpha[:, -1].any():
            raise SystemExit(f"{path}: transparent outer ring violated (inset {inset}px expected)")
        for xy in ((0, 0), (size - 1, 0), (0, size - 1), (size - 1, size - 1)):
            if alpha[xy[1], xy[0]] != 0:
                raise SystemExit(f"{path}: canvas corner {xy} is not transparent")

        # 2. Exact alpha bounding box == tile rectangle from the 6.25% inset.
        rows, cols = np.where(alpha > 0)
        if rows.size == 0:
            raise SystemExit(f"{path}: image is fully transparent")
        bbox = (int(cols.min()), int(rows.min()), int(cols.max()) + 1, int(rows.max()) + 1)
        if bbox != expected_bbox:
            raise SystemExit(f"{path}: alpha bbox {bbox} != expected tile rectangle {expected_bbox}")
        if Image.fromarray(alpha).getbbox() != expected_bbox:
            raise SystemExit(f"{path}: PIL alpha bbox disagrees with {expected_bbox}")

        # 3. Tile rectangle corner pixels must be rounded (not fully opaque).
        tile_corners = (
            int(alpha[inset, inset]),
            int(alpha[inset, size - inset - 1]),
            int(alpha[size - inset - 1, inset]),
            int(alpha[size - inset - 1, size - inset - 1]),
        )
        if any(c == 255 for c in tile_corners):
            raise SystemExit(f"{path}: tile corners are square (alpha {tile_corners})")

        # 4. Nothing outside the tile rectangle; no alpha beyond the rounded-rect mask (+1 px AA).
        if yy is None or yy.shape != (size, size):
            yy, xx = np.mgrid[0:size, 0:size]
        outside_rect = (xx < inset) | (xx >= size - inset) | (yy < inset) | (yy >= size - inset)
        if alpha[outside_rect].any():
            raise SystemExit(f"{path}: {int(alpha[outside_rect].sum())} alpha outside the tile rectangle")
        radius = TILE_RADIUS_RATIO * size
        px = xx + 0.5
        py = yy + 0.5
        core_x = np.clip(px, inset + radius, size - inset - radius)
        core_y = np.clip(py, inset + radius, size - inset - radius)
        distance = np.hypot(px - core_x, py - core_y)
        stray = (alpha > 0) & (distance > radius + 1.0)
        if stray.any():
            ys, xs = np.where(stray)
            raise SystemExit(
                f"{path}: {int(stray.sum())} stray pixel(s) outside the rounded-rect mask, "
                f"first at ({int(xs[0])}, {int(ys[0])})"
            )

        # 5. Single connected alpha shape (no detached specks).
        components, component_sizes = count_components(alpha > 0)
        if components != 1:
            raise SystemExit(f"{path}: expected 1 connected shape, found {components} components {component_sizes}")

        # 6. Partial alpha only on the tile edge, touching transparency; zero RGB under alpha 0.
        semi = (alpha > 0) & (alpha < 255)
        if not semi.any():
            raise SystemExit(f"{path}: expected antialiased tile corners (no partial alpha found)")
        transparent = alpha == 0
        padded = np.pad(transparent, 1, constant_values=False)
        near_transparent = np.zeros_like(transparent)
        for dy in range(3):
            for dx in range(3):
                near_transparent |= padded[dy:dy + size, dx:dx + size]
        if (semi & ~near_transparent).any():
            raise SystemExit(f"{path}: partial-alpha pixel inside the opaque tile interior")
        if np.any(rgb[alpha == 0] != 0):
            raise SystemExit(f"{path}: RGB is not zero under alpha == 0")

        # 7. Sane alpha range: both extremes present, partial values inside 1..254.
        if not (alpha == 255).any():
            raise SystemExit(f"{path}: no fully opaque pixels")
        semi_values = alpha[semi]
        if semi_values.min() < 1 or semi_values.max() > 254:
            raise SystemExit(f"{path}: partial alpha out of range 1..254")

        # 8. Glyph coverage: white mark pixels and each anchor mass (sun / crown / arch feet / deck).
        red, green, blue = (rgb[:, :, i].astype(np.float64) for i in range(3))
        luma = 0.2126 * red + 0.7152 * green + 0.0722 * blue
        chroma = rgb.max(axis=2).astype(np.int16) - rgb.min(axis=2).astype(np.int16)
        opaque = alpha == 255
        glyph_mask = opaque & (luma >= 220.0) & (chroma <= 45)
        glyph_fraction = float(glyph_mask.sum()) / float(opaque.sum())
        if not (0.03 <= glyph_fraction <= 0.45):
            raise SystemExit(f"{path}: glyph coverage fraction {glyph_fraction:.3f} outside sane range 0.03..0.45")
        for name, gx, gy, half_w, half_h in GLYPH_ANCHORS:
            x0 = max(0, int(np.floor((gx - half_w) / 512.0 * size)))
            x1 = min(size, int(np.ceil((gx + half_w) / 512.0 * size)))
            y0 = max(0, int(np.floor((gy - half_h) / 512.0 * size)))
            y1 = min(size, int(np.ceil((gy + half_h) / 512.0 * size)))
            patch_mask = opaque[y0:y1, x0:x1] & (luma[y0:y1, x0:x1] >= 200.0) & (chroma[y0:y1, x0:x1] <= 80)
            if not patch_mask.any():
                raise SystemExit(f"{path}: missing white glyph mass '{name}' in box x {x0}..{x1}, y {y0}..{y1}")

        # 9. Tile gradient actually rendered (not flat/blank): teal/cyan and blue/violet families present.
        tile_fill = opaque & ~glyph_mask
        if float(chroma[tile_fill].mean()) < 40.0:
            raise SystemExit(f"{path}: tile gradient looks flat (mean chroma {chroma[tile_fill].mean():.1f})")
        tealish = tile_fill & (green.astype(np.int16) - red.astype(np.int16) > 20)
        violetish = tile_fill & (blue.astype(np.int16) - green.astype(np.int16) > 20)
        if not tealish.any() or not violetish.any():
            raise SystemExit(f"{path}: gradient tile is missing its teal or blue/violet end")

        print(
            f"  {path.relative_to(ROOT)}  {size}x{size}  {path.stat().st_size} B  "
            f"tile={size - 2 * inset}px inset={inset}px r={radius:g}px "
            f"glyph={glyph_mask.sum()}px ({glyph_fraction * 100:.1f}%) "
            f"semi={int(semi.sum())} alpha={int(semi_values.min())}..{int(semi_values.max())} "
            f"corners={tile_corners}"
        )


def main() -> int:
    browser = find_browser()
    for svg in (LOGO_SVG, MARK_SVG, MONO_SVG):
        if not svg.exists():
            raise SystemExit(f"Missing {svg}")
    render_icons(browser)
    preview_size = make_preview(browser)
    make_edge_crops()
    audit()
    print(f"  {PREVIEW_PNG.relative_to(ROOT)}  {preview_size[0]}x{preview_size[1]}")
    for name in sorted(EDGES_DIR.glob("*.png")):
        print(f"  {name.relative_to(ROOT)}  {Image.open(name).size[0]}x{Image.open(name).size[1]}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
