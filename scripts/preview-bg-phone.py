#!/usr/bin/env python3
"""背景材质「模拟实机」预览图 —— 背景素材的验收工具。

为什么需要它：只看空背景容易高估材质（放大看有纹，缩到手机尺寸就没了）。
所以这里把每张背景**缩到手机屏尺寸**（180×320），再在上面压上
精灵 + 按钮 + 顶栏小字，模拟真实画面；并输出

- `preview-bg-phone.png`：四张场景的手机尺寸模拟实机拼图（4 联排）
- `preview-bg-zoom.png`：同四张的 4 倍放大切片（检查有没有规则等距条纹）

用法：
    python3 scripts/preview-bg-phone.py [--out 目录]

素材来源：仓库内 `public/assets/ui/*.png`（占位图或美术稿，同名覆盖即生效）
与 `public/textures/*.png`（可切物精灵）。全部是仓库自带素材，不联网。
"""

from __future__ import annotations

import argparse
import glob
import os

from PIL import Image, ImageDraw, ImageFont

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
UI_DIR = os.path.join(REPO, "public", "assets", "ui")
TEX_DIR = os.path.join(REPO, "public", "textures")

PHONE_W, PHONE_H = 180, 320

# 中文小字用的系统字体（macOS 自带）；找不到就退化成纯色块
FONT_CANDIDATES = [
    "/System/Library/Fonts/PingFang.ttc",
    "/System/Library/Fonts/Hiragino Sans GB.ttc",
    "/Library/Fonts/Arial Unicode.ttf",
]


def load_font(size: int):
    for path in FONT_CANDIDATES:
        if os.path.exists(path):
            try:
                return ImageFont.truetype(path, size)
            except OSError:
                continue
    return None


def pick_sprite(names: list[str]) -> Image.Image | None:
    for name in names:
        for path in sorted(glob.glob(os.path.join(TEX_DIR, f"{name}*.png"))):
            return Image.open(path).convert("RGBA")
    return None


def compose_phone(bg_path: str, sprites: list[Image.Image]) -> Image.Image:
    """把一张背景压到手机尺寸，再叠上精灵 / 按钮 / 顶栏小字。"""
    bg = Image.open(bg_path).convert("RGB").resize((PHONE_W, PHONE_H), Image.LANCZOS)
    canvas = bg.convert("RGBA")

    # 精灵：主体占中间偏上（切物界面的大致构图）
    for i, sprite in enumerate(sprites):
        size = int(PHONE_W * (0.42 if i == 0 else 0.24))
        s = sprite.resize((size, size), Image.LANCZOS)
        x = int(PHONE_W * (0.18 if i == 0 else 0.60))
        y = int(PHONE_H * (0.26 if i == 0 else 0.44))
        canvas.alpha_composite(s, (x, y))

    draw = ImageDraw.Draw(canvas)
    font = load_font(9)
    # 顶栏：关卡名小字（左）+ 刀数（右）
    draw.rectangle([0, 0, PHONE_W, 16], fill=(255, 250, 240, 205))
    if font is not None:
        draw.text((5, 4), "第 3 关 · 水果", fill=(122, 62, 18), font=font)
        draw.text((PHONE_W - 26, 4), "3/3", fill=(122, 62, 18), font=font)
    else:
        draw.rectangle([5, 6, 46, 9], fill=(122, 62, 18))
        draw.rectangle([PHONE_W - 24, 6, PHONE_W - 8, 9], fill=(122, 62, 18))

    # 按钮：暖赭石主按钮 + 描边 + 文字
    bx0, by0, bx1, by1 = 40, PHONE_H - 52, PHONE_W - 40, PHONE_H - 24
    draw.rounded_rectangle([bx0, by0, bx1, by1], radius=8, fill=(255, 138, 76), outline=(122, 62, 18), width=2)
    if font is not None:
        label = "开始游戏"
        tw = draw.textlength(label, font=font)
        draw.text(((bx0 + bx1 - tw) / 2, by0 + 6), label, fill=(122, 62, 18), font=font)

    # 底部次要按钮（ghost）
    draw.rounded_rectangle(
        [bx0 + 14, by1 + 8, bx1 - 14, by1 + 26], radius=6, fill=(255, 250, 240, 120), outline=(150, 110, 80), width=1
    )
    return canvas.convert("RGB")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=os.path.join(REPO, "docs", "art"))
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)

    scenes = ["menu", "levelselect", "game", "endless"]
    sprites = [
        s
        for s in (pick_sprite(["apple"]), pick_sprite(["orange"]), pick_sprite(["strawberry"]))
        if s is not None
    ]

    phones = []
    for name in scenes:
        path = os.path.join(UI_DIR, f"{name}.png")
        if not os.path.exists(path):
            print(f"[preview] 跳过 {name}（缺 {path}）")
            continue
        phones.append(compose_phone(path, sprites))

    if not phones:
        raise SystemExit("没有可用的背景素材")

    sheet = Image.new("RGB", (PHONE_W * len(phones), PHONE_H), (255, 255, 255))
    for i, p in enumerate(phones):
        sheet.paste(p, (i * PHONE_W, 0))
    phone_out = os.path.join(args.out, "preview-bg-phone.png")
    sheet.save(phone_out)
    print(f"[preview] 手机尺寸模拟实机 → {phone_out}（{sheet.size[0]}×{sheet.size[1]}）")

    # 4 倍放大切片：检查有没有「规则等距条纹」
    zoom_w, zoom_h = 120, 213
    zoom = Image.new("RGB", (zoom_w * len(phones), zoom_h), (255, 255, 255))
    for i, name in enumerate(scenes):
        path = os.path.join(UI_DIR, f"{name}.png")
        if not os.path.exists(path):
            continue
        bg = Image.open(path).convert("RGB")
        crop = bg.crop((120, 300, 120 + zoom_w * 3, 300 + zoom_h * 3)).resize((zoom_w, zoom_h), Image.LANCZOS)
        zoom.paste(crop, (i * zoom_w, 0))
    zoom_out = os.path.join(args.out, "preview-bg-zoom.png")
    zoom.save(zoom_out)
    print(f"[preview] 放大切片 → {zoom_out}")


if __name__ == "__main__":
    main()
