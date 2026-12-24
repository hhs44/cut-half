#!/usr/bin/env python3
"""verify-online-manifest —— 对照放行清单逐文件核验**线上**产物的 SHA-256 与字节数。

用法: python3 verify-online-manifest.py <线上URL> <放行清单文件>

清单格式（每行一条，空格分隔；'#' 开头与空行忽略）:
    <sha256> <字节数> <相对路径>
    例: 60115f684cdc... 702131 assets/index-DPvDhGhO.js

输出：整体比对结论 + 贴图单列一行（textures/*.png + data/textures.json 逐项 sha256 与字节数）。
退出码：0 = 全部一致；1 = 有红项。
"""
import hashlib
import sys
import urllib.error
import urllib.request

URL_, MANIFEST = sys.argv[1], sys.argv[2]
BASE = URL_.rstrip("/") + "/"


def load_manifest(path):
    """清单每行三个字段，列序两种都认：
       <sha256> <字节数> <路径>      （canonical，我历来用的格式）
       <路径> <sha256> <字节数>      （等价写法）
    识别方式：sha256 是 64 位十六进制、字节数是纯数字。"""
    entries = []
    for line in open(path, encoding="utf-8"):
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split()
        if len(parts) < 3:
            continue
        if len(parts[0]) == 64:
            sha, size, rel = parts[0], parts[1], parts[2]
        elif len(parts[1]) == 64:
            rel, sha, size = parts[0], parts[1], parts[2]
        else:
            continue
        try:
            size = int(size)
        except ValueError:
            continue
        entries.append((sha, size, rel))
    return entries


def fetch(rel):
    try:
        with urllib.request.urlopen(BASE + rel, timeout=60) as r:
            return r.read()
    except urllib.error.HTTPError as e:
        return None
    except Exception:
        return None


entries = load_manifest(MANIFEST)
if not entries:
    print("❌ 清单里没解析出条目")
    sys.exit(1)

bad, tex = [], []
for sha, size, rel in entries:
    data = fetch(rel)
    if data is None:
        bad.append(f"{rel}: 拉取失败（404 或网络错误）")
        continue
    got = hashlib.sha256(data).hexdigest()
    if got != sha or len(data) != size:
        bad.append(f"{rel}: sha/字节不符\n      清单 {sha} {size} B\n      实测 {got} {len(data)} B")
    if rel.startswith("textures/") or rel == "data/textures.json":
        tex.append((rel, got, len(data), got == sha and len(data) == size))

print(f"整体比对：{len(entries)} 项，不符 {len(bad)} 项")
for x in bad:
    print("  ❌", x)

print()
print("贴图单列一行（textures/*.png + data/textures.json）：")
print(f"  共 {len(tex)} 项，一致 {sum(1 for t in tex if t[3])} 项，不符 {sum(1 for t in tex if not t[3])} 项")
for rel, got, n, okk in sorted(tex):
    print(f"  {'✅' if okk else '❌'} {got[:12]}… {n:>8} B  {rel}")

sys.exit(1 if bad else 0)
