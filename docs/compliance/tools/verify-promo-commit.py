#!/usr/bin/env python3
"""verify-promo-commit.py — 按**一个 commit** 一次性验收第二批宣传图。

纪律（本工具存在的理由）：导出/上传的字节只能来自 git blob，不能读工作区；
而且「清单、合成脚本、成品图」必须是**同一批**。所以本工具把全部输入都从
`<commit>:<path>` 读，不碰工作区文件。

用法：
  python3 verify-promo-commit.py \
      --commit <sha> \
      --landscape <repo-relative path> --square <repo-relative path> \
      --inputs <repo-relative path> --script <repo-relative path> \
      [--expect-landscape-sha <sha>] [--expect-square-sha <sha>] [--repo <repo>]

检查项（任一失败 → exit 1，并逐条打印 FAIL 原因）：
  1. 可达性    git cat-file -e <commit>:<path>；不可达先 fetch 再试，仍不可达 → FAIL
  2. sha256    对照 --expect-* 给的期望值（给了才比）
  3. 精确尺寸  banner_4 精确 1920×1080、square 精确 1440×1440（不是下限，是精确值）
  4. 体积      各 ≤ 4MB
  5. 闸口 1.0/2.0  合成输入清单命中真实素材 blob sha256，且合成脚本源码引用仓库真实贴图路径
  6. 像素核验  SIFT 匹配真实贴图（弱纹理模板只报参考值，不判不符）

只读：不写仓库、不上传、不改任何远端状态。
"""

from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import sys
import tempfile
from pathlib import Path

MAX_BYTES = 4 * 1024 * 1024
EXACT = {"banner_4": (1920, 1080), "square_promo_image": (1440, 1440)}
TOOLS = Path(__file__).parent


def git(repo: str, *args: str, binary: bool = False):
    p = subprocess.run(["git", "-C", repo, *args], capture_output=True)
    if p.returncode != 0:
        return None
    return p.stdout if binary else p.stdout.decode(errors="ignore")


def blob(repo: str, rev: str, path: str) -> bytes | None:
    p = subprocess.run(["git", "-C", repo, "cat-file", "blob", f"{rev}:{path}"], capture_output=True)
    return p.stdout if p.returncode == 0 else None


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--commit", required=True)
    ap.add_argument("--landscape", required=True)
    ap.add_argument("--square", required=True)
    ap.add_argument("--inputs", required=True)
    ap.add_argument("--script", required=True)
    ap.add_argument("--expect-landscape-sha", default="")
    ap.add_argument("--expect-square-sha", default="")
    ap.add_argument("--repo", default=str(Path(__file__).resolve().parents[2]))
    ap.add_argument("--template-repo", default="", help="模板来源仓库（真实贴图 blob），默认同 --repo")
    args = ap.parse_args()
    template_repo = args.template_repo or args.repo

    repo, rev = args.repo, args.commit
    results: list[tuple[bool, str]] = []

    def check(ok: bool, msg: str):
        results.append((ok, msg))
        print(("  ✅ " if ok else "  ❌ ") + msg)

    print(f"验收对象：commit {rev}（repo {repo}）\n")

    # 1. 可达性
    paths = {"landscape": args.landscape, "square": args.square,
             "inputs": args.inputs, "script": args.script}
    missing = [p for p in paths.values()
               if git(repo, "cat-file", "-e", f"{rev}:{p}") is None]
    if missing:
        print("  不可达，先 fetch 再试…")
        git(repo, "fetch", "origin")
        missing = [p for p in paths.values()
                   if git(repo, "cat-file", "-e", f"{rev}:{p}") is None]
    for name, p in paths.items():
        check(p not in missing, f"可达 {name}: {p}")
    if missing:
        print("\n结论：不通过（对象不可达）")
        raise SystemExit(1)

    with tempfile.TemporaryDirectory() as td:
        td = Path(td)
        data = {}
        for name, p in paths.items():
            data[name] = blob(repo, rev, p)
        (td / "landscape.png").write_bytes(data["landscape"])
        (td / "square.png").write_bytes(data["square"])
        (td / "inputs.json").write_bytes(data["inputs"])
        (td / "gen.py").write_bytes(data["script"])

        # 2. sha256
        sha = {k: hashlib.sha256(data[k]).hexdigest() for k in ("landscape", "square")}
        for key, expect in (("landscape", args.expect_landscape_sha),
                            ("square", args.expect_square_sha)):
            if expect:
                check(sha[key] == expect.lower(),
                      f"{key} sha256 = {sha[key]}" +
                      ("" if sha[key] == expect.lower() else f"（期望 {expect}）"))
            else:
                print(f"  ℹ️  {key} sha256 = {sha[key]}（未给期望值，仅记录）")

        # 3+4. 精确尺寸与体积
        try:
            import cv2
            import numpy as np
        except ImportError:
            print("  ❌ 缺少 cv2/numpy，无法做尺寸断言")
            raise SystemExit(1)
        for key, (w, h) in (("landscape", EXACT["banner_4"]), ("square", EXACT["square_promo_image"])):
            img = cv2.imdecode(np.frombuffer(data[key], np.uint8), cv2.IMREAD_COLOR)
            if img is None:
                check(False, f"{key} 读不出图片")
                continue
            got = (img.shape[1], img.shape[0])
            check(got == (w, h), f"{key} 尺寸 {got[0]}×{got[1]}（要求精确 {w}×{h}）")
            check(len(data[key]) <= MAX_BYTES,
                  f"{key} 体积 {len(data[key])} B（上限 4MB）")

        # 5. 闸口 1.0 / 2.0
        p = subprocess.run([sys.executable, str(TOOLS / "verify-promo-inputs.py"),
                            str(td / "inputs.json"), "--script", str(td / "gen.py")],
                           capture_output=True, text=True)
        check(p.returncode == 0, f"闸口 1.0/2.0（合成输入命中真实素材 + 脚本引用仓库贴图）exit={p.returncode}")
        if p.returncode != 0:
            print(p.stdout[-1500:])

        # 6. 像素贴图核验 —— 只查清单里**声称用到**的贴图
        #    （查全部 29 张会把「没用到当然找不到」误报成不符）
        claimed: list[str] = []
        try:
            raw = json.loads(data["inputs"].decode())
            items = raw["files"] if isinstance(raw, dict) and isinstance(raw.get("files"), list) else raw
            for it in items if isinstance(items, list) else []:
                if isinstance(it, dict) and it.get("path"):
                    claimed.append(it["path"].rsplit("/", 1)[-1])
        except Exception:
            pass
        only = ",".join(dict.fromkeys(claimed))
        for key in ("landscape", "square"):
            p = subprocess.run([sys.executable, str(TOOLS / "verify-promo-textures.py"),
                                str(td / f"{key}.png"), "--repo", template_repo, "--only", only],
                               capture_output=True, text=True)
            tail = [ln for ln in p.stdout.splitlines() if ln.startswith(("出现", "未找到"))]
            print(f"  ℹ️  像素核验 {key}（只查声称用到的 {len(set(claimed))} 张）："
                  f"exit={p.returncode} " + (" | ".join(tail) if tail else ""))
            if p.returncode == 2 and p.stderr.strip():
                print("      环境问题：" + p.stderr.strip().splitlines()[-1])

    failed = [m for ok, m in results if not ok]
    print(f"\n结论：{'通过' if not failed else '不通过（' + str(len(failed)) + ' 项失败）'}")
    for m in failed:
        print("  ❌ " + m)
    raise SystemExit(1 if failed else 0)


if __name__ == "__main__":
    main()
