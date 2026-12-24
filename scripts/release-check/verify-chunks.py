#!/usr/bin/env python3
"""verify-chunks —— 核验线上入口 chunk 与历史 chunk 的状态（发版门禁第 ② 项）。

用法: python3 verify-chunks.py <线上URL> <放行清单文件> [已知旧 chunk 列表文件]

规则：
  · index.html 里 script[src] 指向的入口 chunk 必须在放行清单里，且线上 200。
  · 页面与 sw.js 里出现、但**不在**放行清单里的历史 chunk（assets/*.js），线上必须 404。
  · 已知旧 chunk 列表文件（可选，每行一个 assets/<name>.js）里的每个都必须 404。
退出码：0 = 全对；1 = 有红项。
"""
import re
import sys
import urllib.error
import urllib.request

URL_, MANIFEST = sys.argv[1], sys.argv[2]
KNOWN_OLD = sys.argv[3] if len(sys.argv) > 3 else None
BASE = URL_.rstrip("/") + "/"


def get(path):
    try:
        with urllib.request.urlopen(BASE + path, timeout=60) as r:
            return r.read().decode("utf-8", "replace")
    except Exception:
        return ""


def status(path):
    try:
        with urllib.request.urlopen(BASE + path, timeout=30) as r:
            return r.status
    except urllib.error.HTTPError as e:
        return e.code
    except Exception as e:
        return str(e)


listed = set()
for line in open(MANIFEST, encoding="utf-8"):
    line = line.strip()
    if not line or line.startswith("#"):
        continue
    parts = line.split()
    if len(parts) < 3:
        continue
    if len(parts[0]) == 64:
        listed.add(parts[2])
    elif len(parts[1]) == 64:
        listed.add(parts[0])

html = get("")
if not html:
    print("❌ 拉不到 index.html")
    sys.exit(1)

m = re.search(r'<script[^>]+src="\./(assets/[^"]+)"', html)
if not m:
    print("❌ index.html 里没找到入口 script src")
    sys.exit(1)
entry = m.group(1)

bad = []
if entry not in listed:
    bad.append(f"入口 chunk {entry} 不在放行清单里")
code = status(entry)
if code != 200:
    bad.append(f"入口 chunk {entry} → {code}（应为 200）")

# 历史 chunk：页面 + sw.js 里出现的 assets/*.js，凡不在清单里，线上必须 404
sw = get("sw.js")
blob = html + "\n" + sw
names = set(re.findall(r'assets/([\w.-]+\.js)', blob))
stale = sorted(n for n in names if "assets/" + n not in listed)
for n in stale:
    c = status("assets/" + n)
    if c != 404:
        bad.append(f"assets/{n} → {c}（清单外，应为 404）")

# 已知旧 chunk 名单：逐个要求 404
known_hits = []
if KNOWN_OLD:
    for line in open(KNOWN_OLD, encoding="utf-8"):
        rel = line.strip()
        if not rel or rel.startswith("#"):
            continue
        c = status(rel)
        if c != 404:
            bad.append(f"{rel} → {c}（历史 chunk，应为 404）")
        else:
            known_hits.append(rel)

print(f"入口 chunk：{entry} → {code}" + ("" if entry in listed else "（不在放行清单！）"))
print(f"清单外历史 chunk {len(stale)} 个：{', '.join(stale) or '（无）'}")
if KNOWN_OLD:
    print(f"已知旧 chunk 名单 {len(known_hits)} 个全部 404：{', '.join(known_hits) or '（无）'}")
for x in bad:
    print("  ❌", x)
if not bad:
    print("  ✅ 入口 200 且历史 chunk 全部 404")

sys.exit(1 if bad else 0)
