#!/usr/bin/env python3
"""gen_promo.py — 切得刚刚好 · TapTap 图标与宣传图生成器（美术官 2026-12-23）

产物（全部程序化绘制，零第三方素材；游戏内精灵来自本仓库 public/textures/，保证画风一致）：
  png/taptap/icon_512.png
  png/taptap/promo_landscape_1920x1080.png
  png/taptap/promo_square_1440x1440.png

设计令牌真源：docs/art/ui-material-slots.md（品牌色板 / 文字层级）。
画面文字规则（TapTap 12-22 机审驳回）：**画面上只允许出现游戏名「切得刚刚好」这 5 个字**，
不得出现英文 LOGO、卖点胶囊、关卡物体名、刀数等任何其它文案（2026-12-23 主程要求删掉「CUT HALF」）。

视觉概念：西瓜精灵本身已是「切开的横截面」→ 直接表达切物题材；
在其上叠一道自由挥刀留下的斜切光痕（游戏机制：自由挥刀 → 系统取直 → 切一半），
刀在旁侧与光痕同角度，不压主体；台面上只留 2 颗小果作景深，均有同向投影。
"""
from __future__ import annotations

import math
import os
import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, ".."))
OUT = os.path.join(ROOT, "png", "taptap")
SPRITES = os.path.join(ROOT, "refs", "sprites")

# ---------------------------------------------------------------- 品牌色
C = {
    "cream": (255, 250, 242),
    "brand": (255, 122, 61),
    "brand_deep": (210, 84, 27),
    "brand_ink": (184, 67, 15),
    "brand_soft": (255, 193, 120),
    "honey": (255, 176, 32),
    "cocoa": (74, 36, 8),
    "cocoa_soft": (122, 78, 40),
    "gold": (255, 213, 74),
    "ink": (58, 36, 18),
}

CJK_FONT = "/System/Library/Fonts/Hiragino Sans GB.ttc"
CJK_INDEX = 2  # W6


def cjk(size: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(CJK_FONT, size, index=CJK_INDEX)


# ---------------------------------------------------------------- 背景
def gradient_bg(w: int, h: int, top, mid, bot, seed: int = 7) -> Image.Image:
    ys = np.linspace(0.0, 1.0, h)
    stops = np.array([0.0, 0.45, 1.0])
    cols = np.array([top, mid, bot], dtype=float)
    arr = np.empty((h, w, 3))
    for c in range(3):
        arr[..., c] = np.interp(ys, stops, cols[:, c])[:, None]
    rng = np.random.default_rng(seed)
    arr += rng.normal(0.0, 1.4, arr.shape)
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB")


def apply_glow(img: Image.Image, cx: float, cy: float, r: float,
               color=(255, 240, 205), strength: float = 0.5) -> Image.Image:
    w, h = img.size
    yy, xx = np.mgrid[0:h, 0:w].astype(float)
    d = np.sqrt(((xx - cx) / (r * w)) ** 2 + ((yy - cy) / (r * w)) ** 2)
    a = (np.clip(1.0 - d, 0.0, 1.0) ** 2 * strength)[..., None]
    layer = np.array(color, dtype=float)[None, None, :] / 255.0
    arr = np.asarray(img).astype(float) / 255.0
    out = 1.0 - (1.0 - arr) * (1.0 - layer * a)
    return Image.fromarray(np.clip(out * 255, 0, 255).astype(np.uint8), "RGB")


def vignette(img: Image.Image, strength: float = 0.22) -> Image.Image:
    w, h = img.size
    yy, xx = np.mgrid[0:h, 0:w].astype(float)
    nx = (xx / w - 0.5) * 2
    ny = (yy / h - 0.5) * 2
    r = np.sqrt(nx * nx * 0.9 + ny * ny)
    t = (np.clip((r - 0.55) / 0.75, 0, 1) ** 1.6 * strength)[..., None]
    arr = np.asarray(img).astype(float) * (1 - t)
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB")


def wood_band(w: int, h: int, seed: int = 11) -> Image.Image:
    yy, xx = np.mgrid[0:h, 0:w].astype(float)
    ny = yy / h
    rng = np.random.default_rng(seed)
    warp = rng.random((6, 6))
    yi = np.linspace(0, 6, h, endpoint=False)
    xi = np.linspace(0, 6, w, endpoint=False)
    y0 = np.floor(yi).astype(int)
    x0 = np.floor(xi).astype(int)
    fy = (yi - y0)[:, None]
    fx = (xi - x0)[None, :]
    y1 = (y0 + 1) % 6
    x1 = (x0 + 1) % 6
    a = warp[np.ix_(y0, x0)]
    b = warp[np.ix_(y0, x1)]
    c = warp[np.ix_(y1, x0)]
    d = warp[np.ix_(y1, x1)]
    fy = fy * fy * (3 - 2 * fy)
    fx = fx * fx * (3 - 2 * fx)
    n = (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy
    rings = np.sin((ny * 9.0 + n * 2.4) * np.pi)
    base = np.array([206, 158, 112], dtype=float)
    shade = 1.0 + 0.045 * rings + 0.03 * (n - 0.5)
    arr = np.clip(base * shade[..., None], 0, 255)
    return Image.fromarray(arr.astype(np.uint8), "RGB")


def board_with_fade(w: int, h: int, band_h: int) -> Image.Image:
    """木案台面 + 与背景的柔和过渡（顶部羽化，避免硬边）。"""
    band = wood_band(w, band_h).filter(ImageFilter.GaussianBlur(1.0))
    fade = Image.new("L", (w, band_h), 0)
    fd = ImageDraw.Draw(fade)
    for i in range(band_h):
        fd.line([(0, i), (w, i)], fill=int(165 * (i / band_h) ** 0.55))
    band.paste(Image.new("RGB", (w, band_h), (255, 214, 165)), (0, 0), fade)
    out = Image.new("RGB", (w, h), (255, 214, 165))
    out.paste(band, (0, 0))
    return out


# ---------------------------------------------------------------- 精灵合成
def load_sprite(name: str) -> Image.Image:
    return Image.open(os.path.join(SPRITES, f"{name}.png")).convert("RGBA")


def ellipse_shadow(canvas: Image.Image, cx: float, cy: float, rx: float, ry: float,
                   alpha: int = 70, blur: int = 24) -> None:
    """接触阴影（椭圆），统一向右下偏移，所有物件同一光向。"""
    pad = blur * 3
    w = int(rx * 2 + pad * 2)
    h = int(ry * 2 + pad * 2)
    sh = Image.new("RGBA", (w, h), (74, 36, 8, 0))
    ImageDraw.Draw(sh).ellipse([pad, pad, pad + rx * 2, pad + ry * 2], fill=(74, 36, 8, alpha))
    sh = sh.filter(ImageFilter.GaussianBlur(blur))
    canvas.alpha_composite(sh, (int(cx - rx - pad), int(cy - ry - pad)))


def paste_sprite(canvas: Image.Image, name: str, size: int,
                 pos: tuple[int, int], shadow: bool = True) -> Image.Image:
    sp = load_sprite(name).resize((size, size), Image.LANCZOS)
    if shadow:
        ellipse_shadow(canvas, pos[0] + size * 0.5, pos[1] + size * 0.94,
                       size * 0.34, size * 0.075)
    canvas.alpha_composite(sp, pos)
    return sp


# ---------------------------------------------------------------- 切痕与刀
def slash(canvas: Image.Image, cx: float, cy: float, length: float,
          angle: float) -> None:
    """自由挥刀留下的斜切光痕：外发光 + 亮芯 + 细暗下沿。"""
    dx, dy = math.cos(angle), math.sin(angle)
    x0, y0 = cx - dx * length / 2, cy - dy * length / 2
    x1, y1 = cx + dx * length / 2, cy + dy * length / 2

    glow = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.line([(x0, y0), (x1, y1)], fill=(255, 250, 235, 210), width=int(length * 0.055))
    glow = glow.filter(ImageFilter.GaussianBlur(length * 0.05))
    canvas.alpha_composite(glow)

    core = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    cd = ImageDraw.Draw(core)
    cd.line([(x0, y0), (x1, y1)], fill=(255, 253, 246, 245), width=max(3, int(length * 0.018)))
    cd.line([(x0 + 3, y0 + 3), (x1 + 3, y1 + 3)], fill=(150, 92, 44, 90),
            width=max(2, int(length * 0.010)))
    canvas.alpha_composite(core)


def draw_knife(canvas: Image.Image, length: int, angle: float,
               center: tuple[int, int]) -> None:
    """程序化厨刀：亮金属刀身 + 刀口高光 + 深木柄 + 铆钉。"""
    w = int(length * 0.30)
    h = length
    knife = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(knife)

    # 刀身：左侧厚、右侧收尖的铲形
    top = int(h * 0.26)
    bot = int(h * 0.74)
    blade = [
        (int(w * 0.14), top),
        (int(w * 0.58), top - int(h * 0.02)),
        (int(w * 0.97), int(h * 0.50)),          # 尖
        (int(w * 0.58), bot + int(h * 0.02)),
        (int(w * 0.14), bot),
    ]
    grad = np.linspace(0.0, 1.0, h)[:, None]
    # 暖灰金属（禁冷色：不用蓝灰钢色）
    metal = (np.array([186, 172, 152]) * (1 - grad * 0.35)
             + np.array([246, 238, 222]) * (grad * 0.35))
    plane = np.clip(np.repeat(metal[:, None, :], w, axis=1), 0, 255).astype(np.uint8)
    mask = Image.new("L", (w, h), 0)
    ImageDraw.Draw(mask).polygon(blade, fill=255)
    knife.paste(Image.fromarray(plane, "RGB"), (0, 0), mask)

    # 刀口（朝向切面的一条亮边）
    edge = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    ImageDraw.Draw(edge).line([blade[1], blade[2], blade[3]],
                               fill=(255, 250, 238, 235), width=max(2, w // 26))
    knife.alpha_composite(edge)

    # 木柄
    d = ImageDraw.Draw(knife)
    d.rounded_rectangle([int(w * 0.02), int(h * 0.24), int(w * 0.30), int(h * 0.76)],
                        radius=int(w * 0.13), fill=(126, 76, 40, 255),
                        outline=(74, 36, 8, 255), width=max(2, w // 44))
    d.ellipse([int(w * 0.10), int(h * 0.30), int(w * 0.21), int(h * 0.41)],
              fill=(168, 108, 60, 255))
    d.ellipse([int(w * 0.10), int(h * 0.59), int(w * 0.21), int(h * 0.70)],
              fill=(168, 108, 60, 255))

    knife = knife.rotate(angle, resample=Image.BICUBIC, expand=True)
    # 刀的落影
    sh = Image.new("RGBA", knife.size, (74, 36, 8, 0))
    sh.putalpha(knife.getchannel("A").point(lambda v: int(v * 0.28)))
    sh = sh.filter(ImageFilter.GaussianBlur(10))
    canvas.alpha_composite(sh, (center[0] - knife.width // 2 + 10, center[1] - knife.height // 2 + 16))
    canvas.alpha_composite(knife, (center[0] - knife.width // 2, center[1] - knife.height // 2))


# ---------------------------------------------------------------- 图形 LOGO 标记
def draw_logo_badge(canvas: Image.Image, cx: float, cy: float, r: int) -> None:
    """无文字的图形 LOGO 标记：奶白圆徽章 + 半颗西瓜（切开的横截面）+ 一道刀痕。

    官方驳回第②条要「清晰标题 LOGO」，但文案红线只允许游戏名这 5 个字，
    所以 LOGO 用**纯图形**表达（徽章 + 半果 + 刀痕），画面上不出现任何字符。
    """
    # 徽章底盘：奶白 + 可可描边 + 柔和落影
    sh = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    ImageDraw.Draw(sh).ellipse([cx - r, cy - r + r * 0.10, cx + r, cy + r + r * 0.10],
                                fill=(74, 36, 8, 70))
    canvas.alpha_composite(sh.filter(ImageFilter.GaussianBlur(max(3, r // 7))))

    badge = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    bd = ImageDraw.Draw(badge)
    bd.ellipse([cx - r, cy - r, cx + r, cy + r], fill=(255, 250, 242, 250),
               outline=(74, 36, 8, 255), width=max(2, r // 22))
    # 内圈细线
    bd.ellipse([cx - r * 0.86, cy - r * 0.86, cx + r * 0.86, cy + r * 0.86],
               outline=(214, 148, 86, 255), width=max(1, r // 40))

    # ---- 被切成两半的西瓜（图形 LOGO 的主体，呼应「切一半」）----
    # 两块半圆：外弧是绿皮 + 白瓤，切面是红瓜瓤；中间留缝、各自转开 → 一眼读作「切了一半」
    hr = r * 0.58
    hx, hy = cx, cy
    gap = max(3, int(r * 0.075))
    seed_pos = ((0.34, -0.30), (0.13, -0.46), (0.30, 0.06), (0.40, -0.12),
                (0.15, 0.24), (0.06, -0.12))

    pair = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    for side in (-1, 1):
        ox = hx + side * gap * 0.5
        piece = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
        pd = ImageDraw.Draw(piece)
        # 外弧绿皮
        if side < 0:
            pd.pieslice([ox - hr, hy - hr, ox + hr, hy + hr], 90, 270, fill=(88, 132, 54, 255))
        else:
            pd.pieslice([ox - hr, hy - hr, ox + hr, hy + hr], -90, 90, fill=(88, 132, 54, 255))
        # 白瓤
        pith = hr * 0.90
        if side < 0:
            pd.pieslice([ox - pith, hy - pith, ox + pith, hy + pith], 90, 270, fill=(250, 246, 226, 255))
        else:
            pd.pieslice([ox - pith, hy - pith, ox + pith, hy + pith], -90, 90, fill=(250, 246, 226, 255))
        # 红瓜瓤
        inner = hr * 0.80
        if side < 0:
            pd.pieslice([ox - inner, hy - inner, ox + inner, hy + inner], 90, 270, fill=(230, 78, 78, 255))
        else:
            pd.pieslice([ox - inner, hy - inner, ox + inner, hy + inner], -90, 90, fill=(230, 78, 78, 255))
        # 瓜瓤渐层（中心亮红 → 外缘深红）
        rr = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
        rd = ImageDraw.Draw(rr)
        for i in range(int(inner)):
            t = i / max(1.0, inner)
            col = (int(242 - 22 * t), int(92 - 28 * t), int(82 - 22 * t), 255)
            rad = inner - i
            rd.ellipse([ox - rad, hy - rad, ox + rad, hy + rad], fill=col)
        rr.putalpha(ImageChops.multiply(rr.getchannel("A"), piece.getchannel("A")))
        piece = Image.alpha_composite(piece, rr)
        # 瓜籽（只落在这一半上）
        sd = ImageDraw.Draw(piece)
        for sx, sy in seed_pos:
            px, py = ox + side * hr * sx, hy + hr * sy
            rad = max(1, int(r * 0.038))
            sd.ellipse([px - rad, py - rad * 1.5, px + rad, py + rad * 1.5], fill=(58, 30, 14, 235))
        # 切面边缘：一道亮线，标出「刚切开」
        pd = ImageDraw.Draw(piece)
        pd.line([(ox, hy - hr * 0.98), (ox, hy + hr * 0.98)],
                fill=(255, 246, 226, 200), width=max(1, int(r * 0.035)))
        pair.alpha_composite(piece)
    # 整对微微倾斜，避免呆板；两半保持平行、缝隙均匀
    pair = pair.rotate(-7, resample=Image.BICUBIC, center=(hx, hy))
    badge.alpha_composite(pair)
    canvas.alpha_composite(badge)


# ---------------------------------------------------------------- 标题
def draw_title(canvas: Image.Image, x: int, y: int, size: int,
               align_center: bool = False) -> int:
    """游戏名「切得刚刚好」——画面上**唯一**的文字（无英文 LOGO、无副标题、无胶囊）。

    对比度口径：标题字色 brand_ink #b8430f 对奶白底 = 5.25:1（≥4.5:1 要求）。
    奶白描边 + 落影让标题从背景里浮出来，任何元素都不压标题。
    """
    d = ImageDraw.Draw(canvas)
    f = cjk(size)
    text = "切得刚刚好"
    bbox = d.textbbox((0, 0), text, font=f)
    tw = bbox[2] - bbox[0]
    if align_center:
        x = x - tw // 2

    # 奶白描边（向外 3px），保证任何底色上都读得出
    for dxo, dyo in ((-3, 0), (3, 0), (0, -3), (0, 3), (-2, -2), (2, -2), (-2, 2), (2, 2)):
        d.text((x + dxo, y + dyo), text, font=f, fill=(255, 250, 242, 235))
    # 落影：让标题从背景里浮出来，不靠描边抢对比度
    d.text((x + 5, y + 7), text, font=f, fill=(74, 36, 8, 90))
    d.text((x, y), text, font=f, fill=C["brand_ink"])
    return y + (bbox[3] - bbox[1]) + int(size * 0.06)


# ---------------------------------------------------------------- 图标
def gen_icon() -> None:
    S = 512
    img = gradient_bg(S, S, (255, 243, 222), (255, 208, 156), (255, 176, 112), seed=21)
    img = apply_glow(img, S * 0.5, S * 0.34, S * 0.9, (255, 246, 218), 0.55)
    img = vignette(img, 0.20)
    canvas = img.convert("RGBA")

    # 西瓜横截面居中（本身即「切开的」）
    size = 340
    sp = load_sprite("watermelon").resize((size, size), Image.LANCZOS)
    ellipse_shadow(canvas, S * 0.5, S * 0.80, size * 0.33, size * 0.07, alpha=80)
    canvas.alpha_composite(sp, (int(S * 0.5 - size / 2), int(S * 0.5 - size / 2 + 8)))

    # 斜切光痕（游戏机制）
    slash(canvas, S * 0.5, S * 0.5, size * 0.80, math.radians(-26))

    # 刀置于右下、不压主体
    draw_knife(canvas, 250, math.radians(-24), (int(S * 0.74), int(S * 0.80)))

    out = canvas.convert("RGB")
    out.save(os.path.join(OUT, "icon_512.png"), "PNG", optimize=True)
    print("icon_512.png", out.size)


# ---------------------------------------------------------------- 横版宣传图
def gen_landscape() -> None:
    W, H = 1920, 1080
    img = gradient_bg(W, H, (255, 246, 232), (255, 224, 186), (255, 198, 143), seed=33)
    img = apply_glow(img, W * 0.66, H * 0.28, W * 0.5, (255, 247, 214), 0.55)
    band = board_with_fade(W, int(H * 0.34), int(H * 0.34))
    img.paste(band, (0, H - band.height))
    img = vignette(img, 0.24)
    canvas = img.convert("RGBA")

    # 主体西瓜
    size = 720
    hx, hy = 1210, 250
    sp = load_sprite("watermelon").resize((size, size), Image.LANCZOS)
    ellipse_shadow(canvas, hx + size * 0.5, hy + size * 0.93, size * 0.34, size * 0.075)
    canvas.alpha_composite(sp, (hx, hy))
    slash(canvas, hx + size * 0.5, hy + size * 0.5, size * 0.74, math.radians(-24))

    # 刀：右上斜向，与切痕平行但不压主体
    draw_knife(canvas, 620, math.radians(-24), (1500, 300))

    # 台面上两枚小果（景深），同一光向
    paste_sprite(canvas, "strawberry", 200, (640, 770))
    paste_sprite(canvas, "pineapple", 190, (880, 790))

    # 图形 LOGO 标记（无任何文字）：左上角徽章
    draw_logo_badge(canvas, 132, 138, 74)

    draw_title(canvas, 160, 300, 168)

    out = canvas.convert("RGB")
    out.save(os.path.join(OUT, "promo_landscape_1920x1080.png"), "PNG", optimize=True)
    print("promo_landscape_1920x1080.png", out.size)


# ---------------------------------------------------------------- 方形宣传图
def gen_square() -> None:
    W = H = 1440
    img = gradient_bg(W, H, (255, 246, 232), (255, 224, 186), (255, 195, 138), seed=44)
    img = apply_glow(img, W * 0.5, H * 0.30, W * 0.62, (255, 248, 218), 0.5)
    band = board_with_fade(W, int(H * 0.30), int(H * 0.30))
    img.paste(band, (0, H - band.height))
    img = vignette(img, 0.22)
    canvas = img.convert("RGBA")

    size = 560
    hx, hy = 440, 470
    sp = load_sprite("watermelon").resize((size, size), Image.LANCZOS)
    ellipse_shadow(canvas, hx + size * 0.5, hy + size * 0.93, size * 0.34, size * 0.075)
    canvas.alpha_composite(sp, (hx, hy))
    slash(canvas, hx + size * 0.5, hy + size * 0.5, size * 0.74, math.radians(-24))

    draw_knife(canvas, 460, math.radians(-24), (1010, 560))

    paste_sprite(canvas, "strawberry", 160, (150, 930))
    paste_sprite(canvas, "pineapple", 150, (1150, 950))

    # 图形 LOGO 标记（无任何文字）：左上角徽章
    draw_logo_badge(canvas, 118, 124, 68)

    draw_title(canvas, W // 2, 130, 150, align_center=True)

    out = canvas.convert("RGB")
    out.save(os.path.join(OUT, "promo_square_1440x1440.png"), "PNG", optimize=True)
    print("promo_square_1440x1440.png", out.size)


def main() -> None:
    os.makedirs(OUT, exist_ok=True)
    gen_icon()
    gen_landscape()
    gen_square()


if __name__ == "__main__":
    main()
