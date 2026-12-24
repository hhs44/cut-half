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

  # 更强的两道闸口（推荐）：
  #   --script <合成脚本> → 除清单命中外，还核**脚本源码真的从仓库路径读贴图**
  python3 verify-promo-inputs.py <inputs.json> --script docs/art/promo-v2/gen_promo_v3.py

为什么加闸口 2.0：清单是 worker 自报的，**自报能骗过**（列了真实贴图的 sha256、实际仍程序化画）。
脚本源码里的路径引用骗不了 —— 要用真贴图字节就必须真的从 `public/textures/*.png` 读。

退出码：
  0 = 命中真实素材（≥1 条）；给了 --script 时还要求脚本引用了仓库真实贴图路径
  1 = 未命中任何真实素材，或脚本未引用仓库真实贴图路径 → 判不过
  2 = 清单缺失/格式无法解析

基线：docs/compliance/tools/real-art-baseline.json（origin/main 的 blob sha256）。
基线可随时重算：git cat-file blob origin/main:<path> | shasum -a 256
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

BASELINE = Path(__file__).with_name("real-art-baseline.json")


def load_baseline() -> list[dict]:
    data = json.loads(BASELINE.read_text())
    return data["files"]


def normalize(raw) -> list[tuple[str | None, str]]:
    """把各种清单格式统一成 (path, sha256) 列表。

    支持：顶层 list、顶层 path→sha256 字典、{"note":..., "files":[...]} 这类带包装的字典。
    包装字典会递归展开（实测 worker 的 promo-inputs.json 就是这种形状，2026-12-24）。
    """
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
        # 带包装的清单：{"note": ..., "files": [...]} —— 递归展开内层列表
        if isinstance(raw.get("files"), list):
            out.extend(normalize(raw["files"]))
        for k, v in raw.items():
            if k == "files":
                continue
            if isinstance(v, dict):
                sha = v.get("sha256") or v.get("hash")
                if sha:
                    out.append((v.get("path") or k, str(sha).lower()))
            elif isinstance(v, str) and len(v) == 64:
                out.append((k, v.lower()))
    return out


def script_refs(script: Path) -> tuple[set[str], set[str]]:
    """闸口 2.0：合成脚本源码里引用的仓库真实贴图路径。

    自报的清单能骗过，源码里的路径引用骗不了 —— 要用真贴图字节就必须真的从
    public/textures/*.png 读。

    两档证据：
      A（强）连续路径字面量，如 "public/textures/watermelon.png"
      B（兜底）分段拼接，如 os.path.join(ROOT, "public", "textures", name)
         —— 出现 "public" 与 "textures"/"assets"/"ui" 构造，且出现基线贴图 basename
    """
    text = script.read_text(errors="ignore")
    direct = set(re.findall(r"public/(?:textures|assets/ui)/[A-Za-z0-9_./-]+\.png", text))
    segmented: set[str] = set()
    if re.search(r"[\"']public[\"']", text) and re.search(r"[\"'](?:textures|assets|ui)[\"']", text):
        for f in load_baseline():
            name = f["path"].rsplit("/", 1)[-1]
            if re.search(rf"[\"']{re.escape(name)}[\"']", text):
                segmented.add(f["path"])
    return direct, segmented


def main() -> None:
    argv = sys.argv[1:]
    script_arg: Path | None = None
    if "--script" in argv:
        i = argv.index("--script")
        if i + 1 >= len(argv):
            print("--script 后面要跟脚本路径")
            raise SystemExit(2)
        script_arg = Path(argv[i + 1])
        argv = argv[:i] + argv[i + 2:]
    if not argv:
        print(__doc__)
        raise SystemExit(2)
    p = Path(argv[0])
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
    base_paths = {f["path"] for f in base}

    hits, misses = [], []
    for path, sha in items:
        hit = by_sha.get(sha)
        if hit:
            hits.append((path, hit["path"], hit["sha256"]))
        else:
            misses.append((path, sha))

    print(f"清单条目：{len(items)}　真实素材基线：{len(base)} 条")
    if hits:
        print(f"\n✅ 闸口 1.0 命中真实游戏素材 {len(hits)} 条：")
        for given, real, sha in hits:
            print(f"   {given or '(无路径)'}  →  {real}  {sha[:16]}…")
    else:
        print("\n❌ 闸口 1.0 未命中任何真实游戏素材 —— 等于程序化生成，按 2026-12-24 判词直接判不过。")
    if misses:
        print(f"\n未命中的条目（{len(misses)} 条，前 15）：")
        for path, sha in misses[:15]:
            print(f"   {path or '(无路径)'}  {sha[:16]}…")

    script_ok = True
    if script_arg is not None:
        if not script_arg.exists():
            print(f"\n❌ 闸口 2.0 合成脚本不存在：{script_arg}")
            script_ok = False
        else:
            direct, segmented = script_refs(script_arg)
            good = sorted(r for r in (direct | segmented) if r in base_paths)
            print(f"\n闸口 2.0 合成脚本：{script_arg}")
            print(f"   A 档（连续路径字面量）命中 {len(direct)} 个；B 档（分段拼接 + basename）命中 {len(segmented)} 个")
            for g in good[:14]:
                tag = "A" if g in direct else "B"
                print(f"   ✅ [{tag}] {g}")
            if not good:
                print("   ❌ 未引用任何仓库真实贴图路径 —— 脚本没用真贴图字节，判不过。")
                script_ok = False
    else:
        print("\n（未给 --script，跳过闸口 2.0；正式验收请一并给合成脚本路径）")

    ok = bool(hits) and script_ok
    print(f"\n结论：{'通过' if ok else '不通过'}")
    raise SystemExit(0 if ok else 1)


if __name__ == "__main__":
    main()
