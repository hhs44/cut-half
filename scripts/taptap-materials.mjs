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
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launchChrome, connectPage, sleep } from './taptap-cdp.mjs';
import { startStaticServer } from './taptap-static.mjs';
import { AGE_RATING, PUBLISHER_NAME, ageBadgeSvg, buildSplashHtml } from './taptap-meta.mjs';

const args = process.argv.slice(2);
const NO_BUILD = args.includes('--no-build');
const argValue = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};

const DIST = resolve(process.cwd(), 'dist');
const OUT_DIR = resolve(process.cwd(), argValue('--out', 'docs/taptap/assets'));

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
  writeFileSync(path, buf);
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
 * @param {object} spec
 * @param {number} spec.w 宽
 * @param {number} spec.h 高
 * @param {Array} spec.layers 图层：{image: dataURL, sx,sy,sw,sh, dx,dy,dw,dh} 或 {text, x,y,size,color,font,align}
 */
async function compose(client, spec) {
  const expr = `(async () => {
    const spec = ${JSON.stringify(spec)};
    const cv = document.createElement('canvas');
    cv.width = spec.w;
    cv.height = spec.h;
    const ctx = cv.getContext('2d');
    function load(src) {
      return new Promise((res, rej) => {
        const img = new Image();
        img.onload = () => res(img);
        img.onerror = (e) => rej(new Error('图片加载失败'));
        img.src = src;
      });
    }
    for (const layer of spec.layers) {
      if (layer.fill !== undefined) {
        ctx.fillStyle = layer.fill;
        ctx.fillRect(layer.dx ?? 0, layer.dy ?? 0, layer.dw ?? spec.w, layer.dh ?? spec.h);
        continue;
      }
      if (layer.text !== undefined) {
        ctx.save();
        ctx.font = layer.font;
        ctx.fillStyle = layer.color;
        ctx.textAlign = layer.align || 'left';
        ctx.textBaseline = layer.baseline || 'alphabetic';
        if (layer.shadow) {
          ctx.shadowColor = layer.shadow;
          ctx.shadowBlur = layer.shadowBlur || 12;
          ctx.shadowOffsetY = layer.shadowOffsetY || 2;
        }
        if (layer.stroke) {
          ctx.lineWidth = layer.strokeWidth || 6;
          ctx.strokeStyle = layer.stroke;
          ctx.strokeText(layer.text, layer.x, layer.y);
        }
        ctx.fillText(layer.text, layer.x, layer.y);
        ctx.restore();
        continue;
      }
      const img = await load(layer.image);
      ctx.drawImage(img, layer.sx ?? 0, layer.sy ?? 0, layer.sw ?? img.width, layer.sh ?? img.height, layer.dx ?? 0, layer.dy ?? 0, layer.dw ?? img.width, layer.dh ?? img.height);
      if (layer.alpha !== undefined) {
        ctx.globalAlpha = layer.alpha;
        ctx.globalAlpha = 1;
      }
    }
    return cv.toDataURL('image/png');
  })()`;
  return client.evaluate(expr, { awaitPromise: true });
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

    /* ---------- ⑥ 图标 512×512（从游戏画面裁切，不手工画） ---------- */
    console.log('[taptap-materials] 合成：图标 512×512 …');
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

    /* ---------- ⑦ 16:9 宣传图 1920×1080 ---------- */
    console.log('[taptap-materials] 合成：宣传图 1920×1080 …');
    const play2 = `data:image/png;base64,${cutBuf.toString('base64')}`;
    const promoDataUrl = await compose(client, {
      w: 1920,
      h: 1080,
      layers: [
        { fill: '#FFF8F0' },
        // 右侧画面区用**该关卡自己的底色**，游戏画面无缝融进去
        { fill: levelBg(CUT_LEVEL), dx: 1000, dy: 0, dw: 920, dh: 1080 },
        // 右侧竖屏游戏画面（裁掉底部提示行，等比放大到高 1080）
        {
          image: play2,
          sx: 0,
          sy: 0,
          sw: 1440,
          sh: 2380,
          dx: 1227,
          dy: 0,
          dw: 653,
          dh: 1080,
        },
        // 左侧标题排版
        {
          text: GAME_TITLE,
          x: 130,
          y: 470,
          size: 148,
          color: '#2B211B',
          font: '800 148px "PingFang SC", "Microsoft YaHei", sans-serif',
        },

      ],
    });
    const promoPath = join(OUT_DIR, 'promo-1920x1080.png');
    saveDataUrl(promoDataUrl, promoPath);
    manifest.push({
      file: 'promo-1920x1080.png',
      kind: 'promo',
      size: '1920×1080',
      source:
        '排版合成：左游戏名 / 右竖屏游戏画面（3.4.2：不得直接使用未经排版的截图）',
      params: {
        layout: '左 1000px 游戏名区（奶油底 #FFF8F0）+ 右 920px 画面区（关卡底色 #F0F8FF）',
        subject: 'shot-03-cut.png 裁掉底部提示行后等比缩放（653×1080）',
        title: GAME_TITLE,
        font: 'PingFang SC（系统中文字体）',
        note:
          '官方硬口径（2026-12-22）：横版 1920×1080 **必做**（竖版游戏也要），且' +
          '**只能有游戏名/LOGO，不得有游戏名以外的文字** —— 口号与卖点文案都已去掉',
      },
    });
    console.log(`  → ${promoPath}`);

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

    /* ---------- ⑧c 方形宣传图 1440×1440（必传，带 12+ 标识） ---------- */
    console.log('[taptap-materials] 合成：方形宣传图 1440×1440（含 12+ 标识）…');
    {
      // 用切割瞬间的画面，取中央正方形区域铺满
      const side = 1440;
      const sy = 700; // 1440×2560 源图里取 y=700..2140（物体 + 粒子居中的那段）
      const squareDataUrl = await compose(client, {
        w: 1440,
        h: 1440,
        layers: [
          { fill: levelBg(CUT_LEVEL) },
          { image: `data:image/png;base64,${cutBuf.toString('base64')}`, sx: 0, sy, sw: 1440, sh: 1440, dx: 0, dy: 0, dw: 1440, dh: 1440 },
          {
            text: GAME_TITLE,
            x: 720,
            y: 1290,
            size: 120,
            color: '#2B211B',
            stroke: 'rgba(255,255,255,0.9)',
            strokeWidth: 10,
            align: 'center',
            font: '800 120px "PingFang SC", "Microsoft YaHei", sans-serif',
          },

        ],
      });
      const squarePath = join(OUT_DIR, 'promo-square-1440.png');
      saveDataUrl(squareDataUrl, squarePath);
      manifest.push({
        file: 'promo-square-1440.png',
        kind: 'promo-square',
        size: '1440×1440',
        source: `切割瞬间画面中央正方形（${CUT_LEVEL}）+ 游戏名排版`,
        params: {
          from: 'shot-03-cut.png 同源帧（y=700..2140 裁正方形）',
          note:
            '官方口径：传竖版录屏时方形宣传图 1440×1440 必传。' +
            '内容红线（审核 3.3/3.4）：须含游戏名且**不得有游戏名以外文字** —— 口号与 12+ 角标都不放；' +
            '商店页的 12+ 由后台「适龄分级」字段承担（审核通过后显示在详情页游戏名下方）',
        },
      });
      console.log(`  → ${squarePath}`);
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
