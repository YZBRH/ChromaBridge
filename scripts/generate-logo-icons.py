#!/usr/bin/env python3
"""Regenerate the ChromaBridge v4 logo assets (Prism Bridge · 棱镜霁桥).

The logo is a neon rainbow arch bridge rising between two glowing browser-window
nodes (teal-cyan left, violet right), with a warm sunrise over a dotted bridge
deck and glowing anchor orbs. Everything is drawn directly on a transparent
canvas on a 512-unit design grid — no dark-navy rounded tile or opaque background
plate. Glow blur radii scale with design units, and vanishing Gaussian tail alpha
is cleaned so the transparent margin stays truly clear (alpha=0 at corners/edges,
no faint square haze at 16–48 px). The motif reads cleanly on light, dark, and
checkerboard surfaces.

Outputs:
  app/chrome-extension/assets/logo/logo.png          (1024 x 1024 RGBA master)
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

# Design-space anchor for the arch bridge and sun on the 512-unit grid.
CX, CY = 256.0, 330.0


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
    """Alpha-over src onto dst in place (float arrays, straight alpha)."""
    a = src_a[..., None]
    out_a = src_a + dst_a * (1 - src_a)
    safe = np.where(out_a > 1e-6, out_a, 1)
    dst_rgb[...] = (src_rgb * a + dst_rgb * dst_a[..., None] * (1 - a)) / safe[..., None]
    dst_a[...] = out_a


def render_transparent(size, ss=4):
    """Render the Prism Bridge v4 logo on a transparent canvas.

    Renders at `size * ss` then downsamples with LANCZOS. At 1024 the approved
    master uses ss=2; icon sizes use the supersampling factors in ICON_SPECS.
    """
    W = size * ss
    scale = W / 512.0
    x = (np.arange(W, dtype=np.float32) + 0.5) / W * 512.0
    y = (np.arange(W, dtype=np.float32) + 0.5) / W * 512.0
    xx, yy = np.meshgrid(x, y)
    rgb = np.zeros((W, W, 3), dtype=np.float32)
    alpha = np.zeros((W, W), dtype=np.float32)

    def blend(color, a):
        col = hx(color)[None, None, :] if isinstance(color, str) else color
        a = np.clip(a.astype(np.float32), 0, 1)
        over(rgb, alpha, np.broadcast_to(col, rgb.shape), a)

    # ---- Arch ----
    r_outer, r_inner = 186.0, 126.0
    rr = np.hypot(xx - CX, yy - CY)
    theta = np.arctan2(CY - yy, xx - CX)
    u = 1.0 - theta / math.pi
    v = (rr - r_inner) / (r_outer - r_inner)
    geo = (rr <= r_outer) & (rr >= r_inner) & (yy <= CY)
    bands = [
        (0.00, 0.16, [(0.00, '#25D6FF'), (0.25, '#3DB0FF'), (0.50, '#9A8CFF'), (0.75, '#AE62FF'), (1.00, '#6E2FDC')]),
        (0.16, 0.33, [(0.00, '#0DAAFF'), (0.20, '#1987FF'), (0.40, '#4E54FF'), (0.55, '#8C6CFF'), (0.75, '#A953F2'), (1.00, '#6A2EDC')]),
        (0.33, 0.50, [(0.00, '#20D4DC'), (0.18, '#35BCF4'), (0.35, '#5B88FA'), (0.48, '#CDAAFB'), (0.58, '#FFD788'), (0.70, '#FFB5CE'), (0.84, '#B97EFF'), (1.00, '#884BE8')]),
        (0.50, 0.67, [(0.00, '#87F0EC'), (0.20, '#7CDCF7'), (0.36, '#84AEFF'), (0.48, '#FFD47E'), (0.55, '#FFF3B8'), (0.63, '#FFDB86'), (0.78, '#FF99C9'), (0.92, '#C585FF'), (1.00, '#9762FF')]),
        (0.67, 0.84, [(0.00, '#4EE9EC'), (0.18, '#50CDF7'), (0.34, '#4F98FF'), (0.46, '#BA8CFF'), (0.55, '#FFBA52'), (0.68, '#FF8847'), (0.82, '#FF72BD'), (1.00, '#A752F5')]),
        (0.84, 1.01, [(0.00, '#10D6DF'), (0.16, '#17BEEF'), (0.30, '#317FFF'), (0.40, '#8162FF'), (0.50, '#FF6168'), (0.60, '#FF7350'), (0.72, '#FF5E98'), (0.85, '#B647FF'), (1.00, '#6C2CE0')]),
    ]
    arch_rgb = np.zeros((W, W, 3), dtype=np.float32)
    arch_a = np.zeros((W, W), dtype=np.float32)
    for lo, hi, pal in bands:
        sel = geo & (v >= lo) & (v < hi)
        if not np.any(sel):
            continue
        cols = stops(u[sel], pal)
        vv = (v[sel] - lo) / (hi - lo)
        bevel = 0.92 + 0.10 * np.sin(np.pi * vv)
        arch_rgb[sel] = cols * bevel[:, None]
        arch_a[sel] = 1.0
    spec = np.exp(-((u - 0.50) / 0.24) ** 2) * np.exp(-((v - 0.58) / 0.10) ** 2) * 0.65
    arch_rgb = arch_rgb * (1 - spec[..., None]) + hx('#FFFFFF')[None, None, :] * spec[..., None]
    warm = np.exp(-((u - 0.5) / 0.35) ** 2) * smoothstep(0.55, 0.0, v) * 0.18
    arch_rgb = arch_rgb * (1 - warm[..., None]) + hx('#FFD18A')[None, None, :] * warm[..., None]

    # Glow behind arch (blur sigma scales with design units -> * scale)
    glow = cv2.GaussianBlur(arch_a, (0, 0), sigmaX=10 * scale, sigmaY=10 * scale)
    glow_rgb = cv2.GaussianBlur(arch_rgb * arch_a[..., None], (0, 0), sigmaX=10 * scale, sigmaY=10 * scale)
    glow_w = np.clip(glow * 0.45, 0, 0.45)
    glow_col = np.where(glow[..., None] > 1e-4, glow_rgb / np.where(glow > 1e-4, glow, 1)[..., None], 0)
    blend(np.clip(glow_col, 0, 1), glow_w)

    # Sun glow
    sun_r = 61.0
    d_sun = np.hypot(xx - CX, yy - CY)
    blend('#FFA45C', np.exp(-(d_sun / (sun_r * 2.1)) ** 2) * 0.55 * (yy <= CY + 30))

    # Horizon warm line behind arch/sun
    horizon = np.exp(-((yy - CY) / 4.2) ** 2) * 0.50
    line_x = np.clip(1.0 - np.abs(xx - CX) / 206.0, 0, 1) ** 0.5
    blend('#FFB76E', horizon * line_x)

    # Arch
    blend(arch_rgb, arch_a)

    # Sun: warmer rim so it reads on both light and dark surfaces
    sn = np.clip(d_sun / sun_r, 0, 1)
    sun_mask = ((d_sun <= sun_r) & (yy <= CY)).astype(np.float32)
    sun_col = stops(sn, [(0.0, '#FFF9E8'), (0.55, '#FFEDA9'), (0.82, '#FFD27A'), (0.96, '#FFAE52'), (1.0, '#F58A3C')])
    blend('#FFE2A8', np.exp(-((d_sun - sun_r) / 12.0) ** 2) * 0.40 * (yy <= CY))
    blend(sun_col, sun_mask)
    rim = ((d_sun <= sun_r) & (d_sun >= sun_r - 1.7) & (yy <= CY)).astype(np.float32)
    blend('#F58A3C', rim * 0.62)

    # Browser-window nodes
    block_y0, block_y1 = 286.0, 370.0
    blocks = [
        dict(x0=46.0, x1=130.0, pal=[(0.0, '#2AF0F4'), (0.45, '#2DB5FF'), (1.0, '#1E63E3')], glow='#22DCFF',
             inner=[(0.0, '#FFFFFF'), (1.0, '#F1F2FF')]),
        dict(x0=382.0, x1=466.0, pal=[(0.0, '#D468FF'), (0.45, '#A750FF'), (1.0, '#6427DD')], glow='#B45CFF',
             inner=[(0.0, '#FFFFFF'), (1.0, '#F6F0FF')]),
    ]
    for b in blocks:
        bx0, bx1 = b['x0'], b['x1']
        bsdf = rounded_rect_sdf(xx, yy, bx0, block_y0, bx1, block_y1, 19.0)
        bmask = (bsdf <= 0).astype(np.float32)
        bg = cv2.GaussianBlur(bmask, (0, 0), sigmaX=11 * scale, sigmaY=11 * scale)
        blend(b['glow'], np.clip(bg * 0.45, 0, 0.45))
        gl = np.clip((xx - bx0) / (bx1 - bx0), 0, 1) * 0.55 + np.clip((yy - block_y0) / (block_y1 - block_y0), 0, 1) * 0.45
        bcol = stops(gl, b['pal'])
        spec_b = np.exp(-(((xx - (bx0 + 0.28 * (bx1 - bx0))) / (0.40 * (bx1 - bx0))) ** 2 +
                          ((yy - (block_y0 + 0.22 * 84.0)) / 22.0) ** 2)) * 0.38
        bcol = bcol * (1 - spec_b[..., None]) + hx('#FFFFFF')[None, None, :] * spec_b[..., None]
        rim_b = np.exp(-((bsdf + 2.2) / 1.6) ** 2) * 0.35 * (bsdf <= 0)
        bcol = bcol * (1 - rim_b[..., None]) + hx('#FFFFFF')[None, None, :] * rim_b[..., None]
        blend(bcol, bmask)
        iw, ih = 43.0, 43.0
        ix0 = (bx0 + bx1) / 2 - iw / 2
        iy0 = (block_y0 + block_y1) / 2 - ih / 2
        isdf = rounded_rect_sdf(xx, yy, ix0, iy0, ix0 + iw, iy0 + ih, 10.5)
        imask = (isdf <= 0).astype(np.float32)
        ig = np.clip((yy - iy0) / ih, 0, 1)
        icol = stops(ig, b['inner'])
        ish = np.exp(-((yy - iy0) / 5.0) ** 2) * 0.06
        icol = icol * (1 - ish[..., None]) + hx('#6D5CFF')[None, None, :] * ish[..., None]
        blend(icol, imask)
        # Subtle inner border so the window reads on very light surfaces
        irim = ((isdf > -1.3) & (isdf <= 0)).astype(np.float32)
        blend('#8A93C2', irim * 0.35)

    # Dotted deck + anchor orbs
    dot_y = 346.0
    for dx in np.linspace(150, 362, 12):
        blend('#7E8FE8', (np.hypot(xx - dx, yy - dot_y) <= 2.8).astype(np.float32) * 0.90)
    for ox, oy, c0, c1 in [(136.5, 346.5, '#9BFAFF', '#22E7FF'), (375.5, 346.5, '#FFD2FF', '#DA70FF')]:
        orb = np.hypot(xx - ox, yy - oy)
        blend(c1, np.exp(-(orb / 12.0) ** 2) * 0.75)
        blend(c0, (orb <= 4.6).astype(np.float32))
        blend('#FFFFFF', (orb <= 2.4).astype(np.float32))

    # Remove vanishing Gaussian-blur tails so the PNG has a genuinely clean
    # transparent margin instead of a faint colored square at small sizes.
    fade = smoothstep(0.012, 0.05, alpha)
    alpha = alpha * fade
    rgb = np.where(alpha[..., None] > 0, rgb, 0)

    arr = np.clip(np.concatenate([rgb, alpha[..., None]], axis=2), 0, 1)
    img = Image.fromarray((arr * 255 + 0.5).astype(np.uint8), 'RGBA')
    img = img.resize((size, size), Image.LANCZOS)
    if size <= 512:
        # Clear sub-visible LANCZOS ringing from the transparent margin.
        pix = np.array(img)
        low = pix[..., 3] <= 2
        pix[low] = 0
        img = Image.fromarray(pix, 'RGBA')
    return img


ROOT = Path(__file__).resolve().parent.parent
LOGO_DIR = ROOT / 'app/chrome-extension/assets/logo'
ICON_DIR = ROOT / 'app/chrome-extension/public/icon'
PREVIEW_DIR = ROOT / 'delivery/ui-redesign/logo'
EDGE_DIR = PREVIEW_DIR / 'edges-v2'

# Approved supersampling factors (match tmp/logo-process/candidate-transparent-*).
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
  .top {{ display:grid; grid-template-columns:repeat(3,1fr); gap:12px; }}
  .surface {{ border-radius:16px; display:flex; align-items:center; justify-content:center; padding:16px; }}
  .surface.light {{ background:var(--light); border:1px solid #e4e0d6; }}
  .surface.dark {{ background:var(--dark); border:1px solid #2a2824; }}
  .surface.checker {{ border:1px solid #ddd7cb; background-color:#faf8f3; background-image:linear-gradient(45deg,#e2ddd2 25%,transparent 25%),linear-gradient(-45deg,#e2ddd2 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#e2ddd2 75%),linear-gradient(-45deg,transparent 75%,#e2ddd2 75%); background-size:18px 18px; background-position:0 0,0 9px,9px -9px,-9px 0; }}
  .surface img.big {{ width:184px; height:184px; display:block; }}
  .surf-label {{ font-size:10px; letter-spacing:.14em; text-transform:uppercase; opacity:.55; margin-bottom:8px; }}
  .sizes {{ border:1px solid #e8e3d8; border-radius:14px; overflow:hidden; margin-top:14px; }}
  .row {{ display:flex; align-items:center; gap:20px; padding:12px 16px; }}
  .row + .row {{ border-top:1px solid #ece7dd; }}
  .row.dark {{ background:var(--dark); color:#f0ece4; border-top-color:#2a2824; }}
  .row.checker {{ background-color:#faf8f3; background-image:linear-gradient(45deg,#e2ddd2 25%,transparent 25%),linear-gradient(-45deg,#e2ddd2 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#e2ddd2 75%),linear-gradient(-45deg,transparent 75%,#e2ddd2 75%); background-size:18px 18px; background-position:0 0,0 9px,9px -9px,-9px 0; }}
  .row.checker + .row, .row.dark + .row {{ border-top-color:transparent; }}
  .lab {{ width:72px; font-size:10px; letter-spacing:.12em; text-transform:uppercase; opacity:.6; flex:0 0 auto; }}
  .cells {{ display:flex; align-items:flex-end; gap:20px; }}
  .cell {{ display:flex; flex-direction:column; align-items:center; gap:4px; font-size:10px; opacity:.85; }}
  .cell img {{ display:block; }}
  .zoom {{ display:flex; gap:14px; align-items:center; margin-top:14px; border:1px solid #e8e3d8; border-radius:14px; padding:12px 16px; background:#faf8f3; }}
  .zoom .box {{ width:132px; height:132px; border-radius:10px; display:flex; align-items:center; justify-content:center; background:var(--dark); flex:0 0 auto; }}
  .zoom .box.light {{ background:var(--light); border:1px solid #e4e0d6; }}
  .zoom .box.checker {{ border:1px solid #ddd7cb; background-color:#faf8f3; background-image:linear-gradient(45deg,#e2ddd2 25%,transparent 25%),linear-gradient(-45deg,#e2ddd2 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#e2ddd2 75%),linear-gradient(-45deg,transparent 75%,#e2ddd2 75%); background-size:18px 18px; background-position:0 0,0 9px,9px -9px,-9px 0; }}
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
  .sw {{ width:28px; height:28px; border-radius:8px; box-shadow:inset 0 0 0 1px rgba(0,0,0,.08); }}
  footer {{ padding:4px 40px 26px; color:#6d6f79; font-size:11px; }}
</style></head>
<body>
<header>
  <div>
    <div class="eyebrow">CHROMABRIDGE · LOGO v4 · 棱镜霁桥</div>
    <h1>霁桥 ChromaBridge — Prism Bridge 棱镜霁桥</h1>
    <p>透明底霓虹彩虹拱桥连接两扇浏览器窗口节点（左青右紫），暖色日出悬于桥洞，点状桥面与端锚光晕收束；无底板/圆角方块，可落在明、暗与棋盘格表面。</p>
  </div>
  <div class="eyebrow">source of truth · logo.png (RGBA, transparent)</div>
</header>
<div class="grid">
  <section class="card">
    <div class="top">
      <div class="surface light"><div><div class="surf-label">Light · #F6F4EF</div><img class="big" src="{big}" alt="transparent logo on light"></div></div>
      <div class="surface dark"><div><div class="surf-label" style="color:#f0ece4">Dark · #161513</div><img class="big" src="{big}" alt="transparent logo on dark"></div></div>
      <div class="surface checker"><div><div class="surf-label">Checkerboard · alpha</div><img class="big" src="{big}" alt="transparent logo on checkerboard"></div></div>
    </div>
    <div class="sizes">
      <div class="row"><span class="lab">Light</span><div class="cells">{cells}</div></div>
      <div class="row dark"><span class="lab">Dark</span><div class="cells">{cells}</div></div>
      <div class="row checker"><span class="lab">Checker</span><div class="cells">{cells}</div></div>
    </div>
    <div class="zoom">
      <div class="box"><img src="{uri[16]}" alt="16px dark"></div>
      <div class="box light"><img src="{uri[16]}" alt="16px light"></div>
      <div class="box checker"><img src="{uri[16]}" alt="16px checkerboard"></div>
      <p><b>16 px ×8 nearest-neighbour:</b> 透明底小图标在明/暗/棋盘格底上均无方形底块或边缘残影；彩虹拱、日出与两端窗口节点仍清晰可辨。</p>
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
      <b>Prism Bridge · 棱镜霁桥</b> — 雨后的彩虹拱桥跨过地平线，日出在桥洞中升起；两端的青绿与紫罗兰圆角窗口代表被连接的真实浏览器与 MCP 客户端，点状桥面与端锚光晕呼应“桥”的连接语义。图标直接绘制在透明底上，无圆角方块/不透明底板，在浅色、深色与棋盘格表面都能干净呈现。
    </div>
    <h2 style="margin-top:16px">色板 / Palette</h2>
    <div class="swatches">
      <div class="sw" style="background:#16E0E8"></div><div class="sw" style="background:#1E63E3"></div><div class="sw" style="background:#FF6F70"></div><div class="sw" style="background:#FFC95C"></div><div class="sw" style="background:#C255FF"></div><div class="sw" style="background:#FFD79A"></div>
    </div>
    <div class="notes">底：透明（无底板/圆角方块） · 青绿窗 <code>#2AF0F4 → #1E63E3</code> · 紫窗 <code>#D468FF → #6427DD</code> · 日出 <code>#FFF9E8 → #F58A3C</code> · 光谱环 <code>#25D6FF → #4E54FF → #FF6168 → #FFBA52 → #B647FF</code></div>
    <h2 style="margin-top:16px">资产 / Files</h2>
    <div class="notes">
      <code>app/chrome-extension/assets/logo/logo.png</code>（1024×1024 RGBA 透明底 master）<br>
      <code>app/chrome-extension/public/icon/{{16,32,48,96,128}}.png</code>（Chrome 图标）<br>
      生成：<code>python3 scripts/generate-logo-icons.py</code>
    </div>
  </section>
</div>
<footer>Prism Bridge · 棱镜霁桥 — ChromaBridge logo v4. 512-unit design grid on a transparent canvas: no tile/opaque plate; glow sigma scales with design units; margin cleaned so corners/edges are alpha=0 at 16–128 px.</footer>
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

透明底霓虹彩虹拱桥跨越地平线日出，桥的两端是青绿与紫罗兰的浏览器窗口节点（左青右紫，延续品牌光谱），桥面以一串光点和端锚光晕连接。图标直接渲染在透明画布上（512 单位设计网格，无圆角方块/不透明底板），可干净落在浅色、深色与棋盘格表面；16–48 px 小尺寸无淡色方块或边缘残影，四角/边缘 alpha=0。

## 资产

| 文件 | 说明 |
| --- | --- |
| `app/chrome-extension/assets/logo/logo.png` | 1024×1024 RGBA 透明底 master |
| `app/chrome-extension/public/icon/{16,32,48,96,128}.png` | Chrome 扩展图标（manifest / popup / install / welcome 自动引用） |
| `delivery/ui-redesign/logo/preview-light-dark.png` | 透明 Logo 在浅色、深色与棋盘格表面、多尺寸与 16 px 放大预览 |
| `delivery/ui-redesign/logo/edges-v2/{16,32,128}-{light,dark}.png` | 16/32/128 px 在浅色/深色底上的边缘放大检查 |

## 重新生成

```bash
python3 scripts/generate-logo-icons.py
```

脚本为纯本地确定性生成（Pillow + NumPy + OpenCV + headless Chrome 渲染预览），不依赖网络或新的 npm 包；发光模糊半径随设计单位缩放，并清理微弱的 Gaussian 尾部以保证透明边缘纯净。
'''
    PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
    (PREVIEW_DIR / 'README.md').write_text(readme, encoding='utf-8')


def main():
    LOGO_DIR.mkdir(parents=True, exist_ok=True)
    ICON_DIR.mkdir(parents=True, exist_ok=True)
    PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
    EDGE_DIR.mkdir(parents=True, exist_ok=True)

    master = render_transparent(1024, ss=2)
    master_path = LOGO_DIR / 'logo.png'
    master.save(master_path, optimize=True)
    print(f'[logo] wrote {master_path} ({master_path.stat().st_size} B)')

    for size, ss in ICON_SPECS:
        im = render_transparent(size, ss=ss)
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
