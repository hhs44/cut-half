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
const CUT_LEVEL = argValue('--level', 'ch1-06-triangle'); // 切割瞬间：小披萨（斜切 → 切开 + 粒子）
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
async function recordGameplay(client, url) {
  const hasFfmpeg =
    spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
  if (!hasFfmpeg) {
    console.warn('[taptap-materials] ⚠️ 本机没有 ffmpeg —— 录屏跳过（人工步骤里补：brew install ffmpeg 后重跑）');
    return null;
  }

  /** 水平切正中能通关的关（矩形/正方形/圆形：中线上下一半） */
  const LEVELS = ['mvp-rect-01', 'mvp-rect-02', 'mvp-rect-03', 'ch1-04-square', 'ch1-05-circle'];
  const boxes = LEVELS.map((id) => ({ id, box: shapeBox(id) }));

  await client.setViewport({ width: DESIGN_W, height: DESIGN_H, deviceScaleFactor: 2 });
  await gotoPage(client, `${url}?menu=0&level=${LEVELS[0]}`, { readyState: 'playing' });

  const frames = [];
  const t0 = Date.now();
  const stop = await client.startScreencast((f) => {
    frames.push(Buffer.from(f.data, 'base64'));
  }, { maxWidth: 1440, maxHeight: 2560 });

  const meta = await waitForCanvas(client);
  if (!meta) throw new Error('录屏：找不到 canvas');

  // 连打 5 关：切正中 → 等通关面板 → 点「下一关」
  for (let i = 0; i < boxes.length; i++) {
    const { id, box } = boxes[i];
    const y = Math.round(box.y + box.h / 2);
    await dragSlow(client, meta, 40, y, 680, y, 10);
    await sleep(1600); // 通关面板（星级 + 50%）
    if (i < boxes.length - 1) {
      await clickAt(client, meta, 360, 670); // 「下一关」按钮（panelTargets 实测中心）
      await sleep(900);
    }
  }
  await sleep(400);
  await stop();
  const elapsed = (Date.now() - t0) / 1000;

  if (frames.length < 60) {
    throw new Error(`录屏只收到 ${frames.length} 帧（${elapsed.toFixed(1)}s）—— 合成器出帧太少，重试`);
  }

  // 帧序列 → 临时目录 → ffmpeg（实测平均帧率编码，播放速度与真实一致）
  const tmp = join(OUT_DIR, '.frames');
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  frames.forEach((buf, i) => writeFileSync(join(tmp, `f${String(i).padStart(5, '0')}.png`), buf));
  const fps = Math.max(8, Math.min(60, frames.length / elapsed));
  const outPath = join(OUT_DIR, 'gameplay-9x16.mp4');
  const ff = spawnSync(
    'ffmpeg',
    [
      '-y',
      '-framerate',
      fps.toFixed(2),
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
  // 用 ffprobe 读回真实尺寸（合成器按 maxWidth/maxHeight 缩放，别写死）
  const probe = spawnSync(
    'ffprobe',
    ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', outPath],
    { stdio: ['ignore', 'pipe', 'ignore'] },
  );
  const [vw, vh] = String(probe.stdout ?? '')
    .trim()
    .split(',')
    .map((v) => parseInt(v, 10));
  manifest.push({
    file: 'gameplay-9x16.mp4',
    kind: 'video',
    size: `${vw && vh ? `${vw}×${vh}` : '?'}（9:16）`,
    source: `真实指针连打 5 关：${LEVELS.join(' → ')}（水平切正中 → 通关面板 → 下一关）`,
    params: {
      durationSec: elapsed.toFixed(1),
      frames: frames.length,
      encodeFps: fps.toFixed(2),
      spec: '前 5 秒内进入玩法（直接进第 1 关）；连续玩法 >10s；无手机边框、无配音字幕',
      encoder: 'ffmpeg libx264 / yuv420p',
    },
  });
  console.log(
    `  → ${outPath}（${elapsed.toFixed(1)}s、${frames.length} 帧、${(bytes / 1024 / 1024).toFixed(1)} MB）`,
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
    // 斜切穿过物体 → 松手 → 判定进入 cutting → **立刻**取帧（切开 + 粒子飞溅的那一瞬）
    const cutBuf = await swipeAndCaptureCut(client, meta, 60, 760, 660, 330);
    const cutPath = join(OUT_DIR, 'shot-03-cut.png');
    writeFileSync(cutPath, cutBuf);
    manifest.push({
      file: 'shot-03-cut.png',
      kind: 'screenshot',
      size: '1440×2560',
      source: `切割瞬间 · 关卡 ${CUT_LEVEL}（物体被斜切开 + 刀光粒子）`,
      params: {
        url: `${url}?menu=0&level=${CUT_LEVEL}`,
        viewport: `${DESIGN_W}×${DESIGN_H}@2x`,
        swipe: '设计坐标 (60,760) → (660,330)，松手后立刻取帧（status=cutting）',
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
    console.log('[taptap-materials] 录屏：真实指针连打（9:16 mp4）…');
    await step('录屏', () => recordGameplay(client, url));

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
    const meta2 = {
      generatedAt: new Date().toISOString(),
      source: '当前 main 构建产物（npm run build → dist/），无头 Chrome + CDP 取帧',
      title: GAME_TITLE,
      level: { cut: CUT_LEVEL, clear: CLEAR_LEVEL, icon: ICON_LEVEL },
      items: manifest,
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
