#!/usr/bin/env python3
"""Regenerate the ChromaBridge v4 logo assets (Prism Bridge · 棱镜霁桥).

The logo is a neon rainbow arch bridge rising between two glowing browser-window
nodes, with a warm sunrise over a dotted bridge deck on a deep-navy rounded tile
(512 x 512 grid: 32-unit transparent inset, 448 x 448 tile, rx=100). Left node
is teal-cyan, right node violet, tying to the ChromaBridge teal->violet spectrum.

Outputs:
  app/chrome-extension/assets/logo/logo.png          (1024 x 1024 master)
  app/chrome-extension/public/icon/{16,32,48,96,128}.png
  delivery/ui-redesign/logo/preview-light-dark.png
  delivery/ui-redesign/logo/edges-v2/{16,32,128}-{light,dark}.png
  delivery/ui-redesign/logo/README.md

Usage:
  python3 scripts/generate-logo-icons.py
"""
import base64
import math
import os
import subprocess
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

OUT = Path(__file__).resolve().parent


def hx(h):
    h = h.lstrip('#')
    return np.array([int(h[i:i + 2], 16) / 255.0 for i in (0, 2, 4)], dtype=np.float32)


def stops(t, stop_list):
    pos = np.array([p for p, _ in stop_list], dtype=np.float32)
    cols = np.stack([hx(c) for _, c in stop_list], axis=0)
    out = np.empty(t.shape + (3,), dtype=np.float32)
    for ch in range(3):
        out[..., ch] = np.interp(t, pos, cols[:, ch])
    return out


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


def rounded_rect_sdf(x, y, x0, y0, x1, y1, r):
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    hw, hh = (x1 - x0) / 2, (y1 - y0) / 2
    qx = np.abs(x - cx) - (hw - r)
    qy = np.abs(y - cy) - (hh - r)
    outside = np.hypot(np.maximum(qx, 0), np.maximum(qy, 0))
    inside = np.minimum(np.maximum(qx, qy), 0)
    return outside + inside - r


def over(dst_rgb, dst_a, src_rgb, src_a):
    """alpha-over src onto dst in place (float arrays)."""
    a = src_a[..., None]
    out_a = src_a + dst_a * (1 - src_a)
    safe = np.where(out_a > 1e-6, out_a, 1)
    dst_rgb[...] = (src_rgb * a + dst_rgb * (dst_a[..., None]) * (1 - a)) / safe[..., None]
    dst_a[...] = out_a


def render(size, variant='a', ss=6):
    W = size * ss
    x = (np.arange(W, dtype=np.float32) + 0.5) / W * 512.0
    y = (np.arange(W, dtype=np.float32) + 0.5) / W * 512.0
    xx, yy = np.meshgrid(x, y)

    # Design coordinates (512 grid)
    TX0, TY0, TX1, TY1, TR = 32.0, 32.0, 480.0, 480.0, 100.0
    CY = 344.0
    CX = 256.0

    # --- Tile background ---
    # Vertical + radial dark navy base with warm horizon / neon side ambience
    top = hx('#10152B')
    bot = hx('#070912')
    g = np.clip((yy - 32) / 448.0, 0, 1)
    rgb = top[None, None, :] * (1 - g[..., None]) + bot[None, None, :] * g[..., None]

    def radial(cx, cy, r, color, strength, power=2.0):
        nonlocal rgb
        d = np.hypot(xx - cx, yy - cy) / r
        w = np.exp(-(d ** power)) * strength
        rgb = rgb * (1 - w[..., None]) + hx(color)[None, None, :] * w[..., None]

    radial(256, 352, 240, '#4C2B3B', 0.62, 2.2)
    radial(256, 344, 150, '#8A4A3C', 0.45, 2.0)
    radial(256, 336, 95, '#FF9D62', 0.28, 2.0)
    radial(80, 336, 150, '#00D7E8', 0.26, 2.0)
    radial(432, 336, 150, '#9C4CFF', 0.30, 2.0)
    # Subtle top highlight / vignette
    radial(256, 90, 300, '#1B2450', 0.25, 2.0)
    radial(256, 256, 380, '#02030A', 0.35, 2.0)

    # masked tile canvas
    dst_rgb = np.zeros((W, W, 3), dtype=np.float32)
    dst_a = np.zeros((W, W), dtype=np.float32)
    tile_sdf = rounded_rect_sdf(xx, yy, TX0, TY0, TX1, TY1, TR)
    tile_mask = (tile_sdf <= 0).astype(np.float32)
    dst_rgb[...] = rgb
    dst_a[...] = tile_mask

    def blend(color_or_arr, alpha, mask=None):
        nonlocal dst_rgb, dst_a
        if isinstance(color_or_arr, str):
            col = hx(color_or_arr)[None, None, :]
        else:
            col = color_or_arr
        a = alpha if mask is None else alpha * mask
        a = np.clip(a.astype(np.float32), 0, 1)
        over(dst_rgb, dst_a, np.broadcast_to(col, dst_rgb.shape), a)

    # --- Arch geometry ---
    r_outer = 186.0
    r_inner = 126.0
    rr = np.hypot(xx - CX, yy - CY)
    theta = np.arctan2(CY - yy, xx - CX)  # 0 right, pi left
    u = 1.0 - theta / math.pi  # 0 left -> 1 right
    v = (rr - r_inner) / (r_outer - r_inner)  # 0 inner -> 1 outer
    # only upper semicircle (y <= CY) and within annulus
    arch_geo = (rr <= r_outer) & (rr >= r_inner) & (yy <= CY)

    # Six concentric bands, each with its own angular prism gradient
    bands = [
        # (v_lo, v_hi, stops)
        (0.00, 0.16, [(0.00, '#35E6FF'), (0.25, '#4DBBFF'), (0.50, '#B6A6FF'), (0.75, '#C07CFF'), (1.00, '#7D3BE8')]),
        (0.16, 0.33, [(0.00, '#16B7FF'), (0.20, '#2197FF'), (0.40, '#5B62FF'), (0.55, '#9D7DFF'), (0.75, '#B766F6'), (1.00, '#7B35E4')]),
        (0.33, 0.50, [(0.00, '#38E6E4'), (0.18, '#48CFF8'), (0.35, '#6D9CFF'), (0.48, '#D9B8FF'), (0.58, '#FFE7A8'), (0.70, '#FFC6D8'), (0.84, '#C992FF'), (1.00, '#9B5CFF')]),
        (0.50, 0.67, [(0.00, '#A6FAF4'), (0.20, '#95E8FC'), (0.36, '#98BCFF'), (0.48, '#FFE39C'), (0.55, '#FFFFE8'), (0.63, '#FFECA0'), (0.78, '#FFAED7'), (0.92, '#D49BFF'), (1.00, '#AC7CFF')]),
        (0.67, 0.84, [(0.00, '#65F4F7'), (0.18, '#5FDCFA'), (0.34, '#61A8FF'), (0.46, '#C99BFF'), (0.55, '#FFC95C'), (0.68, '#FF9A55'), (0.82, '#FF86C9'), (1.00, '#B764FF')]),
        (0.84, 1.01, [(0.00, '#16E0E8'), (0.16, '#1CCBF5'), (0.30, '#3C8CFF'), (0.40, '#8D6DFF'), (0.50, '#FF6F70'), (0.60, '#FF815C'), (0.72, '#FF6B9F'), (0.85, '#C255FF'), (1.00, '#7E39EA')]),
    ]
    arch_rgb = np.zeros((W, W, 3), dtype=np.float32)
    arch_mask = np.zeros((W, W), dtype=np.float32)
    for lo, hi, palette in bands:
        sel = arch_geo & (v >= lo) & (v < hi)
        if not np.any(sel):
            continue
        cols = stops(u[sel], palette)
        # subtle radial bevel: dark near band edges, bright toward center
        vv = (v[sel] - lo) / (hi - lo)
        bevel = 0.92 + 0.10 * np.sin(np.pi * vv)
        arch_rgb[sel] = cols * bevel[:, None]
        arch_mask[sel] = 1.0
    # Top-left specular band highlight
    spec = np.exp(-((u - 0.50) / 0.24) ** 2) * np.exp(-((v - 0.58) / 0.10) ** 2) * 0.65
    arch_rgb = arch_rgb * (1 - spec[..., None]) + hx('#FFFFFF')[None, None, :] * spec[..., None]
    # soft internal glow from horizon / sun on lower arch inner edge
    warm = np.exp(-((u - 0.5) / 0.35) ** 2) * smoothstep(0.55, 0.0, v) * 0.18
    arch_rgb = arch_rgb * (1 - warm[..., None]) + hx('#FFD18A')[None, None, :] * warm[..., None]

    # Glow behind arch
    import cv2
    glow = cv2.GaussianBlur(arch_mask * 1.0, (0, 0), sigmaX=10 * ss, sigmaY=10 * ss)
    glow_rgb = cv2.GaussianBlur(arch_rgb * arch_mask[..., None], (0, 0), sigmaX=10 * ss, sigmaY=10 * ss)
    glow_w = np.clip(glow * 0.55, 0, 0.55)
    safe = np.where(glow > 1e-4, glow, 1)
    glow_col = np.where(glow[..., None] > 1e-4, glow_rgb / safe[..., None], 0)
    blend(np.clip(glow_col, 0, 1), glow_w, tile_mask)

    # Sun glow (behind sun, inside arch)
    sun_r = 61.0
    if variant == 'b':
        sun_r = 66.0
    d_sun = np.hypot(xx - CX, yy - CY)
    sun_glow = np.exp(-(d_sun / (sun_r * 2.1)) ** 2) * 0.55
    blend('#FFA45C', sun_glow, tile_mask * (yy <= CY + 30))

    # Horizon warm streak
    horizon = np.exp(-((yy - CY) / 5.0) ** 2) * 0.5
    blend('#FFC48A', horizon, tile_mask)

    # Arch on top of glow, clipped inside tile
    blend(arch_rgb, arch_mask * tile_mask)

    # Ground below horizon: darker base fade
    ground = smoothstep(CY - 1.0, CY + 3.0, yy)
    dark = np.clip((yy - CY) / 150.0, 0, 1) * 0.42
    blend('#050711', dark * ground, tile_mask)
    # horizon edge light across
    edge = np.exp(-((yy - CY) / 1.8) ** 2) * 0.55
    edge_x = np.clip(1.0 - np.abs(xx - CX) / 196.0, 0, 1) ** 0.6
    blend('#FFD9A0', edge * edge_x, tile_mask)

    # Sun disc (clipped at horizon)
    sun_mask = ((d_sun <= sun_r) & (yy <= CY)).astype(np.float32)
    # radial sun shading: brightest lower-center/edge, warm rim
    sn = np.clip(d_sun / sun_r, 0, 1)
    sun_col = stops(sn, [(0.0, '#FFFDF6'), (0.55, '#FFF8EA'), (0.85, '#FFEBC2'), (1.0, '#FFD79A')])
    # soft halo just around sun rim
    halo = np.exp(-((d_sun - sun_r) / 12.0) ** 2) * 0.45 * (yy <= CY)
    blend('#FFE2A8', halo * tile_mask)
    blend(sun_col, sun_mask * tile_mask)

    if variant == 'a':
        # --- Endpoint nodes (browser windows) ---
        block_y0, block_y1 = 300.0, 384.0
        blocks = [
            dict(x0=46.0, x1=130.0, pal=[(0.0, '#2AF0F4'), (0.45, '#2DB5FF'), (1.0, '#1E63E3')], glow='#22DCFF',
                 inner=[(0.0, '#FFFFFF'), (1.0, '#F1F2FF')]),
            dict(x0=382.0, x1=466.0, pal=[(0.0, '#D468FF'), (0.45, '#A750FF'), (1.0, '#6427DD')], glow='#B45CFF',
                 inner=[(0.0, '#FFFFFF'), (1.0, '#F6F0FF')]),
        ]
        for b in blocks:
            bx0, bx1 = b['x0'], b['x1']
            br = 19.0
            bsdf = rounded_rect_sdf(xx, yy, bx0, block_y0, bx1, block_y1, br)
            bmask = (bsdf <= 0).astype(np.float32)
            # outer glow
            bg = cv2.GaussianBlur(bmask, (0, 0), sigmaX=11 * ss, sigmaY=11 * ss)
            blend(b['glow'], np.clip(bg * 0.45, 0, 0.45), tile_mask)
            # gradient fill
            gl = np.clip((xx - bx0) / (bx1 - bx0), 0, 1) * 0.55 + np.clip((yy - block_y0) / (block_y1 - block_y0), 0, 1) * 0.45
            bcol = stops(gl, b['pal'])
            # gloss highlight top-left + bottom shade
            spec_b = np.exp(-(((xx - (bx0 + 0.28 * (bx1 - bx0))) / (0.40 * (bx1 - bx0))) ** 2 +
                              ((yy - (block_y0 + 0.22 * 48.0)) / 22.0) ** 2)) * 0.38
            bcol = bcol * (1 - spec_b[..., None]) + hx('#FFFFFF')[None, None, :] * spec_b[..., None]
            # edge bevel: lighter rim inside top/left, subtle shade bottom/right
            rim = np.exp(-((bsdf + 2.2) / 1.6) ** 2) * 0.35 * (bsdf <= 0)
            bcol = bcol * (1 - rim[..., None]) + hx('#FFFFFF')[None, None, :] * rim[..., None]
            blend(bcol, bmask * tile_mask)
            # inner white rounded square
            iw, ih = 43.0, 43.0
            ix0 = (bx0 + bx1) / 2 - iw / 2
            iy0 = (block_y0 + block_y1) / 2 - ih / 2
            isdf = rounded_rect_sdf(xx, yy, ix0, iy0, ix0 + iw, iy0 + ih, 10.5)
            imask = (isdf <= 0).astype(np.float32)
            ig = np.clip((yy - iy0) / ih, 0, 1)
            icol = stops(ig, b['inner'])
            # tiny inner top shadow to make it feel inset
            ish = np.exp(-((yy - iy0) / 5.0) ** 2) * 0.06
            icol = icol * (1 - ish[..., None]) + hx('#6D5CFF')[None, None, :] * ish[..., None]
            blend(icol, imask * tile_mask)

        # dotted deck between the nodes
        dot_y = 360.0
        dot_xs = np.linspace(150, 362, 12)
        for dx in dot_xs:
            dmask = (np.hypot(xx - dx, yy - dot_y) <= 2.8).astype(np.float32)
            blend('#C2CCFF', dmask * 0.68, tile_mask)
        # glowing anchor orbs beside inner edges
        for ox, oy, c0, c1 in [(136.5, 360.5, '#9BFAFF', '#22E7FF'), (375.5, 360.5, '#FFD2FF', '#DA70FF')]:
            orb = np.hypot(xx - ox, yy - oy)
            halo = np.exp(-(orb / 12.0) ** 2) * 0.8
            blend(c1, halo, tile_mask)
            core = (orb <= 4.6).astype(np.float32)
            blend(c0, core, tile_mask)
            core2 = (orb <= 2.4).astype(np.float32)
            blend('#FFFFFF', core2, tile_mask)
    else:
        # variant b: clean arch, no blocks; dotted deck spans wider with anchor orbs
        dot_y = 360.0
        dot_xs = np.linspace(84, 428, 15)
        for dx in dot_xs:
            dmask = (np.hypot(xx - dx, yy - dot_y) <= 2.4).astype(np.float32)
            blend('#BCC8FF', dmask * 0.55, tile_mask)
        for ox, oy, c0, c1 in [(64.0, 360.5, '#9BFAFF', '#22E7FF'), (448.0, 360.5, '#FFD2FF', '#DA70FF')]:
            orb = np.hypot(xx - ox, yy - oy)
            halo = np.exp(-(orb / 11.0) ** 2) * 0.75
            blend(c1, halo, tile_mask)
            core = (orb <= 4.2).astype(np.float32)
            blend(c0, core, tile_mask)
            core2 = (orb <= 2.1).astype(np.float32)
            blend('#FFFFFF', core2, tile_mask)

    # --- Tile rim highlight / inner stroke ---
    rim_mask = ((tile_sdf > -2.6) & (tile_sdf <= 0)).astype(np.float32)
    rim_grad = stops(np.clip((xx - TX0) / 448.0, 0, 1), [(0.0, '#5CF2FF'), (0.5, '#FFFFFF'), (1.0, '#D777FF')])
    top_weight = 0.20 + 0.35 * np.clip(1.0 - (yy - TY0) / 220.0, 0, 1)
    blend(rim_grad, rim_mask * top_weight, tile_mask)
    # subtle outer edge darken on tile interior near bottom
    shade = np.clip((tile_sdf + 14) / 14.0, 0, 1) * np.clip((yy - 330) / 150.0, 0, 1) * 0.18
    blend('#03040B', shade * tile_mask, tile_mask)

    # --- Downsample RGBA ---
    dst_rgb = np.clip(dst_rgb, 0, 1)
    dst_a = np.clip(dst_a, 0, 1)
    # un-premultiply is already straight; crop tile only? transparent outside already.
    arr = np.concatenate([dst_rgb, dst_a[..., None]], axis=2)
    img = Image.fromarray((arr * 255 + 0.5).astype(np.uint8), 'RGBA')
    img = img.resize((size, size), Image.LANCZOS)
    return img



ROOT = Path(__file__).resolve().parent.parent
LOGO_DIR = ROOT / 'app/chrome-extension/assets/logo'
ICON_DIR = ROOT / 'app/chrome-extension/public/icon'
PREVIEW_DIR = ROOT / 'delivery/ui-redesign/logo'
EDGE_DIR = PREVIEW_DIR / 'edges-v2'

ICON_SPECS = [(16, 16), (32, 10), (48, 8), (96, 6), (128, 6)]


def data_uri(path: Path) -> str:
    return 'data:image/png;base64,' + base64.b64encode(path.read_bytes()).decode('ascii')


def find_browser():
    env = os.environ.get('CHROME_BIN')
    candidates = [env] if env else []
    candidates += ['google-chrome', 'chromium', 'chromium-browser', 'chrome']
    for cand in candidates:
        if not cand:
            continue
        p = cand if os.path.isabs(cand) else None
        if p and os.path.exists(p):
            return p
        for base in os.environ.get('PATH', '').split(os.pathsep):
            path = Path(base) / cand
            if path.exists() and os.access(path, os.X_OK):
                return str(path)
    return None


def build_preview(master: Path):
    icons = {s: ICON_DIR / f'{s}.png' for s, _ in ICON_SPECS}
    uri = {k: data_uri(v) for k, v in icons.items()}
    big = data_uri(master)
    cells = ''.join(
        f'<div class="cell"><img src="{uri[s]}" width="{min(s, 96)}" height="{min(s, 96)}" alt="{s} px"><span>{s} px</span></div>'
        for s in (128, 96, 48, 32, 16))
    html = f'''<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<style>
  :root {{ --ink:#17181f; --muted:#5d5f6b; --light:#f6f4ef; --dark:#161513; --line:#e2ddd2; --card:#fffdf8; }}
  * {{ box-sizing:border-box; }}
  body {{ margin:0; width:1400px; background:#f1efe9; color:var(--ink); font-family:"DejaVu Sans","Droid Sans Fallback",sans-serif; }}
  header {{ padding:30px 40px 16px; display:flex; justify-content:space-between; align-items:flex-end; }}
  .eyebrow {{ font-size:11px; letter-spacing:.16em; text-transform:uppercase; color:#8a4d2d; }}
  h1 {{ margin:0; font-size:28px; }}
  header p {{ margin:6px 0 0; color:var(--muted); font-size:13px; }}
  .grid {{ display:grid; grid-template-columns:1.25fr .9fr; gap:18px; padding:12px 40px; }}
  .card {{ background:var(--card); border:1px solid var(--line); border-radius:20px; padding:18px; }}
  .top {{ display:grid; grid-template-columns:1fr 1fr; gap:14px; }}
  .surface {{ border-radius:16px; display:flex; align-items:center; justify-content:center; padding:22px; }}
  .surface.light {{ background:var(--light); border:1px solid #e4e0d6; }}
  .surface.dark {{ background:var(--dark); border:1px solid #2a2824; }}
  .surface img.big {{ width:248px; height:248px; display:block; }}
  .surf-label {{ font-size:10px; letter-spacing:.14em; text-transform:uppercase; opacity:.55; margin-bottom:8px; }}
  .sizes {{ border:1px solid #e8e3d8; border-radius:14px; overflow:hidden; margin-top:14px; }}
  .row {{ display:flex; align-items:center; gap:20px; padding:12px 16px; }}
  .row + .row {{ border-top:1px solid #ece7dd; }}
  .row.dark {{ background:var(--dark); color:#f0ece4; border-top-color:#2a2824; }}
  .lab {{ width:72px; font-size:10px; letter-spacing:.12em; text-transform:uppercase; opacity:.6; flex:0 0 auto; }}
  .cells {{ display:flex; align-items:flex-end; gap:20px; }}
  .cell {{ display:flex; flex-direction:column; align-items:center; gap:4px; font-size:10px; opacity:.85; }}
  .cell img {{ display:block; }}
  .zoom {{ display:flex; gap:14px; align-items:center; margin-top:14px; border:1px solid #e8e3d8; border-radius:14px; padding:12px 16px; background:#faf8f3; }}
  .zoom .box {{ width:132px; height:132px; border-radius:10px; display:flex; align-items:center; justify-content:center; background:var(--dark); flex:0 0 auto; }}
  .zoom .box.light {{ background:var(--light); border:1px solid #e4e0d6; }}
  .zoom img {{ width:128px; height:128px; image-rendering:pixelated; }}
  .zoom p {{ margin:0; font-size:11.5px; color:var(--muted); line-height:1.6; }}
  h2 {{ margin:0 0 10px; font-size:17px; }}
  .lockup {{ margin-top:14px; display:flex; flex-direction:column; gap:10px; }}
  .lk {{ border-radius:12px; padding:11px 14px; display:flex; align-items:center; gap:10px; font-weight:700; font-size:19px; }}
  .lk img {{ width:34px; height:34px; }}
  .lk.dark {{ background:var(--dark); color:#f2efe7; }}
  .lk.light {{ background:var(--light); color:#1c1d24; border:1px solid #e4e0d6; }}
  .lk small {{ display:block; font-weight:400; font-size:9px; letter-spacing:.18em; opacity:.55; margin-top:2px; }}
  .notes {{ font-size:11.5px; color:var(--muted); line-height:1.65; }}
  .notes b {{ color:var(--ink); }}
  .swatches {{ display:flex; gap:6px; margin:8px 0 10px; }}
  .sw {{ width:28px; height:28px; border-radius:8px; }}
  footer {{ padding:4px 40px 26px; color:#6d6f79; font-size:11px; }}
</style></head>
<body>
<header>
  <div>
    <div class="eyebrow">CHROMABRIDGE · LOGO v4 · 棱镜霁桥</div>
    <h1>霁桥 ChromaBridge — Prism Bridge 棱镜霁桥</h1>
    <p>彩虹拱桥连接两扇浏览器窗口节点，日出与点状桥面收束于暗夜渐变圆角方块；左青右紫延续品牌光谱。</p>
  </div>
  <div class="eyebrow">source of truth · logo.png</div>
</header>
<div class="grid">
  <section class="card">
    <div class="top">
      <div class="surface light"><div><div class="surf-label">Light surface · #F6F4EF</div><img class="big" src="{big}" alt="logo on light"></div></div>
      <div class="surface dark"><div><div class="surf-label" style="color:#f0ece4">Dark surface · #161513</div><img class="big" src="{big}" alt="logo on dark"></div></div>
    </div>
    <div class="sizes">
      <div class="row"><span class="lab">Light</span><div class="cells">{cells}</div></div>
      <div class="row dark"><span class="lab">Dark</span><div class="cells">{cells}</div></div>
    </div>
    <div class="zoom">
      <div class="box"><img src="{uri[16]}" alt="16px dark"></div>
      <div class="box light"><img src="{uri[16]}" alt="16px light"></div>
      <p><b>16 px ×8 nearest-neighbour:</b> 彩虹拱、日出与两端窗口节点仍清晰可辨；在明暗两种浏览器底上均有足够轮廓与对比。</p>
    </div>
  </section>
  <section class="card">
    <h2>品牌锁排 / Lockup</h2>
    <div class="lockup">
      <div class="lk dark"><img src="{uri[48]}" alt=""><div>霁桥 ChromaBridge<small>LOCAL-FIRST CHROME MCP</small></div></div>
      <div class="lk light"><img src="{uri[48]}" alt=""><div>霁桥 ChromaBridge<small>LOCAL-FIRST CHROME MCP</small></div></div>
    </div>
    <h2 style="margin-top:18px">语义 / Idea</h2>
    <div class="notes">
      <b>Prism Bridge · 棱镜霁桥</b> — 雨后的彩虹拱桥跨过地平线，日出在桥洞中升起；两端的青绿与紫罗兰圆角窗口代表被连接的真实浏览器与 MCP 客户端，点状桥面与端锚光晕呼应“桥”的连接语义。
    </div>
    <h2 style="margin-top:16px">色板 / Palette</h2>
    <div class="swatches">
      <div class="sw" style="background:#16E0E8"></div><div class="sw" style="background:#3C8CFF"></div><div class="sw" style="background:#FF6F70"></div><div class="sw" style="background:#FFC95C"></div><div class="sw" style="background:#C255FF"></div><div class="sw" style="background:#0D1122"></div>
    </div>
    <div class="notes">暗夜底 <code>#0D1122 → #070912</code> · 青绿窗 <code>#2AF0F4 → #1E63E3</code> · 紫窗 <code>#D468FF → #6427DD</code> · 日出 <code>#FFFDF6 → #FFD79A</code> · 光谱环 <code>#16E0E8 → #3C8CFF → #FF6F70 → #FFC95C → #C255FF</code></div>
    <h2 style="margin-top:16px">资产 / Files</h2>
    <div class="notes">
      <code>app/chrome-extension/assets/logo/logo.png</code>（1024 master）<br>
      <code>app/chrome-extension/public/icon/{{16,32,48,96,128}}.png</code>（Chrome 图标）<br>
      生成：<code>python3 scripts/generate-logo-icons.py</code>
    </div>
  </section>
</div>
<footer>Prism Bridge · 棱镜霁桥 — ChromaBridge logo v4. 512-grid rounded tile: 32-unit transparent margin, 448×448 tile, rx=100 (matches previous icon grid).</footer>
</body></html>'''
    PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
    html_path = PREVIEW_DIR / '_preview.html'
    html_path.write_text(html, encoding='utf-8')
    browser = find_browser()
    if not browser:
        print('[preview] no Chrome/Chromium found; skipping preview screenshot')
        return
    out = PREVIEW_DIR / 'preview-light-dark.png'
    cmd = [browser, '--headless=new', '--no-sandbox', '--disable-gpu', '--force-device-scale-factor=1',
           '--hide-scrollbars', '--window-size=1400,1180', f'--screenshot={out}', html_path.as_uri()]
    subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    html_path.unlink(missing_ok=True)
    print(f'[preview] wrote {out}')


def write_delivery_readme():
    readme = '''# ChromaBridge Logo v4 — Prism Bridge · 棱镜霁桥

彩虹拱桥跨越地平线日出，桥的两端是青绿与紫罗兰的浏览器窗口节点（左青右紫，延续品牌光谱），桥面以一串光点和端锚光晕连接；暗夜渐变圆角方块底（32px 透明留白 / 448px tile / rx=100）。

## 资产

| 文件 | 说明 |
| --- | --- |
| `app/chrome-extension/assets/logo/logo.png` | 1024×1024 master |
| `app/chrome-extension/public/icon/{16,32,48,96,128}.png` | Chrome 扩展图标（manifest / popup / install / welcome 自动引用） |
| `delivery/ui-redesign/logo/preview-light-dark.png` | 明暗主题与多尺寸预览 |
| `delivery/ui-redesign/logo/edges-v2/` | 16/32/128 px 明暗底边缘放大检查 |

## 重新生成

```bash
python3 scripts/generate-logo-icons.py
```

脚本为纯本地生成（Pillow + NumPy + OpenCV + headless Chrome 渲染预览），不依赖网络或新的 npm 包。
'''
    PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
    (PREVIEW_DIR / 'README.md').write_text(readme, encoding='utf-8')


def main():
    LOGO_DIR.mkdir(parents=True, exist_ok=True)
    ICON_DIR.mkdir(parents=True, exist_ok=True)
    PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
    EDGE_DIR.mkdir(parents=True, exist_ok=True)

    master = render(1024, variant='a', ss=2)
    master_path = LOGO_DIR / 'logo.png'
    master.save(master_path, optimize=True)
    print(f'[logo] wrote {master_path} ({master_path.stat().st_size} B)')

    for size, ss in ICON_SPECS:
        im = render(size, variant='a', ss=ss)
        p = ICON_DIR / f'{size}.png'
        im.save(p, optimize=True)
        print(f'[icon] wrote {p} ({p.stat().st_size} B)')

    # edge / nearest-neighbour check crops (light & dark surfaces)
    for size in (16, 32, 128):
        icon = Image.open(ICON_DIR / f'{size}.png').convert('RGBA')
        zoom = 8 if size <= 32 else 4
        big = icon.resize((size * zoom, size * zoom), Image.NEAREST)
        pad = 8
        for theme, bg in [('light', (246, 244, 239, 255)), ('dark', (22, 21, 19, 255))]:
            canvas = Image.new('RGBA', (big.width + pad * 2, big.height + pad * 2), bg)
            canvas.alpha_composite(big, (pad, pad))
            canvas.convert('RGB').save(EDGE_DIR / f'{size}-{theme}.png')

    build_preview(master_path)
    write_delivery_readme()
    print('[done] ChromaBridge Prism Bridge logo assets generated')


if __name__ == '__main__':
    main()
