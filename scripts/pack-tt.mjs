/**
 * 把 `vite build --mode tt` 的产物整理成一个可以直接丢进
 * 抖音开发者工具的「小游戏项目目录」。
 *
 * 产出（默认 dist-tt/）：
 *   game.js              —— 单文件入口（主包，vite --mode tt 生成）
 *   game.json            —— 小游戏配置（竖屏）
 *   project.config.json  —— 开发者工具项目配置（AppID 填这里）
 *   audio/*.wav          —— 5 个音效/BGM（gen-audio.mjs 纯代码合成，约 414KB）
 *
 * 阶段 2 口径（2026-12-21，队长裁定，覆盖阶段 1 的「音频外置 CDN」）：
 *   1. **音频随包**：把 public/audio 的 5 个 wav 打进 dist-tt/audio/，
 *      audio.base 保持相对地址 "audio/"（与 data/game.json 同值）。
 *      理由：真机预览阶段 CDN 域名白名单还没配（要 AppID 后台才能配），
 *      随包最稳；包总量约 960KB，离 2MB 目标还有一半余量。
 *      （阶段 1 的「CDN 字面量替换 / 剔除音频」两步随本口径一并作废。）
 *   2. **AppID 已到手**：默认 tt893cff81174b525102（非密钥，可进仓库）；
 *      `--appid` 仍可覆盖。AppSecret 只在主人后台可见，绝不入库。
 *   3. 产物要干净：sourcemap、测试文件、开发用资源一律不进包（音频除外）。
 *
 * 另在仓库根目录生成 dist-tt-size-report.json（体积实测数据，不进包）。
 *
 * 用法：node scripts/pack-tt.mjs [--appid ttXXXX]
 */

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const outDir = 'dist-tt';
const audioSrcDir = 'public/audio';
const args = process.argv.slice(2);

function argValue(name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

/** 真实 AppID（2026-12-21 到手；AppSecret 绝不入库） */
const DEFAULT_APPID = 'tt893cff81174b525102';
const appid = argValue('--appid') ?? DEFAULT_APPID;

if (!existsSync(outDir)) {
  console.error(`[pack-tt] 找不到 ${outDir}/ —— 先运行 npm run build:tt`);
  process.exit(1);
}
for (const must of [join(outDir, 'game.js')]) {
  if (!existsSync(must)) {
    console.error(`[pack-tt] 找不到 ${must} —— 先运行 npm run build:tt`);
    process.exit(1);
  }
}

/* ------------------------------------------------ 1. 音频随包：public/audio → dist-tt/audio */

if (!existsSync(audioSrcDir)) {
  console.error(`[pack-tt] ❌ 找不到 ${audioSrcDir}/ —— 先运行 npm run gen-audio（构建钩子 prebuild:tt 会自动跑）`);
  process.exit(1);
}
const wavs = readdirSync(audioSrcDir).filter((f) => /\.wav$/i.test(f));
if (wavs.length === 0) {
  console.error(`[pack-tt] ❌ ${audioSrcDir}/ 里一个 wav 都没有 —— 先运行 npm run gen-audio`);
  process.exit(1);
}
mkdirSync(join(outDir, 'audio'), { recursive: true });
let audioBytes = 0;
for (const f of wavs) {
  copyFileSync(join(audioSrcDir, f), join(outDir, 'audio', f));
  audioBytes += statSync(join(audioSrcDir, f)).size;
}
console.log(`[pack-tt] 音频随包：${wavs.length} 个 wav → dist-tt/audio/（${(audioBytes / 1024).toFixed(1)} KB，代码合成、无第三方素材）`);

/* ------------------------------------------------ 2. 清掉不该进包的东西（音频除外） */

/** 不进包的文件：sourcemap、测试、开发用资源（音频是本口径要进包的，别列进去） */
const JUNK = /\.(map|ts|tsx|d\.ts)$|^(__tests__|audio)$/i;

function cleanDir(dir) {
  const removed = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === 'audio') continue; // 阶段 2 口径：音频随包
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

/* ------------------------------------------------ 3. game.json（竖屏 + 音频相对地址） */

const gameConfig = JSON.parse(readFileSync('data/game.json', 'utf8'));
const audioBase = gameConfig.audio.base; // "audio/" —— 随包相对地址，与 src/main.tt.ts 烘焙值同源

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
   * 阶段 2 起 = 相对 "audio/"（音频随包）。若未来切 CDN 绝对地址，
   * 同步改 data/game.json 的 audio.base 与 src/main.tt.ts 的取值来源。
   */
  audio: {
    base: audioBase,
  },
};

/* ------------------------------------------------ 4. project.config.json */

// 名字只有一个地方能改：data/game.json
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

/** 递归统计目录体积（子目录文件带 `dir/` 前缀列出） */
function dirSize(dir) {
  let total = 0;
  const files = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      const sub = dirSize(full);
      total += sub.total;
      for (const f of sub.files) files.push({ file: `${entry}/${f.file}`, bytes: f.bytes });
    } else {
      total += st.size;
      files.push({ file: entry, bytes: st.size });
    }
  }
  return { total, files };
}

const { total, files } = dirSize(outDir);
files.sort((a, b) => b.bytes - a.bytes);

const report = {
  builtAt: new Date().toISOString(),
  outDir,
  appid,
  totalBytes: total,
  totalKB: Math.round((total / 1024) * 10) / 10,
  audioBase,
  audioInPackage: files.some((f) => /\.(wav|mp3|ogg|m4a|aac)$/i.test(f.file)),
  audioBytes,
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
  }（余量 ${((2 * 1024 * 1024 - total) / 1024).toFixed(1)} KB）`,
);
console.log(`[pack-tt] 首包口径：dist-tt 全部内容即首包；音频随包（相对 ${audioBase}，${wavs.length} 个 wav）`);
console.log(`[pack-tt] project.config.json 的 appid = ${appid}${appid === DEFAULT_APPID ? '（默认真实 AppID）' : '（--appid 覆盖）'}`);
