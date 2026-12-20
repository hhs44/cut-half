/**
 * 把 `vite build --mode tt` 的产物整理成一个可以直接丢进
 * 抖音开发者工具的「小游戏项目目录」。
 *
 * 产出（默认 dist-tt/）：
 *   game.js              —— 单文件入口（主包，vite --mode tt 生成）
 *   game.json            —— 小游戏配置（竖屏 + 外置音频 CDN 地址）
 *   project.config.json  —— 开发者工具项目配置（AppID 填这里）
 *
 * 阶段 1 质检口径（2026-12-20，比 spike 时更严）：
 *   1. **包内不进任何音频文件** —— tt 侧音频走外置 CDN；
 *      万一上游构建把 public/audio 带进了 dist-tt，这里会清掉并如实报告。
 *   2. 打包产物 game.json 的 `audio.base` 是 CDN 绝对地址，
 *      默认 `https://hhs44.github.io/cut-half/audio/`（浏览器构建的音频随 gh-pages 发布），
 *      可用 `--audio-base <url>` 或环境变量 `TT_AUDIO_BASE` 覆盖；
 *      覆盖时**同时**替换 game.js 里烘焙的同一字面量（src/main.tt.ts 的 TT_AUDIO_BASE），
 *      两处保证一致，替换失败直接报错退出，不静默出脏包。
 *   3. 产物要干净：sourcemap、音频、测试文件、开发用资源一律不进包。
 *
 * 另在仓库根目录生成 dist-tt-size-report.json（体积实测数据，不进包）。
 *
 * 用法：node scripts/pack-tt.mjs [--appid ttXXXX] [--audio-base https://…/audio/]
 */

import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const outDir = 'dist-tt';
const args = process.argv.slice(2);

function argValue(name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

const appid = argValue('--appid') ?? 'ttPLACEHOLDER_APPID';
/** 与 src/main.tt.ts 的 TT_AUDIO_BASE 必须逐字一致（这是替换的锚点） */
const DEFAULT_AUDIO_BASE = 'https://hhs44.github.io/cut-half/audio/';
const audioBase = argValue('--audio-base') ?? process.env.TT_AUDIO_BASE ?? DEFAULT_AUDIO_BASE;

if (!existsSync(outDir)) {
  console.error(`[pack-tt] 找不到 ${outDir}/ —— 先运行 npm run build:tt`);
  process.exit(1);
}

/* ------------------------------------------------ 1. 音频外置：game.js 换 base */

const bundlePath = join(outDir, 'game.js');
if (!existsSync(bundlePath)) {
  console.error(`[pack-tt] 找不到 ${bundlePath} —— 先运行 npm run build:tt`);
  process.exit(1);
}

const anchorCount = readFileSync(bundlePath, 'utf8').split(DEFAULT_AUDIO_BASE).length - 1;
if (anchorCount < 1) {
  console.error(
    `[pack-tt] ❌ game.js 里找不到音频锚点字面量 ${DEFAULT_AUDIO_BASE}\n` +
      '    预期它来自 src/main.tt.ts 的 TT_AUDIO_BASE（独立字符串常量，不能拼进别的表达式）。\n' +
      '    谁改了入口的写法，谁就同步改本脚本的 DEFAULT_AUDIO_BASE。',
  );
  process.exit(1);
}
if (audioBase !== DEFAULT_AUDIO_BASE) {
  const source = readFileSync(bundlePath, 'utf8');
  writeFileSync(bundlePath, source.split(DEFAULT_AUDIO_BASE).join(audioBase));
  console.log(`[pack-tt] game.js 音频地址已覆盖：${DEFAULT_AUDIO_BASE} → ${audioBase}（${anchorCount} 处）`);
}

/* ------------------------------------------------ 2. 清掉不该进包的东西 */

/** 不进包的文件：音频（外置 CDN）、sourcemap、测试、开发用资源 */
const JUNK = /\.(wav|mp3|ogg|m4a|aac|map|ts|tsx|d\.ts)$|^(__tests__|audio)$/i;

function cleanDir(dir) {
  const removed = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      removed.push(...cleanDir(full));
      continue;
    }
    if (JUNK.test(entry) || entry === '.DS_Store') {
      rmSync(full);
      removed.push(relative(outDir, full));
    }
  }
  return removed;
}

const removedFiles = cleanDir(outDir);
if (removedFiles.length > 0) {
  console.log(`[pack-tt] 已从包里剔除 ${removedFiles.length} 个不该进包的文件：`);
  for (const f of removedFiles) console.log(`  - ${f}`);
}

/* ------------------------------------------------ 3. game.json（竖屏 + 外置音频） */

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
  /**
   * 项目自定义段（非平台标准字段，运行时以 game.js 里烘焙的同值为准）：
   * tt 侧音频外置 CDN 的地址。真机域名白名单要 AppID 才能配 —— 阶段 2 的事，
   * 拉不到就静默无声，玩法不受影响。
   */
  audio: {
    base: audioBase,
  },
};

/* ------------------------------------------------ 4. project.config.json */

// 名字只有一个地方能改：data/game.json
const gameConfig = JSON.parse(readFileSync('data/game.json', 'utf8'));

const projectConfig = {
  appid,
  projectname: gameConfig.title,
  compileType: 'game',
  miniprogramRoot: './',
  setting: {
    es6: true,
    minified: true,
    postcss: false,
    urlCheck: false,
  },
  condition: {},
  packOptions: {
    ignore: [],
    include: [],
  },
};

writeFileSync(join(outDir, 'game.json'), `${JSON.stringify(gameJson, null, 2)}\n`);
writeFileSync(join(outDir, 'project.config.json'), `${JSON.stringify(projectConfig, null, 2)}\n`);

/* ------------------------------------------------ 5. 体积实测 */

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
  audioBase,
  audioInPackage: files.some((f) => /\.(wav|mp3|ogg|m4a|aac)$/i.test(f.file)),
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
console.log(
  `[pack-tt] 首包口径：dist-tt 全部内容即首包（进入游戏前要加载的一切）；音频外置 CDN（${audioBase}），不占包体`,
);
console.log(`[pack-tt] project.config.json 的 appid 目前是 ${appid}`);
