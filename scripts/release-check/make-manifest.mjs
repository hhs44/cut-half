#!/usr/bin/env node
/**
 * make-manifest —— 从构建产物目录生成**放行清单**（release-check 工具链的入口）。
 *
 * 用法：
 *   node scripts/release-check/make-manifest.mjs <dist目录> [输出文件]
 *   node scripts/release-check/make-manifest.mjs dist > manifest.txt
 *
 * 输出格式（每行三个字段，next-round-gate.sh 的解析器两种列序都认）：
 *   <sha256> <字节数> <相对路径>
 *
 * 约定：
 *   · 只列**产物文件**（相对 dist 根的路径），不含 .nojekyll —— 装配形态由
 *     verify-gh-pages-tree.py 单独核对（清单 + .nojekyll = gh-pages 文件树）。
 *   · 不含「顶层结构基线」那一行：工具链自己从清单推导期望文件树并打印顶层计数。
 *   · 路径用 / 分隔、相对产物根，不带前导 ./。
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const root = process.argv[2];
if (!root) {
  console.error('用法: node make-manifest.mjs <dist目录> [输出文件]');
  process.exit(1);
}
const outFile = process.argv[3];

function walk(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, acc);
    else acc.push(p);
  }
  return acc;
}

const files = walk(root).sort();
const lines = [];
for (const p of files) {
  const rel = relative(root, p).split(sep).join('/');
  const buf = readFileSync(p);
  const sha = createHash('sha256').update(buf).digest('hex');
  lines.push(`${sha} ${buf.length} ${rel}`);
}
lines.sort((a, b) => a.split(' ')[2].localeCompare(b.split(' ')[2]));

const text = lines.join('\n') + '\n';
if (outFile) {
  writeFileSync(outFile, text);
  console.error(`已写出 ${outFile}（${lines.length} 项）`);
} else {
  process.stdout.write(text);
}
