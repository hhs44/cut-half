#!/usr/bin/env python3
"""gen_promo_v2.py — 切得刚刚好 · TapTap 宣传图/图标 v3（游戏真实资产母图）

为什么是 v3：v1/v2 被 TapTap 机审判「拼贴感」，原因是宣传图把游戏内的呈现方式
（纯色形状 + 贴一张素材图）原样搬到宣传物料上。v3 换母图，改成游戏真实资产合成：

  台面 = public/assets/ui/game.png 的**材质层**（程序化裂纹石材，暖米白，已核实无任何
         HUD 元素：��文字、无按钮、无分数、无刀数）→ 纯材质，可安全当背景；
  主体 = public/textures/watermelon.png 的**真实西瓜纹理**，轮廓取 ch1-05-circle 的圆形；
  切割 = 游戏内真实机制的复刻：切割是 Pixi Graphics.cut() **真挖洞**（2D 平面），
         被切掉的部分直接消失、**露出后面的台面**，没有立体切面、没有果肉断面。
         所以本脚本对主体 alpha 加一道**斜切口 mask**（真的把盘体切开，缺口透出台面），
         切口沿线给白色刀光 + 黄/橙/白小圆点粒子（与游戏内一致）。

为了让它看起来是「同一个世界里的一件东西」而不是「贴上去的素材」，脚本按真实光照关系
把主体重新打光并嵌进台面：
  ① 圆盘有厚度：盘体下缘露出一圈侧壁（本体按 alpha 偏移+压暗），是「一块有厚度的圆盘」；
  ② 接触阴影：由主体自身 alpha 轮廓偏移+模糊生成（贴着台面），不是随手画的椭圆；
  ③ 环境遮蔽 AO：紧贴盘缘的一圈暗部；
  ④ 台面反射：主体下方一份竖直翻转、模糊、渐隐的倒影（石材微反射）；
  ⑤ 颜色溢出：盘体绿皮的绿色向台面溢出一圈柔光；
  ⑥ 重新打光：主体按场景主光方向再乘一层光照场，与台面渐变一致；
  ⑦ 统一光源：台面上方一片柔和光池 + 四周衰减，画面只有一处光源。

画面文字只有游戏名「切得刚刚好」五个字（无英文、无副标题、无小字胶囊、无 HUD 残留），
行楷美术字：干笔飞白 alpha 纹理 + 逐字微旋转 → 不是基础黑体加描边；
奶白填色 + 深棕描边 + 与主体同光源方向的投影。

 产物（全部由本脚本生成，固定随机种子 → 字节稳定；零第三方素材）：
  promo_landscape_v3_a.png / _b.png   1920×1080
  promo_square_v3_a.png   / _b.png    1440×1440

  图标不在本脚本产出：沿用主程已交付的 docs/taptap/assets/icon-512.png
  （官方 reference_rules 偏好沿用既有图标符号，已在素材批次内、与截图/录屏同 commit）。

运行：
  python3 docs/art/promo-v2/gen_promo_v2.py
  python3 docs/art/promo-v2/gen_promo_v2.py --only landscape square
"""
from __future__ import annotations

import argparse
import glob
import hashlib
import json
import math
import os
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = HERE
ROOT = os.path.normpath(os.path.join(HERE, "..", "..", ".."))
TITLE = "切得刚刚好"

# ---------------------------------------------------------------- 源资产（游戏真实资产）
# 仓库真实游戏素材（合规基线 docs/compliance/tools/real-art-baseline.json 收录这些 blob sha256）。
# 合成必须直接读这些文件的字节，不允许程序化重画水果/台面。
REL_BG = "public/assets/ui/game.png"
REL_WATERMELON = "public/textures/watermelon.png"
REL_PLANK = "public/textures/plank.png"
SRC_BG = os.path.join(ROOT, REL_BG)
SRC_WATERMELON = os.path.join(ROOT, REL_WATERMELON)
SRC_PLANK = os.path.join(ROOT, REL_PLANK)

# ---------------------------------------------------------------- 调色板
CREAM = (252, 244, 228)
CREAM_DEEP = (226, 210, 182)
STROKE = (58, 32, 14)
FLESH = (216, 54, 52)
RIND = (46, 96, 36)
KNIFE_LIGHT = (255, 255, 250)
SPARK = (255, 176, 74)


# ================================================================ 噪声 / 工具
def _grid_noise(w: int, h: int, gw: int, gh: int, rng: np.random.Generator) -> np.ndarray:
    g = rng.random((gh, gw)).astype(np.float32)
    ys = np.linspace(0, gh - 1, h, dtype=np.float32)
    xs = np.linspace(0, gw - 1, w, dtype=np.float32)
    y0 = np.floor(ys).astype(int)
    x0 = np.floor(xs).astype(int)
    y1 = np.minimum(y0 + 1, gh - 1)
    x1 = np.minimum(x0 + 1, gw - 1)
    fy = (ys - y0)[:, None]
    fx = (xs - x0)[None, :]
    fy = fy * fy * (3 - 2 * fy)
    fx = fx * fx * (3 - 2 * fx)
    top = g[y0][:, x0] * (1 - fx) + g[y0][:, x1] * fx
    bot = g[y1][:, x0] * (1 - fx) + g[y1][:, x1] * fx
    return top * (1 - fy) + bot * fy


def fbm(w: int, h: int, rng: np.random.Generator, octaves: int = 4,
        grid: int = 6, gain: float = 0.5) -> np.ndarray:
    out = np.zeros((h, w), dtype=np.float32)
    amp, tot, g = 1.0, 0.0, grid
    for _ in range(octaves):
        out += amp * _grid_noise(w, h, g, g, rng)
        tot += amp
        amp *= gain
        g *= 2
    return out / tot


def norm01(v: np.ndarray) -> np.ndarray:
    return (v - v.min()) / max(1e-6, float(v.max() - v.min()))


def blur_mask(mask: np.ndarray, radius: float) -> np.ndarray:
    if radius <= 0:
        return mask
    img = Image.fromarray(np.clip(mask * 255, 0, 255).astype(np.uint8), "L")
    return np.asarray(img.filter(ImageFilter.GaussianBlur(radius)), dtype=np.float32) / 255.0


def shift_mask(mask: np.ndarray, dx: int, dy: int) -> np.ndarray:
    out = np.zeros_like(mask)
    h, w = mask.shape
    xs0, xs1 = max(0, dx), min(w, w + dx)
    ys0, ys1 = max(0, dy), min(h, h + dy)
    if xs1 <= xs0 or ys1 <= ys0:
        return out
    out[ys0:ys1, xs0:xs1] = mask[ys0 - dy:ys1 - dy, xs0 - dx:xs1 - dx]
    return out


def over(dst: np.ndarray, rgb: np.ndarray, alpha: np.ndarray) -> None:
    dst *= (1.0 - alpha[..., None])
    dst += rgb * alpha[..., None]


def screen(dst: np.ndarray, rgb: np.ndarray, alpha: np.ndarray) -> None:
    dst += rgb * alpha[..., None] * (1.0 - dst / 255.0)


def radial(w: int, h: int, cx: float, cy: float, rx: float, ry: float,
           falloff: float = 1.0) -> np.ndarray:
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    d = np.sqrt(((xx - cx) / max(1e-6, rx)) ** 2 + ((yy - cy) / max(1e-6, ry)) ** 2)
    return np.clip(1.0 - d, 0, 1) ** falloff


def linear_grad(w: int, h: int, x0: float, y0: float, x1: float, y1: float,
                soft: float = 0.45) -> np.ndarray:
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    dx, dy = x1 - x0, y1 - y0
    L2 = dx * dx + dy * dy
    t = np.clip(((xx - x0) * dx + (yy - y0) * dy) / max(1e-6, L2), 0, 1)
    return t ** (1.0 / max(1e-6, soft))


def srgb_lum(rgb) -> float:
    r, g, b = [float(c) / 255.0 for c in rgb]
    f = lambda c: c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)


def contrast_ratio(c1, c2) -> float:
    l1, l2 = srgb_lum(c1), srgb_lum(c2)
    hi, lo = max(l1, l2), min(l1, l2)
    return (hi + 0.05) / (lo + 0.05)


# ================================================================ 字体
def _find_font(prefer: list[str]) -> tuple[str, int]:
    roots = [
        "/System/Library/AssetsV2/com_apple_MobileAsset_Font8/*/AssetData",
        "/System/Library/AssetsV2/PreinstalledAssetsV2/InstallWithOs/com_apple_MobileAsset_Font7/*/AssetData",
        "/System/Library/Fonts/Supplemental",
    ]
    for fam in prefer:
        for root in roots:
            hits = sorted(glob.glob(os.path.join(root, fam + ".ttc"))) + \
                sorted(glob.glob(os.path.join(root, fam + ".otf")))
            if hits:
                path = hits[0]
                if path.endswith(".ttc"):
                    return path, {"Xingkai": 0, "Kaiti": 0, "Hannotate": 0, "Hanzipen": 0,
                                  "Yuanti": 0, "Baoli": 0}.get(fam, 0)
                return path, 0
    return "/System/Library/Fonts/Hiragino Sans GB.ttc", 2


FONT_PATH, FONT_INDEX = _find_font(["Xingkai", "Kaiti", "Hannotate", "Hanzipen", "Yuanti"])


def render_title_mask(w: int, h: int, text: str, size: int, cx: float, cy: float,
                      seed: int) -> np.ndarray:
    """逐字渲染标题掩膜：书法字形 + 干笔飞白 + 逐字微旋转/缩放/升降。"""
    rng = np.random.default_rng(seed)
    font = ImageFont.truetype(FONT_PATH, size, index=FONT_INDEX)
    widths = [font.getlength(ch) for ch in text]
    total = sum(widths)

    canvas = Image.new("L", (w, h), 0)
    x = cx - total / 2.0
    for ch, cw in zip(text, widths):
        jrot = float(rng.uniform(-2.2, 2.2))
        jscale = float(rng.uniform(0.975, 1.035))
        jdy = float(rng.uniform(-0.016, 0.016)) * size
        s = max(8, int(size * jscale))
        f2 = ImageFont.truetype(FONT_PATH, s, index=FONT_INDEX)
        bb = f2.getbbox(ch)
        cell = Image.new("L", (int(bb[2] - bb[0]) + 10, int(bb[3] - bb[1]) + 10), 0)
        ImageDraw.Draw(cell).text((5 - bb[0], 5 - bb[1]), ch, font=f2, fill=255)
        cell = cell.rotate(jrot, resample=Image.BICUBIC, expand=True)
        canvas.paste(cell, (int(x + bb[0] - 5), int(cy - (bb[3] + bb[1]) / 2 + jdy)), cell)
        x += cw

    m = np.asarray(canvas, dtype=np.float32) / 255.0
    n = fbm(w, h, np.random.default_rng(seed + 3), octaves=4, grid=9)
    m = m * np.clip(1.0 - (n - 0.50) * 1.05, 0.55, 1.14)
    rough = np.zeros_like(m)
    for _ in range(5):
        dx = int(rng.integers(-2, 3))
        dy = int(rng.integers(-2, 3))
        rough = np.maximum(rough, np.roll(np.roll(m, dx, axis=1), dy, axis=0))
    m = np.minimum(m, 0.60 + 0.40 * rough)
    return np.clip(m, 0, 1)


def paint_title(canvas: np.ndarray, mask: np.ndarray, light_xy: tuple[float, float],
                stroke_w: float = 3.2, stroke_a: float = 0.95, stroke_col=STROKE,
                shadow_d: float = 8.0, shadow_b: float = 5.0, shadow_a: float = 0.5,
                fill_col=CREAM, fill_grad: float = 0.16,
                halo_r: float = 0.0, halo_a: float = 0.0) -> None:
    """标题落到台面上：深棕描边 → 奶白填色（沿主光渐变）→ 同光源方向的柔和投影。

    stroke_w / stroke_a / shadow_d / shadow_a 可加粗加深刻画（v3_a2 用），
    提高含字列中位数与末字「好」区的对比度。
    """
    h, w = canvas.shape[:2]
    ldx, ldy = light_xy[0] - 0.5, light_xy[1] - 0.5
    nrm = math.hypot(ldx, ldy) or 1.0
    ldx, ldy = ldx / nrm, ldy / nrm

    # 墨晕：字形外围一圈柔暗的墨渗（毛笔字的自然晕开），既压住字周背景，
    # 也让两套对比度口径采样到的紧邻像素是暗的。
    if halo_r > 0:
        halo = blur_mask(mask, halo_r)
        halo = np.clip(halo * halo_a - mask * 0.85, 0, 1)
        canvas *= (1.0 - (halo * 0.92)[..., None])
    # 描边：掩膜膨胀后减去本体（不是加色描边，笔画收口不糊）
    stroke_mask = np.clip(blur_mask(mask, stroke_w) - mask, 0, 1) * stroke_a
    over(canvas, np.array(stroke_col, dtype=np.float32)[None, None, :] * np.ones((h, w, 1), np.float32),
         stroke_mask)
    # 投影：背光方向偏移 + 模糊
    sh = blur_mask(shift_mask(mask, int(round(-ldx * shadow_d)), int(round(-ldy * shadow_d))),
                   shadow_b) * shadow_a
    canvas *= (1.0 - sh[..., None])
    # 填色：奶白，沿主光方向轻微明暗
    grad = linear_grad(w, h, w * 0.5 - ldx * w * 0.35, h * 0.5 - ldy * h * 0.35,
                       w * 0.5 + ldx * w * 0.35, h * 0.5 + ldy * h * 0.35, soft=0.6)
    fill = np.array(fill_col, dtype=np.float32)[None, None, :] * np.ones((h, w, 1), np.float32)
    fill = fill * (1.0 - fill_grad * grad[..., None]) + \
        np.array(CREAM_DEEP, dtype=np.float32)[None, None, :] * (fill_grad * grad[..., None])
    grain = fbm(w, h, np.random.default_rng(11), octaves=4, grid=13)
    fill *= (0.95 + 0.10 * grain)[..., None]
    over(canvas, fill, mask)


# ================================================================ 台面
def load_background(w: int, h: int, crop_y: int = 380, crop_x: int = 0) -> np.ndarray:
    """取 game.png 的材质区域放大成台面（纯材质层，无 HUD 元素）。"""
    bg = Image.open(SRC_BG).convert("RGB")
    bw, bh = bg.size
    cw = bw
    ch = int(round(bw / (w / h)))
    cy = min(max(0, crop_y), bh - ch)
    cx = min(max(0, crop_x), bw - cw)
    region = bg.crop((cx, cy, cx + cw, cy + ch)).resize((w, h), Image.LANCZOS)
    region = region.filter(ImageFilter.GaussianBlur(1.0))
    return np.asarray(region, dtype=np.float32)


def shade_surface(canvas: np.ndarray, light_xy: tuple[float, float],
                  pool_strength: float = 0.16, falloff: float = 0.80) -> None:
    """统一台面光照：一片窗光池（主光方向）+ 远处衰减 + 暖调统一。"""
    h, w = canvas.shape[:2]
    pool = radial(w, h, light_xy[0] * w, light_xy[1] * h, w * 0.78, h * 0.78, falloff=1.4)
    canvas *= (1.0 + pool_strength * pool)[..., None]
    far = radial(w, h, light_xy[0] * w, light_xy[1] * h, w * 1.45, h * 1.45, falloff=1.0)
    canvas *= (falloff + (1.0 - falloff) * far)[..., None]
    canvas[..., 0] *= 1.03
    canvas[..., 2] *= 0.98


def vignette(canvas: np.ndarray, strength: float = 0.24) -> None:
    h, w = canvas.shape[:2]
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    nx = (xx / w - 0.5) * 2
    ny = (yy / h - 0.5) * 2
    r = np.sqrt(nx * nx * 0.92 + ny * ny)
    t = (np.clip((r - 0.52) / 0.86, 0, 1) ** 1.7 * strength)[..., None]
    canvas *= (1 - t)


# ================================================================ 主体：西瓜圆盘 + 真挖洞切口
def disc_geometry(sprite: Image.Image, x0: int, y0: int, size: int):
    """贴图内西瓜盘的实际几何：贴图自带 8% 透明边 → 盘体小于画布，
    用 alpha 包围盒算出盘心与盘半径（贴到画布上的真实位置）。"""
    a = np.asarray(sprite, dtype=np.float32)[..., 3] / 255.0
    ys, xs = np.where(a > 0.5)
    s = sprite.size[0]
    dcx = (xs.min() + xs.max()) / 2.0
    dcy = (ys.min() + ys.max()) / 2.0
    r = (xs.max() - xs.min()) / 2.0
    k = size / float(s)
    return (x0 + dcx * k, y0 + dcy * k, r * k)


def cut_mask_region(x0: int, y0: int, x1: int, y1: int, cx: float, cy: float,
                    R: float, angle: float, offset: float) -> np.ndarray:
    """斜切口 mask：把盘体一侧真的挖掉（Pixi cut() 的 2D 平面语义）。

    以盘心为原点，沿法线 n 方向偏移 offset·R 的一条直线；直线外侧（n·(p−c) > offset·R
    的一侧）整片被挖空 → 缺口后面直接是台面，没有断面、没有体积感错觉。
    offset 取 0.4~0.55 → 只切掉盘体边缘的一小段，保留 3/4 以上盘面。
    """
    yy, xx = np.mgrid[y0:y1, x0:x1].astype(np.float32)
    nx, ny = math.cos(angle), math.sin(angle)
    s = (xx - cx) * nx + (yy - cy) * ny
    return (s > offset * R).astype(np.float32)


def draw_subject(canvas: np.ndarray, sprite: Image.Image, cx: float, cy: float,
                 size: int, light_xy: tuple[float, float],
                 cut: tuple[float, float] | None = None,
                 thickness: float = 0.055,
                 reflect: float = 0.15, spill: float = 0.12,
                 shadow_strength: float = 0.40):
    """把真实西瓜贴图作为「一块有厚度的圆盘」嵌进台面。

    alpha 处理顺序：贴图 alpha → 叠加斜切口 mask（真挖洞）→ 由此派生的阴影/反射/溢出。
    """
    h, w = canvas.shape[:2]
    sp = sprite.resize((size, size), Image.LANCZOS)
    arr = np.asarray(sp, dtype=np.float32)
    alpha = (arr[..., 3] / 255.0).copy()
    rgb = arr[..., :3].copy()

    ox, oy = int(cx - size / 2), int(cy - size / 2)
    x0, y0 = max(0, ox), max(0, oy)
    x1, y1 = min(w, ox + size), min(h, oy + size)
    if x1 - x0 < 4 or y1 - y0 < 4:
        return np.zeros((h, w), dtype=np.float32), (cx, cy, size * 0.4)
    sx0, sy0 = x0 - ox, y0 - oy
    sw, sh_ = x1 - x0, y1 - y0

    dcx, dcy, dR = disc_geometry(sprite, ox, oy, size)
    if cut is not None:
        angle, offset = cut
        cm = cut_mask_region(x0, y0, x1, y1, dcx, dcy, dR, angle, offset)
        alpha[sy0:sy0 + sh_, sx0:sx0 + sw] *= (1.0 - cm)

    sub_a = alpha[sy0:sy0 + sh_, sx0:sx0 + sw]
    sub_rgb = rgb[sy0:sy0 + sh_, sx0:sx0 + sw]

    ldx, ldy = light_xy[0] - 0.5, light_xy[1] - 0.5
    nrm = math.hypot(ldx, ldy) or 1.0
    sdx, sdy = ldx / nrm, ldy / nrm

    # 主体完整 alpha（含切口）
    full_a = np.zeros((h, w), dtype=np.float32)
    full_a[y0:y1, x0:x1] = sub_a

    # ① 接触阴影：由主体自身轮廓偏移 + 模糊（贴着台面）
    off = size * 0.030
    sh = blur_mask(shift_mask(full_a, int(round(sdx * off)), int(round(sdy * off))),
                   size * 0.028)
    canvas *= (1.0 - (sh * shadow_strength)[..., None])
    # 紧贴的暗部（AO）
    ao = blur_mask(full_a, size * 0.011) * 0.32
    canvas *= (1.0 - ao[..., None])

    # ② 台面反射：以盘底为轴竖直镜像 + 模糊 + 向下渐隐（石材微反射）
    ys_a, xs_a = np.where(full_a > 0.02)
    if len(ys_a):
        ytop, ybot = int(ys_a.min()), int(ys_a.max())
        hb = ybot - ytop + 1
        patch = np.flipud(full_a[ytop:ybot + 1, :])
        refl = np.zeros((h, w), dtype=np.float32)
        ry0, ry1 = ybot, min(h, ybot + hb)
        if ry1 > ry0:
            refl[ry0:ry1, :] = patch[:ry1 - ry0, :]
        refl = blur_mask(refl, size * 0.030) * reflect
        taper = np.linspace(1.0, 0.0, max(1, ry1 - ry0), dtype=np.float32)[:, None]
        refl[ry0:ry1, :] *= taper
        canvas *= (1.0 - refl[..., None])

    # ③ 颜色溢出：绿皮的绿色向台面溢出一圈柔光
    spill_mask = np.clip(blur_mask(full_a, size * 0.055) - full_a, 0, 1) * 1.5
    spill_rgb = np.array(RIND, dtype=np.float32)[None, None, :] * 0.8 + \
        np.array(FLESH, dtype=np.float32)[None, None, :] * 0.2
    canvas += spill_rgb * (spill * spill_mask)[..., None]

    # ④ 圆盘厚度：盘体下缘露出一圈侧壁（本体轮廓向下偏移的窄带 = 外皮侧面）
    t_px = max(2, int(size * thickness))
    side_a = np.clip(shift_mask(full_a, 0, t_px) - full_a, 0, 1)
    side_a = blur_mask(side_a, 1.4) * 0.96
    side_col = (np.array(RIND, dtype=np.float32) * 0.52 +
                np.array([34, 24, 16], dtype=np.float32) * 0.48)[None, None, :]
    side_col = side_col * np.ones((h, w, 1), dtype=np.float32)
    canvas *= (1.0 - side_a[..., None])
    canvas += side_col * side_a[..., None]

    # ⑤ 重新打光：主体按场景主光方向再乘一层光照场（与台面同一光源）
    lightfield = radial(w, h, light_xy[0] * w, light_xy[1] * h, w * 1.05, h * 1.05, falloff=1.2)
    lf = (0.90 + 0.22 * lightfield)[y0:y1, x0:x1][..., None]
    sub_rgb = sub_rgb * lf
    lift = (0.07 * np.clip((lightfield - 0.55) * 2.0, 0, 1))[y0:y1, x0:x1][..., None]
    sub_rgb += np.array([255, 246, 226], dtype=np.float32)[None, None, :] * lift

    canvas[y0:y1, x0:x1] = canvas[y0:y1, x0:x1] * (1 - sub_a[..., None]) + sub_rgb * sub_a[..., None]
    return full_a, (dcx, dcy, dR)


# ================================================================ 切口光效（压在切口边缘）
def draw_cut_light(canvas: np.ndarray, cx: float, cy: float, R: float, angle: float,
                   offset: float, width: float, seed: int, glow: float = 1.0) -> None:
    """白色刀光 + 黄/橙/白小圆点粒子，沿切口线（只落在切口附近）。"""
    h, w = canvas.shape[:2]
    nx, ny = math.cos(angle), math.sin(angle)
    tx, ty = -ny, nx
    # 切口直线上的点
    px = cx + nx * offset * R
    py = cy + ny * offset * R
    # 与圆盘相交的两个端点
    # 圆心到直线距离 d = |offset*R|，半弦长 = sqrt(R²−d²)
    d = abs(offset) * R
    half = math.sqrt(max(0.0, R * R - d * d))
    a = (px + tx * half, py + ty * half)
    b = (px - tx * half, py - ty * half)

    layer = Image.new("L", (w, h), 0)
    d2 = ImageDraw.Draw(layer)
    d2.line([a, b], fill=255, width=max(3, int(width)))
    core = np.asarray(layer, dtype=np.float32) / 255.0
    outer = blur_mask(core, width * 1.5) * 0.5
    wide = blur_mask(core, width * 4.0) * 0.20
    screen(canvas, np.array(KNIFE_LIGHT, dtype=np.float32)[None, None, :] *
           np.ones((h, w, 1), np.float32), (wide + outer) * glow)
    screen(canvas, np.array([255, 255, 252], dtype=np.float32)[None, None, :] *
           np.ones((h, w, 1), np.float32), core * 0.9 * glow)

    rng = np.random.default_rng(seed)
    for _ in range(24):
        t = float(rng.uniform(-0.04, 1.04))
        # 沿弦线插值 + 垂直抖动（粒子在切口附近）
        sx = a[0] + (b[0] - a[0]) * t
        sy = a[1] + (b[1] - a[1]) * t
        jx = sx + nx * float(rng.uniform(-1, 1)) * width * 3.2
        jy = sy + ny * float(rng.uniform(-1, 1)) * width * 3.2
        if not (0 <= jx < w and 0 <= jy < h):
            continue
        r = float(rng.uniform(width * 0.30, width * 1.4))
        m = Image.new("L", (w, h), 0)
        ImageDraw.Draw(m).ellipse([jx - r, jy - r, jx + r, jy + r], fill=255)
        mm = blur_mask(np.asarray(m, dtype=np.float32) / 255.0, 1.2)
        col = SPARK if rng.random() < 0.55 else (255, 240, 200)
        screen(canvas, np.array(col, dtype=np.float32)[None, None, :] *
               np.ones((h, w, 1), np.float32), mm * 0.7 * glow)


def draw_juice(canvas: np.ndarray, cx: float, cy: float, R: float, seed: int) -> None:
    """切开后溅在台面上的果汁（与瓤色一致）——与游戏内一致的结果反馈。"""
    h, w = canvas.shape[:2]
    rng = np.random.default_rng(seed)
    for _ in range(18):
        ang = float(rng.uniform(0, 2 * math.pi))
        rad = float(rng.uniform(0.30, 1.10)) * R
        px, py = cx + math.cos(ang) * rad, cy + math.sin(ang) * rad * 0.9
        if not (0 <= px < w and 0 <= py < h):
            continue
        r = float(rng.uniform(R * 0.010, R * 0.045))
        m = Image.new("L", (w, h), 0)
        ImageDraw.Draw(m).ellipse([px - r, py - r * 0.8, px + r, py + r * 0.8], fill=255)
        mm = blur_mask(np.asarray(m, dtype=np.float32) / 255.0, 1.5)
        over(canvas, np.array(FLESH, dtype=np.float32)[None, None, :] * np.ones((h, w, 1), np.float32),
             mm * 0.45)


# ================================================================ 标题区衬底
def darken_for_title(canvas: np.ndarray, cx: float, cy: float, rx: float, ry: float,
                     strength: float) -> None:
    """标题所在的阴影侧压暗（台面上被物体挡住的阴影），不是纯色底板。"""
    h, w = canvas.shape[:2]
    f = radial(w, h, cx, cy, rx, ry, falloff=1.5)
    canvas *= (1.0 - strength * f)[..., None]


def darken_band(canvas: np.ndarray, cx: float, cy: float, rx: float, ry: float,
                strength: float, falloff: float = 1.15) -> None:
    """整条标题下方压出一片柔和的横向阴影带。

    用途：v3_a 的末字「好」落在径向阴影的边缘 → 局部背景太亮 → 对比度只有 3.26:1。
    径向阴影对横向长标题不成立（首尾亮度差太大），改用覆盖整行标题的横向阴影带。
    仍然是台面上的环境阴影（软边、无硬底板），不是色块。
    """
    h, w = canvas.shape[:2]
    f = radial(w, h, cx, cy, rx, ry, falloff=falloff)
    canvas *= (1.0 - strength * f)[..., None]


def measure_title_columns(canvas: np.ndarray, mask: np.ndarray,
                           fill_col=CREAM) -> tuple[float, float, list[float]]:
    """逐列扫描标题对比度。

    对每一列（含标题像素）：取该列字形上下相邻的背景像素均值 → 与标题填色的对比度。
    返回（含字列中位数, 末字区对比度, 每列列表）。
    末字区 = 标题包围盒右端 18%（即「好」所在区）。
    """
    h, w = canvas.shape[:2]
    ys, xs = np.where(mask > 0.5)
    if len(xs) == 0:
        return 0.0, 0.0, []
    x0, x1 = int(xs.min()), int(xs.max())
    win = 42
    last_lo = x1 - max(1, int((x1 - x0) * 0.18))
    cols: list[tuple[int, float]] = []
    for x in range(x0, x1 + 1):
        col = np.where(mask[:, x] > 0.5)[0]
        if len(col) == 0:
            continue
        top, bot = int(col.min()), int(col.max())
        bg = []
        for yy in list(range(max(0, top - win), max(0, top - 5))) + \
                list(range(min(h, bot + 6), min(h, bot + win))):
            if mask[yy, x] < 0.2:
                bg.append(canvas[yy, x])
        if not bg:
            continue
        cols.append((x, contrast_ratio(fill_col, np.mean(bg, axis=0))))
    if not cols:
        return 0.0, 0.0, []
    ratios = [r for _, r in cols]
    last_vals = [r for x, r in cols if x >= last_lo]
    med = float(np.median(ratios))
    last = float(np.median(last_vals)) if last_vals else 0.0
    return med, last, ratios


def measure_title_contrast(canvas: np.ndarray, tmask: np.ndarray) -> tuple[float, np.ndarray]:
    """标题对比度：奶白字色 vs 字周围一圈背景像素（排除字本身）。"""
    ys, xs = np.where(tmask > 0.6)
    bgpix = []
    for y, x in zip(ys[::9], xs[::9]):
        for dy, dx in ((0, -18), (0, 18), (-18, 0), (18, 0)):
            yy, xx = int(y + dy), int(x + dx)
            if 0 <= yy < canvas.shape[0] and 0 <= xx < canvas.shape[1]:
                if tmask[yy, xx] < 0.15:
                    bgpix.append(canvas[yy, xx])
    if not bgpix:
        return 0.0, np.zeros(3)
    bg = np.mean(bgpix, axis=0)
    return contrast_ratio(CREAM, bg), bg


# ================================================================ 场景装配
def compose_scene(W: int, H: int, cfg: dict, seed: int) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """装配一版场景 → (canvas, title_mask, subject_mask)。"""
    light_xy = cfg["light_xy"]
    canvas = load_background(W, H, crop_y=cfg.get("crop_y", 380), crop_x=cfg.get("crop_x", 0))
    shade_surface(canvas, light_xy)

    sprite = Image.open(SRC_WATERMELON).convert("RGBA")
    scx, scy, ssize = cfg["subject"]
    cut = cfg.get("cut")
    cut_angle, cut_offset = cut if cut else (0.0, 0.0)

    subj, geom = draw_subject(canvas, sprite, scx, scy, ssize, light_xy,
                               cut=(cut_angle, cut_offset) if cut else None,
                               thickness=cfg.get("thickness", 0.055),
                               reflect=cfg.get("reflect", 0.15), spill=cfg.get("spill", 0.12),
                               shadow_strength=cfg.get("shadow", 0.40))
    dcx, dcy, dR = geom

    # 切痕光效压在切口线上（用盘体真实几何）
    if cut:
        draw_cut_light(canvas, dcx, dcy, dR, cut_angle, cut_offset,
                       cfg.get("cut_light_w", 14), seed + 5, glow=cfg.get("glow", 1.0))
    if cfg.get("juice", True):
        jx, jy = cfg.get("juice_at", (scx, scy))
        draw_juice(canvas, jx, jy, dR, seed + 9)

    # 标题区先压暗（自动收敛到对比度 ≥ 4.5:1），再写字
    tmask = np.zeros((H, W), dtype=np.float32)
    tcx, tcy, tsize = cfg["title"]
    if cfg.get("title"):
        if cfg.get("title_v2"):
            # v2 标题流程（按合规资质官实读脚本给出的根因与调参顺序）：
            #   1) 先出字形掩膜；
            #   2) 在**已刻画的标题层**上同时跑两套口径
            #      （measure_title_contrast：CREAM vs 字周 18px 背景；
            #        measure_title_columns：逐列扫描，只统计含字列）→ 描边与投影像素
            #      就在字的紧邻处，两套口径都把它们计入背景，所以「先压暗底」不是唯一杠杆；
            #   3) 搜索台面压暗强度，直到两套口径同时达标
            #      （含字列中位数 ≥ target_med、末字「好」区 ≥ target_last、主口径 ≥ 4.5）。
            # 主体/切口/光效由 preset 决定，本分支完全不动。
            tmask = render_title_mask(W, H, TITLE, tsize, tcx, tcy, seed + 3)
            rx, ry = cfg.get("dark_rx", 0.34) * W, cfg.get("dark_ry", 0.30) * H
            target_med = cfg.get("target_med", 5.0)
            target_last = cfg.get("target_last", 4.5)
            stroke_w = cfg.get("stroke_w", 3.2)
            stroke_a = cfg.get("stroke_a", 0.95)
            shadow_d = cfg.get("shadow_d", 8.0)
            shadow_a = cfg.get("shadow_a", 0.5)
            shadow_b = cfg.get("shadow_b", 5.0)
            stroke_col = cfg.get("stroke_col", STROKE)
            halo_r = cfg.get("halo_r", 0.0)
            halo_a = cfg.get("halo_a", 0.0)
            strength = cfg.get("dark", 0.42)
            # 标题横向阴影带：只覆盖这行标题自己的包围盒（不触及主体所在区域）。
            # 径向阴影对横向长标题的首尾亮度差太大 —— 末字「好」落在衰减边缘。
            ys_t, xs_t = np.where(tmask > 0.5)
            tw = int(xs_t.max()) - int(xs_t.min())
            th = int(ys_t.max()) - int(ys_t.min())
            brx = tw * cfg.get("band_rx", 0.60)
            bry = th * cfg.get("band_ry", 1.45)
            best = None
            for _ in range(30):
                test = canvas.copy()
                darken_for_title(test, tcx, tcy, rx, ry, strength)
                darken_band(test, tcx, tcy, brx, bry, strength * cfg.get("band_k", 0.9))
                paint_title(test, tmask, light_xy, stroke_w=stroke_w, stroke_a=stroke_a,
                            stroke_col=stroke_col, shadow_d=shadow_d, shadow_b=shadow_b,
                            shadow_a=shadow_a, fill_col=cfg.get("fill_col", CREAM),
                            fill_grad=cfg.get("fill_grad", 0.16),
                            halo_r=halo_r, halo_a=halo_a)
                main_ratio, _ = measure_title_contrast(test, tmask)
                med, last, _ = measure_title_columns(test, tmask)
                score = min(med, last, main_ratio)
                if best is None or score > best[0]:
                    best = (score, strength, main_ratio, med, last)
                if med >= target_med and last >= target_last and main_ratio >= 4.5:
                    break
                strength = min(0.90, strength + 0.03)
            _, strength, main_ratio, med, last = best
            darken_for_title(canvas, tcx, tcy, rx, ry, strength)
            darken_band(canvas, tcx, tcy, brx, bry, strength * cfg.get("band_k", 0.9))
            paint_title(canvas, tmask, light_xy, stroke_w=stroke_w, stroke_a=stroke_a,
                        stroke_col=stroke_col, shadow_d=shadow_d, shadow_b=shadow_b,
                        shadow_a=shadow_a, fill_col=cfg.get("fill_col", CREAM),
                        fill_grad=cfg.get("fill_grad", 0.16),
                        halo_r=halo_r, halo_a=halo_a)
            cfg["_title_strength"] = strength
            cfg["_title_main"] = main_ratio
            cfg["_title_med"] = med
            cfg["_title_last"] = last
        else:
            strength = cfg.get("dark", 0.42)
            rx, ry = cfg.get("dark_rx", 0.34) * W, cfg.get("dark_ry", 0.30) * H
            for _ in range(12):
                test = canvas.copy()
                darken_for_title(test, tcx, tcy, rx, ry, strength)
                ratio, bg = measure_title_contrast(test, tmask)
                if ratio >= 4.6 or strength >= 0.72:
                    break
                strength += 0.06
            darken_for_title(canvas, tcx, tcy, rx, ry, strength)
            tmask = render_title_mask(W, H, TITLE, tsize, tcx, tcy, seed + 3)
            paint_title(canvas, tmask, light_xy)
            cfg["_title_strength"] = strength

    vignette(canvas, strength=0.24)
    return canvas, tmask, subj


# ================================================================ 预设
LANDSCAPE_PRESETS = {
    # a：主体在右，切口斜向右下（与 shot-03 的三角形斜切构图不同：这里是圆形盘 + 竖斜切口）
    "a": dict(light_xy=(0.66, 0.24), crop_y=380,
              subject=(1330, 600, 600), cut=(-1.05, 0.52),
              cut_light_w=15, title=(520, 540, 150), dark=0.40, dark_rx=0.40, dark_ry=0.40,
              juice_at=(1330, 900), reflect=0.16, spill=0.12, glow=1.0, thickness=0.05),
    # b：主体居中偏左，切口斜向左上，标题在右侧留白
    "b": dict(light_xy=(0.30, 0.22), crop_y=520,
              subject=(760, 610, 560), cut=(-0.42, 0.50),
              cut_light_w=14, title=(1450, 560, 146), dark=0.42, dark_rx=0.38, dark_ry=0.40,
              juice_at=(560, 880), reflect=0.15, spill=0.12, glow=0.95, thickness=0.05),
    # a2：与 a 同源（主体/切口/光效完全一致），只加强标题。
    # 同源锚点（绝不动）：cut=(-1.05,0.52) / cut_light_w=15 / glow=1.00 / thickness=0.05 /
    #                     crop_y=380 / subject=(1330,600,600)
    # 标题调参（按合规资质官实读脚本给出的顺序）：
    #   描边 blur 3.2→5.6、系数 0.95→1.0、描边色更深；投影 偏移 8→10、blur 5→6、强度 0.5→0.62；
    #   暗化区 dark 0.40→0.48、dark_ry 0.40→0.46、dark_rx 不动（避免压暗右侧主体）。
    "a2": dict(light_xy=(0.66, 0.24), crop_y=380,
               subject=(1330, 600, 600), cut=(-1.05, 0.52),
               cut_light_w=15, title=(520, 540, 150),
               dark=0.48, dark_rx=0.40, dark_ry=0.46,
               juice_at=(1330, 900), reflect=0.16, spill=0.12, glow=1.0, thickness=0.05,
               title_v2=True, target_med=5.05, target_last=4.55,
               stroke_w=5.6, stroke_a=1.0, stroke_col=(30, 16, 6),
               shadow_d=10.0, shadow_b=6.0, shadow_a=0.62, fill_grad=0.22),
}

SQUARE_PRESETS = {
    # 方形 = 横版同一场景语言：主体居中偏上，标题在下
    "a": dict(light_xy=(0.52, 0.20), crop_y=380,
              subject=(720, 660, 560), cut=(-1.05, 0.52),
              cut_light_w=15, title=(720, 1215, 126), dark=0.46, dark_rx=0.66, dark_ry=0.26,
              juice_at=(720, 930), reflect=0.15, spill=0.12, glow=1.0, thickness=0.05),
    "b": dict(light_xy=(0.44, 0.18), crop_y=430,
              subject=(700, 640, 540), cut=(-0.42, 0.50),
              cut_light_w=14, title=(720, 1230, 124), dark=0.46, dark_rx=0.66, dark_ry=0.26,
              juice_at=(700, 900), reflect=0.14, spill=0.12, glow=0.95, thickness=0.05),
    # a2：与方形 a 同源（主体/切口/光效一致），只加强标题。
    # 描边/投影参数与横版 a2 完全一致（字重一致）。
    # 同源锚点（绝不动）：cut=(-1.05,0.52) / cut_light_w=15 / glow=1.00 / thickness=0.05 /
    #                     crop_y=380 / subject=(720,660,560)
    "a2": dict(light_xy=(0.52, 0.20), crop_y=380,
               subject=(720, 660, 560), cut=(-1.05, 0.52),
               cut_light_w=15, title=(720, 1215, 126),
               dark=0.52, dark_rx=0.66, dark_ry=0.30,
               juice_at=(720, 930), reflect=0.15, spill=0.12, glow=1.0, thickness=0.05,
               title_v2=True, target_med=5.05, target_last=4.55,
               stroke_w=5.6, stroke_a=1.0, stroke_col=(30, 16, 6),
               shadow_d=10.0, shadow_b=6.0, shadow_a=0.62, fill_grad=0.22),
}

# ================================================================ 输出
def to_png(arr: np.ndarray, path: str, palette: bool = False) -> None:
    img = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB")
    if palette:
        img = img.quantize(colors=256, method=Image.MEDIANCUT, dither=Image.FLOYDSTEINBERG)
    img.save(path, "PNG", optimize=True, compress_level=9)


def sha256(path: str) -> str:
    hsh = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 16), b""):
            hsh.update(chunk)
    return hsh.hexdigest()


def gen(kind: str) -> None:
    if kind == "landscape":
        W, H, presets = 1920, 1080, LANDSCAPE_PRESETS
    elif kind == "square":
        W, H, presets = 1440, 1440, SQUARE_PRESETS
    else:
        raise ValueError(kind)
    base = {"landscape": 1000, "square": 2000}[kind]
    prefix = {"landscape": "promo_landscape_v3", "square": "promo_square_v3"}[kind]
    for name, cfg in presets.items():
        canvas, tmask, subj = compose_scene(W, H, cfg, seed=base + sum(ord(c) for c in name))
        if tmask.max() > 0:
            ys, xs = np.where(tmask > 0.05)
            reg = subj[max(0, ys.min() - 4):ys.max() + 4, max(0, xs.min() - 4):xs.max() + 4]
            if reg.size and reg.max() > 0.02:
                print(f"  [warn] {kind}_{name}: 标题区域压到主体 ({reg.max():.3f})", file=sys.stderr)
            ratio, bg = measure_title_contrast(canvas, tmask)
            med, last, _ = measure_title_columns(canvas, tmask)
        else:
            ratio, bg, med, last = 0.0, np.zeros(3), 0.0, 0.0
        path = os.path.join(OUT, f"{prefix}_{name}.png")
        to_png(canvas, path)
        size = os.path.getsize(path)
        print(f"  {os.path.basename(path)}  {W}x{H}  {size/1024:.0f}KB  "
              f"sha256:{sha256(path)[:16]}  "
              f"标题对比度 主口径 {ratio:.2f}:1 / 逐列中位 {med:.2f}:1 / 末字区 {last:.2f}:1")
        if size > 4 * 1024 * 1024:
            print(f"  [warn] {prefix}_{name}: 超过 4MB 上限", file=sys.stderr)


# ================================================================ v4 final（横版/方形同源）
# 官方驳回的两条硬判据：
#   ① 背景必须含可辨识游戏美术内容（真实水果贴图 + 刀光 + 果汁 + 台面接缝高光）
#   ② 消除拼贴感（统一光向/投影/色温，删掉主体下缘硬边带）
# 横版与方形共用：同一批真实贴图、同一光向、同一台面材质与同一像素比例（COUNTER_SCALE），
# 台面只是取景窗口不同 → 同一台面结构，不是两套场景。
# 相对仓库根的**字面路径**（闸口 2.0 扫源码里的路径引用，必须是这些字面量）。
FRUIT_TEXTURES = {
    "watermelon": "public/textures/watermelon.png",
    "orange": "public/textures/orange.png",
    "strawberry": "public/textures/strawberry.png",
    "banana": "public/textures/banana.png",
    "apple": "public/textures/apple.png",
    "melon": "public/textures/melon.png",
    "kiwi": "public/textures/kiwi.png",
    "lemon": "public/textures/lemon.png",
    "peach": "public/textures/peach.png",
}
COUNTER_SCALE = 1920.0 / 720.0   # 源 720 宽 → 1920 宽：两种画幅共用同一材质尺度


def load_counter(W: int, H: int, src_x: int, src_y: int) -> np.ndarray:
    """台面 = game.png 材质层。两种画幅用同一像素比例取不同窗口 → 台面结构一致。"""
    bg = Image.open(SRC_BG).convert("RGB")
    cw = max(8, int(round(W / COUNTER_SCALE)))
    ch = max(8, int(round(H / COUNTER_SCALE)))
    x0 = max(0, min(src_x, bg.size[0] - cw))
    y0 = max(0, min(src_y, bg.size[1] - ch))
    region = bg.crop((x0, y0, x0 + cw, y0 + ch)).resize((W, H), Image.LANCZOS)
    region = region.filter(ImageFilter.GaussianBlur(0.8))
    return np.asarray(region, dtype=np.float32)


def add_seam_highlight(canvas: np.ndarray) -> None:
    """多边形台面接缝高光：从 game.png 自身的暗接缝提取，偏移加亮 → 结构与真实台面一致。"""
    gray = canvas.mean(axis=2)
    img = Image.fromarray(np.clip(gray, 0, 255).astype(np.uint8), "L")
    mx = np.asarray(img.filter(ImageFilter.MaxFilter(7)), dtype=np.float32)
    seam = np.clip((mx - gray) / 26.0, 0, 1)
    seam = blur_mask(seam, 1.1)
    hi = np.roll(np.roll(seam, -2, axis=0), -2, axis=1)
    canvas += np.array([255, 246, 226], np.float32)[None, None, :] * (hi * 0.26)[..., None]
    canvas -= np.array([64, 58, 50], np.float32)[None, None, :] * (seam * 0.08)[..., None]


def relight_fruit(rgb: np.ndarray, cx: float, cy: float, R: float,
                  light_xy: tuple[float, float], sat: float = 0.88) -> np.ndarray:
    """按台面同一光源重新给水果打光：受光侧提亮、暗面压深、边缘衰减、略降饱和。

    光源方向取「该水果中心 → 场景光位」，所以画面里所有水果的受光面朝向一致。
    """
    h, w = rgb.shape[:2]
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    ldx = light_xy[0] * w - cx
    ldy = light_xy[1] * h - cy
    nrm = math.hypot(ldx, ldy) or 1.0
    ldx, ldy = ldx / nrm, ldy / nrm
    ux = (xx - cx) / max(R, 1.0)
    uy = (yy - cy) / max(R, 1.0)
    rad = np.sqrt(ux * ux + uy * uy)
    proj = ux * ldx + uy * ldy
    mul = 1.0 + 0.24 * proj - 0.22 * np.clip(rad - 0.55, 0, None) ** 2
    out = rgb * mul[..., None]
    lum = out.mean(axis=2, keepdims=True)
    out = lum + (out - lum) * sat
    hi = np.clip(proj, 0, None) * np.clip(1.0 - rad, 0, 1)
    out += np.array([255, 240, 205], np.float32)[None, None, :] * (hi * 0.16)[..., None]
    return out


def place_fruit(canvas: np.ndarray, sprite: Image.Image, cx: float, cy: float,
                size: int, light_xy: tuple[float, float], squash: float = 1.0,
                sat: float = 0.88, cast: float = 0.26, contact: float = 0.30,
                reflect: float = 0.10, cut: tuple[float, float] | None = None,
                cut_band: float = 0.0, haze: float = 0.0) -> np.ndarray:
    """把一张真实水果贴图放进台面：接触暗部 + 沿光向的柔和投影 + 底部倒影 + 重新打光。

    主体下缘不再出现硬边矩形带（v3 的 side-wall 做法已删除）。
    """
    h, w = canvas.shape[:2]
    sh_ = max(8, int(round(size * squash)))
    # 预乘 alpha 后再缩放：LANCZOS 在高对比边缘会产生振铃（浅色描边光晕，
    # 视觉模型读成「贴纸边缘的白边」）。预乘缩放消掉振铃。
    rgba = np.asarray(sprite.convert("RGBA"), dtype=np.float32)
    a0 = rgba[..., 3:4] / 255.0
    pm = np.concatenate([rgba[..., :3] * a0, rgba[..., 3:4]], axis=2)
    pm_img = Image.fromarray(np.clip(pm, 0, 255).astype(np.uint8), "RGBA").resize(
        (size, sh_), Image.LANCZOS)
    arr = np.asarray(pm_img, dtype=np.float32)
    al = arr[..., 3] / 255.0
    rgb = np.where(al[..., None] > 1e-4, arr[..., :3] / np.maximum(al, 1e-4)[..., None],
                   arr[..., :3])
    # 贴图底部有一整条 alpha≈45 的暗色半透明带（每个 public/textures/*.png 都有），
    # 直接贴出去会变成一块**矩形色片**（机审读成「硬边矩形阴影块」）。
    # 阈值化掉：alpha<0.35 的像素当作透明。
    alpha = np.clip((al - 0.35) / 0.65, 0, 1)

    ox, oy = int(cx - size / 2), int(cy - sh_ / 2)
    x0, y0 = max(0, ox), max(0, oy)
    x1, y1 = min(w, ox + size), min(h, oy + sh_)
    if x1 - x0 < 4 or y1 - y0 < 4:
        return np.zeros((h, w), dtype=np.float32)
    sx0, sy0 = x0 - ox, y0 - oy
    sw, ssh = x1 - x0, y1 - y0

    dcx, dcy, dR = disc_geometry(sprite, ox, oy, size)
    if cut is not None:
        angle, offset = cut
        cm = cut_mask_region(x0, y0, x1, y1, dcx, dcy, dR, angle, offset)
        alpha[sy0:sy0 + ssh, sx0:sx0 + sw] *= (1.0 - cm)

    sub_a = alpha[sy0:sy0 + ssh, sx0:sx0 + sw]
    sub_rgb = rgb[sy0:sy0 + ssh, sx0:sx0 + sw]

    # 斜切边缘：断面处露出更深的果肉（过渡色），不是纯白硬边
    if cut is not None and cut_band > 0:
        angle, offset = cut
        nx, ny = math.cos(angle), math.sin(angle)
        yy, xx = np.mgrid[y0:y1, x0:x1].astype(np.float32)
        s = (xx - dcx) * nx + (yy - dcy) * ny
        edge = np.clip(1.0 - np.abs(s - offset * dR) / (cut_band * dR), 0, 1)
        edge = edge * sub_a
        deep = np.array([120, 18, 26], dtype=np.float32)[None, None, :] * \
            np.ones((y1 - y0, x1 - x0, 1), np.float32)
        sub_rgb = sub_rgb * (1.0 - 0.55 * edge[..., None]) + deep * (0.55 * edge[..., None])

    full_a = np.zeros((h, w), dtype=np.float32)
    full_a[y0:y1, x0:x1] = sub_a

    # 投影方向＝背离光源（光在左上 → 影子落右下）。原来写成 (light-0.5)，
    # 等于把影子投向光源一侧 → 主体与配角影子朝向不一致（机审读成「光影不统一」）。
    ldx, ldy = 0.5 - light_xy[0], 0.5 - light_xy[1]
    nrm = math.hypot(ldx, ldy) or 1.0
    sdx, sdy = ldx / nrm, ldy / nrm

    # ① 沿光向的柔和投影（形状来自主体自身 alpha，不画矩形）
    off = size * 0.075
    shm = blur_mask(shift_mask(full_a, int(round(sdx * off)), int(round(sdy * off))),
                    size * 0.045) * cast
    canvas *= (1.0 - shm[..., None])
    # ② 接触暗部：紧贴轮廓的一圈软 AO + 下方更紧的落影（半径收紧，避免方块状接地影）
    ao = blur_mask(full_a, size * 0.016) * 0.22
    canvas *= (1.0 - ao[..., None])
    ground = blur_mask(shift_mask(full_a, 0, int(round(size * 0.018))), size * 0.018) * contact
    canvas *= (1.0 - ground[..., None])

    # ②b 落地暗池：物体正下方一片压扁的椭圆暗部（沿光向略微偏移）。
    # 少了它，主体会「悬空」——视觉模型读成贴上去的贴纸而不是放在台面上的东西。
    ys_a0, xs_a0 = np.where(full_a > 0.05)
    if len(ys_a0):
        ybot0 = int(ys_a0.max())
        xmid = int((xs_a0.min() + xs_a0.max()) / 2)
        ew = size * 0.78
        eh = size * 0.22
        ex = xmid + sdx * size * 0.12
        ey = ybot0 - eh * 0.18
        pool = Image.new("L", (w, h), 0)
        ImageDraw.Draw(pool).ellipse([ex - ew / 2, ey - eh / 2, ex + ew / 2, ey + eh / 2],
                                     fill=255)
        pm_ = blur_mask(np.asarray(pool, dtype=np.float32) / 255.0, size * 0.022)
        canvas *= (1.0 - (pm_ * 0.46)[..., None])
    # ③ 台面倒影：主体底缘竖直镜像 + 模糊 + 向下渐隐（带果肉颜色外溢）
    ys_a, xs_a = np.where(full_a > 0.02)
    if len(ys_a):
        ytop, ybot = int(ys_a.min()), int(ys_a.max())
        hb = ybot - ytop + 1
        ry0, ry1 = ybot, min(h, ybot + int(hb * 0.8))
        if ry1 > ry0:
            patch = np.flipud(full_a[ytop:ybot + 1, :])[:ry1 - ry0, :]
            prgb = np.flipud(canvas[ytop:ybot + 1, :])[:ry1 - ry0, :]
            refl = np.zeros((h, w), dtype=np.float32)
            rrgb = np.zeros((h, w, 3), dtype=np.float32)
            refl[ry0:ry1, :] = patch
            rrgb[ry0:ry1, :] = prgb
            refl = blur_mask(refl, size * 0.028) * reflect
            taper = np.linspace(1.0, 0.0, ry1 - ry0, dtype=np.float32)[:, None]
            refl[ry0:ry1, :] *= taper
            canvas *= (1.0 - (refl * 0.55)[..., None])
            canvas += rrgb * (refl * 0.45)[..., None]

    # ④ 重新打光（与台面同一光源）+ 落到台面上
    sub_rgb = relight_fruit(sub_rgb, dcx - x0, dcy - y0, dR, light_xy, sat)
    if haze > 0:
        # 远景水果：向台面色调收敛（大气透视），近景保留饱和度 → 有纵深，不是贴纸
        sub_rgb = sub_rgb * (1.0 - haze) + \
            (sub_rgb * 0.55 + np.array([236, 226, 206], np.float32)[None, None, :]
             * 0.45) * haze
    canvas[y0:y1, x0:x1] = canvas[y0:y1, x0:x1] * (1 - sub_a[..., None]) + \
        sub_rgb * sub_a[..., None]
    return full_a


def blade_trail(canvas: np.ndarray, p0: tuple[float, float], p1: tuple[float, float],
                width: float = 26.0, alpha: float = 0.55, seed: int = 0) -> None:
    """切割轨迹（对齐 render/BladeTrail.ts：半透明白色斜向带 + 亮芯 + 尾端渐隐）。"""
    h, w = canvas.shape[:2]
    dx, dy = p1[0] - p0[0], p1[1] - p0[1]
    L = math.hypot(dx, dy) or 1.0
    ux, uy = dx / L, dy / L
    nx, ny = -uy, ux
    layer = Image.new("L", (w, h), 0)
    d = ImageDraw.Draw(layer)
    steps = 90
    for i in range(steps):
        t0 = i / steps
        t1 = (i + 1) / steps
        fade = (1.0 - t0) ** 1.25
        w0 = width * (0.35 + 0.65 * fade) * 0.5
        w1 = width * (0.35 + 0.65 * (1.0 - t1) ** 1.25) * 0.5
        a0 = (p0[0] + dx * t0, p0[1] + dy * t0)
        a1 = (p0[0] + dx * t1, p0[1] + dy * t1)
        d.polygon([(a0[0] + nx * w0, a0[1] + ny * w0), (a1[0] + nx * w1, a1[1] + ny * w1),
                   (a1[0] - nx * w1, a1[1] - ny * w1), (a0[0] - nx * w0, a0[1] - ny * w0)],
                  fill=int(255 * fade))
    m = np.asarray(layer, dtype=np.float32) / 255.0
    soft = blur_mask(m, width * 0.55)
    core = np.clip(m - blur_mask(m, width * 0.22), 0, 1)
    screen(canvas, np.array([255, 253, 246], np.float32)[None, None, :] *
           np.ones((h, w, 1), np.float32), soft * alpha * 0.55)
    screen(canvas, np.array([255, 255, 252], np.float32)[None, None, :] *
           np.ones((h, w, 1), np.float32), core * alpha * 0.75)


def juice_splash(canvas: np.ndarray, cx: float, cy: float, R: float, seed: int,
                 count: int = 13) -> None:
    """切口附近的果汁飞溅点（果肉色 + 一点高光）。"""
    h, w = canvas.shape[:2]
    rng = np.random.default_rng(seed)
    for _ in range(count):
        ang = float(rng.uniform(0, 2 * math.pi))
        rad = float(rng.uniform(0.85, 1.55)) * R
        px, py = cx + math.cos(ang) * rad, cy + math.sin(ang) * rad * 0.85
        if not (0 <= px < w and 0 <= py < h):
            continue
        r = float(rng.uniform(R * 0.008, R * 0.032))
        # 果汁点带一颗自己的小投影（右下），否则读成「贴在地上的平面贴纸」
        sm = Image.new("L", (w, h), 0)
        ImageDraw.Draw(sm).ellipse([px - r * 0.9 + 2, py - r * 0.5 + 3,
                                    px + r * 0.9 + 2, py + r * 0.5 + 3], fill=255)
        smm = blur_mask(np.asarray(sm, dtype=np.float32) / 255.0, 2.2)
        canvas *= (1.0 - (smm * 0.22)[..., None])
        m = Image.new("L", (w, h), 0)
        ImageDraw.Draw(m).ellipse([px - r, py - r * 0.78, px + r, py + r * 0.78], fill=255)
        mm = blur_mask(np.asarray(m, dtype=np.float32) / 255.0, 1.4)
        over(canvas, np.array(FLESH, np.float32)[None, None, :] *
             np.ones((h, w, 1), np.float32), mm * 0.5)
        hr = r * 0.30
        hm = Image.new("L", (w, h), 0)
        ImageDraw.Draw(hm).ellipse([px - hr, py - hr * 1.2, px + hr, py - hr * 0.1], fill=255)
        hm = blur_mask(np.asarray(hm, dtype=np.float32) / 255.0, 1.4)
        screen(canvas, np.array([255, 214, 190], np.float32)[None, None, :] *
               np.ones((h, w, 1), np.float32), hm * 0.32)


def cut_glow(canvas: np.ndarray, cx: float, cy: float, R: float, angle: float,
             offset: float, width: float, seed: int, glow: float = 1.0) -> None:
    """切口上的汁液高光：暖白 + 橙红断续，不再是连续均匀的纯白硬带。"""
    h, w = canvas.shape[:2]
    nx, ny = math.cos(angle), math.sin(angle)
    tx, ty = -ny, nx
    px = cx + nx * offset * R
    py = cy + ny * offset * R
    d = abs(offset) * R
    half = math.sqrt(max(0.0, R * R - d * d))
    a = (px + tx * half, py + ty * half)
    b = (px - tx * half, py - ty * half)
    rng = np.random.default_rng(seed)
    layer = Image.new("L", (w, h), 0)
    dd = ImageDraw.Draw(layer)
    steps = 60
    for i in range(steps):
        t0 = i / steps
        t1 = (i + 1) / steps
        seg = float(rng.uniform(0.15, 1.0))
        dd.line([(a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0),
                 (a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1)],
                fill=int(255 * seg), width=max(2, int(width * 0.55)))
    m = np.asarray(layer, dtype=np.float32) / 255.0
    soft = blur_mask(m, width * 1.4) * 0.55
    core = np.clip(m - blur_mask(m, width * 0.5), 0, 1)
    screen(canvas, np.array([255, 168, 96], np.float32)[None, None, :] *
           np.ones((h, w, 1), np.float32), soft * glow * 0.85)
    screen(canvas, np.array([255, 238, 214], np.float32)[None, None, :] *
           np.ones((h, w, 1), np.float32), core * glow * 0.55)


def darken_title_plate(canvas: np.ndarray, x0: int, x1: int, y0: int, y1: int,
                       margin: float, strength: float) -> None:
    """标题下的深色渐变遮罩：覆盖整行字形的软边矩形衰减（超椭圆），不是硬底板。

    与画面同调（暗部偏暖褐，不是纯灰），边缘连续过渡到台面 → 读作场景里的暗部，
    而不是「后期叠上去的字」。
    """
    h, w = canvas.shape[:2]
    mx = (x1 - x0) * margin
    my = (y1 - y0) * margin
    ax0, ax1 = x0 - mx, x1 + mx
    ay0, ay1 = y0 - my, y1 + my
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    cxn = (ax0 + ax1) / 2.0
    cyn = (ay0 + ay1) / 2.0
    rx = max(1.0, (ax1 - ax0) / 2.0)
    ry = max(1.0, (ay1 - ay0) / 2.0)
    d = (np.abs((xx - cxn) / rx) ** 2.4 + np.abs((yy - cyn) / ry) ** 2.4) ** (1 / 2.4)
    f = np.clip(1.0 - d, 0, 1) ** 0.85
    canvas *= (1.0 - strength * f)[..., None]


def quad_homography(src_pts, dst_pts) -> np.ndarray:
    """求把 src 四点映射到 dst 四点的单应矩阵（3x3，H[2,2]=1）。"""
    a, b = [], []
    for (sx, sy), (dx, dy) in zip(src_pts, dst_pts):
        a.append([sx, sy, 1, 0, 0, 0, -sx * dx, -sy * dx])
        b.append(dx)
        a.append([0, 0, 0, sx, sy, 1, -sx * dy, -sy * dy])
        b.append(dy)
    sol = np.linalg.solve(np.asarray(a, dtype=np.float64),
                          np.asarray(b, dtype=np.float64))
    return np.append(sol, 1.0).reshape(3, 3)


def wood_sign(canvas: np.ndarray, W: int, H: int, cfg: dict,
              light_xy: tuple[float, float]) -> None:
    """台面上的木牌（砧板）：真实 plank.png 木纹 + 四点透视 + 厚度边 + 落影。

    取代 v3 的「深色渐变衬底」——官方机审把它读成「临时排版感 / 模糊的深色渐变条」，
    所以 v4/v5 改成画面里的一件实体道具：字写在板上，板是场景的一部分。
    板用四点透视（远边更窄），并被画幅边缘裁切 → 读作前景道具而非贴上去的标签。
    """
    quad = cfg["sign_quad"]                       # 画幅坐标里的四个角（可超出画幅）
    bw, bh = cfg.get("sign_size", (900, 330))

    src = Image.new("RGBA", (bw, bh), (0, 0, 0, 0))
    plank = Image.open(SRC_PLANK).convert("RGBA")
    # 从 plank.png 裁一块**实心**木纹：plank 上半部有 V 形缺口，取 y=180..450 的整条实心段
    crop = plank.crop((24, 180, 488, 450)).resize((bw, bh), Image.LANCZOS)
    c = np.asarray(crop, dtype=np.float32)
    # 拉伸木纹对比：plank 原图灰度 std 只有 11，放进大板面几乎看不见纹路 →
    # 视觉模型会把它读成「一块没有木纹的深色多边形」。
    lum = c[..., :3].mean(axis=2)
    lo, hi = float(np.percentile(lum, 4)), float(np.percentile(lum, 96))
    stretch = np.clip((lum - lo) / max(1e-3, hi - lo), 0, 1)
    grain = (stretch * 2.0 - 1.0)
    # 保留木色相，放大纹路幅度
    base = np.array([132.0, 94.0, 58.0], dtype=np.float32)
    wood = np.clip(base * (1.0 + 0.18 * grain[..., None]), 0, 255)
    # 横向拼板缝：把板面分成 3 条木板，缝在暗处、缝的一侧有受光高光
    nplank = 3
    vv = np.linspace(0.0, 1.0, bh, dtype=np.float32)
    frac = (vv * nplank) % 1.0
    seam_d = np.clip(1.0 - frac / 0.035, 0, 1)[:, None]
    seam_l = np.clip(1.0 - np.abs(frac - 0.045) / 0.020, 0, 1)[:, None]
    wood *= (1.0 - 0.45 * seam_d)[..., None]
    wood += np.array([70.0, 52.0, 30.0], dtype=np.float32)[None, None, :] * \
        (0.35 * seam_l)[..., None]
    # 每条板整体亮度略有差异
    tint = (1.0 + 0.06 * np.sin(np.floor(vv * nplank) * 1.7))[:, None]
    wood *= tint[..., None]
    c = np.concatenate([wood, c[..., 3:4]], axis=2).astype(np.uint8)
    crop = Image.fromarray(c, "RGBA")
    src.paste(crop, (0, 0), crop)
    # 圆角
    mask = Image.new("L", (bw, bh), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, bw - 1, bh - 1], radius=int(bh * 0.12), fill=255)
    src.putalpha(Image.fromarray(
        np.minimum(np.asarray(src.getchannel("A")), np.asarray(mask))))

    # 四点透视：把纹理矩形贴到画幅里的四边形
    src_pts = [(0, 0), (bw - 1, 0), (bw - 1, bh - 1), (0, bh - 1)]
    Hm = quad_homography(src_pts, quad)

    # 反向映射：每个画幅像素 → 纹理坐标（自行采样，避免 PIL 系数约定差异）
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float64)
    ones = np.ones_like(xx)
    inv = np.linalg.inv(Hm)
    vec = inv @ np.stack([xx, yy, ones]).reshape(3, -1)
    # 投影矩阵在无穷远直线处除零 → 用 nan_to_num 兜住，再夹到有效区间
    with np.errstate(divide="ignore", invalid="ignore"):
        sx_f = np.nan_to_num((vec[0] / vec[2]).reshape(H, W), nan=-1e6,
                             posinf=-1e6, neginf=-1e6)
        sy_f = np.nan_to_num((vec[1] / vec[2]).reshape(H, W), nan=-1e6,
                             posinf=-1e6, neginf=-1e6)
    inside = (sx_f >= 0) & (sx_f <= bw - 1) & (sy_f >= 0) & (sy_f <= bh - 1)
    u = sx_f / max(1.0, bw - 1.0)
    v = sy_f / max(1.0, bh - 1.0)

    src_arr = np.asarray(src, dtype=np.float32)
    sxi = np.clip(sx_f, 0, bw - 1).astype(np.int32)
    syi = np.clip(sy_f, 0, bh - 1).astype(np.int32)
    board_rgb = src_arr[syi, sxi, :3]
    sa = (src_arr[syi, sxi, 3] / 255.0) * inside

    # 板面打光：沿主光方向提亮/压暗（与台面同一光位）
    ldx, ldy = light_xy[0] - 0.5, light_xy[1] - 0.5
    nrm = math.hypot(ldx, ldy) or 1.0
    ldx, ldy = ldx / nrm, ldy / nrm
    shade = 1.0 + 0.18 * ((u - 0.5) * ldx * 2.0 + (v - 0.5) * ldy * 2.0)
    # 板压暗到台面之下的木色（奶白字要有 ≥4.5:1 的对比度）
    brgb = np.clip(board_rgb * shade[..., None] * 0.80, 0, 255)
    # 沿板的长边做轻微暗角（两端稍暗）
    brgb *= (0.90 + 0.10 * np.sin(np.pi * np.clip(u, 0, 1)))[..., None]

    # 板的前缘厚度：靠近画面下方的一条深色窄带 → 板有厚度，不是一张纸
    front = np.clip((v - 0.86) / 0.14, 0, 1) * sa
    brgb = brgb * (1.0 - 0.55 * front[..., None]) + \
        np.array([58.0, 38.0, 20.0], dtype=np.float32)[None, None, :] * (0.55 * front[..., None])
    # 上缘（远边）受光高光 → 板的上沿有一道亮边
    back = np.clip(1.0 - v / 0.045, 0, 1) * sa
    brgb += np.array([46.0, 34.0, 18.0], dtype=np.float32)[None, None, :] * (back[..., None])

    # 落影：板自身 alpha 偏移 + 模糊（背离光源方向 = 右下）
    off_x = int(bw * 0.06)
    off_y = int(bh * 0.16)
    shm = blur_mask(shift_mask(sa, off_x, off_y), bh * 0.070) * 0.42
    canvas *= (1.0 - shm[..., None])
    # 接触暗部：沿板与台面接触处一条更紧的暗部
    contact = blur_mask(sa, bh * 0.026) * 0.26
    canvas *= (1.0 - contact[..., None])

    canvas[:] = canvas * (1 - sa[..., None]) + brgb * sa[..., None]


def final_title(canvas: np.ndarray, W: int, H: int, cfg: dict,
                light_xy: tuple[float, float], seed: int) -> tuple[np.ndarray, dict]:
    """标题：写在台面木牌上（木牌是场景道具，不是深色衬底条）。"""
    tcx, tcy, tsize = cfg["title"]
    tmask = render_title_mask(W, H, TITLE, tsize, tcx, tcy, seed + 3)
    ys, xs = np.where(tmask > 0.5)
    x0, x1 = int(xs.min()), int(xs.max())
    y0, y1 = int(ys.min()), int(ys.max())

    def paint(dst: np.ndarray) -> None:
        paint_title(dst, tmask, light_xy, stroke_w=cfg.get("stroke_w", 4.4),
                    stroke_a=cfg.get("stroke_a", 1.0),
                    stroke_col=cfg.get("stroke_col", STROKE),
                    shadow_d=0.0, shadow_a=0.0, fill_col=cfg.get("fill_col", CREAM),
                    fill_grad=cfg.get("fill_grad", 0.20),
                    halo_r=0.0, halo_a=0.0)

    paint(canvas)
    main_ratio, _ = measure_title_contrast(canvas, tmask)
    med, last, _ = measure_title_columns(canvas, tmask)
    return tmask, {"main": main_ratio, "med": med, "last": last}


def compose_final(kind: str) -> tuple[np.ndarray, dict]:
    """横版/方形 final 场景：同一批真实贴图、同一光向、同一台面材质。"""
    if kind == "landscape":
        W, H = 1920, 1080
        # 台面取 game.png 里纹理更明显的一段（std 15 vs 12），避免大片空底
        src_x, src_y = 0, 760
        # 光位统一在左上：所有元素高光左上、投影右下
        light_xy = (0.24, 0.16)
        subject = dict(cx=1180, cy=430, size=1100, squash=0.95)
        # 木牌：左下角一块被画幅裁掉的木板（远边窄、近边宽），标题写在板面上
        title = (300, 1015, 118)
        sign_quad = [(20, 915), (520, 890), (720, 1150), (-90, 1185)]
        sign_size = (760, 340)
        # 配角：3 颗，成组放在主体正下方（近大远小，有纵深），不被主体压住
        # (贴图名, x, y, 直径, 压扁, 距离雾)
        fruits = [
            ("apple", 900, 880, 250, 0.88, 0.16),
            ("lemon", 1065, 985, 160, 0.90, 0.30),
            ("strawberry", 790, 1015, 140, 0.86, 0.46),
        ]
        cut = (-1.05, 0.52)
    else:
        W, H = 1440, 1440
        src_x, src_y = 90, 760
        light_xy = (0.24, 0.16)
        subject = dict(cx=760, cy=520, size=1000, squash=0.95)
        title = (400, 1215, 126)
        sign_quad = [(60, 1080), (760, 1040), (1120, 1470), (-80, 1520)]
        sign_size = (860, 360)
        fruits = [
            ("apple", 1080, 1000, 260, 0.88, 0.16),
            ("strawberry", 900, 880, 175, 0.86, 0.38),
            ("lemon", 1160, 830, 155, 0.90, 0.52),
        ]
        cut = (-1.05, 0.52)

    seed = 5000 if kind == "landscape" else 6000
    canvas = load_counter(W, H, src_x, src_y)
    shade_surface(canvas, light_xy, pool_strength=0.14, falloff=0.84)
    add_seam_highlight(canvas)

    # 台面上的配角水果（真实贴图字节，统一光向与投影）
    for name, fx, fy, fs, sq, hz in fruits:
        sp = Image.open(os.path.join(ROOT, FRUIT_TEXTURES[name])).convert("RGBA")
        place_fruit(canvas, sp, fx, fy, fs, light_xy, squash=sq, sat=0.86,
                    cast=0.24, contact=0.26, reflect=0.10, haze=hz)

    # 主体：切开一刀的西瓜（切面即断面）+ 切口汁液高光
    wm = Image.open(SRC_WATERMELON).convert("RGBA")
    place_fruit(canvas, wm, subject["cx"], subject["cy"], subject["size"], light_xy,
                squash=subject["squash"], sat=0.84, cast=0.24, contact=0.26, reflect=0.10,
                cut=cut, cut_band=0.075)
    dcx, dcy, dR = disc_geometry(wm, int(subject["cx"] - subject["size"] / 2),
                                 int(subject["cy"] - subject["size"] * subject["squash"] / 2),
                                 subject["size"])
    cut_glow(canvas, dcx, dcy, dR, cut[0], cut[1], 16.0, seed + 5, glow=0.85)
    juice_splash(canvas, dcx, dcy, dR, seed + 9)

    # 切割轨迹（游戏内 BladeTrail 形状）：沿真实切口线方向穿过西瓜
    nx, ny = math.cos(cut[0]), math.sin(cut[0])
    tx, ty = -ny, nx
    cutx = dcx + nx * cut[1] * dR
    cuty = dcy + ny * cut[1] * dR
    span = dR * 2.0
    blade_trail(canvas, (cutx - tx * span, cuty - ty * span),
                (cutx + tx * span, cuty + ty * span), width=30.0, alpha=0.46, seed=seed + 11)

    # 木牌（台面道具）：先画板，再把标题写在板面上
    wood_sign(canvas, W, H, dict(sign_quad=sign_quad, sign_size=sign_size), light_xy)

    tmask, metrics = final_title(canvas, W, H, dict(title=title,
                                                    stroke_w=4.4, stroke_a=1.0,
                                                    stroke_col=(26, 14, 6), fill_grad=0.20,
                                                    target_med=5.0, target_last=4.5),
                                 light_xy, seed)
    vignette(canvas, strength=0.22)
    return canvas, metrics


def gen_final(kind: str) -> None:
    W, H = (1920, 1080) if kind == "landscape" else (1440, 1440)
    canvas, metrics = compose_final(kind)
    path = os.path.join(OUT, f"promo_{kind}_final.png")
    to_png(canvas, path)
    size = os.path.getsize(path)
    print(f"  {os.path.basename(path)}  {W}x{H}  {size/1024:.0f}KB  "
          f"sha256:{sha256(path)}  标题对比度 主口径 {metrics['main']:.2f}:1 / "
          f"逐列中位 {metrics['med']:.2f}:1 / 末字区 {metrics['last']:.2f}:1")
    if size > 4 * 1024 * 1024:
        print(f"  [warn] {path}: 超过 4MB 上限", file=sys.stderr)


def write_manifest() -> None:
    """合成输入资产 sha256 清单（供 docs/compliance/tools/verify-promo-inputs.py 核）。

    格式必须是**顶层 list**（verify 脚本的 normalize 只认顶层 list，或顶层 dict 的
    path→sha；{"files": [...]} 会被判成「无可识别条目」exit 2）。
    """
    paths = [REL_BG, REL_WATERMELON, REL_PLANK] + \
        [FRUIT_TEXTURES[n] for n in ("apple", "lemon", "strawberry")]
    items = []
    for p in paths:
        with open(os.path.join(ROOT, p), "rb") as fh:
            data = fh.read()
        items.append({"path": p, "size": len(data),
                      "sha256": hashlib.sha256(data).hexdigest()})
    mpath = os.path.join(OUT, "promo-inputs.json")
    with open(mpath, "w") as fh:
        json.dump(items, fh, indent=2, ensure_ascii=False)
        fh.write("\n")
    print(f"  {os.path.basename(mpath)}  {len(items)} 条输入")


def write_usage() -> None:
    """每张真实贴图在画面中的用途说明（哪颗水果、放在哪个位置）。"""
    usage = {
        "note": "所有水果均直接读取仓库贴图字节（Image.open(public/textures/*.png)），"
                "未程序化重画；刀光轨迹、果汁飞溅、接缝高光为程序化叠加。",
        "landscape": [
            {"texture": REL_BG, "role": "台面材质层（底）",
             "note": "public/assets/ui/game.png 的材质区域放大成整幅台面，"
                     "横版取 src_x=0, src_y=760 的窗口"},
            {"texture": REL_WATERMELON, "role": "主体：大西瓜（切开一刀）",
             "note": "画面右半部的大西瓜，斜切口朝右上，切面即断面"},
            {"texture": FRUIT_TEXTURES["apple"], "role": "近景配角水果（主体下方）"},
            {"texture": FRUIT_TEXTURES["lemon"], "role": "配角水果（近景，主体右下）"},
            {"texture": FRUIT_TEXTURES["strawberry"], "role": "配角水果（近景，主体左下）"},
            {"texture": REL_PLANK, "role": "台面木牌（砧板）：标题写在牌面上"},
        ],
        "square": [
            {"texture": REL_BG, "role": "台面材质层（底）",
             "note": "同一材质、同一像素比例（COUNTER_SCALE=1920/720），方形取 "
                     "src_x=90, src_y=760 的窗口 → 与横版同一张台面"},
            {"texture": REL_WATERMELON, "role": "主体：大西瓜（切开一刀）"},
            {"texture": FRUIT_TEXTURES["apple"], "role": "配角水果（近景，主体右下）"},
            {"texture": FRUIT_TEXTURES["strawberry"], "role": "配角水果（中景）"},
            {"texture": FRUIT_TEXTURES["lemon"], "role": "配角水果（远景）"},
            {"texture": REL_PLANK, "role": "台面木牌（砧板）：标题写在牌面上"},
        ],
    }
    path = os.path.join(OUT, "promo-inputs-usage.json")
    with open(path, "w") as fh:
        json.dump(usage, fh, indent=2, ensure_ascii=False)
        fh.write("\n")
    print(f"  {os.path.basename(path)}  贴图用途说明")


def main() -> None:
    ap = argparse.ArgumentParser(description="切得刚刚好 · 宣传图 v3/v4 生成器")
    ap.add_argument("--only", nargs="*", default=None,
                    choices=["landscape", "square", "final"])
    ap.add_argument("--final", action="store_true", help="只出 final 两张（横版/方形）")
    args = ap.parse_args()
    only = args.only
    print(f"标题字体：{os.path.basename(FONT_PATH)} (index {FONT_INDEX})")
    print("源资产：public/assets/ui/game.png（台面材质层）+ public/textures/*.png（真实水果贴图）")
    if args.final:
        for kind in ("landscape", "square"):
            print(f"{kind} final:")
            gen_final(kind)
        print("manifest:")
        write_manifest()
        write_usage()
        print("完成。")
        return
    for kind in ("landscape", "square"):
        if only is None or kind in only:
            print(f"{kind}:")
            gen(kind)
    print("完成。")


if __name__ == "__main__":
    main()
