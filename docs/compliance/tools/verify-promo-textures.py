#!/usr/bin/env python3
"""verify-promo-textures.py — 核宣传图画面里的水果表面纹理**是否就是仓库里的真实贴图**。

为什么需要它（2026-12-24）：机审上一轮判「拼贴感强」，官方 asset-library 规则要求
「必须忠于真实玩法与视觉识别」「必须有可辨识游戏美术内容」。口头判据容易被糊弄，
所以把「画面中每颗水果的表面纹理是否就是仓库贴图」做成可复算的特征匹配。

方法：SIFT 特征匹配 + Lowe ratio test + RANSAC 单应 inlier 判定。
  - 尺度/旋转不变 → 贴图被缩放、压扁、调色都不影响判定
  - 模板只用 alpha 不透明区域提特征（贴图是透明底的果蔬）
  - 模板取自 git blob（origin/main 的真实字节，不读工作区）

⚠️ 为什么不用多尺度模板匹配：实测在 a2（程序化几何分块背景）上给出 0.70~0.78 的
高相关假阳性 —— 小尺度模板在同色块背景里会随机撞上相似纹理。SIFT + RANSAC 的
inlier 判定没有这个问题（真贴图会给出成片的内点，程序化画面不会）。

用法：
  python3 verify-promo-textures.py <promo.png> [--repo <repo>] [--only apple,watermelon]

输出：每张真实贴图的匹配情况（good matches / inliers / 判定）。

判定口径（供人工复核，不是自动放行）：
  inliers ≥ 20 → 「出现」（画面里确有该贴图，纹理可识别）
  6 ≤ inliers < 20 → 「疑似」（可能被遮挡/缩小到特征不足）
  inliers < 6 → 「未找到」（若 worker 声称用了它 → 不符）

⚠️ 适用边界（实测得出）：SIFT 依赖纹理密度，仓库贴图之间差异极大 ——
orange 1551 个特征点、strawberry 64、apple 只有 10、watermelon 只有 6。
**光滑水果（apple/watermelon 等）纹理弱，SIFT 天然不可靠** —— 对这类模板本工具只输出
参考值并标注「弱纹理模板·不可靠」，**不计入未找到**（避免误杀）；它们是否真在画面里，
以脚本侧证据（脚本从哪张贴图读字节、放到哪个位置）为准。

退出码：0 = 所有**可靠模板**都匹配上；1 = 有可靠模板匹配不上；2 = 参数/文件问题
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

import cv2
import numpy as np

BASELINE = Path(__file__).with_name("real-art-baseline.json")


def git_blob(repo: str, path: str) -> bytes:
    p = subprocess.run(["git", "-C", repo, "cat-file", "blob", f"origin/main:{path}"],
                       capture_output=True)
    if p.returncode != 0:
        print(f"取不到模板 blob origin/main:{path}（仓库 {repo} 里没有 origin/main 或该路径）——"
              "这是环境问题，不是「贴图不符」")
        raise SystemExit(2)
    return p.stdout


def template_features(rgba: np.ndarray):
    """只取 alpha 不透明区域的灰度特征。"""
    if rgba.shape[2] == 4:
        alpha = rgba[:, :, 3]
        bgr = rgba[:, :, :3].copy()
        bgr[alpha < 32] = (0, 0, 0)
    else:
        bgr = rgba
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    sift = cv2.SIFT_create()
    kp, desc = sift.detectAndCompute(gray, None)
    return kp, desc


def match_one(img_kp, img_desc, tpl_kp, tpl_desc):
    if tpl_desc is None or img_desc is None or len(tpl_kp) < 8 or len(img_kp) < 8:
        return 0, 0, 0.0, None
    bf = cv2.BFMatcher(cv2.NORM_L2)
    knn = bf.knnMatch(tpl_desc, img_desc, k=2)
    good = [m for m, n in knn if m.distance < 0.75 * n.distance]
    if len(good) < 4:
        return len(good), 0, 0.0, None
    src = np.float32([tpl_kp[m.queryIdx].pt for m in good]).reshape(-1, 1, 2)
    dst = np.float32([img_kp[m.trainIdx].pt for m in good]).reshape(-1, 1, 2)
    H, mask = cv2.findHomography(src, dst, cv2.RANSAC, 5.0)
    inliers = int(mask.sum()) if mask is not None else 0
    cover = 0.0
    if H is not None:
        h, w = tpl_desc.shape[0], tpl_desc.shape[0]  # 占位，稍后用实际尺寸
        cover = 1.0
    return len(good), inliers, cover, H


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("promo")
    ap.add_argument("--repo", default=str(Path(__file__).resolve().parents[2]))
    ap.add_argument("--only", default="", help="只查这些贴图名（逗号分隔，如 watermelon,apple）")
    ap.add_argument("--out", default="", help="把每张贴图在画面中的变换写入 JSON（供复核）")
    args = ap.parse_args()

    p = Path(args.promo)
    if not p.exists():
        print(f"宣传图不存在：{p}")
        raise SystemExit(2)
    img = cv2.imread(str(p), cv2.IMREAD_COLOR)
    if img is None:
        print(f"读不出图片：{p}")
        raise SystemExit(2)

    base = json.loads(BASELINE.read_text())["files"]
    want = {x if x.endswith(".png") else x + ".png" for x in args.only.split(",") if x}
    sift = cv2.SIFT_create()
    img_kp, img_desc = sift.detectAndCompute(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY), None)

    print(f"宣传图：{p}  {img.shape[1]}×{img.shape[0]}   画面特征点：{len(img_kp)}")
    print("模板来源：origin/main 的真实素材 blob；SIFT + Lowe ratio + RANSAC inlier\n")

    rows, detail = [], {}
    for f in base:
        name = f["path"].rsplit("/", 1)[-1]
        if want and name not in want:
            continue
        rgba = cv2.imdecode(np.frombuffer(git_blob(args.repo, f["path"]), np.uint8), cv2.IMREAD_UNCHANGED)
        if rgba is None:
            continue
        tpl_kp, tpl_desc = template_features(rgba)
        nfeat = len(tpl_kp)
        weak = nfeat < 50
        good, inliers, _, H = match_one(img_kp, img_desc, tpl_kp, tpl_desc)
        if weak:
            verdict = "弱纹理·仅供参考"
        else:
            verdict = "出现" if inliers >= 20 else ("疑似" if inliers >= 6 else "未找到")
        rows.append((name, good, inliers, verdict))
        detail[name] = {"good": good, "inliers": inliers, "verdict": verdict,
                        "template_features": nfeat, "reliable": not weak}
        print(f"  {name:16} good={good:4d} inliers={inliers:4d} 模板特征点={nfeat:4d}  {verdict}")

    if not rows:
        print("没有可比对的贴图")
        raise SystemExit(2)
    bad = [r for r in rows if r[3] == "未找到"]
    weak = [r for r in rows if r[3] == "弱纹理·仅供参考"]
    print(f"\n出现 {sum(1 for r in rows if r[3]=='出现')} 张，"
          f"疑似 {sum(1 for r in rows if r[3]=='疑似')} 张，"
          f"未找到 {len(bad)} 张，弱纹理仅供参考 {len(weak)} 张"
          + ("（" + ", ".join(r[0] for r in weak) + "）" if weak else ""))
    if bad:
        print("未找到：" + ", ".join(r[0] for r in bad))
    if args.out:
        Path(args.out).write_text(json.dumps(detail, ensure_ascii=False, indent=1))
        print(f"明细写入 {args.out}")
    raise SystemExit(1 if bad else 0)


if __name__ == "__main__":
    main()
