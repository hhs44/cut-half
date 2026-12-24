/**
 * TapTap 上架物料自动生成 —— **全部从游戏内真实渲染取帧**，不手工画。
 *
 * 产出（默认 docs/taptap/assets/）：
 *   icon-512.png          512×512 正方形图标（游戏内画面裁切 + 标题）
 *   shot-01-menu.png      主菜单
 *   shot-02-levels.png    关卡目录（40 关 / 5 大关）
 *   shot-03-cut.png       切割瞬间（多边形物体被切开 + 刀光粒子）
 *   shot-04-clear.png     通关结算面板（含星级）
 *   shot-05-shape.png     游戏中（静止的形状特写，图标裁切源）
 *   promo-square-1440.png 方形宣传图 1440×1440（必传；右上角带 12+ 适龄标识）
 *   promo-1920x1080.png   横版 16:9 宣传图（可选/备用）
 *   gameplay-9x16.mp4     录屏 9:16（真实指针连打 5 关；需本机 ffmpeg）
 *   materials.json        每张图的生成参数与来源说明
 *
 * 技术路径：与 scripts/ide-play-stage2.mjs 同一套 —— 无头 Chrome + CDP
 * （Page.captureScreenshot 取合成器画面，WebGL canvas 读不到 toDataURL）。
 * 合成（裁切 / 缩放 / 标题排版）在同一个 Chrome 里用 2D canvas 做 —— 文字用
 * 系统中文字体渲染，比在 Node 里手搓字体靠谱。
 *
 * 用法：
 *   node scripts/taptap-materials.mjs              # 先 npm run build 再生成
 *   node scripts/taptap-materials.mjs --no-build   # 用现有 dist/
 *   node scripts/taptap-materials.mjs --out docs/taptap/assets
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
import { join, resolve } from 'node:path';
import { launchChrome, connectPage, sleep } from './taptap-cdp.mjs';
import { startStaticServer } from './taptap-static.mjs';
import { AGE_RATING, PUBLISHER_NAME, ageBadgeSvg, buildSplashHtml } from './taptap-meta.mjs';
import {
  HUD_SAFE_REGION,
  PROMO_TITLE,
  bannerLayers,
  squareLayers,
} from './taptap-promo.mjs';

const args = process.argv.slice(2);
const NO_BUILD = args.includes('--no-build');
const argValue = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};

const DIST = resolve(process.cwd(), 'dist');
const OUT_DIR = resolve(process.cwd(), argValue('--out', 'docs/taptap/assets'));

/**
 * 美术官手绘的成图目录（宣传图 / 图标）。
 *
 * 存在就用它当最终物料 —— 官方 2026-12-23 美术驳回点名「需原生高清 + 清晰标题 LOGO + 审美排版」，
 * 仓库自带的 compose 版本早期会在描边之上再叠一层近黑墨色把字压成糊块。
 * 没有这些文件才退回 compose（保证脚本单独也能跑通）。
 */
const PROMO_DIR = resolve(process.cwd(), 'docs/art/promo');

/** 设计分辨率（core/ 里的设计稿坐标系） */
const DESIGN_W = 720;
const DESIGN_H = 1280;

/** 取景用的关卡 */
// 切割瞬间：小披萨（斜切穿过主体 → 两半分离 + 刀光粒子，画面变化大、能抓到真正的那一瞬）
// —— 心形/西瓜这类深色主体斜切后画面变化太小，合成器帧分辨不出「切开」与「没切」。
const CUT_LEVEL = argValue('--level', 'ch1-06-triangle');
const CLEAR_LEVEL = argValue('--clear-level', 'ch1-05-circle'); // 结算画面：西瓜圆（水平切正中 = 50%）
const ICON_LEVEL = argValue('--icon-level', 'ch2-03-heart'); // 图标源：草莓心（形状有辨识度）

const GAME_TITLE = '切得刚刚好';
const GAME_SLOGAN = '切到 50% 才算赢';

/** 物料清单（main 与 recordGameplay 都要写） */
const manifest = [];

/* --------------------------------------------------------------- 工具 */

function die(msg) {
  console.error(`[taptap-materials] ❌ ${msg}`);
  process.exit(1);
}

/** 把 CDP 的 base64 dataURL 存成文件 */
function saveDataUrl(dataUrl, path) {
  const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  writeFileSync(path, Buffer.from(b64, 'base64'));
}

/**
 * 把 RGBA PNG 平铺成不透明 RGB —— 丢掉全 255 的 alpha 通道，PNG 体积约减半。
 * Chrome 的 canvas.toDataURL 恒输出 RGBA，宣传图（渐变 + 光效）会超 TapTap 的 2MB 限制。
 * 用 ffmpeg（录屏本来就依赖它）；不可用就原样保留（体积超标会在人工上传时暴露）。
 */
function flattenPng(path) {
  const tmp = `${path}.flat.png`;
  const r = spawnSync(
    'ffmpeg',
    ['-y', '-loglevel', 'error', '-i', path, '-vf', 'format=rgb24', tmp],
    { stdio: 'ignore' },
  );
  if (r.status !== 0 || !existsSync(tmp)) {
    console.warn(`[taptap-materials] ⚠️ ffmpeg 平铺失败（${path}），保留 RGBA 原图`);
    rmSync(tmp, { force: true });
    return;
  }
  renameSync(tmp, path);
}

/* ------------------------------------------------- 页面驱动（取景） */

/**
 * 可靠地导航到一个 URL。
 *
 * 只 sleep 是不够的：页面没加载完时派发的鼠标事件会被丢掉（表现为「刀光没截到」）。
 * 这里等 Page.loadEventFired，再等游戏状态真的到位。
 */
async function gotoPage(client, url, { readyState = null, timeoutMs = 20000 } = {}) {
  const loaded = new Promise((res) => {
    const timer = setTimeout(res, timeoutMs);
    client.on('Page.loadEventFired', () => {
      clearTimeout(timer);
      res();
    });
  });
  await client.send('Page.navigate', { url });
  await loaded;
  if (readyState) await waitForState(client, readyState, timeoutMs);
  await sleep(600);
}

/** 等游戏进入某个状态（session.status） */
async function waitForState(client, state, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const s = await client
      .evaluate(`window.cutHalf && window.cutHalf.session ? window.cutHalf.session.status : null`)
      .catch(() => null);
    if (s === state) return true;
    await sleep(150);
  }
  throw new Error(`等游戏状态 ${state} 超时（${timeoutMs}ms）`);
}

/** 等游戏 canvas 出现，返回它的视口矩形 */
async function waitForCanvas(client, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const raw = await client
      .evaluate(
        `(() => {
          const cv = document.querySelector('#game-canvas') || document.querySelector('canvas');
          if (!cv) return null;
          const r = cv.getBoundingClientRect();
          return JSON.stringify({ w: cv.width, h: cv.height, left: r.left, top: r.top, rw: r.width, rh: r.height });
        })()`,
      )
      .catch(() => null);
    if (!raw) {
      await sleep(200);
      continue;
    }
    const meta = JSON.parse(raw);
    if (meta.rw > 0) return meta;
    await sleep(200);
  }
  return null;
}

/** 设计坐标（720×1280）→ 视口坐标 */
function toViewport(meta, dx, dy) {
  const scale = meta.rw / DESIGN_W;
  const offX = meta.left + (meta.rw - DESIGN_W * scale) / 2;
  const offY = meta.top + (meta.rh - DESIGN_H * scale) / 2;
  return { x: Math.round(offX + dx * scale), y: Math.round(offY + dy * scale) };
}

/** 截 canvas 区域（deviceScaleFactor=2 → 输出 2 倍像素） */
async function captureCanvas(client, meta, path) {
  const buf = await client.screenshot({
    clip: { x: meta.left, y: meta.top, width: meta.rw, height: meta.rh, scale: 1 },
  });
  if (path) writeFileSync(path, buf);
  return buf;
}

/**
 * 派发一次「按住不放」的挥刀，**在最后一帧移动后立刻取帧**。
 *
 * 刀光是短寿命的（几十毫秒内淡出），取帧必须紧跟最后一次 move ——
 * 多等一个 CDP 往返就只剩空气了。所以取帧逻辑内联在这里。
 *
 * @returns {Promise<Buffer>} 那一帧的 PNG
 */
async function dragMid(client, meta, x1, y1, x2, y2, steps = 8) {
  const a = toViewport(meta, x1, y1);
  const b = toViewport(meta, x2, y2);
  await client.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: a.x,
    y: a.y,
  });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: a.x,
    y: a.y,
    button: 'left',
    buttons: 1,
    clickCount: 1,
  });
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    await client.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: Math.round(a.x + (b.x - a.x) * t),
      y: Math.round(a.y + (b.y - a.y) * t),
      button: 'left',
      buttons: 1,
    });
    await sleep(30);
  }
  // 不松手 —— 刀光还在屏幕上；**立刻**取帧
  return client.screenshot({
    clip: { x: meta.left, y: meta.top, width: meta.rw, height: meta.rh, scale: 1 },
  });
}

/**
 * 挥一刀并抓「切割中」那一帧。
 *
 * 刀光拖尾本身只有 ~260ms 寿命，合成器截图几乎抓不到；真正稳定可见的是
 * **切割动画**（物体被切开 + 粒子飞溅）。所以这里松手后立刻连拍几帧，
 * 挑 status=cutting 的那张。
 *
 * @returns {Promise<Buffer>} 切割瞬间的 PNG
 */
/**
 * 抓「切割瞬间」：物体被切开 + 刀光粒子飞溅的那一帧（**不是**判定结果弹窗）。
 *
 * 为什么不用 Page.captureScreenshot：无头 Chrome 走 swiftshader 软渲染，
 * 一次截图往返要好几秒（实测 ~6s），等截图返回时判定早结束、弹窗已经盖住画面
 * —— 上一版 shot-03 抓到的是「差 4%，再来！」的失败弹窗。
 *
 * 改用合成器帧（Page.startScreencast）：只在画面变化时推帧，
 * 挥刀松手后按时间戳挑最接近「松手 +250ms」的那一帧 —— 切割动画中段，
 * 判定弹窗还没出现。
 */
async function captureCutMoment(client, meta, x1, y1, x2, y2, steps = 10) {
  const frames = [];
  const stamps = [];
  const stop = await client.startScreencast(
    (f) => {
      frames.push(Buffer.from(f.data, 'base64'));
      stamps.push(Date.now());
    },
    { maxWidth: 1440, maxHeight: 2560 },
  );

  await dragSlow(client, meta, x1, y1, x2, y2, steps);
  const tRelease = Date.now();
  await sleep(1600);
  await stop();

  if (!frames.length) throw new Error('切割瞬间：合成器一帧都没推过来');
  // 选帧：合成器推帧滞后于画面变化（实测 ~300ms+），按时间戳猜会挑到「刀光刚出现」
  // 或者「还没切」的那一帧。改用**内容变化**判定：切开的那一帧多了切面与粒子，
  // PNG 体积会明显偏离切割前的那一帧 —— 取「松手后偏离最大」的那一帧。
  const baseLen = frames[0].length;
  let best = -1;
  let bestDiff = -1;
  const detail = [];
  for (let i = 0; i < frames.length; i++) {
    const dt = (stamps[i] - tRelease) / 1000;
    const diff = Math.abs(frames[i].length - baseLen) / baseLen;
    detail.push(`${i}:${dt.toFixed(2)}s/${(frames[i].length / 1024).toFixed(0)}KB`);
    if (stamps[i] < tRelease - 50) continue; // 松手之前的帧是「还没切」
    if (dt > 3.0) continue; // 再晚就是判定弹窗了
    if (diff > bestDiff) {
      bestDiff = diff;
      best = i;
    }
  }
  if (best < 0) best = frames.length - 1;
  console.log(
    `[taptap-materials] 切割瞬间：共 ${frames.length} 帧，取第 ${best} 帧（松手后 ${((stamps[best] - tRelease) / 1000).toFixed(2)}s，体积偏离 ${(bestDiff * 100).toFixed(1)}%）`,
  );
  console.log(`  [帧明细] ${detail.join(' ')}`);
  return frames[best];
}

/**
 * ffprobe 自检：读整段时长、分辨率、帧数、平均帧率、逐帧 pts 的间隔分布。
 *
 * 队长的机审判据（docs/compliance/TapTap-素材替换清单.md 3.6.1）全是数字：
 * duration ≥15s、nb_frames ≥225、avg_frame_rate ≥15、密集段 ≥10s、
 * 不得有 >1s 的帧间隔、末帧 pts ≤ 容器时长。
 */
function probeVideoStats(path) {
  const meta = spawnSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height,nb_frames,avg_frame_rate,r_frame_rate',
      '-show_entries',
      'format=duration',
      '-of',
      'json',
      path,
    ],
    { stdio: ['ignore', 'pipe', 'ignore'] },
  );
  let json = {};
  try {
    json = JSON.parse(String(meta.stdout ?? '{}'));
  } catch {
    json = {};
  }
  const pts = spawnSync(
    'ffprobe',
    ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'frame=pts_time', '-of', 'csv=p=0', path],
    { stdio: ['ignore', 'pipe', 'ignore'] },
  );
  const times = String(pts.stdout ?? '')
    .split(/\s+/)
    .map((v) => Number(v))
    .filter((v) => Number.isFinite(v))
    .sort((a, b) => a - b);
  let gapOver1sCount = 0;
  let gapOver1sTotal = 0;
  let denseSec = 0;
  let firstBigGapIn15s = -1;
  for (let i = 1; i < times.length; i++) {
    const gap = times[i] - times[i - 1];
    if (gap > 1) {
      gapOver1sCount += 1;
      gapOver1sTotal += gap;
      if (firstBigGapIn15s < 0 && times[i - 1] < 15) firstBigGapIn15s = times[i - 1];
    } else if (gap <= 0.5) {
      denseSec += gap;
    }
  }
  const stream = json.streams?.[0] ?? {};
  const num = stream.avg_frame_rate?.split('/') ?? ['0', '1'];
  const avgFrameRate = Number(num[0]) / Number(num[1] || 1);
  return {
    width: stream.width ?? 0,
    height: stream.height ?? 0,
    nbFrames: Number(stream.nb_frames ?? times.length ?? 0),
    avgFrameRate: Number(avgFrameRate.toFixed(2)),
    durationSec: Number(json.format?.duration ?? 0),
    lastPts: times.length ? times[times.length - 1] : 0,
    gapOver1sCount,
    gapOver1sTotal,
    denseSec,
    firstBigGapIn15s,
  };
}

/** 读构建版本号（gen-pwa 注入 dist/index.html 的 `__SW_VERSION__` 占位符替换结果） */
function readBuildVersion() {
  try {
    const html = readFileSync(join(DIST, 'index.html'), 'utf8');
    const m = html.match(/cut-half-([0-9a-f]{12})/) || html.match(/version["'=:\s]+([0-9a-f]{12})/);
    if (m) return m[1];
  } catch {
    /* ignore */
  }
  try {
    const sw = readFileSync(join(DIST, 'sw.js'), 'utf8');
    const m = sw.match(/cut-half-([0-9a-f]{12})/);
    if (m) return m[1];
  } catch {
    /* ignore */
  }
  return 'unknown';
}

async function swipeAndCaptureCut(client, meta, x1, y1, x2, y2, steps = 10) {
  const a = toViewport(meta, x1, y1);
  const b = toViewport(meta, x2, y2);
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x, y: a.y });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: a.x,
    y: a.y,
    button: 'left',
    buttons: 1,
    clickCount: 1,
  });
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    await client.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: Math.round(a.x + (b.x - a.x) * t),
      y: Math.round(a.y + (b.y - a.y) * t),
      button: 'left',
      buttons: 1,
    });
    await sleep(25);
  }
  await client.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: b.x,
    y: b.y,
    button: 'left',
    buttons: 0,
    clickCount: 1,
  });

  // 连拍：切割动画 lasts 几百毫秒，取第一张 status=cutting 的
  let fallback = null;
  for (let i = 0; i < 6; i++) {
    const status = await client
      .evaluate(`window.cutHalf && window.cutHalf.session ? window.cutHalf.session.status : null`)
      .catch(() => null);
    const buf = await client.screenshot({
      clip: { x: meta.left, y: meta.top, width: meta.rw, height: meta.rh, scale: 1 },
    });
    if (status === 'cutting') return buf;
    if (!fallback) fallback = buf;
    await sleep(50);
  }
  console.warn('[taptap-materials] ⚠️ 没抓到 status=cutting 的帧，用了第一帧兜底');
  return fallback;
}

/** 松开鼠标 */
async function release(client, meta, x2, y2) {
  const b = toViewport(meta, x2, y2);
  await client.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: b.x,
    y: b.y,
    button: 'left',
    buttons: 0,
    clickCount: 1,
  });
}

/** 点一下（按下 + 抬起） */
async function clickAt(client, meta, dx, dy) {
  const p = toViewport(meta, dx, dy);
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: p.x,
    y: p.y,
    button: 'left',
    buttons: 1,
    clickCount: 1,
  });
  await sleep(80);
  await client.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: p.x,
    y: p.y,
    button: 'left',
    buttons: 0,
    clickCount: 1,
  });
}

/** 某关卡的底色（用于宣传图的画面区与游戏截图无缝衔接） */
function levelBg(levelId) {
  const levels = JSON.parse(readFileSync(join(process.cwd(), 'data/levels.json'), 'utf8'));
  const lv = (levels.levels ?? []).find((l) => l.id === levelId);
  return lv?.background ?? '#FFF8F0';
}

/** 从 data/levels.json 取某关卡物体的包围盒（设计坐标） */
function shapeBox(levelId) {
  const levels = JSON.parse(readFileSync(join(process.cwd(), 'data/levels.json'), 'utf8'));
  const lv = (levels.levels ?? []).find((l) => l.id === levelId);
  if (!lv) throw new Error(`关卡 ${levelId} 不在 data/levels.json 里`);
  const s = lv.shape;
  return { x: s.x, y: s.y, w: s.width, h: s.height };
}

/**
 * 录一段真实玩法的屏（9:16 mp4）。
 *
 * 官方物料口径（竖版 720×1280）：
 *   - 录屏 ≥720×1280、mp4、≤500MB；
 *   - **前 5 秒内展示核心玩法**且**连续 >10 秒**；
 *   - 无手机 UI 边框、无配音字幕。
 *
 * 做法：直接进第 1 关（前 5 秒就是玩法），真实指针连打 5 关
 * （水平切正中 → 通关面板 → 点「下一关」），合成器录屏（Page.startScreencast）
 * 收帧，ffmpeg 合成 mp4。帧率按实测平均值编码 → 播放速度与真实一致。
 *
 * 依赖：本机 ffmpeg（brew install ffmpeg）。没有就跳过并在清单里标注。
 */

/**
 * 读当前切物的外轮廓包围盒（设计坐标）。
 *
 * 录屏要打出「刀数 2/3 → 1/3」这种**未命中**的一刀，就必须知道切完之后
 * 剩下的那块有多大、位置在哪 —— 否则第二刀切不出 50%（判定是 smaller/total === 50）。
 */
async function readObjectBox(client) {
  const raw = await client
    .evaluate(
      `(() => {
        const s = window.cutHalf && window.cutHalf.session;
        const c = s && s.cutContours && s.cutContours[0] && s.cutContours[0].outer;
        if (!c || !c.length) return null;
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const p of c) {
          if (p.x < minX) minX = p.x;
          if (p.x > maxX) maxX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.y > maxY) maxY = p.y;
        }
        return JSON.stringify({ minX, maxX, minY, maxY });
      })()`,
    )
    .catch(() => null);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** 读当前局的刀数 / 已出刀数（录屏日志用，确认「刀数递减、连击跳动」真的发生了） */
async function readRunStats(client) {
  const raw = await client
    .evaluate(
      `(() => {
        const s = window.cutHalf && window.cutHalf.session;
        if (!s) return null;
        return JSON.stringify({
          status: s.status,
          knives: s.knives ? s.knives.remaining : null,
          cuts: s.cutsThisRun,
        });
      })()`,
    )
    .catch(() => null);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * 录一段 9:16 竖版实机录屏。
 *
 * 官方 videoSpec：min_seconds 15、min_width/min_height 540、aspect 9:21~21:9、
 * 「前 5 秒内展示核心玩法，核心玩法展示至少持续 10 秒」「不要人声配音及字幕」「不要画中画或露出手机 UI」。
 *
 * 录制策略（真实指针路径，不是拼图）：
 *   - 前 3 关先打**未命中**的一刀（切偏）→ 画面上能看到「刀 3/3 → 2/3」与连击数字跳动；
 *     再按剩余轮廓的垂直中线补一刀 → 恰好 50% → 通关面板（分数、星级、按钮层次）。
 *   - 第 4 关换成圆形（只切正中一刀通关）→ 画面里有两种不同形状/贴图。
 *   - 帧与时间戳一起记，编码用 concat + 每帧真实时长（VFR）——
 *     否则「按平均帧率编码」会把静止等待压缩掉，成片时长远短于真实时长（上一版 7.5s 的根因）。
 */
async function recordGameplay(client, url) {
  const hasFfmpeg =
    spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
  if (!hasFfmpeg) {
    console.warn('[taptap-materials] ⚠️ 本机没有 ffmpeg —— 录屏跳过（人工步骤里补：brew install ffmpeg 后重跑）');
    return null;
  }

  /**
   * 4 关，**全部是能一眼读成水果/食物的关卡**（官方 12-22 驳回第一条就是「切割对象=单色几何块」，
   * 录屏里绝不能出现矩形 / 方块 / 三角形这类几何轮廓）。
   *   大西瓜 🍉（圆）→ 草莓心 🍓（心）→ 香蕉月 🍌（月牙）→ 浮动西瓜 🍉（圆，末关给完美结算）
   *
   * 前两关一刀命中：连击 +1 / +1 → 第二关通关后 HUD 真的跳出「连击 ×2」。
   * 第三关故意切偏两次：刀 3/3 → 2/3 → 1/3（失败面板 + 情绪文案 + ⏱ 倒计时 + 三级按钮层次）。
   * 偏切只切**顶部 25% 的水平线** —— 对左右对称的形状，切掉顶部小帽后剩余块仍然左右对称，
   * 下一刀的垂直中线照样正好 50%（判定 = Math.round(smaller/total*100) === 50）。
   * 失败后点「再切一刀」（core 的 continuePlaying）**不重置刀数**，所以刀数能一路递减到 1/3。
   */
  const LEVELS = [
    { id: 'ch2-03-heart', mode: 'hit' }, // 草莓心 🍓（一刀命中 → 连击 ×1）
    { id: 'ch2-06-float-circle', mode: 'hit' }, // 浮动西瓜 🍉（连击 → ×2，HUD 真的跳出来）
    { id: 'ch1-05-circle', mode: 'fail-twice' }, // 大西瓜 🍉（刀 3/3→2/3→1/3 + 失败面板，再切中）
    { id: 'ch2-07-float-heart', mode: 'hit' }, // 浮动草莓 🍓
    { id: 'ch4-01-ring', mode: 'hit' }, // 甜甜圈 🍩
    { id: 'ch1-05-circle', mode: 'hit' }, // 大西瓜 🍉（末关：完美结算落片尾）
  ];
  /** 失败面板「再切一刀」按钮中心（FAIL_CARD.y=250，主按钮 y=+600 h=96） */
  const AGAIN_BTN = { x: 360, y: 250 + 600 + 48 };
  /** 通关面板「下一关」按钮中心（沿用旧脚本实测值） */
  const NEXT_BTN = { x: 360, y: 670 };

  // 录屏用 720×1280 @1x：官方只要 ≥540×540，交付也正是 720×1280。
  // 关键是**渲染负载** —— 无头 Chrome 走 swiftshader 软渲染，1440×2560 的光栅化
  // 让页面只有 ~2.5fps（合成器推帧上限），降到 720×1280 @1x 后帧率上得去，
  // 才能凑出「nb_frames ≥ 225 且全片连续」。
  await client.setViewport({ width: DESIGN_W, height: DESIGN_H, deviceScaleFactor: 1 });
  await gotoPage(client, `${url}?menu=0&level=${LEVELS[0].id}`, { readyState: 'playing' });

  const frames = [];
  const stamps = [];
  const t0 = Date.now();
  const stop = await client.startScreencast((f) => {
    frames.push(Buffer.from(f.data, 'base64'));
    stamps.push(Date.now());
  }, { maxWidth: 720, maxHeight: 1280 });

  const meta = await waitForCanvas(client);
  if (!meta) throw new Error('录屏：找不到 canvas');

  const runLog = [];
  for (let i = 0; i < LEVELS.length; i++) {
    const { id, mode } = LEVELS[i];

    if (i > 0) {
      // 关与关之间直接跳到下一关（renderer.startLevelForTest —— 自动化测试用的真实 API，
      // 走的是 host.startLevel，与玩家点「下一关」同一条路径），画面连续、不经过菜单/选关。
      const ok = await client.evaluate(
        `window.cutHalf && window.cutHalf.renderer ? window.cutHalf.renderer.startLevelForTest(${JSON.stringify(id)}) : false`,
      );
      if (!ok) throw new Error(`跳关失败：${id}`);
      await waitForState(client, 'playing', 8000);
      await sleep(250);
    }

    /**
     * 按当前轮廓切一刀。
     *
     * kind='miss'：**水平**切顶部 25% → 切掉一条，比例 ≈25% → 判失败；
     *   剩下的块仍然**左右对称**，所以下一刀的垂直中线照样能切出 50%。
     * kind='hit'：**垂直**中线切 → 对左右对称的形状（圆 / 环 / 心 / 月牙 / 它们的浮动版）
     *   正好 50%。垂直切还免疫「浮动关卡上下漂移」（上下漂不改 x 中心）。
     *   （上一版用水平线切心形 → 上下不等分 → 永远不命中，runLog 里全是 failed。）
     */
    const cut = async (kind) => {
      const box = await readObjectBox(client);
      let x1 = 30;
      let y1 = 30;
      let x2 = 690;
      let y2 = 690;
      if (box) {
        if (kind === 'miss') {
          y1 = y2 = Math.round(box.minY + (box.maxY - box.minY) * 0.25);
        } else {
          x1 = x2 = Math.round((box.minX + box.maxX) / 2);
        }
      } else {
        const sb = shapeBox(id);
        y1 = y2 = Math.round(sb.y + sb.h / 2);
      }
      // 挥刀步数刻意压到 4：无头 Chrome 走软渲染，每个 Input 事件都要等一帧
      // （慢环境下 ~0.4s/事件）—— 步数多会把整段录屏拖到分钟级。
      await dragSlow(client, meta, x1, y1, x2, y2, 4);
      await sleep(250);
      runLog.push({ level: id, step: kind, stats: await readRunStats(client) });
    };

    if (mode === 'fail-twice') {
      // 两次未命中 → 失败面板（刀 2/3、1/3、情绪文案、⏱ 倒计时、三级按钮层次）
      await cut('miss');
      await sleep(400); // 失败面板（刀 2/3、情绪文案、⏱ 倒计时、三级按钮）
      await clickAt(client, meta, AGAIN_BTN.x, AGAIN_BTN.y); // 「再切一刀」（不重置刀数）
      await sleep(350);
      await cut('miss');
      await sleep(400); // 刀 1/3
      await clickAt(client, meta, AGAIN_BTN.x, AGAIN_BTN.y);
      await sleep(350);
    }

    // 命中一刀 → 通关面板（分数、星级、按钮层次）
    // 浮动关卡的物体会动，中线切偶尔偏 —— 切完看 status，没中就「再切一刀」重来（最多 3 次）
    let cleared = false;
    for (let attempt = 0; attempt < 3 && !cleared; attempt++) {
      await cut('hit');
      const st = await readRunStats(client);
      cleared = st?.status === 'cleared';
      if (!cleared && st?.status === 'failed') {
        await sleep(300);
        await clickAt(client, meta, AGAIN_BTN.x, AGAIN_BTN.y);
        await sleep(300);
      }
    }
    runLog.push({ level: id, step: 'cleared', ok: cleared });
    // 末关的结算多停一会儿（作为「结果反馈」落在片尾）；其余关面板一出现就跳走
    await sleep(i === LEVELS.length - 1 ? 1600 : 450);
  }
  await sleep(400);
  await stop();
  const elapsed = (Date.now() - t0) / 1000;
  // 录制跨度用**帧时间戳跨度**（不是墙钟）—— 容器时长就是按它算出来的，
  // 两个数必须对齐（上一版 recordedSec 152.7 vs durationSec 134.40 就是这里出的岔）。
  const recordedSec = stamps.length > 1 ? (stamps[stamps.length - 1] - stamps[0]) / 1000 : elapsed;

  if (frames.length < 60) {
    throw new Error(`录屏只收到 ${frames.length} 帧（${elapsed.toFixed(1)}s）—— 合成器出帧太少，重试`);
  }

  // 帧序列 → 时间网格重采样 → 恒定帧率编码
  //
  // 为什么不按「每帧真实时长」（concat/VFR）：上一版 concat 有时间戳 bug
  // （末帧 pts 超出容器时长 16.76s），而且静止等待被压成超长帧
  // （>1s 的帧间隔 38 个、共 140.3s）→ 机审看到的是「134s 里只有 3.7s 是连续画面」。
  //
  // 现在的做法：
  //   ① 录制期间不做长静止（面板一出现就点走，等待都压到 250–400ms）；
  //   ② 编码时按 30fps 固定时间网格取帧 —— 每格取该时刻**已发生**的最近一帧
  //      → 恒定帧率、时间戳自洽（末帧 pts < 容器时长）、全片帧间隔恒为 0.033s。
  const FPS = 30;
  const tmp = join(OUT_DIR, '.frames');
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(join(tmp, 'raw'), { recursive: true });
  frames.forEach((buf, i) =>
    writeFileSync(join(tmp, 'raw', `r${String(i).padStart(5, '0')}.png`), buf),
  );
  const tStart = stamps[0];
  const spanSec = recordedSec;
  const total = Math.max(1, Math.ceil(spanSec * FPS));
  let cursor = 0;
  for (let k = 0; k < total; k++) {
    const t = tStart + (k * 1000) / FPS;
    while (cursor + 1 < stamps.length && stamps[cursor + 1] <= t) cursor += 1;
    copyFileSync(
      join(tmp, 'raw', `r${String(cursor).padStart(5, '0')}.png`),
      join(tmp, `f${String(k).padStart(5, '0')}.png`),
    );
  }

  const outPath = join(OUT_DIR, 'gameplay-9x16.mp4');
  const ff = spawnSync(
    'ffmpeg',
    [
      '-y',
      '-framerate',
      String(FPS),
      '-i',
      join(tmp, 'f%05d.png'),
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      outPath,
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  rmSync(tmp, { recursive: true, force: true });
  if (ff.status !== 0) {
    throw new Error(`ffmpeg 失败：${String(ff.stderr).slice(-300)}`);
  }
  const bytes = statSync(outPath).size;
  // ffprobe 自检：官方 videoSpec + 队长的机审判据，全部读数字不靠目测
  const stats = probeVideoStats(outPath);
  const vw = stats.width;
  const vh = stats.height;
  const durationSec = stats.durationSec;
  console.log(
    `  [ffprobe] duration=${durationSec.toFixed(2)}s ${vw}×${vh} nb_frames=${stats.nbFrames} ` +
      `avg_frame_rate=${stats.avgFrameRate} 末帧pts=${stats.lastPts.toFixed(2)}s ` +
      `>1s间隔=${stats.gapOver1sCount}个/${stats.gapOver1sTotal.toFixed(1)}s ` +
      `密集段(≤0.5s)=${stats.denseSec.toFixed(1)}s`,
  );
  const problems = [];
  if (durationSec < 15) problems.push(`整段 ${durationSec.toFixed(1)}s < 15s`);
  if (vw < 540 || vh < 540) problems.push(`尺寸 ${vw}×${vh} < 540`);
  if (stats.nbFrames < 225) problems.push(`nb_frames ${stats.nbFrames} < 225`);
  if (stats.avgFrameRate < 15) problems.push(`avg_frame_rate ${stats.avgFrameRate} < 15`);
  if (stats.gapOver1sCount > 0) problems.push(`有 ${stats.gapOver1sCount} 个 >1s 的帧间隔`);
  if (stats.denseSec < 10) problems.push(`密集段 ${stats.denseSec.toFixed(1)}s < 10s`);
  if (stats.lastPts > durationSec + 0.05) {
    problems.push(`末帧 pts ${stats.lastPts.toFixed(2)}s > 容器时长 ${durationSec.toFixed(2)}s`);
  }
  if (problems.length) {
    throw new Error(`录屏自检不通过：${problems.join('；')}`);
  }
  manifest.push({
    file: 'gameplay-9x16.mp4',
    kind: 'video',
    size: `${vw}×${vh}（9:16）`,
    source:
      `真实指针连打 6 个水果/食物关卡：${LEVELS.map((l) => l.id).join(' → ')}` +
      '（草莓心 / 浮动西瓜 / 大西瓜 / 浮动草莓 / 甜甜圈 / 大西瓜；' +
      '前两关一刀命中 → 连击 ×2 跳出；第三关切偏两次看「刀 3/3 → 2/3 → 1/3」与失败面板；末关完美结算）',
    params: {
      durationSec: durationSec.toFixed(2),
      recordedSec: recordedSec.toFixed(2),
      frames: frames.length,
      encoding: `30fps 恒定帧率（时间网格重采样），ffmpeg libx264 / yuv420p`,
      ffprobe: JSON.stringify({
        durationSec: Number(durationSec.toFixed(2)),
        width: vw,
        height: vh,
        nbFrames: stats.nbFrames,
        avgFrameRate: stats.avgFrameRate,
        lastPtsSec: Number(stats.lastPts.toFixed(2)),
        gapsOver1s: stats.gapOver1sCount,
        gapsOver1sTotalSec: Number(stats.gapOver1sTotal.toFixed(1)),
        denseSec: Number(stats.denseSec.toFixed(1)),
      }),
      spec:
        '官方 videoSpec：整段 ≥15s、前 5s 内进入核心玩法且核心玩法持续 ≥10s、' +
        '无配音字幕、无画中画、不露手机 UI',
      runLog: JSON.stringify(runLog),
    },
  });
  console.log(
    `  → ${outPath}（成片 ${durationSec.toFixed(1)}s / 实录 ${elapsed.toFixed(1)}s、${frames.length} 帧、${(bytes / 1024 / 1024).toFixed(1)} MB）`,
  );
  return outPath;
}

/** 慢一点的挥刀（录屏里动作看得清） */
async function dragSlow(client, meta, x1, y1, x2, y2, steps = 10) {
  const a = toViewport(meta, x1, y1);
  const b = toViewport(meta, x2, y2);
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x, y: a.y });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: a.x,
    y: a.y,
    button: 'left',
    buttons: 1,
    clickCount: 1,
  });
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    await client.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: Math.round(a.x + (b.x - a.x) * t),
      y: Math.round(a.y + (b.y - a.y) * t),
      button: 'left',
      buttons: 1,
    });
    await sleep(45);
  }
  await client.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: b.x,
    y: b.y,
    button: 'left',
    buttons: 0,
    clickCount: 1,
  });
}

/* ------------------------------------------- 页面内合成（裁切 / 排版） */

/**
 * 在页面里用 2D canvas 合成一张图。
 *
 * 图层类型（按判定顺序，**先具体后笼统**）：
 *   text      {text, x, y, font, color|gradient, align, baseline, tracking,
 *              stroke, strokeWidth, shadow:{color,blur,x,y}, clip:{points|rect}, rotate}
 *   image     {image, sx,sy,sw,sh, dx,dy,dw,dh, fit:'contain', rotate, shadow, alpha, composite}
 *   path      {path:{points, closed, stroke, lineWidth, fill, fillGradient, lineCap}}
 *   shape     {shape:'circle'|'ellipse'|'polygon'|'rect', x,y,w,h, points, fill, fillGradient, stroke, strokeWidth}
 *   gradient  {gradient:{type:'linear'|'radial', ...stops}, dx,dy,dw,dh}
 *   fill      {fill, dx,dy,dw,dh}
 *
 * 通用：alpha（整体不透明度）、composite（globalCompositeOperation）。
 *
 * @param {object} spec
 * @param {number} spec.w 宽
 * @param {number} spec.h 高
 * @param {Array} spec.layers 图层数组（后画的盖在先画的上面）
 */
async function compose(client, spec) {
  const expr = `(async () => {
    const spec = ${JSON.stringify(spec)};
    const cv = document.createElement('canvas');
    cv.width = spec.w;
    cv.height = spec.h;
    const ctx = cv.getContext('2d');
    const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

    function hexToRgb(hex) {
      let h = String(hex).trim();
      if (h[0] === '#') h = h.slice(1);
      if (h.length === 3) h = h.split('').map(c => c + c).join('');
      const n = parseInt(h.slice(0, 6), 16);
      return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
    }
    function makeGradient(g) {
      const gr = g.type === 'radial'
        ? ctx.createRadialGradient(g.x0, g.y0, g.r0 ?? 0, g.x1 ?? g.x0, g.y1 ?? g.y0, g.r1)
        : ctx.createLinearGradient(g.x0, g.y0, g.x1, g.y1);
      for (const s of g.stops) gr.addColorStop(s[0], s[1]);
      return gr;
    }
    function load(src) {
      return new Promise((res, rej) => {
        const img = new Image();
        img.onload = () => res(img);
        img.onerror = (e) => rej(new Error('图片加载失败'));
        img.src = src;
      });
    }
    function applyShadow(s) {
      if (!s) return;
      ctx.shadowColor = s.color;
      ctx.shadowBlur = s.blur ?? 18;
      ctx.shadowOffsetX = s.x ?? 0;
      ctx.shadowOffsetY = s.y ?? 4;
    }
    function clearShadow() {
      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 0;
    }
    function clipRegion(clip) {
      if (!clip) return false;
      ctx.save();
      ctx.beginPath();
      if (clip.points) {
        ctx.moveTo(clip.points[0][0], clip.points[0][1]);
        for (let i = 1; i < clip.points.length; i++) ctx.lineTo(clip.points[i][0], clip.points[i][1]);
        ctx.closePath();
      } else if (clip.rect) {
        const r = clip.rect;
        ctx.rect(r.x, r.y, r.w, r.h);
      }
      ctx.clip();
      return true;
    }
    /** 逐字排版 —— 支持字距（tracking），不用浏览器默认排版 */
    function drawTracked(text, x, y, tracking, align, doStroke) {
      const chars = Array.from(text);
      const widths = chars.map(c => ctx.measureText(c).width);
      const total = widths.reduce((a, b) => a + b, 0) + tracking * Math.max(0, chars.length - 1);
      let pen = align === 'center' ? x - total / 2 : align === 'right' ? x - total : x;
      chars.forEach((c, i) => {
        if (doStroke) ctx.strokeText(c, pen, y);
        ctx.fillText(c, pen, y);
        pen += widths[i] + tracking;
      });
      return total;
    }

    for (const layer of spec.layers) {
      ctx.save();
      if (layer.alpha !== undefined) ctx.globalAlpha = layer.alpha;
      if (layer.composite) ctx.globalCompositeOperation = layer.composite;

      /* 1) 文字 */
      if (layer.text !== undefined) {
        const t = layer;
        ctx.font = t.font;
        ctx.textAlign = 'left';
        ctx.textBaseline = t.baseline || 'alphabetic';
        const clipped = clipRegion(t.clip);
        if (t.rotate) { ctx.translate(t.x, t.y); ctx.rotate(t.rotate); ctx.translate(-t.x, -t.y); }
        ctx.fillStyle = t.gradient ? makeGradient(t.gradient) : t.color;
        applyShadow(t.shadow);
        if (t.stroke) {
          ctx.strokeStyle = t.stroke;
          ctx.lineWidth = t.strokeWidth ?? 6;
          ctx.lineJoin = 'round';
        }
        drawTracked(t.text, t.x, t.y, t.tracking ?? 0, t.align, !!t.stroke);
        clearShadow();
        if (clipped) ctx.restore();
        ctx.restore();
        continue;
      }

      /* 2) 贴图 */
      if (layer.image !== undefined) {
        const img = await load(layer.image);
        const sw0 = layer.sw ?? img.naturalWidth ?? img.width;
        const sh0 = layer.sh ?? img.naturalHeight ?? img.height;
        let sx = layer.sx ?? 0, sy = layer.sy ?? 0, sw = sw0, sh = sh0;
        let dx = layer.dx ?? 0, dy = layer.dy ?? 0;
        let dw = layer.dw ?? sw, dh = layer.dh ?? sh;
        if (layer.fit === 'contain' && sw > 0 && sh > 0) {
          const k = Math.min(dw / sw, dh / sh);
          const nw = sw * k, nh = sh * k;
          dx += (dw - nw) / 2; dy += (dh - nh) / 2;
          dw = nw; dh = nh;
        }
        if (layer.rotate) {
          ctx.translate(dx + dw / 2, dy + dh / 2);
          ctx.rotate(layer.rotate);
          ctx.translate(-(dx + dw / 2), -(dy + dh / 2));
        }
        const clipped = clipRegion(layer.clip);
        applyShadow(layer.shadow);
        ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
        clearShadow();
        if (clipped) ctx.restore();
        ctx.restore();
        continue;
      }

      /* 3) 路径（刀光带 / 切线 / 斜切色带） */
      if (layer.path !== undefined) {
        const pth = layer.path;
        ctx.beginPath();
        ctx.moveTo(pth.points[0][0], pth.points[0][1]);
        for (let i = 1; i < pth.points.length; i++) ctx.lineTo(pth.points[i][0], pth.points[i][1]);
        if (pth.closed) ctx.closePath();
        ctx.lineCap = pth.lineCap ?? 'round';
        ctx.lineJoin = pth.lineJoin ?? 'round';
        applyShadow(pth.shadow);
        if (pth.fill) { ctx.fillStyle = pth.fill; ctx.fill(); }
        if (pth.fillGradient) { ctx.fillStyle = makeGradient(pth.fillGradient); ctx.fill(); }
        clearShadow();
        if (pth.stroke) { ctx.strokeStyle = pth.stroke; ctx.lineWidth = pth.lineWidth ?? 8; ctx.stroke(); }
        ctx.restore();
        continue;
      }

      /* 4) 几何形 */
      if (layer.shape !== undefined) {
        const s = layer;
        ctx.beginPath();
        if (s.shape === 'circle') ctx.ellipse(s.x, s.y, s.w / 2, s.h / 2, 0, 0, Math.PI * 2);
        else if (s.shape === 'ellipse') ctx.ellipse(s.x, s.y, s.w / 2, s.h / 2, s.rotate ?? 0, 0, Math.PI * 2);
        else if (s.shape === 'polygon') {
          ctx.moveTo(s.points[0][0], s.points[0][1]);
          for (let i = 1; i < s.points.length; i++) ctx.lineTo(s.points[i][0], s.points[i][1]);
          ctx.closePath();
        } else ctx.rect(s.x, s.y, s.w, s.h);
        applyShadow(s.shadow);
        if (s.fill) { ctx.fillStyle = s.fill; ctx.fill(); }
        if (s.fillGradient) { ctx.fillStyle = makeGradient(s.fillGradient); ctx.fill(); }
        clearShadow();
        if (s.stroke) { ctx.strokeStyle = s.stroke; ctx.lineWidth = s.strokeWidth ?? 4; ctx.stroke(); }
        ctx.restore();
        continue;
      }

      /* 5) 渐变矩形 */
      if (layer.gradient !== undefined) {
        ctx.fillStyle = makeGradient(layer.gradient);
        ctx.fillRect(layer.dx ?? 0, layer.dy ?? 0, layer.dw ?? spec.w, layer.dh ?? spec.h);
        ctx.restore();
        continue;
      }

      /* 6) 纯色矩形 */
      if (layer.fill !== undefined) {
        ctx.fillStyle = layer.fill;
        ctx.fillRect(layer.dx ?? 0, layer.dy ?? 0, layer.dw ?? spec.w, layer.dh ?? spec.h);
        ctx.restore();
        continue;
      }

      ctx.restore();
    }
    return cv.toDataURL('image/png');
  })()`;
  return client.evaluate(expr, { awaitPromise: true });
}

/**
 * 把真实游戏帧里的主体「抠出来」—— 去掉关卡纯色底，留下的都是真实渲染的像素。
 *
 * 做法：先按 region 裁一块（**必须避开 HUD 文字区与底部提示行**），
 * 再从四边对「与底色相近」的像素做洪水填充 → 底色区域 alpha=0；
 * 边缘半透明像素按底色反算回真色，避免一圈奶油色描边。
 *
 * @returns {Promise<{dataUrl: string, bbox: {x,y,w,h}}>} 去底后的 PNG 与内容包围盒（裁切坐标系）
 */
async function maskSubject(client, imageDataUrl, { region, key, tolerance = 26, fgTolerance = 130 }) {
  const expr = `(async () => {
    const src = ${JSON.stringify(imageDataUrl)};
    const region = ${JSON.stringify(region)};
    const key = ${JSON.stringify(key)};
    const tolerance = ${tolerance};
    const fgTolerance = ${fgTolerance};
    const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
    let h = String(key).trim();
    if (h[0] === '#') h = h.slice(1);
    if (h.length === 3) h = h.split('').map(c => c + c).join('');
    const kn = parseInt(h.slice(0, 6), 16);
    const kr = (kn >> 16) & 255, kg = (kn >> 8) & 255, kb = kn & 255;

    const img = await new Promise((res, rej) => {
      const im = new Image();
      im.onload = () => res(im);
      im.onerror = () => rej(new Error('图片加载失败'));
      im.src = src;
    });
    const c = document.createElement('canvas');
    c.width = region.sw; c.height = region.sh;
    const g = c.getContext('2d');
    g.drawImage(img, region.sx, region.sy, region.sw, region.sh, 0, 0, region.sw, region.sh);
    const W = c.width, H = c.height;
    const data = g.getImageData(0, 0, W, H);
    const p = data.data;

    // 每个像素与底色的距离
    const dist = new Uint8Array(W * H);
    for (let i = 0, j = 0; i < p.length; i += 4, j++) {
      const dr = Math.abs(p[i] - kr), dg = Math.abs(p[i + 1] - kg), db = Math.abs(p[i + 2] - kb);
      const d = dr > dg ? (dr > db ? dr : db) : (dg > db ? dg : db);
      dist[j] = d > 255 ? 255 : d;
    }
    // 从四边洪水填充底色连通区
    const bg = new Uint8Array(W * H);
    const stack = [];
    const push = (x, y) => { const j = y * W + x; if (!bg[j] && dist[j] <= tolerance) { bg[j] = 1; stack.push(j); } };
    for (let x = 0; x < W; x++) { push(x, 0); push(x, H - 1); }
    for (let y = 0; y < H; y++) { push(0, y); push(W - 1, y); }
    while (stack.length) {
      const j = stack.pop(); const x = j % W, y = (j - x) / W;
      if (x > 0) push(x - 1, y);
      if (x < W - 1) push(x + 1, y);
      if (y > 0) push(x, y - 1);
      if (y < H - 1) push(x, y + 1);
    }
    // 底色边缘 2px 内做 alpha 柔化 + 反算真色
    const near = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const j = y * W + x;
      if (bg[j]) { near[j] = 1; continue; }
      for (let dy = -2; dy <= 2 && !near[j]; dy++) for (let dx = -2; dx <= 2; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        if (bg[ny * W + nx]) { near[j] = 1; break; }
      }
    }
    let minX = W, minY = H, maxX = -1, maxY = -1;
    for (let j = 0; j < W * H; j++) {
      const i = j * 4;
      if (bg[j]) { p[i + 3] = 0; continue; }
      const d = dist[j];
      let a = 1;
      if (near[j]) a = clamp((d - 6) / (fgTolerance - 6), 0, 1);
      if (a > 0 && a < 1) {
        p[i] = clamp(Math.round((p[i] - (1 - a) * kr) / a), 0, 255);
        p[i + 1] = clamp(Math.round((p[i + 1] - (1 - a) * kg) / a), 0, 255);
        p[i + 2] = clamp(Math.round((p[i + 2] - (1 - a) * kb) / a), 0, 255);
      }
      p[i + 3] = Math.round(a * 255);
      if (a > 0.02) {
        const x = j % W, y = (j - x) / W;
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
    g.putImageData(data, 0, 0);
    return JSON.stringify({
      dataUrl: c.toDataURL('image/png'),
      bbox: maxX < 0 ? null : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 },
    });
  })()`;
  const raw = await client.evaluate(expr, { awaitPromise: true });
  return JSON.parse(raw);
}

/* --------------------------------------------------------------- 主流程 */

/** 单步带重试（无头 Chrome 偶发抖动：截图超时 / ws 掉线） */
async function step(label, fn) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await fn();
    } catch (err) {
      console.warn(`[taptap-materials] ⚠️ ${label} 第 ${attempt} 次失败：${String(err).slice(0, 160)}`);
      if (attempt === 3) throw err;
      await sleep(1200);
    }
  }
}

async function main() {
  if (!NO_BUILD) {
    console.log('[taptap-materials] 运行 npm run build …');
    const r = spawnSync('npm', ['run', 'build'], { stdio: 'inherit', shell: true });
    if (r.status !== 0) die('构建失败');
  }
  if (!existsSync(join(DIST, 'index.html'))) die('dist/index.html 不存在 —— 先 npm run build');

  mkdirSync(OUT_DIR, { recursive: true });
  // 清掉上一轮的旧产物（只删本脚本自己生成的那几类文件，别碰目录里的其它东西）
  for (const f of readdirSync(OUT_DIR)) {
    if (/^(shot-|icon-|promo-).*\.png$/i.test(f)) rmSync(join(OUT_DIR, f), { force: true });
  }
  const { server, url } = await startStaticServer(DIST);
  console.log(`[taptap-materials] 本地服务：${url}`);

  const chrome = await launchChrome({
    args: [
      '--window-size=800,1400',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--autoplay-policy=no-user-gesture-required',
      '--hide-scrollbars',
    ],
  });
  const client = await connectPage(chrome.port);

  try {
    await client.send('Page.enable');
    await client.send('Runtime.enable');
    // 视口 = 设计分辨率，dpr=2 → 截图 1440×2560，缩到 512 也不糊
    await client.setViewport({ width: DESIGN_W, height: DESIGN_H, deviceScaleFactor: 2 });

    /* ---------- 关闭首次引导（截图要干净） ---------- */
    await client.send('Page.navigate', { url });
    await sleep(1200);
    await client
      .evaluate(
        `localStorage.setItem('cut-half.settings.v1', JSON.stringify({soundEnabled:false,musicEnabled:false,guideDone:true}))`,
      )
      .catch(() => {});

    /* ---------- ① 主菜单 ---------- */
    console.log('[taptap-materials] 取景 1/5：主菜单 …');
    await gotoPage(client, url);
    let meta = await waitForCanvas(client);
    if (!meta) die('主菜单：找不到 canvas');
    const menuPath = join(OUT_DIR, 'shot-01-menu.png');
    const menuBuf = await captureCanvas(client, meta, menuPath);
    manifest.push({
      file: 'shot-01-menu.png',
      kind: 'screenshot',
      size: '1440×2560',
      source: '主菜单（URL: 根路径，无参数）',
      params: {
        url,
        viewport: `${DESIGN_W}×${DESIGN_H}@2x`,
        waitMs: 2500,
        note: '已置 guideDone=true（关掉首次引导提示），不改动游戏逻辑',
      },
    });
    console.log(`  → ${menuPath}`);

    /* ---------- ② 关卡目录（选关） ---------- */
    console.log('[taptap-materials] 取景 2/5：关卡目录 …');
    await clickAt(client, meta, 360, 1017);
    await sleep(1500);
    const levelsPath = join(OUT_DIR, 'shot-02-levels.png');
    const levelsBuf = await captureCanvas(client, meta, levelsPath);
    manifest.push({
      file: 'shot-02-levels.png',
      kind: 'screenshot',
      size: '1440×2560',
      source: '关卡目录（主菜单点「选关」按钮，设计坐标 360,1017）',
      params: {
        url,
        viewport: `${DESIGN_W}×${DESIGN_H}@2x`,
        click: '设计坐标 (360,1017)',
        waitMs: 1500,
      },
    });
    console.log(`  → ${levelsPath}`);

    /* ---------- ③ 切割瞬间（多边形物体 + 刀光） ---------- */
    console.log('[taptap-materials] 取景 3/5：切割瞬间（多边形 + 刀光）…');
    await gotoPage(client, `${url}?menu=0&level=${CUT_LEVEL}`, { readyState: 'playing' });
    meta = await waitForCanvas(client);
    if (!meta) die('游戏场景：找不到 canvas');
    // 宣传图主体：先取**未被切开**的整块物体帧（形状完整、读得懂），
    // 宣传图里再沿真实切割线把它掰成两半 —— 两半都是真实渲染像素。
    const intactBuf = await captureCanvas(client, meta);
    // 斜切穿过物体 → 松手 → 取「切开 + 粒子飞溅」的那一帧。
    //
    // 分辨率统一到 1440×2560（官方 screenshot 有 consistent_aspect_ratio + 最小边长要求，
    // 整批不能出现一个 720×1280 的例外）：合成器帧按 CSS 像素输出（720×1280），
    // 所以这里改成 **视口 1440×2560 @1x + ?fit=width** —— 游戏按宽度铺满，
    // 合成器帧就是 1440×2560 的真像素（不是放大糊的）。
    await client.setViewport({ width: 1440, height: 2560, deviceScaleFactor: 1 });
    await gotoPage(client, `${url}?menu=0&level=${CUT_LEVEL}&fit=width`, { readyState: 'playing' });
    const cutMeta = await waitForCanvas(client);
    if (!cutMeta) die('切割场景：找不到 canvas');
    const cutBuf = await captureCutMoment(client, cutMeta, 60, 760, 660, 330);
    // 恢复标准视口（后面的取景都按 720×1280@2x）
    await client.setViewport({ width: DESIGN_W, height: DESIGN_H, deviceScaleFactor: 2 });
    await gotoPage(client, `${url}?menu=0&level=${CUT_LEVEL}`, { readyState: 'playing' });
    meta = await waitForCanvas(client);
    if (!meta) die('游戏场景：找不到 canvas');
    const cutPath = join(OUT_DIR, 'shot-03-cut.png');
    writeFileSync(cutPath, cutBuf);
    manifest.push({
      file: 'shot-03-cut.png',
      kind: 'screenshot',
      size: '1440×2560',
      source: `切割瞬间 · 关卡 ${CUT_LEVEL}（物体被斜切开 + 刀光粒子）`,
      params: {
        url: `${url}?menu=0&level=${CUT_LEVEL}&fit=width`,
        viewport: '1440×2560@1x（fit=width 铺满，合成器帧即 1440×2560 真像素）',
        swipe:
          '设计坐标 (60,760) → (660,330)，用合成器帧取「松手后 250ms」的切割瞬间帧（不取判定弹窗）',
      },
    });
    console.log(`  → ${cutPath}`);

    /* ---------- ④ 通关结算面板 ---------- */
    console.log('[taptap-materials] 取景 4/5：通关结算面板（含星级）…');
    await gotoPage(client, `${url}?menu=0&level=${CLEAR_LEVEL}&scene=clear`, { readyState: 'cleared' });
    meta = await waitForCanvas(client);
    if (!meta) die('结算场景：找不到 canvas');
    const clearPath = join(OUT_DIR, 'shot-04-clear.png');
    await captureCanvas(client, meta, clearPath);
    manifest.push({
      file: 'shot-04-clear.png',
      kind: 'screenshot',
      size: '1440×2560',
      source: `通关结算面板（含三星 + 50%）· 关卡 ${CLEAR_LEVEL}（URL 参数 ?scene=clear 自动切到 50%）`,
      params: {
        url: `${url}?menu=0&level=${CLEAR_LEVEL}&scene=clear`,
        viewport: `${DESIGN_W}×${DESIGN_H}@2x`,
        waitMs: 3500,
      },
    });
    console.log(`  → ${clearPath}`);

    /* ---------- ⑤ 游戏中（静止形状，图标裁切源） ---------- */
    console.log('[taptap-materials] 取景 5/5：游戏中（形状特写）…');
    await gotoPage(client, `${url}?menu=0&level=${ICON_LEVEL}`, { readyState: 'playing' });
    meta = await waitForCanvas(client);
    if (!meta) die('形状特写：找不到 canvas');
    const shapePath = join(OUT_DIR, 'shot-05-shape.png');
    const shapeBuf = await captureCanvas(client, meta, shapePath);
    manifest.push({
      file: 'shot-05-shape.png',
      kind: 'screenshot',
      size: '1440×2560',
      source: `游戏中 · 关卡 ${ICON_LEVEL}（静止的形状，图标裁切源）`,
      params: {
        url: `${url}?menu=0&level=${ICON_LEVEL}`,
        viewport: `${DESIGN_W}×${DESIGN_H}@2x`,
        waitMs: 1500,
      },
    });
    console.log(`  → ${shapePath}`);

    /* ---------- ⑥ 图标 512×512 ----------
     *
     * 优先用美术官手绘的 `docs/art/promo/icon_512.png`（无文字，标题高对比 5.25:1）；
     * 没有才退回「从游戏画面裁切 + 压标题字」的老路（图标上带字是常见驳回理由）。 */
    console.log('[taptap-materials] 图标 512×512 …');
    const promoIconPath = join(PROMO_DIR, 'icon_512.png');
    if (existsSync(promoIconPath)) {
      const iconPath = join(OUT_DIR, 'icon-512.png');
      copyFileSync(promoIconPath, iconPath);
      manifest.push({
        file: 'icon-512.png',
        kind: 'icon',
        size: '512×512',
        source: '美术官手绘图标（docs/art/promo/icon_512.png，无任何文字）',
        params: { note: '内容红线：图标上不出现任何文字（含英文 LOGO）' },
      });
      console.log(`  → ${iconPath}（用美术官成图）`);
    } else {
    const shapeDataUrl = `data:image/png;base64,${shapeBuf.toString('base64')}`;
    // 源图是 1440×2560（设计坐标 ×2）：以物体为中心取正方形
    const box = shapeBox(ICON_LEVEL); // 设计坐标 {x,y,w,h}
    const side = Math.max(box.w, box.h) * 1.25 * 2; // 2x 像素
    const cx = (box.x + box.w / 2) * 2;
    const cy = (box.y + box.h / 2) * 2;
    const src = {
      x: Math.max(0, Math.round(cx - side / 2)),
      y: Math.max(0, Math.round(cy - side / 2)),
      w: Math.round(side),
      h: Math.round(side),
    };
    const iconDataUrl = await compose(client, {
      w: 512,
      h: 512,
      layers: [
        { image: shapeDataUrl, sx: src.x, sy: src.y, sw: src.w, sh: src.h, dx: 0, dy: 0, dw: 512, dh: 512 },
        {
          text: GAME_TITLE,
          x: 256,
          y: 478,
          size: 44,
          color: '#2B211B',
          stroke: 'rgba(255,255,255,0.9)',
          strokeWidth: 8,
          align: 'center',
          font: '800 44px "PingFang SC", "Microsoft YaHei", sans-serif',
        },
      ],
    });
    const iconPath = join(OUT_DIR, 'icon-512.png');
    saveDataUrl(iconDataUrl, iconPath);
    manifest.push({
      file: 'icon-512.png',
      kind: 'icon',
      size: '512×512',
      source: `游戏中画面裁切（关卡 ${ICON_LEVEL} 的物体区域，纯色背景满铺）`,
      params: {
        from: 'shot-05-shape.png',
        crop: `x=${src.x} y=${src.y} w=${src.w} h=${src.h}（源图 1440×2560 的 2x 像素；物体中心 ${cx},${cy}）`,
        scale: '→ 512×512',
        title: `${GAME_TITLE}（深色字 + 白色描边，居中偏下）`,
      },
    });
    console.log(`  → ${iconPath}`);
    }

    /* ---------- ⑦ 宣传图主体素材：真实帧里「抠」出主体 ---------- */
    // 机审 2026-12-23 驳回意见：横版图直接复用了实机截图，且把 HUD 文字
    //（「小披萨」「刀 3/3」）一起带进了宣传图。修法：
    //   1) 取帧时**只取 HUD 安全区**（避开顶部 HUD 与底部提示行）；
    //   2) 再把关卡纯色底抠掉，只留真实渲染的披萨 + 粒子；
    //   3) 重新构图 —— 背景是重新设计的渐变 + 斜切色带 + 碎屑，不是原截图。
    console.log('[taptap-materials] 抠主体：真实帧去底（避开 HUD）…');
    const intactDataUrl = `data:image/png;base64,${intactBuf.toString('base64')}`;
    const subject = await maskSubject(client, intactDataUrl, {
      region: HUD_SAFE_REGION,
      key: levelBg(CUT_LEVEL),
      tolerance: 26,
      fgTolerance: 130,
    });
    if (!subject.bbox) die('抠主体失败：没找到内容像素');
    console.log(
      `  → 主体 ${subject.bbox.w}×${subject.bbox.h}px（源图 ${HUD_SAFE_REGION.sw}×${HUD_SAFE_REGION.sh} 安全区内）`,
    );

    /* ---------- ⑦a 16:9 宣传图 1920×1080 ----------
     *
     * 优先用美术官成图 `docs/art/promo/promo_landscape_1920x1080.png`；
     * 没有才退回仓库自带的 compose（那条路的标题是「沿刀口切开」的艺术字，
     * 早期版本会在描边之上叠近黑墨色把字压成糊块）。 */
    console.log('[taptap-materials] 宣传图 1920×1080 …');
    const promoPath = join(OUT_DIR, 'promo-1920x1080.png');
    const promoArtPath = join(PROMO_DIR, 'promo_landscape_1920x1080.png');
    if (existsSync(promoArtPath)) {
      copyFileSync(promoArtPath, promoPath);
      manifest.push({
        file: 'promo-1920x1080.png',
        kind: 'promo',
        size: '1920×1080',
        source: '美术官成图（docs/art/promo/promo_landscape_1920x1080.png）',
        params: {
          title: '切得刚刚好（brand_ink #b8430f + 奶白描边 + 落影，对奶白底 5.25:1）',
          note: '内容红线：画面只有游戏名这 5 个字，无英文 LOGO / 卖点胶囊 / HUD 文案',
        },
      });
      console.log(`  → ${promoPath}（用美术官成图）`);
    } else {
    const promoDataUrl = await compose(client, {
      w: 1920,
      h: 1080,
      layers: bannerLayers(subject),
    });
    saveDataUrl(promoDataUrl, promoPath);
    flattenPng(promoPath);
    manifest.push({
      file: 'promo-1920x1080.png',
      kind: 'promo',
      size: '1920×1080',
      source:
        '重新构图合成（机审 2026-12-23 驳回后重做）：真实切割帧抠出主体去底 + 重绘背景 + 艺术化标题',
      params: {
        subject:
          `切割瞬间同一帧的**未切开**整块物体（关卡 ${CUT_LEVEL}），取 HUD 安全区` +
          `（y=${HUD_SAFE_REGION.sy}..${HUD_SAFE_REGION.sy + HUD_SAFE_REGION.sh}）内抠去关卡底色，` +
          `留 ${subject.bbox.w}×${subject.bbox.h} 的真实像素；宣传图里再沿真实切割线把它掰成两半并错开`,
        layout:
          '左 1000px 标题区 + 右 920px 主体区；背景 = 暖橙→深酒红斜向渐变 + 冷紫补光 + ' +
          '三条斜切色带 + 碎屑 + 锥形刀光带（两层：宽光带 + 亮核）',
        title: `${PROMO_TITLE} —— 沿刀口切成上下两片并错位，上片奶油金 / 下片珊瑚橙，描边 + 落影 + 刀口亮线`,
        font: 'PingFang SC（系统中文字体）',
        note:
          '内容红线：画面**只有游戏名「切得刚刚好」这 5 个字**；' +
          '不含任何 HUD 文案（「小披萨」「刀 3/3」「挥刀划过物体…」）、口号、卖点或操作说明',
      },
    });
    console.log(`  → ${promoPath}`);
    }

    /* ---------- ⑧ 适龄标识（12+，自绘）+ 启动页预览 ---------- */
    console.log('[taptap-materials] 合成：适龄标识（12+）+ 启动页预览 …');
    const gameJson = JSON.parse(readFileSync(join(process.cwd(), 'data/game.json'), 'utf8'));
    const splashHtml = buildSplashHtml({
      title: gameJson.title,
      slogan: gameJson.slogan,
      publisher: PUBLISHER_NAME,
      age: AGE_RATING,
      autoMs: 3600000, // 只为截图：掐掉自动跳转
    });
    const splashDataUrl = `data:text/html;base64,${Buffer.from(splashHtml).toString('base64')}`;

    // ⑧a 标识本体：SVG → PNG（256×140，与包里内嵌的同一份代码）
    const badgeSvg = ageBadgeSvg(AGE_RATING, { width: 256, height: 140 });
    const badgeUrl = await compose(client, {
      w: 256,
      h: 140,
      layers: [
        {
          image: `data:image/svg+xml;base64,${Buffer.from(badgeSvg).toString('base64')}`,
          dx: 0,
          dy: 0,
          dw: 256,
          dh: 140,
        },
      ],
    });
    const badgePath = join(OUT_DIR, 'age-rating-12plus.png');
    saveDataUrl(badgeUrl, badgePath);
    manifest.push({
      file: 'age-rating-12plus.png',
      kind: 'age-rating',
      size: '256×140',
      source: `${AGE_RATING} 适龄标识 —— scripts/taptap-meta.mjs 的 ageBadgeSvg() 自绘（无外部素材）`,
      params: {
        note: '自绘，待官方《网络游戏适龄提示规范》图样核对；启动页内联的是同一份 SVG',
      },
    });
    console.log(`  → ${badgePath}`);

    /* ---------- ⑧c 方形宣传图 1440×1440（必传） ----------
     *
     * 优先用美术官成图 `docs/art/promo/promo_square_1440x1440.png`；没有才退回 compose。 */
    console.log('[taptap-materials] 方形宣传图 1440×1440 …');
    {
      const squarePath = join(OUT_DIR, 'promo-square-1440.png');
      const squareArtPath = join(PROMO_DIR, 'promo_square_1440x1440.png');
      if (existsSync(squareArtPath)) {
        copyFileSync(squareArtPath, squarePath);
        manifest.push({
          file: 'promo-square-1440.png',
          kind: 'promo-square',
          size: '1440×1440',
          source: '美术官成图（docs/art/promo/promo_square_1440x1440.png）',
          params: {
            title: '切得刚刚好（brand_ink #b8430f + 奶白描边 + 落影，对奶白底 5.25:1）',
            note: '内容红线：画面只有游戏名这 5 个字，无英文 LOGO / 卖点胶囊 / HUD 文案',
          },
        });
        console.log(`  → ${squarePath}（用美术官成图）`);
      } else {
      // 机审 2026-12-23 驳回意见：背景单调 + 留白过大 + 标题默认字体横排在底部。
      // 重做：主体放大铺满构图、背景做出层次、标题做「切一半」艺术化处理。
      const squareDataUrl = await compose(client, {
        w: 1440,
        h: 1440,
        layers: squareLayers(subject),
      });
      saveDataUrl(squareDataUrl, squarePath);
      flattenPng(squarePath);
      manifest.push({
        file: 'promo-square-1440.png',
        kind: 'promo-square',
        size: '1440×1440',
        source:
          '重新构图合成（机审 2026-12-23 驳回后重做）：真实切割帧抠出主体去底 + 重绘背景 + 艺术化标题',
        params: {
          subject:
            `与横版同一份真实像素（关卡 ${CUT_LEVEL} 的整块物体，${subject.bbox.w}×${subject.bbox.h}），` +
            '沿真实切割线掰成两半并错开，放大到 1100×1020 铺满方形构图',
          layout:
            '背景 = 中心暖光径向渐变 + 三条斜切色带 + 碎屑 + 锥形刀光带；主体居中偏上占画面约 7 成',
          title: `${PROMO_TITLE} —— 沿刀口切成上下两片并错位，上片奶油金 / 下片珊瑚橙，描边 + 落影 + 刀口亮线`,
          note:
            '官方口径：传竖版录屏时方形宣传图 1440×1440 必传。' +
            '内容红线（审核 3.3/3.4）：画面**只有游戏名「切得刚刚好」这 5 个字** —— 口号与 12+ 角标都不放；' +
            '商店页的 12+ 由后台「适龄分级」字段承担（审核通过后显示在详情页游戏名下方）',
        },
      });
      console.log(`  → ${squarePath}`);
      }
    }

    /* ---------- ⑧d 录屏 9:16（真实指针连打，mp4） ---------- */
    if (process.argv.includes('--skip-video')) {
      // 只重出截图时用：录屏字节已定稿，不重录 —— 把旧清单里的录屏项原样带回来
      console.log('[taptap-materials] 录屏：--skip-video，沿用已定稿的 gameplay-9x16.mp4');
      const oldManifest = JSON.parse(readFileSync(join(OUT_DIR, 'materials.json'), 'utf8'));
      const oldVideo = (oldManifest.items ?? []).find((i) => i.file === 'gameplay-9x16.mp4');
      if (oldVideo) manifest.push(oldVideo);
    } else {
      console.log('[taptap-materials] 录屏：真实指针连打（9:16 mp4）…');
      await step('录屏', () => recordGameplay(client, url));
    }

    /* ---------- ⑨ 启动页预览（独立 Chrome 实例） ----------
     * 不复用刚才那个页面：无头 Chrome 的合成器偶尔把上一页的帧混进来，
     * 启动页预览必须干净 —— 单开一个实例最稳。 */
    console.log('[taptap-materials] 合成：启动页预览 …');
    await step('启动页预览', async () => {
      const splashChrome = await launchChrome({
        args: [
          '--window-size=800,1400',
          '--use-angle=swiftshader',
          '--enable-unsafe-swiftshader',
          '--hide-scrollbars',
        ],
      });
      const sc = await connectPage(splashChrome.port);
      await sc.send('Page.enable');
      await sc.setViewport({ width: DESIGN_W, height: DESIGN_H, deviceScaleFactor: 2 });
      await sc.send('Page.navigate', { url: splashDataUrl });
      await sleep(700);
      const splashPreview = await sc.screenshot({});
      splashChrome.close();
      const splashPath = join(OUT_DIR, 'splash-preview.png');
      writeFileSync(splashPath, splashPreview);
      manifest.push({
        file: 'splash-preview.png',
        kind: 'evidence',
        size: '1440×2560',
        source:
          'TapTap H5 包启动页（game/index.html）的真实渲染 —— 12+ 适龄标识右上角显著位置 + 厂商名',
        params: {
          html: 'scripts/taptap-meta.mjs buildSplashHtml()（打包时由 scripts/taptap-pack.mjs 写进包）',
          note: 'autoMs 已临时掐掉（截图用），真实包 1.6s 后自动进入游戏',
        },
      });
      console.log(`  → ${splashPath}`);
    });

    /* ---------- 清单 ---------- */
    const buildVersion = readBuildVersion();
    const meta2 = {
      generatedAt: new Date().toISOString(),
      // 构建当刻的内容指纹（gen-pwa 注入 dist/index.html 与 dist/sw.js 的 VERSION）
      // —— 事后补不回来（dist 不入库），合规侧靠它交叉核对「这批截图/录屏」与另一条线的宣传图。
      buildVersion,
      source: '当前 main 构建产物（npm run build → dist/），无头 Chrome + CDP 取帧',
      title: GAME_TITLE,
      level: { cut: CUT_LEVEL, clear: CLEAR_LEVEL, icon: ICON_LEVEL },
      items: manifest.map((it) => ({
        ...it,
        params: { ...(it.params ?? {}), buildVersion },
      })),
    };
    writeFileSync(join(OUT_DIR, 'materials.json'), `${JSON.stringify(meta2, null, 2)}\n`);

    console.log('\n[taptap-materials] 产物：');
    for (const m of manifest) {
      console.log(`  ${m.file.padEnd(26)} ${m.size.padEnd(11)} ${m.kind}`);
    }
    console.log(`  清单：${join(OUT_DIR, 'materials.json')}`);
  } finally {
    client.close();
    chrome.close();
    server.close();
  }
}

/** 无头 Chrome 偶发抖动：整体失败时换一个实例重跑一次 */
for (let attempt = 1; attempt <= 2; attempt++) {
  try {
    await main();
    break;
  } catch (err) {
    if (attempt === 2) {
      console.error(`[taptap-materials] ❌ 重跑后仍失败：${String(err)}`);
      process.exit(1);
    }
    console.warn(`[taptap-materials] ⚠️ 整轮失败，重建 Chrome 重跑：${String(err).slice(0, 200)}`);
  }
}
