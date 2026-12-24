#!/usr/bin/env bash
# next-round-gate —— 下一轮发版：一条命令跑完我的六项线上复核清单。
#
# 用法：
#   bash next-round-gate.sh <线上URL> <放行清单文件> [输出目录] [仓库目录]
#   给仓库目录时优先用仓库内 scripts/gate-fullpath.mjs 与 scripts/touch-check.mjs
#
# 放行清单格式（每行一条，空格分隔）：
#   <sha256> <字节数> <相对路径>
#   例：60115f684cdc... 702131 assets/index-DPvDhGhO.js
#   以 '#' 开头的行与空行忽略。
#
# 六项：
#   ① 线上产物逐文件 sha256 对放行清单（贴图 26 张 + data/textures.json 单列一行单独核）
#   ② index.html 引用的入口 chunk hash 与清单一致；清单外的历史 chunk 全 404
#   ③ node gate-fullpath.mjs <url>  → RESULT: PASS、退出码 0（干净缓存真实指针全路径）
#   ④ node touch-check.mjs <url>     → RESULT: PASS、退出码 0（390×844 触摸路径）
#   ⑤ 运行期 textureStatus 26/26、failed 0
#   ⑥ SW 运行期 caches 只剩新版本缓存名、旧 chunk 不在预缓存里
#   ⑦ gh-pages 文件树 = 放行清单 + .nojekyll（设 GH_REPO=owner/repo 时启用）
#
# 跑完输出 RESULT: PASS|FAIL，失败退出码 1。
set -uo pipefail

URL="${1:-https://hhs44.github.io/cut-half/}"
MANIFEST="${2:?用法: next-round-gate.sh <url> <manifest> [outdir]}"
OUT="${3:-/tmp/next-round-gate-$(date +%Y%m%d-%H%M%S)}"
HERE="$(cd "$(dirname "$0")" && pwd)"
# 仓库根：优先用第四参数；否则从脚本所在目录向上找含 package.json 的目录（脚本落进仓库
# scripts/release-check/ 后也能自动认到仓库根）。都没有则回落到脚本同目录。
REPO="${4:-}"
if [ -z "$REPO" ]; then
  d="$HERE"
  while [ "$d" != "/" ]; do
    if [ -f "$d/package.json" ]; then REPO="$d"; break; fi
    d="$(dirname "$d")"
  done
fi
# 判定脚本查找顺序：$REPO/scripts/ → 本目录 → 上一级目录（我的 bot 内副本放在上一级）
pick() {
  if [ -n "$REPO" ] && [ -f "$REPO/scripts/$1" ]; then echo "$REPO/scripts/$1"; return; fi
  if [ -f "$HERE/$1" ]; then echo "$HERE/$1"; return; fi
  if [ -f "$HERE/../$1" ]; then echo "$HERE/../$1"; return; fi
  echo "$HERE/$1"
}
GATE_JS="$(pick gate-fullpath.mjs)"
TOUCH_JS="$(pick touch-check.mjs)"
echo "仓库根：${REPO:-（未找到，用脚本同目录的副本）}"
mkdir -p "$OUT"

fails=0
say() { printf '\n=== %s ===\n' "$1"; }
ok()  { printf '✅ %s\n' "$1"; }
bad() { printf '❌ %s\n' "$1"; fails=$((fails+1)); }

# ---------------------------------------------------------------- ① 字节级比对
say "① 线上产物逐文件 sha256 对放行清单"
if python3 "$HERE/verify-online-manifest.py" "$URL" "$MANIFEST" > "$OUT/manifest.log" 2>&1; then
  cat "$OUT/manifest.log"
  ok "① 产物字节级比对通过"
else
  cat "$OUT/manifest.log"
  bad "① 产物字节级比对有红项"
fi

# ---------------------------------------------------------------- ② chunk 与旧资源
say "② 入口 chunk hash + 清单外历史 chunk 全 404 + gh-pages 文件树"
if python3 "$HERE/verify-chunks.py" "$URL" "$MANIFEST" "$HERE/known-old-chunks.txt" > "$OUT/chunks.log" 2>&1; then
  cat "$OUT/chunks.log"
  ok "② 入口 chunk 一致、历史 chunk 已下线"
else
  cat "$OUT/chunks.log"
  bad "② chunk 状态异常"
fi

# ---------------------------------------------------------------- ③④ 判定脚本
say "③ 真实指针全路径（干净缓存真实指针）"
if [ ! -f "$GATE_JS" ]; then bad "③ 找不到判定脚本 $GATE_JS（请给第四参数=仓库根，或把脚本放在本目录）"; else
node "$GATE_JS" "$URL" --out "$OUT/gate" > "$OUT/gate.log" 2>&1
rc=$?
tail -3 "$OUT/gate.log"
{ [ $rc -eq 0 ] && grep -q 'RESULT: PASS' "$OUT/gate.log"; } && ok "③ gate-fullpath PASS" || bad "③ gate-fullpath 失败（退出码 $rc，见 $OUT/gate.log）"
fi

say "④ 移动端触摸路径 390×844"
if [ ! -f "$TOUCH_JS" ]; then bad "④ 找不到判定脚本 $TOUCH_JS"; else
node "$TOUCH_JS" "$URL" "$OUT/touch" > "$OUT/touch.log" 2>&1
rc=$?
tail -5 "$OUT/touch.log"
{ [ $rc -eq 0 ] && grep -q 'RESULT: PASS' "$OUT/touch.log"; } && ok "④ touch-check PASS" || bad "④ touch-check 失败（退出码 $rc，见 $OUT/touch.log）"
fi

# ---------------------------------------------------------------- ⑤ 贴图运行期
say "⑤ 运行期 textureStatus"
node "$HERE/probe-textures.mjs" "$URL" "$OUT/tex" > "$OUT/tex.log" 2>&1
grep -E "^tex " "$OUT/tex.log"
if grep -qE '"entries":26.*"loaded":26.*"failed":0' "$OUT/tex.log"; then
  ok "⑤ textureStatus 26/26、failed 0"
else
  bad "⑤ textureStatus 不是 26/26 或 failed≠0（见 $OUT/tex.log）"
fi

# ---------------------------------------------------------------- ⑥ SW 缓存
say "⑥ SW 缓存与预缓存"
node "$HERE/probe-sw-cache.mjs" "$URL" > "$OUT/sw.log" 2>&1
rc=$?
cat "$OUT/sw.log"
{ [ $rc -eq 0 ] && grep -q 'RESULT: PASS' "$OUT/sw.log"; } && ok "⑥ SW 缓存只剩新版本、旧 chunk 不在预缓存" || bad "⑥ SW 缓存状态异常（见 $OUT/sw.log）"

# ---------------------------------------------------------------- ⑦ gh-pages 文件树
if [ -n "${GH_REPO:-}" ]; then
  say "⑦ gh-pages 文件树 = 放行清单 + .nojekyll"
  python3 "$HERE/verify-gh-pages-tree.py" "$GH_REPO" "${GH_BRANCH:-gh-pages}" "$MANIFEST" > "$OUT/tree.log" 2>&1
  trc=$?
  cat "$OUT/tree.log"
  if [ $trc -eq 0 ]; then ok "⑦ gh-pages 文件树与放行清单一致"
  elif [ $trc -eq 2 ]; then printf '⚠️ ⑦ gh-pages 文件树未检（GitHub API 不可用）\n'
  else bad "⑦ gh-pages 文件树与放行清单不一致（见 $OUT/tree.log）"; fi
fi

# ---------------------------------------------------------------- 汇总
say "汇总"
echo "失败项数：$fails"
echo "证据目录：$OUT"
if [ $fails -eq 0 ]; then
  echo "RESULT: PASS"
  exit 0
fi
echo "RESULT: FAIL"
exit 1
