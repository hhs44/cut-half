/**
 * TapTap H5 包打包 —— 产出可直接上传的 zip。
 *
 * ## 包结构（官方口径）
 *
 * H5 包的 zip **根目录下有且仅有一个目录**（约定名 `game/`），`index.html` 必须
 * 直接放在这个目录里：
 *
 *   game.zip
 *   └── game/
 *       ├── index.html      ← 入口（必须直接在这里，不能再套一层）
 *       ├── assets/         ← vite 产物（JS/CSS）
 *       ├── audio/          ← 我们自己的 13 个 wav（代码合成）
 *       └── favicon.*
 *
 * 把 `index.html` 直接放在 zip 根目录会「上传成功但解析失败」（INVALID_ROOT_DIRECTORY）；
 * 把外层文件夹也压进去会多套一层 —— 这两个坑本脚本从结构上就避开了。
 *
 * ## 资源引用口径
 *
 * 所有引用必须是**相对路径**（`./assets/xxx.js`）—— TapTap 会把包部署到
 * 平台域名下的嵌套路径，绝对路径 `/assets/...` 会 404。vite 的 `base: './'`
 * 已经保证了这一点，本脚本会**逐个校验**，发现绝对路径直接失败。
 *
 * ## 用法
 *
 *   node scripts/taptap-pack.mjs              # 需要先 npm run build
 *   node scripts/taptap-pack.mjs --no-build   # 用现有 dist/ 打
 *   node scripts/taptap-pack.mjs --root-dir game   # 换根目录名（默认 game）
 *
 * 产物：
 *   dist-taptap/          暂存目录（= zip 内容）
 *   dist-taptap.zip       可上传的包
 *   dist-taptap-size-report.json   体积与文件清单
 */

import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import {
  AGE_RATING,
  PUBLISHER_NAME,
  buildPublisherJson,
  buildSplashHtml,
} from './taptap-meta.mjs';

const args = process.argv.slice(2);
const NO_BUILD = args.includes('--no-build');
const argValue = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};

const DIST = resolve(process.cwd(), argValue('--src', 'dist'));
const OUT_DIR = resolve(process.cwd(), argValue('--out-dir', 'dist-taptap'));
const ZIP_PATH = resolve(process.cwd(), argValue('--out', 'dist-taptap.zip'));
const ROOT_DIR = argValue('--root-dir', 'game');
/** 探针包不是游戏包，不做「相对路径 / 资源自洽」那套校验 */
const IS_PROBE = /probe/i.test(DIST) || args.includes('--probe');

/** 体积红线（2026-12-22 口径更新，来自官方 skill 的准确数字） */
const MAIN_LIMIT = 20 * 1024 * 1024; // TapTap 小游戏包红线 20MB（官方 20MB / 60M+ 两处矛盾，**取严**；
//                                   提审前用 `taptap-cli app analyze-status` 读回实际要求再核）
const FIRST_TARGET = 2 * 1024 * 1024; // 我们自己的首包目标（内部纪律，与抖音线同口径）

/* --------------------------------------------------------------- 工具 */

function die(msg) {
  console.error(`[taptap-pack] ❌ ${msg}`);
  process.exit(1);
}

/** 递归列目录里的文件（相对路径，posix 分隔） */
function listFiles(dir, base = dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    if (entry === '.DS_Store') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...listFiles(full, base));
    else out.push(relative(base, full).split(sep).join('/'));
  }
  return out;
}

/* --------------------------------------------------------- 最小 zip 写 */

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

/**
 * 写 zip（deflate 压缩，PKZIP 2.0 规范）。
 * @param {Array<{name: string, data: Buffer}>} files
 */
function writeZip(files, outPath) {
  const chunks = [];
  const central = [];
  let offset = 0;

  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf8');
    const crc = crc32(f.data);
    const deflated = deflateRawSync(f.data, { level: 9 });
    const useDeflate = deflated.length < f.data.length;
    const body = useDeflate ? deflated : f.data;
    const method = useDeflate ? 8 : 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // flag: UTF-8 名字
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10); // time
    local.writeUInt16LE(0x21, 12); // date（2000-01-01，固定值 → 可复现构建）
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(f.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);

    chunks.push(local, nameBuf, body);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4); // version made by
    cd.writeUInt16LE(20, 6); // version needed
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0x21, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(body.length, 20);
    cd.writeUInt32LE(f.data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30); // extra
    cd.writeUInt16LE(0, 32); // comment
    cd.writeUInt16LE(0, 34); // disk
    cd.writeUInt16LE(0, 36); // internal attrs
    cd.writeUInt32LE(0o644 << 16, 38); // external attrs
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);

    offset += local.length + nameBuf.length + body.length;
  }

  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  writeFileSync(outPath, Buffer.concat([...chunks, centralBuf, end]));
}

/* ------------------------------------------------------------ 1. 构建 */

if (!NO_BUILD && !IS_PROBE) {
  console.log('[taptap-pack] 运行 npm run build …');
  const r = spawnSync('npm', ['run', 'build'], { stdio: 'inherit', shell: true });
  if (r.status !== 0) die('构建失败');
}
if (!existsSync(join(DIST, 'index.html'))) die(`${DIST}/index.html 不存在 —— 先 npm run build`);

/* ------------------------------------------- 2. 校验：相对路径 + 资源自洽 */

const problems = [];
const html = readFileSync(join(DIST, 'index.html'), 'utf8');

if (IS_PROBE) {
  console.log('[taptap-pack] 探针包：跳过游戏包的资源自洽校验');
}

for (const m of IS_PROBE ? [] : html.matchAll(/(?:src|href)="([^"]+)"/g)) {
  const ref = m[1];
  if (ref.startsWith('http://') || ref.startsWith('https://') || ref.startsWith('//')) {
    problems.push(`index.html 引用了外链：${ref}（TapTap 包内不允许依赖外网资源）`);
    continue;
  }
  if (ref.startsWith('/')) {
    problems.push(`index.html 用了绝对路径：${ref}（部署到平台域名下的嵌套路径会 404，必须相对）`);
    continue;
  }
  const target = join(DIST, ref.replace(/^\.\//, ''));
  if (!existsSync(target)) problems.push(`index.html 引用的 ${ref} 在 dist/ 里不存在`);
}

// JS 里也不能有绝对路径引用
for (const f of IS_PROBE ? [] : listFiles(join(DIST, 'assets'))) {
  if (!f.endsWith('.js')) continue;
  const content = readFileSync(join(DIST, 'assets', f), 'utf8');
  for (const m of content.matchAll(/(?:from|import\()\s*["'](\/[^"']+)["']/g)) {
    problems.push(`${f} 里有绝对路径 import：${m[1]}`);
  }
  for (const m of content.matchAll(/["'](\/assets\/[^"']+)["']/g)) {
    problems.push(`${f} 里有绝对路径资源引用：${m[1]}`);
  }
}

if (problems.length > 0) {
  console.error('\n[taptap-pack] ❌ 包结构校验未通过：');
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log('[taptap-pack] ✅ 相对路径 / 资源引用自洽性校验通过');

/* ------------------------------------------------------- 3. 组装包目录 */

rmSync(OUT_DIR, { recursive: true, force: true });
const pkgRoot = join(OUT_DIR, ROOT_DIR);
mkdirSync(pkgRoot, { recursive: true });

const distFiles = listFiles(DIST);
for (const f of distFiles) {
  const src = join(DIST, f);
  const dst = join(pkgRoot, f);
  mkdirSync(join(dst, '..'), { recursive: true });
  copyFileSync(src, dst);
}

/* ---------------------------------------------- 3.5 启动页（闪屏）+ 适龄标识 */

/**
 * 包体入口 = **启动页**（game/index.html），游戏本体挪到 game/app.html。
 *
 * 官方《小游戏行为规范》要求「在游戏启动页显著位置标注适龄标识」（H5 同样适用）。
 * 启动页是独立的一层（在游戏内主菜单**之前**），所以：
 *   - 不用改 core，也不动游戏内主菜单布局；
 *   - 12+ 标识在第一屏就在，不会被游戏画布盖掉；
 *   - 资源引用仍是相对路径（app.html 与 assets/ 同级）。
 */
const gameJson = JSON.parse(readFileSync(join(process.cwd(), 'data/game.json'), 'utf8'));
if (!IS_PROBE) {
  renameSync(join(pkgRoot, 'index.html'), join(pkgRoot, 'app.html'));
  writeFileSync(
    join(pkgRoot, 'index.html'),
    buildSplashHtml({
      title: gameJson.title,
      slogan: gameJson.slogan,
      publisher: PUBLISHER_NAME,
      age: AGE_RATING,
    }),
  );
  writeFileSync(join(pkgRoot, 'publisher.json'), buildPublisherJson({ title: gameJson.title }));
  console.log(
    `[taptap-pack] 启动页：game/index.html（含 ${AGE_RATING} 适龄标识 + 厂商「${PUBLISHER_NAME}」）→ 跳转 game/app.html`,
  );
}

/* 音频是否随包：TapTap H5 路线随包最稳（不依赖 CDN 域名白名单） */
const wavs = distFiles.filter((f) => /^audio\/.*\.wav$/i.test(f));
let audioBytes = 0;
for (const f of wavs) audioBytes += statSync(join(DIST, f)).size;

/* --------------------------------------------------- 4. 写 zip + 清单 */

const zipFiles = listFiles(pkgRoot).map((f) => ({
  name: `${ROOT_DIR}/${f}`,
  data: readFileSync(join(pkgRoot, f)),
}));
writeZip(zipFiles, ZIP_PATH);

/* 清单（体积 + 文件列表） */
const files = distFiles
  .map((f) => ({ file: f, bytes: statSync(join(DIST, f)).size }))
  .sort((a, b) => b.bytes - a.bytes);
if (!IS_PROBE) {
  // 启动页 + 厂商元信息是打包时新加的，体积也算进包里
  for (const extra of ['index.html', 'publisher.json']) {
    const p = join(pkgRoot, extra);
    if (existsSync(p)) files.push({ file: extra, bytes: statSync(p).size });
  }
  files.sort((a, b) => b.bytes - a.bytes);
}
const totalBytes = files.reduce((s, f) => s + f.bytes, 0);
const zipBytes = statSync(ZIP_PATH).size;

const report = {
  builtAt: new Date().toISOString(),
  route: 'h5',
  rootDir: ROOT_DIR,
  entry: `${ROOT_DIR}/index.html`,
  gameEntry: IS_PROBE ? `${ROOT_DIR}/index.html` : `${ROOT_DIR}/app.html`,
  splash: IS_PROBE ? null : `${ROOT_DIR}/index.html`,
  publisher: PUBLISHER_NAME,
  ageRating: AGE_RATING,
  zip: relative(process.cwd(), ZIP_PATH),
  totalBytes,
  totalKB: Math.round((totalBytes / 1024) * 10) / 10,
  zipBytes,
  zipKB: Math.round((zipBytes / 1024) * 10) / 10,
  audioCount: wavs.length,
  audioBytes,
  audioInPackage: wavs.length > 0,
  officialLimitLabel: '20MB（官方 20MB/60M+ 两处矛盾，取严；提审前用 app analyze-status 核对）',
  mainPackageLimitBytes: MAIN_LIMIT,
  withinLimit: totalBytes <= MAIN_LIMIT,
  targetBytes: FIRST_TARGET,
  withinTarget: totalBytes <= FIRST_TARGET,
  files,
};
writeFileSync(
  ZIP_PATH.replace(/\.zip$/, '-size-report.json'),
  `${JSON.stringify(report, null, 2)}\n`,
);

/* ---------------------------------------------------------------- 打印 */

console.log('\n[taptap-pack] 包内容（根目录只有一个 ' + ROOT_DIR + '/）：');
for (const f of files) {
  console.log(`  ${ROOT_DIR}/${f.file.padEnd(30)} ${String(f.bytes).padStart(9)} B  (${(f.bytes / 1024).toFixed(1)} KB)`);
}
console.log(`  ${'合计'.padEnd(36)} ${String(totalBytes).padStart(9)} B  (${(totalBytes / 1024).toFixed(1)} KB)`);
console.log(`\n[taptap-pack] zip：${ZIP_PATH}（${(zipBytes / 1024).toFixed(1)} KB，${zipFiles.length} 个条目）`);
console.log(
  IS_PROBE
    ? `[taptap-pack] 入口：${ROOT_DIR}/index.html（探针页，无启动页）`
    : `[taptap-pack] 入口：${ROOT_DIR}/index.html（启动页）→ ${ROOT_DIR}/app.html（游戏本体）；相对路径引用已校验`,
);
console.log(`[taptap-pack] 厂商：${PUBLISHER_NAME}（适龄分级 ${AGE_RATING}，标识在启动页显著位置）`);
console.log(`[taptap-pack] 音频：${wavs.length} 个 wav 随包（${(audioBytes / 1024).toFixed(1)} KB，代码合成无版权风险）`);
console.log(
  `[taptap-pack] 体积：TapTap 红线 20MB → ${report.withinLimit ? '✅ 达标' : '❌ 超限'}；` +
    `内部首包目标 2MB → ${report.withinTarget ? '✅ 达标' : '⚠️ 未达标'}` +
    `（余量 ${((FIRST_TARGET - totalBytes) / 1024).toFixed(1)} KB）`,
);
console.log(`[taptap-pack] 清单：${relative(process.cwd(), ZIP_PATH.replace(/\.zip$/, '-size-report.json'))}`);
