#!/usr/bin/env python3
"""verify-gh-pages-tree —— 核验线上 gh-pages 分支的**文件树**与放行清单一致（发版门禁第 ② 项的补充）。

用法: python3 verify-gh-pages-tree.py <owner/repo> <branch> <放行清单文件>

规则：
  · GitHub 上该分支的 blob 路径集合 = 放行清单里的路径集合 + .nojekyll（orphan 装配形态）。
  · 多一个、少一个都不行；并打印顶层结构计数（textures/audio/assets/icons/data/…）与
    顶层文件清单，供装配自查。

不需要 GitHub 认证（公开仓库用匿名 API）；若 API 不可用，本脚本跳过并以退出码 2 表示「未检」。
退出码：0 = 一致；1 = 不一致；2 = 跳过（无法检）。
"""
import json
import sys
import urllib.request
from collections import Counter

REPO, BRANCH, MANIFEST = sys.argv[1], sys.argv[2], sys.argv[3]

listed = []
for line in open(MANIFEST, encoding="utf-8"):
    line = line.strip()
    if not line or line.startswith("#"):
        continue
    parts = line.split()
    if len(parts) < 3:
        continue
    if len(parts[0]) == 64:
        listed.append(parts[2])
    elif len(parts[1]) == 64:
        listed.append(parts[0])

url = f"https://api.github.com/repos/{REPO}/git/trees/{BRANCH}?recursive=1"
try:
    with urllib.request.urlopen(url, timeout=60) as r:
        data = json.load(r)
except Exception as e:
    print(f"⚠️ 无法读取 {url}：{e}")
    print("跳过 gh-pages 树核验（退出码 2）")
    sys.exit(2)

if "tree" not in data:
    print(f"⚠️ GitHub API 返回异常：{json.dumps(data)[:200]}")
    sys.exit(2)

remote = {t["path"] for t in data["tree"] if t["type"] == "blob"}
expected = set(listed) | {".nojekyll"}
missing = sorted(expected - remote)   # 分支上有、清单里没有
extra = sorted(remote - expected)     # 清单里有、分支上没有

print(f"gh-pages {BRANCH} blob {len(remote)} 个；放行清单 {len(listed)} 项 + .nojekyll = {len(expected)}")
top = Counter(p.split("/")[0] for p in remote)
print("顶层结构：" + "  ".join(f"{k} {v}" for k, v in sorted(top.items())))
files = sorted(p for p in remote if "/" not in p)
print("顶层文件：" + "  ".join(files))

bad = []
for p in extra:
    bad.append(f"分支上没有：{p}")
for p in missing:
    bad.append(f"分支上有但清单里没有：{p}")
for x in bad:
    print("  ❌", x)
if not bad:
    print("  ✅ gh-pages 文件树 = 放行清单 + .nojekyll")

sys.exit(1 if bad else 0)
