/**
 * 把 `vite build --mode tt` 的产物整理成一个可以直接丢进
 * 抖音开发者工具的「小游戏项目目录」。
 *
 * 产出（默认 dist-tt/）：
 *   game.js              —— 单文件入口（主包）
 *   game.json            —— 小游戏配置（竖屏等）
 *   project.config.json  —— 开发者工具项目配置（AppID 填这里）
 * 另在仓库根目录生成 dist-tt-size-report.json（体积实测数据，不进包）
 *
 * 用法：node scripts/pack-tt.mjs [--appid ttXXXX]
 */

import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const outDir = 'dist-tt';
const args = process.argv.slice(2);
const appidIndex = args.indexOf('--appid');
const appid = appidIndex >= 0 ? args[appidIndex + 1] : 'ttPLACEHOLDER_APPID';

if (!existsSync(outDir)) {
  console.error(`[pack-tt] 找不到 ${outDir}/ —— 先运行 npm run build:tt`);
  process.exit(1);
}

const gameJson = {
  deviceOrientation: 'portrait',
  showStatusBar: false,
  networkTimeout: {
    request: 10000,
    connectSocket: 10000,
    uploadFile: 10000,
    downloadFile: 10000,
  },
  permission: {},
  subpackages: [],
};

// 名字只有一个地方能改：data/game.json
const gameConfig = JSON.parse(readFileSync('data/game.json', 'utf8'));

const projectConfig = {
  appid,
  projectname: gameConfig.title,
  setting: {
    es6: true,
    minified: true,
    postcss: false,
    urlCheck: false,
  },
  miniprogramRoot: './',
  compileType: 'game',
};

writeFileSync(join(outDir, 'game.json'), `${JSON.stringify(gameJson, null, 2)}\n`);
writeFileSync(join(outDir, 'project.config.json'), `${JSON.stringify(projectConfig, null, 2)}\n`);

/** 递归统计目录体积 */
function dirSize(dir) {
  let total = 0;
  const files = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      total += dirSize(full);
    } else {
      total += st.size;
      files.push({ file: relative(dir, full), bytes: st.size });
    }
  }
  return { total, files };
}

const { total, files } = dirSize(outDir);
files.sort((a, b) => b.bytes - a.bytes);

const report = {
  builtAt: new Date().toISOString(),
  outDir,
  totalBytes: total,
  totalKB: Math.round((total / 1024) * 10) / 10,
  mainPackageLimitBytes: 4 * 1024 * 1024,
  withinLimit: total <= 4 * 1024 * 1024,
  targetBytes: 2 * 1024 * 1024,
  withinTarget: total <= 2 * 1024 * 1024,
  files,
};
writeFileSync('dist-tt-size-report.json', `${JSON.stringify(report, null, 2)}\n`);

console.log('[pack-tt] 小游戏包已就绪：');
for (const f of files) {
  console.log(`  ${f.file.padEnd(24)} ${String(f.bytes).padStart(9)} B  (${(f.bytes / 1024).toFixed(1)} KB)`);
}
console.log(`  ${'合计'.padEnd(22)} ${String(total).padStart(9)} B  (${(total / 1024).toFixed(1)} KB)`);
console.log(
  `[pack-tt] 主包上限 4MB → ${report.withinLimit ? '✅ 达标' : '❌ 超限'}；目标 2MB → ${
    report.withinTarget ? '✅ 达标' : '⚠️ 未达标'
  }`,
);
console.log(`[pack-tt] project.config.json 的 appid 目前是 ${appid}`);
