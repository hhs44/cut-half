#!/usr/bin/env python3
"""verify-promo-inputs.py — 核 worker 交付的「合成输入资产 sha256 清单」是否真的用了仓库里的真实游戏素材。

背景（2026-12-24）：a2 批次被队长判「不过」——官方 asset-library 硬规则
「纯色/渐变背景只放标题不够，必须有可辨识游戏美术内容」+ 上一轮驳回原话「拼贴感强」
两条都没解决；视觉模型原话是「背景是虚化的米灰色几何分块，无角色/UI/图标/场景道具等
可识别游戏美术元素」「文字、卡通西瓜与背景风格和光影分离，像后期叠加的合成画面」。

于是验收从「看图」升级成可核的事实：**合成输入清单必须命中仓库真实素材的 blob sha256**
（public/textures 26 张真实水果贴图 + public/assets/ui/{game,menu,panel}.png）。
清单里一个真实贴图都没有 → 说明又是程序化生成 → 直接判不过，不必等目视。

用法：
  # 清单格式宽松支持：
  #   [{"path": "...", "sha256": "..."}, ...]   或   {"path": "sha256", ...}
  python3 verify-promo-inputs.py <inputs.json>

退出码：
  0 = 命中真实素材（≥1 条）
  1 = 未命中任何真实素材 → 判不过
  2 = 清单缺失/格式无法解析

基线：docs/compliance/tools/real-art-baseline.json（origin/main 的 blob sha256）。
基线可随时重算：git cat-file blob origin/main:<path> | shasum -a 256
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

BASELINE = Path(__file__).with_name("real-art-baseline.json")


def load_baseline() -> list[dict]:
    data = json.loads(BASELINE.read_text())
    return data["files"]


def normalize(raw) -> list[tuple[str | None, str]]:
    """把各种清单格式统一成 (path, sha256) 列表。"""
    out: list[tuple[str | None, str]] = []
    if isinstance(raw, list):
        for item in raw:
            if isinstance(item, dict):
                sha = item.get("sha256") or item.get("hash") or item.get("blob_sha256")
                if sha:
                    out.append((item.get("path") or item.get("name"), str(sha).lower()))
            elif isinstance(item, str):
                out.append((None, item.lower()))
    elif isinstance(raw, dict):
        for k, v in raw.items():
            if isinstance(v, dict):
                sha = v.get("sha256") or v.get("hash")
                if sha:
                    out.append((v.get("path") or k, str(sha).lower()))
            elif isinstance(v, str) and len(v) == 64:
                out.append((k, v.lower()))
    return out


def main() -> None:
    if len(sys.argv) < 2:
        print(__doc__)
        raise SystemExit(2)
    p = Path(sys.argv[1])
    if not p.exists():
        print(f"清单不存在：{p}")
        raise SystemExit(2)
    try:
        raw = json.loads(p.read_text())
    except json.JSONDecodeError as e:
        print(f"清单不是合法 JSON：{e}")
        raise SystemExit(2)

    items = normalize(raw)
    if not items:
        print("清单里没有可识别的 sha256 条目")
        raise SystemExit(2)

    base = load_baseline()
    by_sha = {f["sha256"].lower(): f for f in base}

    hits, misses = [], []
    for path, sha in items:
        hit = by_sha.get(sha)
        if hit:
            hits.append((path, hit["path"], hit["sha256"]))
        else:
            misses.append((path, sha))

    print(f"清单条目：{len(items)}　真实素材基线：{len(base)} 条")
    if hits:
        print(f"\n✅ 命中真实游戏素材 {len(hits)} 条：")
        for given, real, sha in hits:
            print(f"   {given or '(无路径)'}  →  {real}  {sha[:16]}…")
    else:
        print("\n❌ 未命中任何真实游戏素材 —— 等于程序化生成，按 2026-12-24 判词直接判不过。")
    if misses:
        print(f"\n未命中的条目（{len(misses)} 条，前 15）：")
        for path, sha in misses[:15]:
            print(f"   {path or '(无路径)'}  {sha[:16]}…")
    raise SystemExit(0 if hits else 1)


if __name__ == "__main__":
    main()
