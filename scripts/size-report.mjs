/**
 * 包体实测报告：`node scripts/size-report.mjs [dir]`
 * 默认统计 dist/（浏览器原型）与 dist-tt/（抖音小游戏主包）。
 */

import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

function dirSize(dir) {
  let total = 0;
  const files = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      const sub = dirSize(full);
      total += sub.total;
      files.push(...sub.files.map((f) => ({ file: join(relative(dir, full), f.file), bytes: f.bytes })));
    } else {
      total += st.size;
      files.push({ file: relative(dir, full), bytes: st.size });
    }
  }
  return { total, files };
}

const targets = process.argv.slice(2);
const dirs = targets.length > 0 ? targets : ['dist', 'dist-tt'];

for (const dir of dirs) {
  if (!existsSync(dir)) {
    console.log(`[size] ${dir}/ 不存在，跳过`);
    continue;
  }
  const { total, files } = dirSize(dir);
  files.sort((a, b) => b.bytes - a.bytes);
  console.log(`\n=== ${dir}/ ===`);
  for (const f of files) {
    console.log(`  ${f.file.padEnd(28)} ${String(f.bytes).padStart(9)} B  (${(f.bytes / 1024).toFixed(1)} KB)`);
  }
  console.log(
    `  ${'合计'.padEnd(26)} ${String(total).padStart(9)} B  (${(total / 1024).toFixed(1)} KB) = ${(
      total / 1024 / 1024
    ).toFixed(3)} MB`,
  );
}
