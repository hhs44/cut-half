#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""「切得刚刚好」可切物精灵贴图生成器（**纯程序化绘制，零第三方素材**）。

## 这是什么

把「切一半」里的切割对象从「纯色卡片 + emoji」换成**实物感贴图**（水果忍者式）。
本脚本用 Pillow + numpy **程序化画出**每一张贴图：统一光向（左上主光 + 右下环境
反射）、统一配色基调、统一质感语言（柔和写实渲染），表面细节按物体逐个做
（西瓜的深绿条纹与切面色泽层次、橙子的表皮毛孔与高光、草莓的籽与叶、
葡萄的半透明果肉与果霜、菠萝的菱形鳞片与叶冠、胡萝卜的根纹 …）。

**没有任何网图 / 图库 / AI 图站素材 / emoji 字体渲染** —— 每一颗像素都是本脚本
算出来的。emoji 只作为**清单里的键名**出现，不会被画进贴图。

## 为什么每张图要按「形状」来画（重要）

运行时的贴图是**用形状的判定多边形做遮罩**的（见 `render/shapeDraw.ts` 的
`createTexturedNode`：`sprite.mask = 判定轮廓`）。所以：

- 贴图的轮廓必须**盖住**判定轮廓，否则遮罩里会露出背景色的缺口；
- 贴图被遮罩裁出的**最终形状 = 判定轮廓**（所见即所判）；
- 因此本脚本给每一张贴图都用**该形状自己的多边形**（从 `core/shapes.ts` 移植的
  同一套几何）当轮廓 —— 西瓜画成圆、草莓画成心、香蕉画成月牙、披萨画成三角 …

贴图在画布里占 92%（四周留 8% 的均匀透明留白），清单里用 `scale: 1.1` 把这点
留白补回来 → 贴图与判定轮廓**齐平且略有富余** → 遮罩一裁，边缘干净无缺口。

## 用法

    python3 scripts/gen-textures.py              # 出图 + 写 data/textures.json
    python3 scripts/gen-textures.py --png-only   # 只出图（不写清单）
    python3 scripts/gen-textures.py --contact    # 额外出一张联络表（自检用）

依赖（**仅开发期**，不进游戏包、不进 bundle）：

    python3 -m pip install "pillow>=10" numpy

产物：

    public/textures/<id>.png     512×512 RGBA（透明底），单文件 ≤200KB
    data/textures.json           贴图清单（形状 id → 贴图）
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
from typing import Callable, Dict, List, Optional, Sequence, Tuple

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, "public", "textures")
MANIFEST_PATH = os.path.join(ROOT, "data", "textures.json")
LEVELS_PATH = os.path.join(ROOT, "data", "levels.json")

SIZE = 512          # 最终 PNG 边长
SS = 2              # 超采样倍数（1024 画 → 512 出）
CW = SIZE * SS      # 画布像素
FIT = 0.92          # 物体占画布的比例（其余 = 均匀透明留白）
RUNTIME_SCALE = 1.1  # 清单里的额外缩放（把留白补回来 → 与判定轮廓齐平）
MAX_BYTES = 200 * 1024

# ---------------------------------------------------------------- 灯光

def _n(v: Sequence[float]) -> np.ndarray:
    a = np.asarray(v, dtype=np.float64)
    return a / np.linalg.norm(a)


LIGHT = _n([-0.52, -0.60, 0.61])   # 主光：左上（屏幕坐标 y 向下 → 负 y = 上）
HALF = _n([LIGHT[0], LIGHT[1], LIGHT[2] + 1.0])  # 半程向量（视线 (0,0,1)）

KEY_COLOR = np.array([1.00, 0.97, 0.92])   # 主光偏暖白
RIM_COLOR = np.array([1.00, 0.80, 0.58])   # 右下环境反射（暖）
FILL_COLOR = np.array([0.62, 0.70, 0.86])  # 天空/环境补光（冷）


# ---------------------------------------------------------------- 噪声

def value_noise(shape: Tuple[int, int], cells: int, seed: int) -> np.ndarray:
    """双线性放大的值噪声（0..1）。"""
    rng = np.random.default_rng(seed)
    g = rng.random((cells + 1, cells + 1)).astype(np.float32)
    h, w = shape
    ys = np.linspace(0, cells, h, endpoint=False, dtype=np.float32)
    xs = np.linspace(0, cells, w, endpoint=False, dtype=np.float32)
    y0 = np.floor(ys).astype(np.int32)
    x0 = np.floor(xs).astype(np.int32)
    fy = (ys - y0)[:, None]
    fx = (xs - x0)[None, :]
    v00 = g[np.ix_(y0, x0)]
    v01 = g[np.ix_(y0, x0 + 1)]
    v10 = g[np.ix_(y0 + 1, x0)]
    v11 = g[np.ix_(y0 + 1, x0 + 1)]
    a = v00 * (1 - fx) + v01 * fx
    b = v10 * (1 - fx) + v11 * fx
    return (a * (1 - fy) + b * fy).astype(np.float32)


def fbm(shape: Tuple[int, int], cells: int, seed: int, octaves: int = 4) -> np.ndarray:
    """分形噪声（0..1）。"""
    out = np.zeros(shape, dtype=np.float32)
    amp, tot = 1.0, 0.0
    for o in range(octaves):
        out += amp * value_noise(shape, cells * (2 ** o), seed + o * 37)
        tot += amp
        amp *= 0.5
    return out / tot


def solid(half: np.ndarray, dist: np.ndarray, soft: float = 24.0) -> np.ndarray:
    """「半径 half、到中心距离 dist」的实心判定（0..1，边缘有一点点软）。"""
    return np.clip((half - dist) * soft, 0.0, 1.0)


def smoothstep(e0: float, e1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - e0) / (e1 - e0 + 1e-9), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


# ---------------------------------------------------------------- 形状多边形
# 与 `core/shapes.ts` 的同名函数一一对应（几何逐点对齐）。
# 这里的坐标是「设计稿坐标」，原点 = 形状包围盒左上角。

def _arc(cx: float, cy: float, r: float, a0: float, a1: float) -> List[Tuple[float, float]]:
    sweep = abs(a1 - a0)
    steps = max(8, int(math.ceil((sweep / (2 * math.pi)) * 48)))
    out = []
    for k in range(1, steps + 1):
        t = a0 + (a1 - a0) * k / steps
        out.append((cx + math.cos(t) * r, cy + math.sin(t) * r))
    return out


def poly_rect(w: float, h: float) -> List[Tuple[float, float]]:
    return [(0, 0), (w, 0), (w, h), (0, h)]


def poly_ellipse(w: float, h: float, sides: int = 64) -> List[Tuple[float, float]]:
    return [
        (w / 2 + (w / 2) * math.cos(2 * math.pi * k / sides),
         h / 2 + (h / 2) * math.sin(2 * math.pi * k / sides))
        for k in range(sides)
    ]


def poly_circle(w: float, h: float, sides: int = 64) -> List[Tuple[float, float]]:
    r = min(w, h) / 2
    return [
        (w / 2 + r * math.cos(2 * math.pi * k / sides),
         h / 2 + r * math.sin(2 * math.pi * k / sides))
        for k in range(sides)
    ]


def poly_triangle(w: float, h: float, inverted: bool = False) -> List[Tuple[float, float]]:
    cx = w / 2
    if inverted:
        return [(0, 0), (w, 0), (cx, h)]
    return [(cx, 0), (w, h), (0, h)]


def poly_trapezoid(w: float, h: float, top_inset: float, inverted: bool = False) -> List[Tuple[float, float]]:
    inset = min(top_inset, w / 2 - 1)
    y_wide = 0 if inverted else h
    y_narrow = h if inverted else 0
    return [(inset, y_narrow), (w - inset, y_narrow), (w, y_wide), (0, y_wide)]


def poly_pentagon(w: float, h: float) -> List[Tuple[float, float]]:
    cx, cy = w / 2, h / 2
    rx, ry = w / 1.902, h / 1.809
    return [
        (cx + math.cos(-math.pi / 2 + k * 2 * math.pi / 5) * rx,
         cy + math.sin(-math.pi / 2 + k * 2 * math.pi / 5) * ry)
        for k in range(5)
    ]


def poly_hexagon(w: float, h: float) -> List[Tuple[float, float]]:
    cx, cy = w / 2, h / 2
    rx, ry = w / 2, h / 1.732
    return [
        (cx + math.cos(k * math.pi / 3) * rx,
         cy + math.sin(k * math.pi / 3) * ry)
        for k in range(6)
    ]


def poly_heart(w: float, h: float) -> List[Tuple[float, float]]:
    n = 128
    raw = []
    for k in range(n):
        t = 2 * math.pi * k / n
        hx = 16 * math.sin(t) ** 3
        hy = (13 * math.cos(t) - 5 * math.cos(2 * t)
              - 2 * math.cos(3 * t) - math.cos(4 * t))
        raw.append((hx, hy))
    min_x = min(p[0] for p in raw)
    max_x = max(p[0] for p in raw)
    min_y = min(p[1] for p in raw)
    max_y = max(p[1] for p in raw)
    sx = w / (max_x - min_x)
    sy = h / (max_y - min_y)
    return [((p[0] - min_x) * sx, (max_y - p[1]) * sy) for p in raw]


def poly_crescent(w: float, h: float, thickness: float = 0.5) -> List[Tuple[float, float]]:
    cx, cy = w / 2, h / 2
    R = min(w, h) / 2
    tau = min(max(thickness, 0.25), 0.75)
    r = 0.8 * R
    d = (2 * tau - 0.2) * R
    a = (R * R + d * d - r * r) / (2 * d)
    hh = math.sqrt(max(R * R - a * a, 0.0))
    xj = cx - a
    top = (xj, cy - hh)
    bottom = (xj, cy + hh)
    out = [top]
    out += _arc(cx, cy, R, math.atan2(top[1] - cy, top[0] - cx),
                math.atan2(bottom[1] - cy, bottom[0] - cx))
    out.append(bottom)
    ci = cx - d
    out += _arc(ci, cy, r, math.atan2(bottom[1] - cy, bottom[0] - ci),
                math.atan2(top[1] - cy, top[0] - ci))
    return out


def poly_dumbbell(w: float, h: float, bar_ratio: float = 0.45) -> List[Tuple[float, float]]:
    cy = h / 2
    r = h / 2
    gap = max(w - 2 * r, 4.0)
    rho = min(max(bar_ratio, 0.3), 0.7)
    hb = rho * r
    max_s = max(gap / 2 - 4.0, 1.0)
    if math.sqrt(max(r * r - hb * hb, 0.0)) > max_s:
        hb = math.sqrt(max(r * r - max_s * max_s, 1.0))
    s = math.sqrt(max(r * r - hb * hb, 0.0))
    alpha = math.atan2(hb, s)
    cx_l, cx_r = r, w - r
    out = [(cx_l + s, cy - hb)]
    out += _arc(cx_l, cy, r, -alpha, alpha - 2 * math.pi)
    out.append((cx_r - s, cy + hb))
    out += _arc(cx_r, cy, r, math.pi - alpha, alpha - math.pi)
    return out


def poly_gourd(w: float, h: float, neck_ratio: float = 0.55) -> List[Tuple[float, float]]:
    cx = w / 2
    r_t = min(w * 0.34, h * 0.20)
    r_b = min(w * 0.44, h * 0.25)
    cy_t = r_t
    cy_b = h - r_b
    gap = cy_b - cy_t
    s_tcap = min(0.9 * r_t, (0.9 * gap * r_t) / (r_t + r_b))
    s_bcap = min(0.9 * r_b, (0.9 * gap * r_b) / (r_t + r_b))
    neck_lo = max(math.sqrt(max(r_t * r_t - s_tcap * s_tcap, 0.0)),
                  math.sqrt(max(r_b * r_b - s_bcap * s_bcap, 0.0)))
    neck = min(max(min(max(neck_ratio, 0.3), 0.8) * r_t, neck_lo), 0.8 * r_t)
    s_t = math.sqrt(max(r_t * r_t - neck * neck, 1.0))
    s_b = math.sqrt(max(r_b * r_b - neck * neck, 1.0))
    b_t = math.atan2(s_t, neck)
    b_b = math.atan2(s_b, neck)
    out = [(cx + neck, cy_t + s_t), (cx + neck, cy_b - s_b)]
    out += _arc(cx, cy_b, r_b, -b_b, math.pi + b_b)
    out.append((cx - neck, cy_t + s_t))
    out += _arc(cx, cy_t, r_t, math.pi - b_t, 2 * math.pi + b_t)
    return out


def poly_notch(w: float, h: float, depth: float, half_width: float) -> List[Tuple[float, float]]:
    cx = w / 2
    d = min(max(depth, 1.0), h - 1.0)
    hw = min(max(half_width, 1.0), w / 2 - 1.0)
    return [(0, 0), (cx - hw, 0), (cx, d), (cx + hw, 0), (w, 0), (w, h), (0, h)]


def shape_polygon(shape: Dict) -> List[Tuple[float, float]]:
    """形状配置 → 判定多边形（与 core/shapes.ts 的 shapePolygon 对齐）。"""
    t = shape["type"]
    w = float(shape["width"])
    h = float(shape["height"])
    if t in ("rect", "square"):
        return poly_rect(w, h)
    if t == "circle":
        return poly_circle(w, h)
    if t == "triangle":
        return poly_triangle(w, h, bool(shape.get("inverted")))
    if t == "trapezoid":
        inset = min(float(shape.get("topInset", round(w * 0.2))), w / 2 - 1)
        return poly_trapezoid(w, h, inset, bool(shape.get("inverted")))
    if t == "pentagon":
        return poly_pentagon(w, h)
    if t == "hexagon":
        return poly_hexagon(w, h)
    if t == "heart":
        return poly_heart(w, h)
    if t == "crescent":
        return poly_crescent(w, h, float(shape.get("thickness", 0.5)))
    if t == "dumbbell":
        return poly_dumbbell(w, h, float(shape.get("barRatio", 0.45)))
    if t == "gourd":
        return poly_gourd(w, h, float(shape.get("neckRatio", 0.55)))
    if t == "notch":
        return poly_notch(w, h, float(shape.get("depth", h * 0.3)),
                          float(shape.get("halfWidth", w * 0.2)))
    if t == "ellipse":            # 仅供「自由造型」素材用（游戏里没有这个形状）
        return poly_ellipse(w, h)
    raise ValueError(f"unknown shape type: {t}")


# ---------------------------------------------------------------- 画布

def _ellipse_pts(cx: float, cy: float, rx: float, ry: float, ang: float,
                 n: int = 18) -> List[Tuple[float, float]]:
    ca, sa = math.cos(ang), math.sin(ang)
    out = []
    for k in range(n):
        t = 2 * math.pi * k / n
        x, y = rx * math.cos(t), ry * math.sin(t)
        out.append((cx + x * ca - y * sa, cy + x * sa + y * ca))
    return out


def poly_mask(points: Sequence[Tuple[float, float]], scale: int = 2) -> np.ndarray:
    """多边形 → 抗锯齿 alpha（0..1）。"""
    img = Image.new("L", (CW * scale, CW * scale), 0)
    d = ImageDraw.Draw(img)
    d.polygon([(x * scale, y * scale) for x, y in points], fill=255)
    img = img.resize((CW, CW), Image.LANCZOS)
    return np.asarray(img, dtype=np.float32) / 255.0


def stamp_mask(polys: Sequence[Sequence[Tuple[float, float]]], scale: int = 2) -> np.ndarray:
    """若干多边形并集 → 抗锯齿 alpha（0..1）。"""
    img = Image.new("L", (CW * scale, CW * scale), 0)
    d = ImageDraw.Draw(img)
    for pts in polys:
        d.polygon([(x * scale, y * scale) for x, y in pts], fill=255)
    img = img.resize((CW, CW), Image.LANCZOS)
    return np.asarray(img, dtype=np.float32) / 255.0


class Sprite:
    """一张贴图的画布：形状 → 归一化坐标网格 + 轮廓遮罩。"""

    def __init__(self, shape: Dict):
        self.shape = shape
        self.w = float(shape["width"])
        self.h = float(shape["height"])
        # 设计稿 → 画布 的等比缩放（cover 口径：按包围盒长边铺满，再留 FIT 的白边）
        self.k = CW / max(self.w, self.h) * FIT
        poly = shape_polygon(shape)
        self.poly = [((x - self.w / 2) * self.k + CW / 2,
                      (y - self.h / 2) * self.k + CW / 2) for x, y in poly]
        xs = np.arange(CW, dtype=np.float32)
        X, Y = np.meshgrid(xs, xs)
        self.X = X
        self.Y = Y
        # 归一化坐标（0..1 = 形状包围盒）
        self.u = (X - CW / 2) / (self.w * self.k) + 0.5
        self.v = (Y - CW / 2) / (self.h * self.k) + 0.5
        self.mask = poly_mask(self.poly)

    def px(self, u: float, v: float) -> Tuple[float, float]:
        """归一化坐标 → 画布像素。"""
        return ((u - 0.5) * self.w * self.k + CW / 2,
                (v - 0.5) * self.h * self.k + CW / 2)

    def len_px(self, u_len: float) -> float:
        """归一化长度 → 画布像素。"""
        return u_len * self.w * self.k

    def des(self, u: np.ndarray, v: np.ndarray) -> Tuple[np.ndarray, np.ndarray]:
        """归一化坐标 → 设计稿坐标（以形状包围盒中心为原点）。"""
        return (u - 0.5) * self.w, (v - 0.5) * self.h


# ---------------------------------------------------------------- 着色

def _normals(height: np.ndarray, bump: float = 1.0) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    gy, gx = np.gradient(height)
    nx = -gx * bump * 900.0
    ny = -gy * bump * 900.0
    nz = np.ones_like(height)
    n = np.sqrt(nx * nx + ny * ny + nz * nz)
    return nx / n, ny / n, nz / n


def shade(albedo: np.ndarray, height: np.ndarray, *, bump: float = 1.0,
          detail: Optional[np.ndarray] = None, detail_bump: float = 0.0,
          spec: float = 0.34, shininess: float = 26.0,
          spec_color: Sequence[float] = KEY_COLOR,
          spec_mask: Optional[np.ndarray] = None,
          ambient: float = 0.44, key: float = 0.70,
          rim: float = 0.20, rim_color: Sequence[float] = RIM_COLOR,
          fill: float = 0.10, fill_color: Sequence[float] = FILL_COLOR,
          ao: Optional[np.ndarray] = None, ao_strength: float = 0.55) -> np.ndarray:
    """统一光照下的着色（所有物体共用 → 同一套美术语言）。"""
    nx, ny, nz = _normals(height, bump)
    if detail is not None and detail_bump > 0:
        dy, dx = np.gradient(detail)
        nx = nx - dx * detail_bump * 900.0
        ny = ny - dy * detail_bump * 900.0
        n = np.sqrt(nx * nx + ny * ny + nz * nz)
        nx, ny, nz = nx / n, ny / n, nz / n

    ndl = np.clip(nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2], 0.0, 1.0)
    ndh = np.clip(nx * HALF[0] + ny * HALF[1] + nz * HALF[2], 0.0, 1.0)
    sp = ndh ** shininess
    if spec_mask is not None:
        sp = sp * spec_mask

    # 右下环境反射：法线朝右下的一侧起边光
    rim_f = np.clip(1.0 - nz, 0.0, 1.0) ** 2.0 * np.clip(nx * 0.72 + ny * 0.72, 0.0, 1.0)
    # 左上冷补光（阴影侧的体积感）
    fill_f = np.clip(1.0 - ndl, 0.0, 1.0) ** 1.5 * np.clip(-(nx * 0.7 + ny * 0.7), 0.0, 1.0)

    col = albedo * (ambient + key * ndl)[..., None]
    col += sp[..., None] * (spec * np.asarray(spec_color))[None, None, :]
    col += rim_f[..., None] * (rim * np.asarray(rim_color))[None, None, :]
    col += fill_f[..., None] * (fill * np.asarray(fill_color))[None, None, :]
    if ao is not None:
        col *= (1.0 - ao_strength * (1.0 - ao))[..., None]
    return np.clip(col, 0.0, 1.0)


def edge_ao(mask: np.ndarray, radius: float = 0.055) -> np.ndarray:
    """边缘遮蔽（内侧一圈压暗 → 体积感）。"""
    img = Image.fromarray((np.clip(mask, 0, 1) * 255).astype(np.uint8), "L")
    img = img.filter(ImageFilter.GaussianBlur(radius=CW * radius))
    blurred = np.asarray(img, dtype=np.float32) / 255.0
    return np.clip((blurred - 0.30) / 0.70, 0.0, 1.0)


# ---------------------------------------------------------------- 产物

ArtResult = Tuple[np.ndarray, np.ndarray, Optional[np.ndarray], Optional[np.ndarray], Dict]


def render_sprite(sp: Sprite, art: Callable[[Sprite], ArtResult],
                  ao_radius: float = 0.055) -> Image.Image:
    albedo, height, alpha, spec_mask, opts = art(sp)
    ao = edge_ao(sp.mask, ao_radius)
    color = shade(albedo, height, ao=ao, **opts)
    a = sp.mask if alpha is None else np.clip(sp.mask * alpha, 0.0, 1.0)
    rgba = np.dstack([np.clip(color, 0, 1) * 255.0, a * 255.0]).astype(np.uint8)
    img = Image.fromarray(rgba, "RGBA").resize((SIZE, SIZE), Image.LANCZOS)
    return img


def add_contact_shadow(img: Image.Image, sp: Sprite, strength: float = 0.20) -> Image.Image:
    """底部柔和接触阴影（贴地、半透明；运行时会被判定轮廓裁掉，PNG 里保留质感）。"""
    shadow = Image.new("L", (SIZE, SIZE), 0)
    d = ImageDraw.Draw(shadow)
    cx = SIZE / 2
    w = sp.w * sp.k / SS
    h = sp.h * sp.k / SS
    cy = SIZE / 2 + h * 0.52
    d.ellipse([cx - w * 0.42, cy - h * 0.10, cx + w * 0.42, cy + h * 0.16], fill=255)
    shadow = shadow.filter(ImageFilter.GaussianBlur(radius=SIZE * 0.045))
    shadow = shadow.point(lambda v: int(v * strength))
    base = img.convert("RGBA")
    sh = Image.new("RGBA", (SIZE, SIZE), (26, 20, 16, 0))
    sh.putalpha(shadow)
    out = Image.alpha_composite(sh, base)
    return out


# ================================================================ 各种物体

def art_watermelon(sp: Sprite) -> ArtResult:
    """西瓜：切开的半个瓜 —— 深绿条纹外皮 + 放射状果肉层次。"""
    u, v = sp.u, sp.v
    dx, dy = u - 0.5, v - 0.5
    r = np.sqrt(dx * dx + dy * dy) / 0.5
    ang = np.arctan2(dy, dx)

    stripes = 0.5 + 0.5 * np.sin(ang * 6.0 + 0.9 * np.sin(r * 2.4))
    stripes = smoothstep(0.18, 0.82, stripes)
    deep = np.array([0.06, 0.19, 0.08])
    mid = np.array([0.19, 0.42, 0.14])
    skin = deep[None, None, :] * (1 - stripes[..., None]) + mid[None, None, :] * stripes[..., None]

    flesh_deep = np.array([0.90, 0.18, 0.22])
    flesh_light = np.array([0.99, 0.50, 0.46])
    t = np.clip(r / 0.80, 0, 1) ** 0.70
    flesh = flesh_deep[None, None, :] * (1 - t[..., None]) + flesh_light[None, None, :] * t[..., None]
    fiber = 0.5 + 0.5 * np.sin(ang * 18.0 + 1.6 * np.sin(r * 4.0))
    flesh = flesh * (0.96 + 0.07 * fiber[..., None])
    flesh += np.clip(1.0 - r * 1.9, 0, 1)[..., None] * np.array([0.06, 0.04, 0.02])

    edge = np.clip(1.0 - np.abs(r - 0.80) / 0.045, 0, 1)
    skin = skin * (1 - edge[..., None]) + np.array([0.60, 0.76, 0.36])[None, None, :] * edge[..., None]

    albedo = np.where((r < 0.80)[..., None], flesh, skin)
    height = np.sqrt(np.clip(1.0 - r * r, 0, 1)) * 0.26
    gloss = np.clip(1.0 - np.abs(r - 0.45) / 0.42, 0, 1) ** 2
    return albedo, height, None, None, dict(
        spec=0.30, shininess=18.0, spec_mask=gloss, bump=1.0, ao_strength=0.5)


def art_toast(sp: Sprite) -> ArtResult:
    """吐司（第 1 关 mvp-rect-01）：**一片烤面包**，读词必须落在「吐司 / 面包片」。

    第八轮口径（主人实看打回，读词=「带毛边的羊皮纸」）。纸读感的三个来源全删：
    - **不规则深褐细边（deckled edge）** → 四边**等宽、平直、无 fbm 抖动**的焦糖脆边
      （宽 = 画幅 6.5%，四边同宽，色 0.72/0.45/0.14），内边界一条 2px 深线；
    - **上下明暗渐变** → 面包心**完全均匀**浅黄 0.93/0.85/0.62：高度场全平、
      ao_strength=0、spec=0，并且**关掉本张的接触阴影**（素材表里 `shadow=0.0` ——
      贴图底部的阴影会渗进可见区，变成下暗上亮）；
    - **斜向亮带** → 一条都不画。

    气孔：细密不规则（出图直径 2~5px 的随机椭圆，随机位置 + 最小间距），色
    0.80/0.66/0.38 —— 拒绝等距大圆孔（那是海绵 / 奶酪）。

    可见带：矩形关 fit=cover + scale 1.1 → 贴图只露出**形状包围盒**那一块
    （画布 v∈[0.20,0.80]、u∈[0.045,0.955]，正好就是包围盒本身），盒外被判定轮廓
    裁掉 —— 所以脆边贴着包围盒四边**向内**画，盒外也铺脆边色（防止遮罩边缘露底）。
    """
    X, Y = sp.X, sp.Y
    half_w = sp.w * sp.k / 2.0
    half_h = sp.h * sp.k / 2.0
    x0, x1 = CW / 2.0 - half_w, CW / 2.0 + half_w
    y0, y1 = CW / 2.0 - half_h, CW / 2.0 + half_h
    # 到包围盒四边的距离（画布像素；盒内为正、盒外为负）→ 四边等宽的矩形环
    d_edge = np.minimum(np.minimum(X - x0, x1 - X), np.minimum(Y - y0, y1 - Y))

    crust_w = 0.065 * CW      # 脆边宽 = 画幅 6.5%（四边同宽，运行时约 33px）
    line_w = 4.0              # 内边界深线 = 画布 4px → 出图 2px

    crumb = np.array([0.93, 0.85, 0.62])
    crust = np.array([0.72, 0.45, 0.14])
    line = np.array([0.50, 0.28, 0.08])
    pore_c = np.array([0.80, 0.66, 0.38])

    # 面包心：均匀浅黄（零渐变 / 零斑驳）
    albedo = np.tile(crumb, (CW, CW, 1))

    # 气孔：细密不规则（出图直径 2~5px = 画布半径 2~5px 的随机椭圆），随机分布
    # 尺寸偏态（多数小孔、少数大孔）+ 深浅两档 + 随机朝向 → 面包心质感，不是等距圆孔
    rng = np.random.default_rng(2026)
    strong: List[List[Tuple[float, float]]] = []
    faint: List[List[Tuple[float, float]]] = []
    centers: List[Tuple[float, float]] = []
    tries = 0
    while len(strong) + len(faint) < 900 and tries < 60000:
        tries += 1
        px_ = rng.uniform(x0 + crust_w + 8.0, x1 - crust_w - 8.0)
        py_ = rng.uniform(y0 + crust_w + 8.0, y1 - crust_w - 8.0)
        if any((px_ - cx_) ** 2 + (py_ - cy_) ** 2 < 49.0 for cx_, cy_ in centers):
            continue
        centers.append((px_, py_))
        rx = 2.0 + 3.0 * rng.random() ** 2.2
        ry = rx * rng.uniform(0.55, 1.0)
        poly = _ellipse_pts(px_, py_, rx, ry, rng.uniform(0.0, math.pi))
        (strong if rng.random() < 0.6 else faint).append(poly)
    pore = np.clip(stamp_mask(strong) + 0.6 * stamp_mask(faint), 0.0, 1.0)
    albedo = albedo * (1 - pore[..., None]) + pore_c[None, None, :] * pore[..., None]

    # 脆边：平直等宽（无 fbm 抖动）+ 内边界深线
    crust_m = np.clip((crust_w - d_edge) / 1.5, 0.0, 1.0)
    albedo = albedo * (1 - crust_m[..., None]) + crust[None, None, :] * crust_m[..., None]
    line_m = np.clip((line_w / 2.0 - np.abs(d_edge - crust_w)) / 1.0, 0.0, 1.0)
    albedo = albedo * (1 - line_m[..., None]) + line[None, None, :] * line_m[..., None]

    # 全平光照：出图颜色 = 上面给的口径色（零渐变 / 零亮带 / 零纸卷阴影）
    height = np.zeros((CW, CW), dtype=np.float32)
    return albedo, height, None, None, dict(
        spec=0.0, shininess=1.0, ambient=1.0, key=0.0, rim=0.0, fill=0.0,
        ao_strength=0.0, bump=1.0)


def art_waffle(sp: Sprite) -> ArtResult:
    """华夫饼（正方形，六个方形关共用）：**一块格子华夫饼**，不是发光瓷砖面板。

    第四轮口径（队长实看打回）：
    - 坑用**超椭圆（圆角方形）距离场**，不用方形 distance 场 + 高度场交叉
      （那会在每格里算出对角三角切面 → 玻璃面板感）；
    - 坑内暗但不是纯黑；坑里积**琥珀糖浆**（带小高光）；
    - 黄油保留，高光强度减半；整体 **spec ≤ 0.15**、ao 轻 → 去掉辉光/玻璃感。
    """
    u, v = sp.u, sp.v

    # 饼面铺满
    dough = np.array([0.87, 0.64, 0.31])
    albedo = np.tile(dough, (CW, CW, 1))
    albedo = albedo * (0.95 + 0.09 * fbm((CW, CW), 26, 29)[..., None])

    # 3×3 圆角方形凹坑（超椭圆距离场）
    cells = 3
    cell_u = (u * cells) % 1.0
    cell_v = (v * cells) % 1.0
    du = np.abs(cell_u - 0.5) * 2.0
    dv = np.abs(cell_v - 0.5) * 2.0
    n_pow = 4.0
    d = (du ** n_pow + dv ** n_pow) ** (1.0 / n_pow)
    pit = np.clip((0.90 - d) / 0.10, 0, 1)
    pit_col = np.array([0.58, 0.39, 0.18])
    albedo = albedo * (1 - 0.60 * pit[..., None]) + pit_col[None, None, :] * (0.60 * pit[..., None])

    # 糖浆：坑里积的琥珀糖浆（低洼处 + 不规则边缘）
    syrup = pit * np.clip(1.2 - 0.8 * d, 0, 1) * smoothstep(0.45, 0.75, fbm((CW, CW), 7, 71))
    albedo = albedo * (1 - 0.55 * syrup[..., None]) + np.array([0.60, 0.31, 0.09])[None, None, :] * (0.55 * syrup[..., None])

    # 焦黄饼边
    edge = np.minimum(np.minimum(u, 1 - u), np.minimum(v, 1 - v))
    crust = np.clip((0.07 - edge) / 0.02, 0, 1)
    albedo = albedo * (1 - 0.55 * crust[..., None]) + np.array([0.56, 0.33, 0.13])[None, None, :] * (0.55 * crust[..., None])

    # 融化黄油（高光强度减半）
    butter = np.clip(1.0 - np.maximum(np.abs(u - 0.66) / 0.14, np.abs(v - 0.24) / 0.12), 0, 1)
    albedo = albedo * (1 - butter[..., None]) + np.array([0.99, 0.88, 0.42])[None, None, :] * butter[..., None]

    # 体积：坑低格条高
    height = 0.20 * (1 - pit) + 0.05 * butter
    gloss = syrup * 0.35 + butter * 0.18
    return albedo, height, None, None, dict(
        spec=0.14, shininess=20.0, spec_mask=np.clip(gloss, 0, 1), ao_strength=0.32)


def art_orange(sp: Sprite) -> ArtResult:
    """橙子（自由造型 · 圆形）：**整颗带蒂带叶的橙子**。

    阶段 3 口径：橙子不再挂在矩形关卡上（矩形 = 几何块），改为自由造型备用素材。
    可辨特征：圆润球体 / 深橙皮 / 顶部蒂 / 绿叶 / 表皮细点。
    """
    u, v = sp.u, sp.v
    dx, dy = (u - 0.5) * 2.0, (v - 0.5) * 2.0
    rad = np.sqrt(dx * dx + dy * dy)
    depth = np.sqrt(np.clip(1.0 - rad * rad, 0, 1))

    base = np.array([0.97, 0.55, 0.12])
    deep = np.array([0.78, 0.33, 0.05])
    grad = np.clip(rad * 0.95, 0, 1)
    albedo = base[None, None, :] * (1 - grad[..., None]) + deep[None, None, :] * grad[..., None]
    albedo = albedo * (0.90 + 0.16 * depth[..., None])

    # 表皮细点（柑橘的油胞）
    pores = smoothstep(0.82, 0.95, value_noise((CW, CW), 84, 71))
    albedo = albedo * (1 - 0.10 * pores[..., None])

    # 顶部蒂 + 一片绿叶
    stem_c = sp.px(0.5, 0.085)
    stem = stamp_mask([_ellipse_pts(stem_c[0], stem_c[1], sp.len_px(0.022), sp.len_px(0.030), 0.0)])
    stem_col = np.array([0.42, 0.30, 0.14])
    albedo = albedo * (1 - stem[..., None]) + stem_col[None, None, :] * stem[..., None]

    leaf_c = sp.px(0.585, 0.135)
    leaf = stamp_mask([_ellipse_pts(leaf_c[0], leaf_c[1], sp.len_px(0.070), sp.len_px(0.030), -0.45)])
    leaf_col = np.array([0.28, 0.56, 0.22])
    albedo = albedo * (1 - leaf[..., None]) + leaf_col[None, None, :] * leaf[..., None]

    # 轮廓深描边（贴着圆形轮廓）
    rim = np.clip((1.0 - rad) / 0.035, 0, 1)
    albedo = albedo * (1 - 0.55 * rim[..., None]) + np.array([0.55, 0.24, 0.05])[None, None, :] * (0.55 * rim[..., None])

    height = depth * 0.30 + 0.05 * leaf
    gloss = np.clip(1.0 - np.sqrt(((u - 0.36) / 0.24) ** 2 + ((v - 0.34) / 0.20) ** 2), 0, 1) ** 2
    return albedo, height, None, None, dict(
        spec=0.44, shininess=38.0, spec_mask=gloss, ao_strength=0.55)


def art_strawberry(sp: Sprite) -> ArtResult:
    """草莓（心形）：红果肉 + 籽 + 顶部绿萼。"""
    u, v = sp.u, sp.v
    dx, dy = u - 0.5, v - 0.5
    rad = np.sqrt(dx * dx + dy * dy)

    deep = np.array([0.84, 0.13, 0.22])
    light = np.array([0.99, 0.42, 0.40])
    grad = np.clip(np.sqrt(((u - 0.42) / 0.62) ** 2 + ((v - 0.40) / 0.70) ** 2), 0, 1)
    albedo = light[None, None, :] * (1 - grad[..., None]) + deep[None, None, :] * grad[..., None]
    albedo *= (0.94 + 0.10 * fbm((CW, CW), 26, 5)[..., None])

    # 籽：沿心形排布的小点（浅黄尖端 + 暗色根部）
    seed_polys: List[List[Tuple[float, float]]] = []
    rows = 9
    for i in range(rows):
        fy = 0.16 + i * 0.082
        for j in range(-6, 7):
            fx = 0.5 + j * 0.082 + (0.041 if i % 2 else 0.0)
            if not (0.06 < fx < 0.94):
                continue
            if not (0.06 < fy < 0.93):
                continue
            # 心形内部判定（近似）
            nx_ = (fx - 0.5) / 0.47
            ny_ = (fy - 0.52) / 0.46
            if (nx_ * nx_ + ny_ * ny_) > 1.0:
                continue
            if ny_ > 0 and abs(nx_) < 0.35:
                continue
            px_, py_ = sp.px(fx, fy)
            seed_polys.append(_ellipse_pts(px_, py_, sp.len_px(0.0085), sp.len_px(0.014),
                                           math.radians(6)))
    seeds = stamp_mask(seed_polys)
    albedo = albedo * (1 - 0.45 * seeds[..., None]) + np.array([0.98, 0.86, 0.52])[None, None, :] * (0.45 * seeds[..., None])

    # 绿萼：心形顶部的凹口处放叶
    leaf_polys = []
    cx0, cy0 = sp.px(0.5, 0.115)
    for k, ang in enumerate((-118, -95, -72, -50, -30)):
        a = math.radians(ang)
        ln = sp.len_px(0.10)
        tip = (cx0 + math.cos(a) * ln, cy0 + math.sin(a) * ln)
        leaf_polys.append([(cx0, cy0), tip,
                           (tip[0] + math.cos(a + 1.2) * sp.len_px(0.022),
                            tip[1] + math.sin(a + 1.2) * sp.len_px(0.022)),
                           (cx0 + math.cos(a + 1.6) * sp.len_px(0.03),
                            cy0 + math.sin(a + 1.6) * sp.len_px(0.03))])
    leaves = stamp_mask(leaf_polys)
    albedo = albedo * (1 - leaves[..., None]) + np.array([0.34, 0.62, 0.22])[None, None, :] * leaves[..., None]

    height = np.sqrt(np.clip(1.0 - (rad / 0.52) ** 2, 0, 1)) * 0.26
    gloss = np.clip(1.0 - np.sqrt(((u - 0.36) / 0.26) ** 2 + ((v - 0.34) / 0.20) ** 2), 0, 1) ** 2
    return albedo, height, None, None, dict(
        spec=0.40, shininess=40.0, spec_mask=gloss, ao_strength=0.55)


def art_banana(sp: Sprite) -> ArtResult:
    """香蕉（月牙轮廓）：**一根香蕉**，不是月牙 / 月亮 / 金属 / 金币。

    第六轮口径（队长实看打回，读词=「金色月牙，光滑、硬、无梗无蒂、无果皮纹」）：
    - **两端褐端按真尖端定位**（不再按外圆弧长）：用 core/shapes.ts crescentPoly 的两个交点
      （外圆与内圆交点 xj = cx − a，y = cy ∓ hh；thickness=0.45 → a≈97.1, hh≈127.2）
      得到尖端贴图坐标，再从每个尖端向内延伸 **16% 的可见轮廓长**（≈80~95 设计像素），
      末端羽化收口 → 画面里能明确看到**上下各一块褐端**（上一版染在胖侧，实拍一个褐点都没有）；
    - 上尖端沿外法线加一段**深褐短果柄**（≈ 尖端到褐端长度的一半）；
    - **果皮纹**：5~6 条随弧长弯曲的深黄细棱线（绕内圆的等值线 → 沿月牙长度弯曲），
      对比 0.10~0.14，线宽 2~3px；
    - 皮色 (0.95,0.78,0.20)，白高光 ≤0.04（金属反光压到 0.02）。
    """
    u, v = sp.u, sp.v
    w, h = sp.w, sp.h
    # 内圆参数（与 core/shapes.ts 的 crescentPoly 一致）
    R = min(w, h) / 2
    tau = min(max(float(sp.shape.get("thickness", 0.5)), 0.25), 0.75)
    r = 0.8 * R
    d = (2 * tau - 0.2) * R
    a = (R * R + d * d - r * r) / (2 * d)
    hh = math.sqrt(max(R * R - a * a, 0.0))
    dx, dy = sp.des(u, v)
    dist_in = np.sqrt((dx + d) ** 2 + dy ** 2)            # 到内圆圆心
    dist_out = np.sqrt(dx ** 2 + dy ** 2)                 # 到外圆圆心（弯轴）
    thick = np.clip((dist_in - r) / (R - r + 1e-6), 0, 1)  # 0 = 内侧, 1 = 外侧

    # 皮色：饱和香蕉黄（内侧略暗）
    yellow = np.array([0.95, 0.78, 0.20])
    inner_y = np.array([0.86, 0.68, 0.15])
    albedo = inner_y[None, None, :] * (1 - thick[..., None]) + yellow[None, None, :] * thick[..., None]

    # 真尖端（设计坐标 → 贴图归一化）
    tip_top = ((-a) / w, (-hh) / h)      # 相对贴图中心
    tip_bot = ((-a) / w, (hh) / h)
    u_tip, v_top = 0.5 + tip_top[0], 0.5 + tip_top[1]
    _, v_bot = 0.5 + tip_bot[0], 0.5 + tip_bot[1]

    # 果皮纹：5~6 条绕内圆的等值线（沿月牙长度弯曲），对比 0.12，线宽 ≈2.5px
    line_px = 2.5
    ridge_lines = np.zeros_like(u)
    for k in range(6):
        lvl = r + (0.14 + 0.145 * k) * (R - r)
        ridge_lines = np.maximum(ridge_lines, np.clip(1.0 - np.abs(dist_in - lvl) / line_px, 0, 1))
    ridge_lines = ridge_lines * 0.12
    albedo = albedo * (1 - ridge_lines[..., None]) + np.array([0.82, 0.64, 0.13])[None, None, :] * ridge_lines[..., None]

    # 两端褐端：到最近尖端的欧氏距离（设计像素）< 16% 可见轮廓长，末端羽化
    dist_top = np.sqrt(((u - u_tip) * w) ** 2 + ((v - v_top) * h) ** 2)
    dist_bot = np.sqrt(((u - u_tip) * w) ** 2 + ((v - v_bot) * h) ** 2)
    d_tip = np.minimum(dist_top, dist_bot)
    end_len = 0.16 * math.pi * R        # 16% 外弧（≈可见轮廓主体）长度
    ends = np.clip((end_len * 1.15 - d_tip) / (end_len * 0.45), 0, 1)
    albedo = albedo * (1 - 0.94 * ends[..., None]) + np.array([0.34, 0.20, 0.07])[None, None, :] * (0.94 * ends[..., None])

    # 上尖端短深褐果柄：沿外法线（左上）从尖端外伸 ≈ end_len/2
    nx, ny = -a / R, -hh / R
    ux_px, uy_px = sp.px(u, v)
    seg = np.zeros_like(u)
    steps = 26
    for i in range(steps + 1):
        t = i / steps
        px_des = -a + nx * t * (end_len * 0.5)
        py_des = -hh + ny * t * (end_len * 0.5)
        rad = 5.5 * (1.0 - 0.35 * t)
        px0, py0 = sp.px(0.5 + px_des / w, 0.5 + py_des / h)
        seg = np.maximum(seg, np.clip(1.0 - np.sqrt((ux_px - px0) ** 2 + (uy_px - py0) ** 2) / rad, 0, 1))
    albedo = albedo * (1 - 0.92 * seg[..., None]) + np.array([0.20, 0.13, 0.05])[None, None, :] * (0.92 * seg[..., None])

    # 糖斑：32 个大小不均的小褐斑（只在月牙内部）
    rng = np.random.default_rng(91)
    spots = []
    for _ in range(32):
        cu = 0.20 + rng.random() * 0.60
        cv = 0.18 + rng.random() * 0.64
        cdx = (cu - 0.5) * w
        cdy = (cv - 0.5) * h
        if not (r + 2 < math.hypot(cdx + d, cdy) < R - 3):
            continue
        px0, py0 = sp.px(cu, cv)
        rad = 0.005 + rng.random() * 0.010
        rx = sp.len_px(rad)
        ry = rx * (0.6 + rng.random() * 0.5)
        spots.append(_ellipse_pts(px0, py0, rx, ry, rng.random() * math.pi))
    spot_mask = stamp_mask(spots) if spots else np.zeros_like(u)
    albedo = albedo * (1 - 0.45 * spot_mask[..., None]) + np.array([0.52, 0.34, 0.11])[None, None, :] * (0.45 * spot_mask[..., None])

    # 蜡质反光：白高光 ≤0.02（去金属感）
    gloss = np.clip(1.0 - np.abs(dist_out - R * 0.92) / (R * 0.08), 0, 1) ** 2
    albedo = np.clip(albedo + gloss[..., None] * np.array([0.02, 0.018, 0.010])[None, None, :], 0, 1)

    height = thick * 0.22 + 0.03 * ridge_lines / 0.12 + 0.02 * spot_mask
    return albedo, height, None, None, dict(
        spec=0.16, shininess=22.0, spec_mask=gloss * 0.35, ao_strength=0.5)


def art_pumpkin(sp: Sprite) -> ArtResult:
    """葫芦（ch3-06「转葫芦」，gourd 轮廓）：**整块贴图 = 一只系红绳的葫芦**。

    第八轮口径（主人实看打回，读词=「木纹哑铃」）。哑铃读感的两个来源：
    - **竖向深棱 / 木纹** → 全删；改**黄绿光滑瓜皮**（上 0.78/0.84/0.45 → 下
      0.62/0.72/0.34），只留极淡纵向浅纹（对比 ≤0.08）；
    - **两球哑铃轮廓**（形状锁死改不了）→ 用**腰部红绳 + 小结 + 两条飘带**打断
      （葫芦最强识别线索）；高度场做成**连续瓜身**（上球 / 腰 / 下球平滑并集，
      腰上不留折痕），柔光只给一条贯穿上下的带（不是两球各一个高光）。

    顶部小褐蒂 + 一片小叶：都画在**判定轮廓内**（上球顶端就是包围盒顶边，
    画到轮廓外会被遮罩裁掉）。alpha 语义不变（= 判定轮廓），neckRatio 不动。
    """
    u, v = sp.u, sp.v
    w, h = sp.w, sp.h
    r_t = min(w * 0.34, h * 0.20)
    r_b = min(w * 0.44, h * 0.25)
    cy_t, cy_b = r_t, h - r_b
    # 腰的半宽：与 poly_gourd 同一套几何（贴图与判定轮廓逐点对齐）
    neck_ratio = float(sp.shape.get("neckRatio", 0.55))
    gap = cy_b - cy_t
    s_tcap = min(0.9 * r_t, (0.9 * gap * r_t) / (r_t + r_b))
    s_bcap = min(0.9 * r_b, (0.9 * gap * r_b) / (r_t + r_b))
    neck_lo = max(math.sqrt(max(r_t * r_t - s_tcap * s_tcap, 0.0)),
                  math.sqrt(max(r_b * r_b - s_bcap * s_bcap, 0.0)))
    neck = min(max(min(max(neck_ratio, 0.3), 0.8) * r_t, neck_lo), 0.8 * r_t)

    dx, dy = sp.des(u, v)
    y_des = dy + h / 2.0
    # 瓜身深度（设计稿像素）：上球 / 下球 / 腰（圆柱，只在两球心之间，软窗口进出）
    z_t = np.sqrt(np.clip(r_t * r_t - dx * dx - (dy + (h / 2.0 - r_t)) ** 2, 0.0, None))
    z_b = np.sqrt(np.clip(r_b * r_b - dx * dx - (dy - (h / 2.0 - r_b)) ** 2, 0.0, None))
    in_neck = smoothstep(cy_t - 14.0, cy_t + 14.0, y_des) * (1.0 - smoothstep(cy_b - 14.0, cy_b + 14.0, y_des))
    z_n = np.sqrt(np.clip(neck * neck - dx * dx, 0.0, None)) * in_neck
    p = 6.0
    body = (z_t ** p + z_b ** p + z_n ** p) ** (1.0 / p)     # 平滑并集 → 一只瓜，不是两个球
    height = (body / max(r_b, 1e-6) * 0.30).astype(np.float32)

    # 瓜皮：黄绿光滑，上浅下深
    top_c = np.array([0.78, 0.84, 0.45])
    bot_c = np.array([0.62, 0.72, 0.34])
    grad = np.clip(v, 0.0, 1.0)[..., None]
    albedo = top_c[None, None, :] * (1 - grad) + bot_c[None, None, :] * grad
    # 极淡纵向浅纹（对比 ≤0.08）—— 拒绝木纹读感
    warp = fbm((CW, CW), 6, 91) * 0.05
    streak = np.cos((u + warp) * 2.0 * math.pi * 9.0)
    albedo = albedo * (1.0 + 0.035 * streak[..., None])
    albedo = albedo * (0.99 + 0.02 * fbm((CW, CW), 14, 57)[..., None])

    # ---------------- 腰部红绳（葫芦最强识别线索）
    cord_c = np.array([0.80, 0.16, 0.14])
    cord_dark = np.array([0.62, 0.10, 0.10])
    v_cord = 0.44
    half_t = 0.025
    cord = np.clip((half_t - np.abs(v - v_cord)) / 0.004, 0.0, 1.0)
    lower = np.clip((v - v_cord) / half_t, 0.0, 1.0)[..., None]
    cord_col = cord_c[None, None, :] * (1 - 0.45 * lower) + cord_dark[None, None, :] * (0.45 * lower)
    albedo = albedo * (1 - cord[..., None]) + cord_col * cord[..., None]
    # 绳上缘一道浅高光（圆的绳，不是平涂的条）
    hi = np.clip(1.0 - np.abs(v - (v_cord - half_t * 0.55)) / 0.006, 0.0, 1.0) * cord
    albedo = albedo * (1 - 0.30 * hi[..., None]) + np.array([0.95, 0.42, 0.36])[None, None, :] * (0.30 * hi[..., None])
    # 绳在瓜皮上的投影
    under = np.clip(1.0 - np.abs(v - (v_cord + half_t + 0.014)) / 0.016, 0.0, 1.0) * (1 - cord)
    albedo = albedo * (1 - 0.22 * under[..., None])

    # ---------------- 小结 + 两条飘带
    def _ribbon(p0: Tuple[float, float], p1: Tuple[float, float], p2: Tuple[float, float],
                w0: float, w1: float, n: int = 26) -> List[Tuple[float, float]]:
        """二次贝塞尔飘带：中心线两侧按宽度偏移成多边形，末端燕尾。"""
        left: List[Tuple[float, float]] = []
        right: List[Tuple[float, float]] = []
        end = (0.0, 0.0, 0.0, 0.0, 0.0)
        for i in range(n + 1):
            t = i / n
            x = (1 - t) ** 2 * p0[0] + 2 * (1 - t) * t * p1[0] + t * t * p2[0]
            y = (1 - t) ** 2 * p0[1] + 2 * (1 - t) * t * p1[1] + t * t * p2[1]
            tx = 2 * (1 - t) * (p1[0] - p0[0]) + 2 * t * (p2[0] - p1[0])
            ty = 2 * (1 - t) * (p1[1] - p0[1]) + 2 * t * (p2[1] - p1[1])
            ln = math.hypot(tx, ty) or 1.0
            nx_, ny_ = -ty / ln, tx / ln
            hw = (w0 + (w1 - w0) * t) / 2.0
            left.append((x + nx_ * hw, y + ny_ * hw))
            right.append((x - nx_ * hw, y - ny_ * hw))
            end = (x, y, tx / ln, ty / ln, hw)
        ex, ey, etx, ety, ehw = end
        notch = (ex - etx * ehw * 1.8, ey - ety * ehw * 1.8)
        return [sp.px(a, b) for a, b in (left + [notch] + right[::-1])]

    rib_a = _ribbon((0.568, v_cord + 0.012), (0.640, 0.560), (0.672, 0.700), 0.024, 0.036)
    rib_b = _ribbon((0.552, v_cord + 0.012), (0.490, 0.575), (0.448, 0.690), 0.024, 0.036)
    knot = _ellipse_pts(*sp.px(0.560, v_cord), sp.len_px(0.034), sp.len_px(0.040), 0.0, n=40)
    rib_m = stamp_mask([rib_a, rib_b, knot])
    # 飘带在瓜皮上的投影（右下偏移）
    sh_m = stamp_mask([[(x + 5.0, y + 6.0) for x, y in poly] for poly in (rib_a, rib_b, knot)])
    albedo = albedo * (1 - 0.22 * (sh_m * (1 - rib_m))[..., None])
    albedo = albedo * (1 - stamp_mask([rib_b])[..., None]) + np.array([0.72, 0.13, 0.12])[None, None, :] * stamp_mask([rib_b])[..., None]
    albedo = albedo * (1 - stamp_mask([rib_a])[..., None]) + cord_c[None, None, :] * stamp_mask([rib_a])[..., None]
    knot_m = stamp_mask([knot])
    albedo = albedo * (1 - knot_m[..., None]) + np.array([0.86, 0.20, 0.17])[None, None, :] * knot_m[..., None]
    knot_hi = stamp_mask([_ellipse_pts(*sp.px(0.548, v_cord - 0.012), sp.len_px(0.012), sp.len_px(0.010), 0.0, n=24)])
    albedo = albedo * (1 - 0.45 * knot_hi[..., None]) + np.array([0.98, 0.52, 0.46])[None, None, :] * (0.45 * knot_hi[..., None])

    # ---------------- 顶部小褐蒂（画在判定轮廓内：上球顶端 = 包围盒顶边）
    stem_v0, stem_v1 = 0.018, 0.120
    sv = np.clip((v - stem_v0) / (stem_v1 - stem_v0), 0.0, 1.0)
    cu = 0.5 + 0.016 * (1.0 - sv) ** 2           # 蒂尖向右弯
    sw = 0.017 + 0.016 * sv                       # 越往下越粗
    cap_h = 0.022                                 # 顶端圆头
    cap = np.sqrt(np.clip(1.0 - ((stem_v0 + cap_h - v) / cap_h) ** 2, 0.0, 1.0))
    sw_eff = np.where(v < stem_v0 + cap_h, sw * cap, sw)
    stem = np.clip((sw_eff - np.abs(u - cu)) / 0.005, 0.0, 1.0) \
        * np.clip((v - stem_v0) / 0.004, 0.0, 1.0) * np.clip((stem_v1 - v) / 0.008, 0.0, 1.0)
    albedo = albedo * (1 - stem[..., None]) + np.array([0.45, 0.30, 0.14])[None, None, :] * stem[..., None]
    stem_lit = stem * np.clip(1.0 - np.abs(u - (cu - sw * 0.45)) / (sw * 0.55), 0.0, 1.0)
    albedo = albedo * (1 - 0.35 * stem_lit[..., None]) + np.array([0.62, 0.45, 0.24])[None, None, :] * (0.35 * stem_lit[..., None])
    collar = stem * np.clip(1.0 - np.abs(v - (stem_v1 - 0.010)) / 0.012, 0.0, 1.0)   # 蒂根压暗
    albedo = albedo * (1 - 0.35 * collar[..., None])

    # ---------------- 一片小叶（带一条叶脉）
    leaf_c = (0.590, 0.118)
    leaf = stamp_mask([_ellipse_pts(*sp.px(*leaf_c), sp.len_px(0.062), sp.len_px(0.032), -0.5, n=40)])
    albedo = albedo * (1 - leaf[..., None]) + np.array([0.34, 0.60, 0.22])[None, None, :] * leaf[..., None]
    lcx, lcy = (leaf_c[0] - 0.5) * w, (leaf_c[1] - 0.5) * h
    lax, lay = math.cos(-0.5), math.sin(-0.5)
    across = -(dx - lcx) * lay + (dy - lcy) * lax
    along = (dx - lcx) * lax + (dy - lcy) * lay
    vein = np.clip(1.0 - np.abs(across) / 2.2, 0.0, 1.0) \
        * np.clip((0.050 * w - np.abs(along)) / 2.0, 0.0, 1.0) * leaf
    albedo = albedo * (1 - 0.45 * vein[..., None]) + np.array([0.62, 0.82, 0.40])[None, None, :] * (0.45 * vein[..., None])

    # 一条贯穿上下的柔光带（连续瓜身；拒绝「两球各一个高光」）
    sheen = np.clip(1.0 - np.abs(u - 0.40) / 0.10, 0.0, 1.0) ** 2 \
        * np.clip(1.0 - np.abs(v - 0.50) / 0.48, 0.0, 1.0)
    albedo = albedo * (1.0 + 0.05 * sheen[..., None])
    return albedo, height, None, None, dict(
        spec=0.14, shininess=16.0, spec_mask=sheen, ao_strength=0.45)


def art_donut(sp: Sprite) -> ArtResult:
    """甜甜圈（圆形，中间有洞）：金黄面团 + 粉色糖霜 + 彩针。"""
    u, v = sp.u, sp.v
    dx, dy = u - 0.5, v - 0.5
    rad = np.sqrt(dx * dx + dy * dy)

    dough = np.array([0.80, 0.55, 0.27])
    deep = np.array([0.60, 0.36, 0.15])
    albedo = dough[None, None, :] * (1 - (0.5 * np.clip(1 - rad / 0.5, 0, 1))[..., None]) \
        + deep[None, None, :] * (0.5 * np.clip(1 - rad / 0.5, 0, 1))[..., None]
    albedo *= (0.92 + 0.14 * fbm((CW, CW), 34, 61)[..., None])

    # 糖霜：上半部覆盖，下缘呈波浪滴落
    wave = 0.06 * np.sin(u * 22.0) + 0.03 * np.sin(u * 41.0 + 1.0)
    glaze_line = 0.44 + wave
    glaze = np.clip((glaze_line - v) / 0.06, 0, 1) * np.clip((rad < 0.47).astype(float), 0, 1)
    glaze_col = np.array([0.97, 0.55, 0.68])
    albedo = albedo * (1 - glaze[..., None]) + glaze_col[None, None, :] * glaze[..., None]

    # 彩针
    sprink: List[List[Tuple[float, float]]] = []
    rng = np.random.default_rng(97)
    cols = [(0.98, 0.85, 0.25), (0.35, 0.65, 0.95), (0.45, 0.80, 0.45),
            (0.98, 0.95, 0.98), (0.95, 0.55, 0.30)]
    sprite_pts = []
    for _ in range(90):
        fu = rng.uniform(0.10, 0.90)
        fv = rng.uniform(0.10, 0.44)
        if math.hypot(fu - 0.5, fv - 0.5) > 0.44:
            continue
        px_, py_ = sp.px(fu, fv)
        sprite_pts.append((px_, py_, rng.uniform(0, math.pi), rng.integers(0, len(cols))))
    for px_, py_, ang, ci in sprite_pts:
        sprink.append(_ellipse_pts(px_, py_, sp.len_px(0.014), sp.len_px(0.005), ang))
    smask = stamp_mask(sprink)
    for ci, c in enumerate(cols):
        pass
    albedo = albedo * (1 - 0.9 * smask[..., None])
    for ci, c in enumerate(cols):
        sel = np.zeros((CW, CW), dtype=np.float32)
        for px_, py_, ang, cj in sprite_pts:
            if cj != ci:
                continue
            sel = np.maximum(sel, stamp_mask([_ellipse_pts(px_, py_, sp.len_px(0.014), sp.len_px(0.005), ang)]))
        albedo = albedo * (1 - sel[..., None]) + np.array(c)[None, None, :] * sel[..., None]

    # 甜甜圈的厚度：中间厚两侧薄
    t = np.clip((rad - 0.28) / 0.30, 0, 1)
    height = np.sqrt(np.clip(1 - (2 * t - 1) ** 2, 0, 1)) * 0.30
    gloss = np.clip(1.0 - np.sqrt(((u - 0.36) / 0.24) ** 2 + ((v - 0.26) / 0.16) ** 2), 0, 1) ** 2
    return albedo, height, None, None, dict(
        spec=0.46, shininess=44.0, spec_mask=gloss * (0.35 + 0.65 * glaze), ao_strength=0.6)


def art_window(sp: Sprite) -> ArtResult:
    """窗（方形 + 中间镂空）：**整块贴图 = 木窗框本体**，不是发光方屏。

    阶段 3 硬要求下的一个事实：判定轮廓带洞 → 贴图 alpha 在洞处是透明的，
    「窗外天光」画进洞里会被裁掉；所以窗的读感靠：木纹木框 / 窗洞内衬（天光白边）
    / 十字窗棂头 / 窗台 / 斜向反光带来表达。
    可辨特征（≥3）：木框木纹 / 内衬天光 / 十字棂 / 窗台 / 斜光带。
    """
    u, v = sp.u, sp.v
    fx = np.minimum(u, 1 - u)
    fy = np.minimum(v, 1 - v)
    edge = np.minimum(fx, fy)
    frame_w = 0.18
    border = np.clip((frame_w - edge) / 0.02, 0, 1)     # 1 = 框上

    # 木框：暖木色 + 竖向木纹 + 板缝
    wood = np.array([0.66, 0.45, 0.26])
    wood_light = np.array([0.80, 0.60, 0.38])
    grain = fbm((CW, CW), 48, 13)
    plank = 0.5 + 0.5 * np.sin(v * 24.0 + 0.8 * np.sin(u * 5.0))
    woodc = wood[None, None, :] * (1 - (0.30 * grain)[..., None]) + wood_light[None, None, :] * (0.30 * grain)[..., None]
    woodc = woodc * (0.92 + 0.14 * plank[..., None])

    # 窗洞位置（相对包围盒的归一化范围）
    hole_box = None
    for hole in (sp.shape.get("holes") or []):
        if hole.get("type") == "rect":
            hole_box = ((hole["x"] - sp.shape["x"]) / sp.shape["width"],
                        (hole["y"] - sp.shape["y"]) / sp.shape["height"],
                        hole["width"] / sp.shape["width"],
                        hole["height"] / sp.shape["height"])
            break
    if hole_box is None:
        hole_box = (0.25, 0.25, 0.5, 0.5)
    hx0, hy0, hw_, hh_ = hole_box
    hx1, hy1 = hx0 + hw_, hy0 + hh_
    d_hole = np.minimum(np.minimum(u - hx0, hx1 - u), np.minimum(v - hy0, hy1 - v))

    # 内衬：洞外一圈「窗格内侧壁」（暖色室内光，分上暖白 / 下暖橙）
    lining = np.clip((0.060 - d_hole) / 0.02, 0, 1) * (1 - border)
    # 四格窗的十字棂：从洞的四边中点向框区延伸（洞内是透明的，所以棂画在框区那一侧）
    m_v_up = np.clip(1.0 - np.abs(u - 0.5) / 0.030, 0, 1) * np.clip((hy0 - v) / 0.02, 0, 1) * np.clip((v - (hy0 - 0.13)) / 0.02, 0, 1)
    m_v_dn = np.clip(1.0 - np.abs(u - 0.5) / 0.030, 0, 1) * np.clip((v - hy1) / 0.02, 0, 1) * np.clip(((hy1 + 0.13) - v) / 0.02, 0, 1)
    m_h_lf = np.clip(1.0 - np.abs(v - 0.5) / 0.030, 0, 1) * np.clip((hx0 - u) / 0.02, 0, 1) * np.clip((u - (hx0 - 0.13)) / 0.02, 0, 1)
    m_h_rt = np.clip(1.0 - np.abs(v - 0.5) / 0.030, 0, 1) * np.clip((u - hx1) / 0.02, 0, 1) * np.clip(((hx1 + 0.13) - u) / 0.02, 0, 1)
    muntin = np.clip(m_v_up + m_v_dn + m_h_lf + m_h_rt, 0, 1) * (1 - border)
    # 棂的受光边
    muntin_lit = np.clip(m_v_up * np.clip(1.0 - np.abs(v - (hy0 - 0.020)) / 0.010, 0, 1)
                         + m_v_dn * np.clip(1.0 - np.abs(v - (hy1 + 0.020)) / 0.010, 0, 1)
                         + m_h_lf * np.clip(1.0 - np.abs(u - (hx0 - 0.020)) / 0.010, 0, 1)
                         + m_h_rt * np.clip(1.0 - np.abs(u - (hx1 + 0.020)) / 0.010, 0, 1), 0, 1)

    albedo = woodc
    # 四格明暗差：上格亮暖白、下格偏暖橙（格与格之间有亮度差）
    upper = np.clip((0.52 - v) / 0.06, 0, 1)
    lower = np.clip((v - 0.48) / 0.06, 0, 1)
    albedo = albedo * (1 + 0.07 * upper[..., None])
    albedo = albedo * (1 - 0.10 * lower[..., None]) + np.array([0.52, 0.30, 0.14])[None, None, :] * (0.10 * lower[..., None])
    # 内衬：上格暖白、下格暖橙
    lining_col = (np.array([0.99, 0.90, 0.68])[None, None, :] * upper[..., None]
                   + np.array([0.96, 0.70, 0.38])[None, None, :] * lower[..., None]
                   + np.array([0.98, 0.80, 0.50])[None, None, :] * np.clip(1 - upper - lower, 0, 1)[..., None])
    albedo = albedo * (1 - 0.90 * lining[..., None]) + lining_col * (0.90 * lining[..., None])
    # 窗棂（深木色）
    albedo = albedo * (1 - 0.72 * muntin[..., None]) + np.array([0.44, 0.28, 0.14])[None, None, :] * (0.72 * muntin[..., None])
    albedo = albedo * (1 - 0.50 * muntin_lit[..., None]) + np.array([0.88, 0.70, 0.46])[None, None, :] * (0.50 * muntin_lit[..., None])
    # 窗台：比框略宽的横条（带厚度高光）
    sill = np.clip((v - 0.855) / 0.025, 0, 1) * np.clip((0.90 - v) / 0.020, 0, 1) * np.clip((0.90 - np.abs(u - 0.5)) / 0.03, 0, 1)
    albedo = albedo * (1 - 0.85 * sill[..., None]) + np.array([0.86, 0.70, 0.48])[None, None, :] * (0.85 * sill[..., None])
    sill_lit = np.clip((v - 0.855) / 0.012, 0, 1) * np.clip((0.90 - v) / 0.012, 0, 1) * np.clip((0.90 - np.abs(u - 0.5)) / 0.03, 0, 1)
    albedo = albedo * (1 + 0.16 * sill_lit[..., None])
    # 轮廓木质描边（保留 0.4 强度）
    rim = np.clip((0.014 - edge) / 0.010, 0, 1)
    albedo = albedo * (1 - 0.40 * rim[..., None]) + np.array([0.30, 0.17, 0.08])[None, None, :] * (0.40 * rim[..., None])
    albedo = np.clip(albedo, 0, 1)

    height = 0.30 * border + 0.10 * lining + 0.08 * sill + 0.05 * muntin
    gloss = 0.30 * lining + 0.20 * sill_lit
    return albedo, height, None, None, dict(
        spec=0.34, shininess=28.0, spec_mask=np.clip(gloss, 0, 1), ao_strength=0.6)


def art_cucumber(sp: Sprite) -> ArtResult:
    """黄瓜（竖长矩形，mvp-rect-02）：**一根黄瓜**，不是西瓜 / 绿色条纹板。

    第六轮口径（队长实看打回，关卡实拍读成「带深绿竖条纹的西瓜」）：
    - **删掉深绿竖条纹**（条纹＝西瓜外皮）→ 只留**纵向明暗**：两侧压深绿 (0.13,0.29,0.10)
      → 中间亮脊 (0.38,0.58,0.23)，过渡柔和无硬边；
    - **疙瘩是黄瓜的唯一强特征，必须显眼**：≥150 个凸起，直径比上一版大 1.5 倍，
      亮绿椭圆 + 下方暗影，对比 0.25~0.35，**簇状分布**（留几处光滑区，不铺成噪点）；
    - 顶部（v 0.20~0.28，u 0.44~0.56）深绿锥形瓜蒂 + 一片带叶脉的叶（u 0.60~0.78，v 0.19~0.27）；
    - 底端一点浅黄绿尖。

    可见带：shape 360×460、贴图 512²、fit=cover+scale1.1 → u ∈ [0.144, 0.856]、v ∈ [0.045, 0.955]。
    """
    u, v = sp.u, sp.v
    dx = (u - 0.5) * 2.0
    depth = np.sqrt(np.clip(1.0 - dx * dx, 0, 1))      # 圆柱明暗

    dark = np.array([0.13, 0.29, 0.10])
    light_g = np.array([0.38, 0.58, 0.23])

    # 纵向明暗：柔和过渡（smoothstep），无硬边、无条纹
    shade = smoothstep(0.0, 1.0, np.clip(depth, 0, 1))
    albedo = dark[None, None, :] * (1 - shade[..., None]) + light_g[None, None, :] * shade[..., None]
    # 极低频不均匀（不形成条纹）
    blot = fbm((CW, CW), 5, 37)
    albedo = albedo * (0.95 + 0.09 * blot[..., None])

    # 疙瘩：簇状分布（14 个簇中心），直径 ×1.5，对比 0.25~0.35
    rng = np.random.default_rng(53)
    clusters = [(0.20 + rng.random() * 0.60, 0.26 + rng.random() * 0.62) for _ in range(14)]
    bump_pts, shadow_pts = [], []
    placed = 0
    guard = 0
    while placed < 160 and guard < 4000:
        guard += 1
        cc_u, cc_v = clusters[guard % len(clusters)]
        cu = min(0.86, max(0.16, cc_u + rng.normal(0.0, 0.055)))
        cv = min(0.94, max(0.22, cc_v + rng.normal(0.0, 0.050)))
        rx = sp.len_px(0.0068 + rng.random() * 0.0050)
        ry = rx * (0.55 + rng.random() * 0.35)
        ang = rng.random() * math.pi
        px0, py0 = sp.px(cu, cv)
        bump_pts.append(_ellipse_pts(px0, py0, rx, ry, ang))
        shadow_pts.append(_ellipse_pts(px0, py0 + ry * 0.95, rx * 1.05, ry * 0.36, ang))
        placed += 1
    shadow = stamp_mask(shadow_pts)
    albedo = albedo * (1 - 0.30 * shadow[..., None]) + np.array([0.06, 0.15, 0.06])[None, None, :] * (0.30 * shadow[..., None])
    bump = stamp_mask(bump_pts)
    albedo = albedo * (1 - 0.32 * bump[..., None]) + np.array([0.56, 0.76, 0.32])[None, None, :] * (0.32 * bump[..., None])

    # 底端一点浅黄绿尖
    tip = np.clip((0.22 - v) / 0.10, 0, 1)
    albedo = albedo * (1 - 0.70 * tip[..., None]) + np.array([0.74, 0.88, 0.40])[None, None, :] * (0.70 * tip[..., None])

    # 顶端深绿锥形瓜蒂（v 0.20~0.28，u 0.44~0.56）
    stem = np.clip((v - 0.200) / 0.022, 0, 1) * np.clip((0.280 - v) / 0.022, 0, 1)
    stem = stem * np.clip((0.060 - np.abs(u - 0.50) + 0.26 * (v - 0.20) / 0.08) / 0.022, 0, 1)
    albedo = albedo * (1 - 0.94 * stem[..., None]) + np.array([0.15, 0.29, 0.11])[None, None, :] * (0.94 * stem[..., None])

    # 顶端一片带叶脉的叶（u 0.60~0.78，v 0.19~0.27）
    leaf = np.clip(1.0 - (np.abs((u - 0.69) / 0.090) ** 1.4 + np.abs((v - 0.230) / 0.040) ** 1.4), 0, 1)
    leaf = np.clip(leaf * 1.5, 0, 1)
    albedo = albedo * (1 - leaf[..., None]) + np.array([0.30, 0.56, 0.20])[None, None, :] * leaf[..., None]
    vein = np.clip(1.0 - np.maximum(np.abs(v - 0.230 - (u - 0.69) * 0.12) / 0.007, np.abs(u - 0.69) / 0.086), 0, 1)
    vein = vein * leaf
    albedo = albedo * (1 - 0.85 * vein[..., None]) + np.array([0.54, 0.76, 0.32])[None, None, :] * (0.85 * vein[..., None])

    # 偏左一条淡色纵脊高光
    rib = np.clip(1.0 - np.abs(u - 0.33) / 0.055, 0, 1) ** 2
    rib = rib * np.clip(1.0 - np.abs(v - 0.52) / 0.46, 0, 1)
    albedo = albedo * (1 - 0.34 * rib[..., None]) + np.array([0.60, 0.78, 0.36])[None, None, :] * (0.34 * rib[..., None])

    # 轮廓深描边
    edge = np.minimum(np.minimum(u, 1 - u), np.minimum(v, 1 - v))
    rim = np.clip((0.014 - edge) / 0.010, 0, 1)
    albedo = albedo * (1 - 0.40 * rim[..., None]) + np.array([0.05, 0.16, 0.06])[None, None, :] * (0.40 * rim[..., None])

    height = depth * 0.30 + 0.06 * bump
    gloss = np.clip(1.0 - np.abs(dx + 0.42) / 0.16, 0, 1) ** 2
    return albedo, height, None, None, dict(
        spec=0.46, shininess=42.0, spec_mask=gloss, ao_strength=0.6)


def art_pancake(sp: Sprite) -> ArtResult:
    """松饼（宽扁矩形）：**整块贴图 = 一叠松饼的侧面**，不是底板 + 圆饼。

    可辨特征（≥3）：三层饼边分层线 / 焦黄顶面 / 融化黄油 / 糖浆垂面。
    """
    u, v = sp.u, sp.v

    # 顶面：一条弧形焦黄面
    top = np.clip(1.0 - np.sqrt(((u - 0.5) / 0.46) ** 2 + ((v - 0.40) / 0.34) ** 2), 0, 1)
    top = np.clip(top * 1.5, 0, 1)

    golden = np.array([0.90, 0.66, 0.30])
    golden_deep = np.array([0.76, 0.50, 0.20])
    # 侧面：三层（分层线在可见带 v 0.34~0.78 内）
    layer_t = (v - 0.34) / 0.22
    layer_line = 0.5 + 0.5 * np.cos(layer_t * 6.0 * math.pi)
    side = golden[None, None, :] * (1 - 0.45 * layer_line[..., None]) + golden_deep[None, None, :] * (0.45 * layer_line[..., None])

    topc = np.tile(golden, (CW, CW, 1)) * (0.93 + 0.12 * fbm((CW, CW), 34, 17)[..., None])
    spot = smoothstep(0.72, 0.92, value_noise((CW, CW), 26, 83))
    topc = topc * (1 - 0.25 * spot[..., None]) + np.array([0.60, 0.36, 0.14])[None, None, :] * (0.25 * spot[..., None])

    albedo = side * (1 - top[..., None]) + topc * top[..., None]

    # 糖浆：三条从顶面垂下
    for uu, wd in ((0.28, 0.045), (0.50, 0.055), (0.72, 0.042)):
        drip = np.clip(1.0 - np.abs(u - uu) / wd, 0, 1)
        drip = drip * np.clip((v - 0.30) / 0.06, 0, 1) * np.clip((0.86 - v) / 0.10, 0, 1)
        albedo = albedo * (1 - 0.75 * drip[..., None]) + np.array([0.55, 0.28, 0.07])[None, None, :] * (0.75 * drip[..., None])

    # 融化黄油（顶面上一块）
    butter = np.clip(1.0 - np.maximum(np.abs(u - 0.56) / 0.075, np.abs(v - 0.20) / 0.055), 0, 1)
    albedo = albedo * (1 - butter[..., None]) + np.array([1.0, 0.93, 0.55])[None, None, :] * butter[..., None]

    # 饼边（四周深焦）
    edge = np.minimum(np.minimum(u, 1 - u), np.minimum(v, 1 - v))
    rim = np.clip((0.030 - edge) / 0.018, 0, 1)
    albedo = albedo * (1 - 0.65 * rim[..., None]) + np.array([0.48, 0.26, 0.10])[None, None, :] * (0.65 * rim[..., None])
    albedo = np.clip(albedo, 0, 1)

    height = np.where(top > 0.5, 0.30, 0.14) + 0.05 * (1 - layer_line) + 0.06 * butter
    gloss = 0.30 * butter + 0.25 * np.clip(1.0 - np.abs(v - 0.55) / 0.20, 0, 1)
    return albedo, height, None, None, dict(
        spec=0.32, shininess=28.0, spec_mask=np.clip(gloss, 0, 1), ao_strength=0.6)


def art_honey(sp: Sprite) -> ArtResult:
    """蜂蜜（正六边形）：蜂巢巢房 + 琥珀色蜜。"""
    u, v = sp.u, sp.v
    dx, dy = u - 0.5, v - 0.5
    r = np.sqrt(dx * dx + dy * dy) / 0.5
    ang = np.arctan2(dy, dx)

    honey = np.array([0.98, 0.70, 0.14])
    honey_deep = np.array([0.62, 0.28, 0.03])
    grad = np.clip(r * 0.95, 0, 1)
    albedo = honey[None, None, :] * (1 - grad[..., None]) + honey_deep[None, None, :] * grad[..., None]
    albedo *= (0.97 + 0.05 * fbm((CW, CW), 18, 91)[..., None])
    # 蜡质巢房：一圈圈巢壁（同心六边形感的琥珀环 + 亮蜡边）
    wax = 0.5 + 0.5 * np.sin((r * 5.2 + 0.22 * np.sin(ang * 6.0)) * math.pi)
    wall_ring = smoothstep(0.45, 0.85, wax)
    albedo = albedo * (1 - 0.34 * wall_ring[..., None]) + np.array([0.90, 0.74, 0.40])[None, None, :] * (0.34 * wall_ring[..., None])
    wall = smoothstep(0.82, 0.99, r)
    albedo = albedo * (1 - 0.66 * wall[..., None]) + np.array([0.93, 0.80, 0.46])[None, None, :] * (0.66 * wall[..., None])

    height = np.sqrt(np.clip(1 - r * r, 0, 1)) * 0.26
    gloss = np.clip(1.0 - np.sqrt(((u - 0.36) / 0.24) ** 2 + ((v - 0.30) / 0.18) ** 2), 0, 1) ** 2
    return albedo, height, None, None, dict(
        spec=0.55, shininess=52.0, spec_mask=gloss, ao_strength=0.55)


def art_house(sp: Sprite) -> ArtResult:
    """房子（五边形）：红瓦屋顶 + 奶油墙 + 门窗。"""
    u, v = sp.u, sp.v
    roof_line = 0.42
    roof = np.clip((roof_line - v) / 0.02, 0, 1)

    tiles = 0.5 + 0.5 * np.sin(u * 26.0 + v * 8.0)
    roof_col = np.array([0.78, 0.30, 0.20])
    roof_col2 = np.array([0.90, 0.44, 0.28])
    rc = roof_col[None, None, :] * (1 - (0.28 * tiles)[..., None]) + roof_col2[None, None, :] * (0.28 * tiles)[..., None]

    wall = np.array([0.94, 0.88, 0.76])
    wall2 = np.array([0.80, 0.72, 0.60])
    wc = wall[None, None, :] * (1 - (0.3 * np.clip(v - 0.4, 0, 1))[..., None]) \
        + wall2[None, None, :] * (0.3 * np.clip(v - 0.4, 0, 1))[..., None]

    albedo = wc * (1 - roof[..., None]) + rc * roof[..., None]

    # 门 + 窗
    door = np.clip(1.0 - np.maximum(np.abs(u - 0.36) / 0.075, np.abs(v - 0.80) / 0.17), 0, 1)
    win = np.clip(1.0 - np.maximum(np.abs(u - 0.66) / 0.075, np.abs(v - 0.60) / 0.075), 0, 1)
    win_in = np.clip(1.0 - np.maximum(np.abs(u - 0.66) / 0.055, np.abs(v - 0.60) / 0.055), 0, 1)
    albedo = albedo * (1 - door[..., None]) + np.array([0.42, 0.27, 0.16])[None, None, :] * door[..., None]
    albedo = albedo * (1 - win[..., None]) + np.array([0.45, 0.60, 0.72])[None, None, :] * win[..., None]
    albedo = albedo * (1 - win_in[..., None]) + np.array([0.78, 0.90, 0.98])[None, None, :] * win_in[..., None]

    height = np.where(roof > 0.5, 0.34, 0.16) * (0.6 + 0.4 * np.sqrt(np.clip(1 - ((u - 0.5) / 0.55) ** 2 - ((v - 0.5) / 0.55) ** 2, 0, 1)))
    return albedo, height, None, None, dict(spec=0.16, shininess=20.0, ao_strength=0.6)


def art_pizza(sp: Sprite) -> ArtResult:
    """披萨（三角）：饼边 + 芝士 + 香肠片。"""
    u, v = sp.u, sp.v
    # 三角：顶点在 (0.5, 0)，底边在 v=1
    half = np.clip((1.0 - v) * 0.5 / 1.0, 0, 1)   # 该高度的半宽（归一化）
    in_tri = np.clip(half - np.abs(u - 0.5), 0, 1)

    cheese = np.array([0.99, 0.80, 0.40])
    cheese2 = np.array([0.88, 0.60, 0.24])
    mott = fbm((CW, CW), 22, 29)
    albedo = cheese[None, None, :] * (1 - (0.4 * mott)[..., None]) + cheese2[None, None, :] * (0.4 * mott)[..., None]

    # 饼边（底边）
    crust = smoothstep(0.76, 0.83, v)
    albedo = albedo * (1 - crust[..., None]) + np.array([0.82, 0.58, 0.28])[None, None, :] * crust[..., None]
    # 酱汁边
    sauce = smoothstep(0.70, 0.77, v) * (1 - crust)
    albedo = albedo * (1 - 0.6 * sauce[..., None]) + np.array([0.82, 0.24, 0.18])[None, None, :] * (0.6 * sauce[..., None])

    # 香肠片
    pep = np.zeros((CW, CW), dtype=np.float32)
    for fu, fv, rr in ((0.38, 0.62, 0.085), (0.62, 0.44, 0.075), (0.50, 0.26, 0.065)):
        px_, py_ = sp.px(fu, fv)
        pep = np.maximum(pep, stamp_mask([_ellipse_pts(px_, py_, sp.len_px(rr), sp.len_px(rr), 0.0)]))
    albedo = albedo * (1 - 0.85 * pep[..., None]) + np.array([0.72, 0.20, 0.17])[None, None, :] * (0.85 * pep[..., None])
    rim = np.clip(pep - 0.0, 0, 1)
    edge = np.clip(1.0 - np.abs(pep - 0.75) / 0.25, 0, 1)
    albedo = albedo * (1 - 0.35 * edge[..., None]) + np.array([0.52, 0.13, 0.12])[None, None, :] * (0.35 * edge[..., None])

    height = np.where(crust > 0.5, 0.26, 0.10) + 0.10 * np.sqrt(np.clip(1 - ((u - 0.5) / 0.55) ** 2, 0, 1))
    return albedo, height, None, None, dict(spec=0.22, shininess=24.0, ao_strength=0.6)


def art_cake(sp: Sprite) -> ArtResult:
    """蛋糕（梯形）：海绵 + 奶油 + 顶部草莓。"""
    u, v = sp.u, sp.v
    inset = 0.235
    half = np.clip(inset + (1 - inset) * v, 0, 1)
    sponge = np.array([0.96, 0.84, 0.55])
    sponge2 = np.array([0.86, 0.70, 0.38])
    cream = np.array([0.99, 0.96, 0.91])
    berry = np.array([0.86, 0.16, 0.26])

    band = (v * 4.0) % 1.0
    layer = np.where(band < 0.34, 0.0, 1.0)
    albedo = sponge[None, None, :] * (1 - layer[..., None]) + cream[None, None, :] * layer[..., None]
    albedo *= (0.96 + 0.06 * fbm((CW, CW), 30, 83)[..., None])

    # 顶部草莓
    st = np.clip(1.0 - np.sqrt(((u - 0.5) / 0.075) ** 2 + ((v - 0.10) / 0.10) ** 2), 0, 1)
    albedo = albedo * (1 - st[..., None]) + berry[None, None, :] * st[..., None]
    leaf = np.clip(1.0 - np.sqrt(((u - 0.5) / 0.045) ** 2 + ((v - 0.015) / 0.028) ** 2), 0, 1)
    albedo = albedo * (1 - leaf[..., None]) + np.array([0.30, 0.55, 0.22])[None, None, :] * leaf[..., None]

    height = np.where(st > 0.5, 0.36, 0.14) + 0.06 * np.sqrt(np.clip(1 - ((u - 0.5) / 0.55) ** 2, 0, 1))
    gloss = np.clip(1.0 - np.sqrt(((u - 0.42) / 0.18) ** 2 + ((v - 0.34) / 0.10) ** 2), 0, 1) ** 2
    return albedo, height, None, None, dict(spec=0.22, shininess=26.0, spec_mask=gloss, ao_strength=0.6)


def art_icecream(sp: Sprite) -> ArtResult:
    """甜筒（倒三角）：华夫脆皮 + 冰淇淋球 + 顶上的樱桃。"""
    u, v = sp.u, sp.v
    cone_top = 0.46
    cone = np.clip((v - cone_top) / 0.02, 0, 1)     # 1 = 甜筒部分

    waffle = np.array([0.80, 0.56, 0.26])
    waffle2 = np.array([0.62, 0.40, 0.16])
    weave = 0.5 + 0.5 * np.sin((u * 30.0 + v * 22.0) * math.pi)
    cc = waffle[None, None, :] * (1 - (0.4 * weave)[..., None]) + waffle2[None, None, :] * (0.4 * weave)[..., None]

    cream = np.array([1.00, 0.94, 0.88])
    cream2 = np.array([0.99, 0.83, 0.74])
    swirl = 0.5 + 0.5 * np.sin((u * 12.0 - v * 26.0) * math.pi)
    ic = cream[None, None, :] * (1 - (0.25 * swirl)[..., None]) + cream2[None, None, :] * (0.25 * swirl)[..., None]

    albedo = ic * (1 - cone[..., None]) + cc * cone[..., None]

    cherry = np.clip(1.0 - np.sqrt(((u - 0.5) / 0.055) ** 2 + ((v - 0.09) / 0.055) ** 2), 0, 1)
    albedo = albedo * (1 - cherry[..., None]) + np.array([0.80, 0.12, 0.18])[None, None, :] * cherry[..., None]

    height = np.where(cone > 0.5, 0.20, 0.34)
    height = height + 0.08 * np.sqrt(np.clip(1 - ((u - 0.5) / 0.55) ** 2, 0, 1))
    gloss = np.clip(1.0 - np.sqrt(((u - 0.40) / 0.20) ** 2 + ((v - 0.26) / 0.12) ** 2), 0, 1) ** 2
    return albedo, height, None, None, dict(spec=0.34, shininess=30.0, spec_mask=gloss, ao_strength=0.6)


def art_dumbbell(sp: Sprite) -> ArtResult:
    """哑铃：两个深色配重片 + 金属杆。"""
    u, v = sp.u, sp.v
    w = sp.w
    h = sp.h
    aspect = w / h
    bar_half = 0.45 * (h / 2) / (h / 2)      # 杆半高（归一化到 v）
    bar_half = 0.30
    in_bar = np.clip(1.0 - np.abs(v - 0.5) / bar_half, 0, 1)
    bar_zone = (u > 0.5 - 0.5 / aspect * 0.62) & (u < 0.5 + 0.5 / aspect * 0.62)

    steel = np.array([0.72, 0.75, 0.80])
    steel_d = np.array([0.36, 0.39, 0.45])
    across = np.clip((v - 0.5) / bar_half * 0.5 + 0.5, 0, 1)
    sc = steel[None, None, :] * (1 - across[..., None]) + steel_d[None, None, :] * across[..., None]

    rubber = np.array([0.22, 0.23, 0.27])
    rubber2 = np.array([0.40, 0.42, 0.48])
    rgrad = np.clip((v - 0.30) / 0.4, 0, 1)
    rc = rubber[None, None, :] * (1 - rgrad[..., None]) + rubber2[None, None, :] * rgrad[..., None]

    is_bar = (in_bar > 0.5) & bar_zone
    albedo = np.where(is_bar[..., None], sc, rc)
    albedo *= (0.94 + 0.10 * fbm((CW, CW), 70, 29)[..., None])

    height = np.where(is_bar, np.sqrt(np.clip(1 - ((v - 0.5) / bar_half) ** 2, 0, 1)) * 0.30, 0.20)
    gloss = np.clip(1.0 - np.abs((v - 0.5) / bar_half - 0.35) / 0.25, 0, 1) ** 2 * is_bar
    return albedo, height, None, None, dict(
        spec=0.70, shininess=64.0, spec_mask=gloss, ao_strength=0.6)


def art_plank(sp: Sprite) -> ArtResult:
    """木板（凹槽形）：木纹 + 边缘暗部。"""
    u, v = sp.u, sp.v
    wood = np.array([0.72, 0.52, 0.33])
    wood2 = np.array([0.53, 0.35, 0.20])
    grain = fbm((CW, CW), 12, 43)
    rings = 0.5 + 0.5 * np.sin((v * 22.0 + grain * 7.0) * math.pi)
    albedo = wood[None, None, :] * (1 - (0.45 * rings)[..., None]) + wood2[None, None, :] * (0.45 * rings)[..., None]
    albedo *= (0.94 + 0.08 * fbm((CW, CW), 36, 67)[..., None])

    edge = np.clip(1.0 - np.minimum(np.minimum(u, 1 - u), np.minimum(v, 1 - v)) / 0.05, 0, 1)
    albedo *= (0.72 + 0.28 * edge)[..., None]

    height = np.sqrt(np.clip(1 - ((u - 0.5) / 0.56) ** 2, 0, 1)) * 0.16
    return albedo, height, None, None, dict(spec=0.14, shininess=18.0, ao_strength=0.6)


# ---------------------------------------------------------------- 自由造型水果

def _sphere_fruit(sp: Sprite, top: Sequence[float], bottom: Sequence[float],
                  bump: float = 1.0, pores: bool = False, seed: int = 5) -> ArtResult:
    u, v = sp.u, sp.v
    dx, dy = u - 0.5, v - 0.5
    rad = np.sqrt(dx * dx + dy * dy)
    depth = np.sqrt(np.clip(1.0 - (rad / 0.5) ** 2, 0, 1))
    grad = np.clip((dx * 0.9 + dy * 1.1) * 1.3 + 0.5, 0, 1)
    top = np.asarray(top, dtype=np.float64)
    bottom = np.asarray(bottom, dtype=np.float64)
    albedo = top[None, None, :] * (1 - grad[..., None]) + bottom[None, None, :] * grad[..., None]
    albedo *= (0.90 + 0.20 * depth[..., None])
    detail = None
    if pores:
        detail = fbm((CW, CW), 40, seed, octaves=1)
        albedo *= (0.96 + 0.07 * detail[..., None])
    height = depth * 0.30
    gloss = np.clip(1.0 - np.sqrt(((u - 0.37) / 0.20) ** 2 + ((v - 0.33) / 0.16) ** 2), 0, 1) ** 2
    return albedo, height, None, None, dict(
        spec=0.42, shininess=42.0, spec_mask=gloss, detail=detail,
        detail_bump=0.025 if pores else 0.0, ao_strength=0.55)


def art_apple(sp: Sprite) -> ArtResult:
    """苹果：红皮 + 顶部凹陷 + 梗与叶。"""
    u, v = sp.u, sp.v
    dx, dy = u - 0.5, v - 0.5
    rad = np.sqrt(dx * dx + dy * dy)
    red = np.array([0.88, 0.20, 0.18])
    red2 = np.array([0.60, 0.10, 0.12])
    grad = np.clip((dx * 0.9 + dy * 1.2) * 1.3 + 0.5, 0, 1)
    albedo = red[None, None, :] * (1 - grad[..., None]) + red2[None, None, :] * grad[..., None]
    albedo *= (0.92 + 0.14 * fbm((CW, CW), 40, 19)[..., None])
    # 黄色条纹
    streak = smoothstep(0.82, 0.98, 0.5 + 0.5 * np.sin(u * 14.0 + v * 3.0))
    albedo = albedo * (1 - 0.22 * streak[..., None]) + np.array([0.98, 0.80, 0.28])[None, None, :] * (0.22 * streak[..., None])
    depth = np.sqrt(np.clip(1.0 - (rad / 0.5) ** 2, 0, 1))
    # 顶部凹陷
    dimple = np.clip(1.0 - np.sqrt(((u - 0.5) / 0.09) ** 2 + ((v - 0.14) / 0.07) ** 2), 0, 1)
    albedo *= (1 - 0.4 * dimple[..., None])
    # 梗 + 叶
    stem = np.clip(1.0 - np.abs(u - 0.5 + (v - 0.16) * 0.18) / 0.018, 0, 1) * np.clip((v < 0.16).astype(float), 0, 1)
    stem = np.clip(stem * (1 - np.clip((v - 0.02) / 0.14, 0, 1)), 0, 1)
    albedo = albedo * (1 - stem[..., None]) + np.array([0.42, 0.30, 0.16])[None, None, :] * stem[..., None]
    leaf = np.clip(1.0 - np.sqrt(((u - 0.63) / 0.10) ** 2 + ((v - 0.20) / 0.045) ** 2), 0, 1)
    albedo = albedo * (1 - leaf[..., None]) + np.array([0.26, 0.50, 0.18])[None, None, :] * leaf[..., None]
    height = depth * 0.30 - dimple * 0.06
    gloss = np.clip(1.0 - np.sqrt(((u - 0.36) / 0.18) ** 2 + ((v - 0.32) / 0.14) ** 2), 0, 1) ** 2
    return albedo, height, None, None, dict(
        spec=0.52, shininess=48.0, spec_mask=gloss, ao_strength=0.55)


def art_lemon(sp: Sprite) -> ArtResult:
    """柠檬：椭圆果体 + 两端小尖 + 粗糙表皮。"""
    u, v = sp.u, sp.v
    dx = (u - 0.5) / 0.48
    dy = (v - 0.5) / 0.40
    rad = np.sqrt(dx * dx + dy * dy)
    yellow = np.array([0.99, 0.84, 0.22])
    yellow2 = np.array([0.86, 0.66, 0.10])
    grad = np.clip((dx * 0.8 + dy * 1.1) * 1.2 + 0.5, 0, 1)
    albedo = yellow[None, None, :] * (1 - grad[..., None]) + yellow2[None, None, :] * grad[..., None]
    pores = fbm((CW, CW), 48, 29, octaves=1)
    albedo *= (0.96 + 0.07 * pores[..., None])
    depth = np.sqrt(np.clip(1.0 - rad * rad, 0, 1))
    height = depth * 0.26
    gloss = np.clip(1.0 - np.sqrt(((u - 0.36) / 0.18) ** 2 + ((v - 0.34) / 0.13) ** 2), 0, 1) ** 2
    return albedo, height, None, None, dict(
        spec=0.40, shininess=34.0, spec_mask=gloss, detail=pores, detail_bump=0.03, ao_strength=0.55)


def art_grapes(sp: Sprite) -> ArtResult:
    """葡萄：一串半透明果粒 + 果霜。"""
    u, v = sp.u, sp.v
    # 果粒布局（三角形堆叠）
    rng = np.random.default_rng(1234)
    berries: List[Tuple[float, float, float]] = []
    rows = [(0.20, 2), (0.36, 3), (0.52, 4), (0.68, 3), (0.82, 2)]
    for fy, count in rows:
        for i in range(count):
            fx = 0.5 + (i - (count - 1) / 2) * 0.16 + rng.uniform(-0.012, 0.012)
            berries.append((fx, fy + rng.uniform(-0.012, 0.012), rng.uniform(0.075, 0.090)))
    polys = []
    for fx, fy, rr in berries:
        px_, py_ = sp.px(fx, fy)
        polys.append(_ellipse_pts(px_, py_, sp.len_px(rr), sp.len_px(rr * 0.94), 0.0))
    alpha = stamp_mask(polys)

    albedo = np.zeros((CW, CW, 3), dtype=np.float32)
    height = np.zeros((CW, CW), dtype=np.float32)
    for fx, fy, rr in berries:
        px_, py_ = sp.px(fx, fy)
        R = sp.len_px(rr)
        x0 = max(0, int(px_ - R) - 2)
        x1 = min(CW, int(px_ + R) + 2)
        y0 = max(0, int(py_ - R) - 2)
        y1 = min(CW, int(py_ + R) + 2)
        if x1 <= x0 or y1 <= y0:
            continue
        yy, xx = np.mgrid[y0:y1, x0:x1]
        d = np.sqrt((xx - px_) ** 2 + (yy - py_) ** 2) / max(R, 1e-6)
        z = np.sqrt(np.clip(1 - d * d, 0, 1))
        lightc = np.array([0.66, 0.44, 0.78])
        darkc = np.array([0.32, 0.18, 0.44])
        g = np.clip(((xx - px_) / max(R, 1e-6)) * 0.9 + ((yy - py_) / max(R, 1e-6)) * 1.1 + 0.5, 0, 1)
        c = lightc[None, None, :] * (1 - g[..., None]) + darkc[None, None, :] * g[..., None]
        c *= (0.88 + 0.24 * z[..., None])
        # 果霜
        bloom = smoothstep(0.55, 0.95, fbm((CW, CW), 90, 55)[y0:y1, x0:x1])
        c += bloom[..., None] * 0.10
        m = (d < 1.0)[..., None]
        albedo[y0:y1, x0:x1] = np.where(m, c, albedo[y0:y1, x0:x1])
        height[y0:y1, x0:x1] = np.where(d < 1.0, z * 0.30, height[y0:y1, x0:x1])

    gloss = np.zeros((CW, CW), dtype=np.float32)
    for fx, fy, rr in berries:
        px_, py_ = sp.px(fx - 0.022, fy - 0.024)
        R = sp.len_px(rr * 0.34)
        x0 = max(0, int(px_ - R) - 2)
        x1 = min(CW, int(px_ + R) + 2)
        y0 = max(0, int(py_ - R) - 2)
        y1 = min(CW, int(py_ + R) + 2)
        if x1 <= x0 or y1 <= y0:
            continue
        yy, xx = np.mgrid[y0:y1, x0:x1]
        d = np.sqrt((xx - px_) ** 2 + (yy - py_) ** 2) / max(R, 1e-6)
        gloss[y0:y1, x0:x1] = np.maximum(gloss[y0:y1, x0:x1], np.clip(1 - d, 0, 1) ** 2)
    return albedo, height, alpha, None, dict(
        spec=0.55, shininess=50.0, spec_mask=gloss, ao_strength=0.5)


def art_pineapple(sp: Sprite) -> ArtResult:
    """菠萝：菱形鳞片 + 叶冠。"""
    u, v = sp.u, sp.v
    dx, dy = u - 0.5, v - 0.5
    body_top, body_bot = 0.30, 1.02
    t = np.clip((v - body_top) / (body_bot - body_top), 0, 1)
    half = 0.36 * np.sin(np.clip(t, 0.02, 0.98) * math.pi) ** 0.55
    body = solid(half, np.abs(dx))

    gold = np.array([0.92, 0.68, 0.18])
    gold2 = np.array([0.72, 0.44, 0.08])
    albedo = np.zeros((CW, CW, 3), dtype=np.float32)
    g = np.clip(t * 0.9, 0, 1)
    c = gold[None, None, :] * (1 - g[..., None]) + gold2[None, None, :] * g[..., None]
    albedo = np.where(body[..., None] > 0, c, albedo)

    # 菱形鳞片
    s1 = np.sin((u * 34.0 + v * 26.0) * math.pi)
    s2 = np.sin((u * 34.0 - v * 26.0) * math.pi)
    dia = np.clip((np.abs(s1) * np.abs(s2)) ** 0.55, 0, 1)
    albedo = albedo * (1 - 0.30 * dia[..., None]) + np.array([0.99, 0.84, 0.34])[None, None, :] * (0.30 * dia[..., None])

    # 叶冠
    leaf_polys = []
    for ang, ln in ((-118, 0.30), (-100, 0.36), (-80, 0.40), (-62, 0.34), (-46, 0.28), (-30, 0.22)):
        a = math.radians(ang)
        bx, by = sp.px(0.5, body_top - 0.02)
        tipx, tipy = bx + math.cos(a) * sp.len_px(ln), by + math.sin(a) * sp.len_px(ln)
        w = sp.len_px(0.055)
        leaf_polys.append([(bx - math.cos(a + 1.57) * w, by - math.sin(a + 1.57) * w),
                           (tipx, tipy),
                           (bx + math.cos(a + 1.57) * w, by + math.sin(a + 1.57) * w)])
    leaves = stamp_mask(leaf_polys)
    lcol = np.array([0.24, 0.48, 0.18])
    albedo = albedo * (1 - leaves[..., None]) + lcol[None, None, :] * leaves[..., None]

    alpha = np.clip(body + leaves, 0, 1)
    height = np.where(body > 0, np.sqrt(np.clip(1 - (np.abs(dx) / np.maximum(half, 1e-6)) ** 2, 0, 1)) * 0.30, 0.0)
    height = np.where(leaves > 0, 0.16, height)
    gloss = np.clip(1.0 - np.sqrt(((u - 0.36) / 0.16) ** 2 + ((v - 0.52) / 0.14) ** 2), 0, 1) ** 2
    return albedo, height, alpha, None, dict(
        spec=0.36, shininess=34.0, spec_mask=gloss, ao_strength=0.55)


def art_carrot(sp: Sprite) -> ArtResult:
    """胡萝卜：锥形根 + 根纹 + 缨叶。"""
    u, v = sp.u, sp.v
    top, bot = 0.28, 1.05
    t = np.clip((v - top) / (bot - top), 0, 1)
    half = 0.30 * (1 - t) ** 0.75 + 0.012
    body = solid(half, np.abs(u - 0.5))

    orange = np.array([0.98, 0.50, 0.12])
    orange2 = np.array([0.82, 0.32, 0.06])
    g = np.clip(t * 0.95, 0, 1)
    c = orange[None, None, :] * (1 - g[..., None]) + orange2[None, None, :] * g[..., None]
    # 根纹（横向细环 + 纵向沟）
    rings = 0.5 + 0.5 * np.sin((v * 42.0 + np.sin(u * 30.0) * 1.2) * math.pi)
    c *= (0.92 + 0.12 * rings[..., None])
    groove = 0.5 + 0.5 * np.sin(u * 26.0)
    c *= (0.95 + 0.09 * groove[..., None])
    albedo = np.where(body[..., None] > 0, c, np.zeros_like(c))

    # 缨叶
    leaf_polys = []
    for ang, ln in ((-125, 0.26), (-104, 0.32), (-88, 0.34), (-72, 0.32), (-52, 0.26)):
        a = math.radians(ang)
        bx, by = sp.px(0.5, top - 0.01)
        tipx, tipy = bx + math.cos(a) * sp.len_px(ln), by + math.sin(a) * sp.len_px(ln)
        w = sp.len_px(0.035)
        leaf_polys.append([(bx - math.cos(a + 1.57) * w, by - math.sin(a + 1.57) * w),
                           (tipx, tipy),
                           (bx + math.cos(a + 1.57) * w, by + math.sin(a + 1.57) * w)])
    leaves = stamp_mask(leaf_polys)
    lcol = np.array([0.30, 0.56, 0.20])
    albedo = albedo * (1 - leaves[..., None]) + lcol[None, None, :] * leaves[..., None]

    alpha = np.clip(body + leaves, 0, 1)
    height = np.where(body > 0, np.sqrt(np.clip(1 - (np.abs(u - 0.5) / np.maximum(half, 1e-6)) ** 2, 0, 1)) * 0.26, 0.0)
    height = np.where(leaves > 0, 0.14, height)
    gloss = np.clip(1.0 - np.sqrt(((u - 0.40) / 0.10) ** 2 + ((v - 0.42) / 0.10) ** 2), 0, 1) ** 2
    return albedo, height, alpha, None, dict(
        spec=0.30, shininess=30.0, spec_mask=gloss, ao_strength=0.55)


def art_kiwi(sp: Sprite) -> ArtResult:
    """猕猴桃：褐色绒毛外皮。"""
    return _sphere_fruit(sp, (0.52, 0.36, 0.20), (0.30, 0.20, 0.12), pores=True, seed=88)


def art_peach(sp: Sprite) -> ArtResult:
    """桃子：橙粉绒面 + 果缝。"""
    u, v = sp.u, sp.v
    albedo, height, _, _, opts = _sphere_fruit(sp, (0.99, 0.62, 0.44), (0.80, 0.28, 0.28))
    crease = np.clip(1.0 - np.abs(u - 0.5 - (v - 0.5) * 0.18) / 0.016, 0, 1) * np.clip(1 - np.abs(v - 0.55) / 0.5, 0, 1)
    albedo = albedo * (1 - 0.35 * crease[..., None])
    fuzz = fbm((CW, CW), 34, 77, octaves=1)
    albedo *= (0.97 + 0.06 * fuzz[..., None])
    opts = dict(opts)
    opts["detail"] = fuzz
    opts["detail_bump"] = 0.022
    return albedo, height, None, None, opts


def art_chili(sp: Sprite) -> ArtResult:
    """辣椒：弯曲红椒 + 绿蒂。"""
    u, v = sp.u, sp.v
    cx = 0.5 + 0.12 * np.sin((v - 0.1) * 3.0)
    t = np.clip((v - 0.22) / 0.80, 0, 1)
    half = 0.16 * (1 - t) ** 0.6 + 0.010
    body = solid(half, np.abs(u - cx))
    red = np.array([0.90, 0.14, 0.14])
    red2 = np.array([0.62, 0.07, 0.09])
    g = np.clip((u - cx) * 3.0 + 0.5, 0, 1)
    c = red[None, None, :] * (1 - g[..., None]) + red2[None, None, :] * g[..., None]
    c *= (0.94 + 0.10 * fbm((CW, CW), 90, 33)[..., None])
    albedo = np.where(body[..., None] > 0, c, np.zeros_like(c))
    stem = np.clip(1.0 - np.abs(u - 0.5 + (v - 0.22) * 0.22) / 0.028, 0, 1) * np.clip((v < 0.24).astype(float), 0, 1)
    albedo = albedo * (1 - stem[..., None]) + np.array([0.32, 0.52, 0.22])[None, None, :] * stem[..., None]
    alpha = np.clip(body + stem, 0, 1)
    height = np.where(body > 0, np.sqrt(np.clip(1 - (np.abs(u - cx) / np.maximum(half, 1e-6)) ** 2, 0, 1)) * 0.26, 0.0)
    gloss = np.clip(1.0 - np.sqrt(((u - 0.42) / 0.08) ** 2 + ((v - 0.45) / 0.10) ** 2), 0, 1) ** 2
    return albedo, height, alpha, None, dict(
        spec=0.55, shininess=56.0, spec_mask=gloss, ao_strength=0.55)


# ================================================================ 素材表

# (贴图 id, 画法, 关卡 id（决定形状与 emoji）或 None + 合成形状, emoji 键, 说明)
TEX_SPECS: List[Dict] = [
    dict(id="watermelon", art=art_watermelon, level="ch1-05-circle",
         note="🍉 切开半个西瓜（深绿条纹外皮 + 放射状果肉层次）"),
    dict(id="orange", art=art_orange, shape=dict(type="circle", width=320, height=320),
         emoji="🍊", note="🍊 整颗橙子（自由造型，备用：带蒂带叶的圆球）"),
    dict(id="toast", art=art_toast, level="mvp-rect-01", shadow=0.0,
         note="🍞 吐司片（均匀浅黄面包心 + 细密不规则气孔 + 四边等宽平直焦糖脆边；零渐变/零亮带，接触阴影关掉）"),
    dict(id="strawberry", art=art_strawberry, level="ch2-03-heart",
         note="🍓 草莓（心形红果肉 + 籽 + 绿萼）"),
    dict(id="banana", art=art_banana, level="ch2-04-crescent",
         note="🍌 香蕉（平滑皮面 + 内/外弧浅沟 + 两端褐果端与果柄 + 糖斑）"),
    dict(id="pumpkin", art=art_pumpkin, level="ch3-06-rotate-gourd", shadow=0.0,
         note="🎃 葫芦（黄绿光滑瓜皮 + 腰部红绳小结与两条飘带 + 小褐蒂 + 一片小叶；无竖棱/木纹，接触阴影关掉）"),
    dict(id="donut", art=art_donut, level="ch4-01-ring",
         note="🍩 甜甜圈（金黄面团 + 粉糖霜 + 彩针；中间有洞）"),
    dict(id="waffle", art=art_waffle, level="ch1-04-square",
         note="🧇 华夫饼（3×3 圆角方坑 + 琥珀糖浆 + 黄油；六关共用一张）"),
    dict(id="window", art=art_window, level="ch4-02-frame",
         note="🪟 木窗框（木纹框 + 四格窗暖光内衬 + 十字棂 + 窗台；中间镂空）"),
    dict(id="honey", art=art_honey, level="ch2-02-hexagon",
         note="🍯 蜂巢蜜（正六边形巢房 + 琥珀蜜）"),
    dict(id="house", art=art_house, level="ch2-01-pentagon",
         note="🏠 小屋（五边形 = 屋顶 + 墙 + 门窗）"),
    dict(id="cucumber", art=art_cucumber, level="mvp-rect-02",
         note="🥒 黄瓜（整根竖长黄瓜 + 密棱 + 麻点 + 两端浅绿尖）"),
    dict(id="pancake", art=art_pancake, level="mvp-rect-03",
         note="🥞 松饼（宽扁一叠的侧面 + 三层分层线 + 焦黄顶面 + 黄油 + 糖浆）"),
    dict(id="pizza", art=art_pizza, level="ch1-06-triangle",
         note="🍕 披萨角（三角，饼边 + 芝士 + 香肠片）"),
    dict(id="cake", art=art_cake, level="ch1-07-trapezoid",
         note="🍰 蛋糕块（梯形，海绵 + 奶油 + 草莓）"),
    dict(id="icecream", art=art_icecream, level="ch1-08-triangle-down",
         note="🍦 甜筒（倒三角，华夫脆皮 + 冰淇淋 + 樱桃）"),
    dict(id="dumbbell", art=art_dumbbell, level="ch3-05-rotate-dumbbell",
         note="🏋️ 哑铃（配重片 + 金属杆）"),
    dict(id="plank", art=art_plank, level="ch3-07-rotate-notch",
         note="🪜 木板（凹槽形，木纹 + 割口）"),
    # 自由造型水果（游戏里目前还没有对应的关卡；清单里按 emoji 备好，
    # 内容线加了 🍎🍋🍇🍍🥕 的关卡即刻生效）
    dict(id="apple", art=art_apple, shape=dict(type="circle", width=320, height=320),
         emoji="🍎", note="🍎 苹果（自由造型，备用）"),
    dict(id="lemon", art=art_lemon, shape=dict(type="ellipse", width=360, height=260),
         emoji="🍋", note="🍋 柠檬（自由造型，备用）"),
    dict(id="grapes", art=art_grapes, shape=dict(type="circle", width=320, height=380),
         emoji="🍇", note="🍇 葡萄（自由造型，备用）"),
    dict(id="pineapple", art=art_pineapple, shape=dict(type="ellipse", width=300, height=420),
         emoji="🍍", note="🍍 菠萝（自由造型，备用）"),
    dict(id="carrot", art=art_carrot, shape=dict(type="ellipse", width=280, height=420),
         emoji="🥕", note="🥕 胡萝卜（自由造型，备用）"),
    dict(id="kiwi", art=art_kiwi, shape=dict(type="ellipse", width=320, height=320),
         emoji="🥝", note="🥝 猕猴桃（自由造型，备用）"),
    dict(id="peach", art=art_peach, shape=dict(type="circle", width=320, height=320),
         emoji="🍑", note="🍑 桃子（自由造型，备用）"),
    dict(id="chili", art=art_chili, shape=dict(type="ellipse", width=260, height=400),
         emoji="🌶️", note="🌶️ 辣椒（自由造型，备用）"),
]


def load_levels() -> Dict:
    with open(LEVELS_PATH, "r", encoding="utf-8") as f:
        return json.load(f)


def level_shape(levels: Dict, level_id: str) -> Tuple[Dict, str]:
    for lv in levels["levels"]:
        if lv["id"] == level_id:
            return lv["shape"], lv["shape"].get("emoji", "")
    raise KeyError(level_id)


def build_manifest(levels: Dict, entries: List[Dict]) -> Dict:
    """贴图清单（键名与 render/textures.ts 的解析顺序对齐）。"""
    textures: Dict[str, Dict] = {}
    for spec in TEX_SPECS:
        if spec.get("level"):
            shape, emoji = level_shape(levels, spec["level"])
        else:
            shape, emoji = spec["shape"], spec["emoji"]
        key = f"emoji:{emoji}"
        textures[key] = {
            "file": f"{spec['id']}.png",
            "fit": "cover",
            "scale": RUNTIME_SCALE,
        }
    return {
        "$comment": "贴图清单（形状 id → 贴图文件 / 图集帧）。键名与优先级见 render/textures.ts 的 textureKeyCandidates："
                    "level:<关卡id>#<物体序号> → level:<关卡id> → emoji:<形状emoji> → shape:<形状类型> → *。"
                    "本清单只用 emoji:<形状emoji> 一层（每种物体的形状语义唯一）。"
                    "file 是相对 base 的文件名；base='textures/' → 构建后落在 dist/textures/<file>。"
                    "scale 是额外缩放：贴图本身留了 8% 的透明边，scale 把它补回贴图与判定轮廓齐平。",
        "version": 1,
        "base": "textures/",
        "note": "贴图由 scripts/gen-textures.py 程序化生成（纯代码绘制，零第三方素材）。"
                "加载失败（文件 404 / 容器不支持位图 / 清单拉不到）一律静默降级为纯色 + emoji，不阻断游戏。",
        "atlases": {},
        "textures": textures,
    }


def render_all(out_dir: str = OUT_DIR, manifest_path: Optional[str] = MANIFEST_PATH,
                write_manifest: bool = True, verbose: bool = True) -> List[Dict]:
    levels = load_levels()
    os.makedirs(out_dir, exist_ok=True)
    report: List[Dict] = []
    for spec in TEX_SPECS:
        if spec.get("level"):
            shape, emoji = level_shape(levels, spec["level"])
        else:
            shape, emoji = spec["shape"], spec["emoji"]
        sp = Sprite(shape)
        img = render_sprite(sp, spec["art"])
        # 接触阴影默认 0.18；单张可用 shadow=0.0 关掉（阴影会渗进可见区 → 变成上下明暗渐变）
        img = add_contact_shadow(img, sp, strength=float(spec.get("shadow", 0.18)))
        path = os.path.join(out_dir, f"{spec['id']}.png")
        img.save(path, optimize=True)
        size = os.path.getsize(path)
        report.append(dict(id=spec["id"], emoji=emoji, key=f"emoji:{emoji}",
                           shape=shape["type"], size=size,
                           w=img.width, h=img.height, note=spec["note"]))
        if verbose:
            flag = "OK " if size <= MAX_BYTES else "BIG"
            print(f"[{flag}] {spec['id']:<10} {emoji}  {img.width}×{img.height}  "
                  f"{size/1024:6.1f} KB  {spec['note']}")
    if write_manifest and manifest_path:
        manifest = build_manifest(levels, report)
        with open(manifest_path, "w", encoding="utf-8") as f:
            json.dump(manifest, f, ensure_ascii=False, indent=2)
            f.write("\n")
        if verbose:
            print(f"[manifest] {manifest_path}  ({len(manifest['textures'])} 条)")
    return report


def contact_sheet(out_path: str, cols: int = 5) -> None:
    """自检用联络表：把所有贴图拼成一张图（不提交进仓库）。"""
    files = [f for f in sorted(os.listdir(OUT_DIR)) if f.endswith(".png")]
    if not files:
        return
    cell = 220
    rows = (len(files) + cols - 1) // cols
    sheet = Image.new("RGBA", (cols * cell, rows * cell), (238, 234, 228, 255))
    for i, name in enumerate(files):
        im = Image.open(os.path.join(OUT_DIR, name)).convert("RGBA")
        im.thumbnail((cell - 16, cell - 16), Image.LANCZOS)
        x = (i % cols) * cell + (cell - im.width) // 2
        y = (i // cols) * cell + (cell - im.height) // 2
        sheet.alpha_composite(im, (x, y))
    sheet.convert("RGB").save(out_path, quality=92)
    print(f"[contact] {out_path}")


def preview_sheet(out_path: str, cols: int = 5, cell: int = 220) -> None:
    """**运行效果模拟**：按渲染层的算法（cover + scale + 判定轮廓遮罩）把贴图贴到
    形状上，看游戏里真正会看到什么。

    复刻 `render/shapeDraw.ts` 的 fitScale / placeSprite 与 `createTexturedNode`
    的遮罩：贴图等比缩放到 max(bw, bh) * scale，中心对齐形状包围盒，再用形状的
    判定多边形做遮罩。
    """
    levels = load_levels()
    bg = (255, 248, 240)
    items: List[Tuple[str, Image.Image]] = []
    for spec in TEX_SPECS:
        if not spec.get("level"):
            continue
        shape, emoji = level_shape(levels, spec["level"])
        bw, bh = float(shape["width"]), float(shape["height"])
        tex = Image.open(os.path.join(OUT_DIR, f"{spec['id']}.png")).convert("RGBA")
        tw = tex.width
        base = max(bw / tw, bh / tw)              # fitScale: cover
        k = base * RUNTIME_SCALE
        drawn = tex.resize((max(1, int(round(tw * k))), max(1, int(round(tw * k)))),
                           Image.LANCZOS)
        # 判定轮廓（设计稿坐标）→ 画布坐标（精灵被放在包围盒中心）
        poly = shape_polygon(shape)
        cx, cy = bw / 2.0, bh / 2.0
        sc = k
        off_x = cx - drawn.width / 2.0
        off_y = cy - drawn.height / 2.0
        # 遮罩多边形：形状局部坐标 → 精灵像素（精灵像素 = 设计稿像素）
        pts = [(x - off_x, y - off_y) for x, y in poly]
        mask = Image.new("L", drawn.size, 0)
        dm = ImageDraw.Draw(mask)
        dm.polygon(pts, fill=255)
        # 洞（判定同源：holes 在关卡数据里是绝对坐标，减掉形状包围盒原点）
        for hole in shape.get("holes", []) or []:
            hp = shape_polygon(hole)
            hx, hy = float(shape["x"]), float(shape["y"])
            hpts = [(x - hx - off_x, y - hy - off_y) for x, y in hp]
            dm.polygon(hpts, fill=0)
        drawn.putalpha(Image.composite(drawn.getchannel("A"),
                                       Image.new("L", drawn.size, 0), mask))
        board = Image.new("RGBA", drawn.size, bg + (255,))
        board.alpha_composite(drawn, (0, 0))
        canvas = board.crop((int(round(-off_x)), int(round(-off_y)),
                             int(round(-off_x + bw)), int(round(-off_y + bh))))
        canvas.thumbnail((cell - 16, cell - 16), Image.LANCZOS)
        items.append((f"{emoji} {spec['id']}", canvas))

    rows = (len(items) + cols - 1) // cols
    sheet = Image.new("RGBA", (cols * cell, rows * cell), (236, 232, 226, 255))
    for i, (_, im) in enumerate(items):
        x = (i % cols) * cell + (cell - im.width) // 2
        y = (i // cols) * cell + (cell - im.height) // 2
        sheet.alpha_composite(im, (x, y))
    sheet.convert("RGB").save(out_path, quality=92)
    print(f"[preview] {out_path}")


def main(argv: Optional[List[str]] = None) -> int:
    ap = argparse.ArgumentParser(description="生成可切物精灵贴图")
    ap.add_argument("--png-only", action="store_true", help="只出图，不写 data/textures.json")
    ap.add_argument("--contact", action="store_true", help="额外输出联络表（自检）")
    ap.add_argument("--preview", action="store_true", help="额外输出「运行效果模拟」图（自检）")
    ap.add_argument("--contact-out", default=os.path.join(ROOT, "docs", "art", "contact-sheet.jpg"))
    ap.add_argument("--preview-out", default=os.path.join(ROOT, "docs", "art", "preview-sheet.jpg"))
    args = ap.parse_args(argv)

    report = render_all(write_manifest=not args.png_only)
    if args.contact:
        contact_sheet(args.contact_out)
    if args.preview:
        preview_sheet(args.preview_out)
    over = [r for r in report if r["size"] > MAX_BYTES]
    if over:
        print(f"[warn] {len(over)} 张超过 {MAX_BYTES//1024}KB：" +
              ", ".join(f"{r['id']}({r['size']//1024}KB)" for r in over))
    return 0


if __name__ == "__main__":
    sys.exit(main())
