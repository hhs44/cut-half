/**
 * 阶段 2（返工版）：在抖音开发者工具模拟器里实跑 菜单 → 「开始游戏」→ 挥刀 → 结算。
 *
 * 返工修复（质检官拦截的两处硬伤）：
 *   1. **证据跑旧包** —— 本脚本自身不构建，但要求跑之前 `npm run build:tt`
 *      对齐到目标 commit，逐文件 SHA-256 由发版结论另行给出；
 *   2. **同帧截图** —— 上一版截图时机没等场景切换完成，三张 SHA-256 相同。
 *      本版每个状态先**轮询等画面真的变了**（合成器截图哈希 ≠ 上一状态），
 *      超时（默认 8s）如实报「画面未变化」并判失败，绝不拿旧帧凑数。
 *
 * 断言口径（比上一版收紧）：
 *   - 四张截图 SHA-256 两两互不相同（不只是相邻不同）；
 *   - 菜单帧：设计坐标「开始游戏」按钮区有文字墨迹（非背景色占比）；
 *   - 游戏帧：右上「刀 3/3」HUD 区有墨迹 + 中央物体区颜色远离背景色；
 *   - 切割后帧 ≠ 游戏帧；结算帧 ≠ 前三张。
 *
 * 技术路径不变：阶段 2 包跑 helium 引擎，`cutHalf` 钩子不在任何 CDP 可见上下文，
 * canvas.toDataURL 读不到 WebGL 内容 —— 状态取证走合成器截图
 * （Page.captureScreenshot）+ 本地 PNG 解码采样。
 *
 * 用法：node scripts/ide-play-stage2.mjs [port] [证据目录]
 * 退出码：全部断言通过 = 0，否则 2。
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';

const port = process.argv[2] ?? '8107';
const outDir = process.argv[3] ?? 'live-check-out/stage2-tt-rerun';
mkdirSync(outDir, { recursive: true });

/** 等画面变化的最长时间；超时 = 如实报「画面未变化」 */
const WAIT_CHANGE_TIMEOUT_MS = 8000;
const POLL_INTERVAL_MS = 300;

const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = list.find((t) => (t.url || '').includes('miniapp'));
if (!page) {
  console.error('[play2] 没找到模拟器（miniapp）目标 —— 先在开发者工具里打开项目');
  process.exit(1);
}
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const ctxs = new Map();
const send = (m, p = {}, extra) =>
  new Promise((res, rej) => {
    const i = ++id;
    pending.set(i, { res, rej });
    ws.send(JSON.stringify({ id: i, method: m, params: p, ...extra }));
  });
ws.addEventListener('message', (e) => {
  const d = JSON.parse(e.data);
  if (d.id && pending.has(d.id)) {
    const { res, rej } = pending.get(d.id);
    pending.delete(d.id);
    d.error ? rej(new Error(JSON.stringify(d.error))) : res(d.result);
    return;
  }
  if (d.method === 'Runtime.executionContextCreated') ctxs.set(d.params.context.id, d.params.context);
});
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
await send('Page.enable');
await send('Runtime.enable');
await new Promise((r) => setTimeout(r, 1200));

// 找到带 canvas 的执行上下文（拿画布在视口里的位置，输入坐标与区域采样都要用）
let gameCtx = null;
let canvasMeta = null;
for (const [cid] of ctxs) {
  try {
    const res = await send(
      'Runtime.evaluate',
      {
        expression: `(() => {
          const cv = document.querySelector('canvas');
          if (!cv) return null;
          const r = cv.getBoundingClientRect();
          return JSON.stringify({ w: cv.width, h: cv.height, left: r.left, top: r.top, rw: r.width, rh: r.height });
        })()`,
        returnByValue: true,
        contextId: cid,
      },
    );
    if (res?.result?.value) {
      gameCtx = cid;
      canvasMeta = JSON.parse(res.result.value);
      break;
    }
  } catch {
    /* 下一个上下文 */
  }
}
if (!gameCtx) {
  console.error('[play2] 找不到游戏 canvas —— 模拟器里游戏没起来');
  process.exit(1);
}
console.log(`[play2] 游戏 canvas：${canvasMeta.w}x${canvasMeta.h} @ 视口 (${canvasMeta.left},${canvasMeta.top}) ${canvasMeta.rw}x${canvasMeta.rh}`);

/* ---------- 极简 PNG 解码（8-bit 非隔行 RGB/RGBA，合成器截图标准输出） ---------- */

function decodePng(buf) {
  let off = 8;
  let width = 0, height = 0, channels = 3;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (data[8] !== 8 || (data[9] !== 2 && data[9] !== 6)) throw new Error(`不支持的 PNG 格式 ${data[8]}/${data[9]}`);
      channels = data[9] === 6 ? 4 : 3;
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = Buffer.alloc(height * stride);
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
  };
  let p = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[p++];
    const rowStart = y * stride;
    const prevStart = (y - 1) * stride;
    for (let x = 0; x < stride; x++) {
      const cur = raw[p++];
      const left = x >= channels ? out[rowStart + x - channels] : 0;
      const up = y > 0 ? out[prevStart + x] : 0;
      const ul = y > 0 && x >= channels ? out[prevStart + x - channels] : 0;
      let v;
      if (filter === 0) v = cur;
      else if (filter === 1) v = cur + left;
      else if (filter === 2) v = cur + up;
      else if (filter === 3) v = cur + ((left + up) >> 1);
      else v = cur + paeth(left, up, ul);
      out[rowStart + x] = v & 0xff;
    }
  }
  return { width, height, channels, stride, data: out };
}

/**
 * 区域采样：设计坐标（720×1280）矩形 → 截图像素。
 * 返回 { inkRatio: 偏离背景的「墨迹/内容」像素占比, mean: [r,g,b], bgDist: 平均离背景色距离 }
 * 背景色按本作主背景奶油色 (254,248,241) 估。
 */
function regionStats(png, rect, viewportW, viewportH) {
  const designToShot = (dx, dy) => {
    const scale = canvasMeta.w / 720;
    const offsetY = (canvasMeta.h - 1280 * scale) / 2;
    const cx = dx * scale;
    const cy = dy * scale + offsetY;
    return {
      x: Math.round(canvasMeta.left + (cx / canvasMeta.w) * canvasMeta.rw),
      y: Math.round(canvasMeta.top + (cy / canvasMeta.h) * canvasMeta.rh),
    };
  };
  const a = designToShot(rect.x1, rect.y1);
  const b = designToShot(rect.x2, rect.y2);
  const sx = Math.round((a.x / viewportW) * png.width);
  const sy = Math.round((a.y / viewportH) * png.height);
  const ex = Math.max(sx + 2, Math.round((b.x / viewportW) * png.width));
  const ey = Math.max(sy + 2, Math.round((b.y / viewportH) * png.height));
  const BG = [254, 248, 241];
  let ink = 0, total = 0, r = 0, g = 0, bl = 0, dist = 0;
  const step = Math.max(1, Math.floor((ex - sx) / 40));
  const stepY = Math.max(1, Math.floor((ey - sy) / 40));
  for (let y = sy; y < Math.min(ey, png.height); y += stepY) {
    for (let x = sx; x < Math.min(ex, png.width); x += step) {
      const i = y * png.stride + x * png.channels;
      const pr = png.data[i], pg = png.data[i + 1], pb = png.data[i + 2];
      const d = Math.abs(pr - BG[0]) + Math.abs(pg - BG[1]) + Math.abs(pb - BG[2]);
      if (d > 60) ink++;
      total++;
      r += pr; g += pg; bl += pb; dist += d;
    }
  }
  if (total === 0) return { inkRatio: 0, mean: [0, 0, 0], bgDist: 0 };
  return { inkRatio: ink / total, mean: [Math.round(r / total), Math.round(g / total), Math.round(bl / total)], bgDist: dist / total };
}

/** 截一帧：返回 { buf, sha256 }，不落盘 */
const capture = async () => {
  const s = await send('Page.captureScreenshot', { format: 'png' });
  const buf = Buffer.from(s.data, 'base64');
  return { buf, sha256: createHash('sha256').update(buf).digest('hex') };
};

/** 轮询等画面变化：直到哈希 ≠ prevHash 或超时。返回 { changed, sha256, waitedMs } */
const waitForChange = async (prevHash, label) => {
  const t0 = Date.now();
  for (;;) {
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
    const { sha256 } = await capture();
    if (sha256 !== prevHash) {
      console.log(`[play2] 等到画面变化：${label}（${Date.now() - t0}ms）`);
      return { changed: true, sha256, waitedMs: Date.now() - t0 };
    }
    if (Date.now() - t0 > WAIT_CHANGE_TIMEOUT_MS) {
      console.error(`[play2] ❌ 画面未变化：${label}（等了 ${Date.now() - t0}ms，超时）`);
      return { changed: false, sha256, waitedMs: Date.now() - t0 };
    }
  }
};

/** 画面取证：存 PNG + 哈希 + 区域采样（viewportW/H 是截图对应的 CSS 视口尺寸，从画布 meta 推） */
const shot = async (name, viewportW, viewportH) => {
  const { buf, sha256 } = await capture();
  const path = `${outDir}/${name}.png`;
  writeFileSync(path, buf);
  const png = decodePng(buf);
  const stats = {
    startBtn: regionStats(png, { x1: 230, y1: 760, x2: 490, y2: 880 }, viewportW, viewportH),
    knifeHud: regionStats(png, { x1: 520, y1: 30, x2: 710, y2: 140 }, viewportW, viewportH),
    center: regionStats(png, { x1: 250, y1: 500, x2: 470, y2: 780 }, viewportW, viewportH),
  };
  console.log(
    `[play2] 画面 ${name}：sha256:${sha256.slice(0, 16)} ${png.width}x${png.height}` +
      ` 开始按钮区墨迹${stats.startBtn.inkRatio.toFixed(3)} HUD墨迹${stats.knifeHud.inkRatio.toFixed(3)}` +
      ` 中央色${JSON.stringify(stats.center.mean)} → ${path}`,
  );
  return { name, sha256, path, stats };
};

/** 设计坐标（720x1280）→ 视口坐标（canvas 宽度对齐 + 上下留黑边） */
const toViewport = (dx, dy) => {
  const scale = canvasMeta.w / 720;
  const offsetY = (canvasMeta.h - 1280 * scale) / 2;
  const cx = dx * scale;
  const cy = dy * scale + offsetY;
  return {
    x: Math.round(canvasMeta.left + (cx / canvasMeta.w) * canvasMeta.rw),
    y: Math.round(canvasMeta.top + (cy / canvasMeta.h) * canvasMeta.rh),
  };
};

const input = (type, x, y, extra = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...extra });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tap = async (dx, dy, label) => {
  const p = toViewport(dx, dy);
  await input('mouseMoved', p.x, p.y);
  await input('mousePressed', p.x, p.y);
  await sleep(80);
  await input('mouseReleased', p.x, p.y);
  console.log(`[play2] 点击 ${label} @设计(${dx},${dy}) → 视口(${p.x},${p.y})`);
};

const swipe = async (dx1, dy1, dx2, dy2, steps = 14) => {
  const a = toViewport(dx1, dy1);
  const b = toViewport(dx2, dy2);
  await input('mouseMoved', a.x, a.y);
  await input('mousePressed', a.x, a.y);
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    await input('mouseMoved', Math.round(a.x + (b.x - a.x) * t), Math.round(a.y + (b.y - a.y) * t), { buttons: 1 });
    await sleep(50);
  }
  await input('mouseReleased', b.x, b.y);
  console.log(`[play2] 挥刀 设计(${dx1},${dy1})→(${dx2},${dy2})`);
};

const results = [];
const check = (label, ok, detail = '') => {
  results.push({ label, ok });
  console.log(`[play2] ${ok ? '✅' : '❌'} ${label}${detail ? '（' + detail + '）' : ''}`);
};

// 截图对应的 CSS 视口（截图是视口的整数倍缩放，采样换算用）
const vw = canvasMeta.left + canvasMeta.rw;
const vh = canvasMeta.top + canvasMeta.rh;

// ── 0) 主菜单（先等游戏自己的待机动画走一拍，拿稳定首帧）
await sleep(1200);
const menu = await shot('10-menu', vw, vh);
check('模拟器出画面（中央非纯背景）', menu.stats.center.bgDist > 2 || menu.stats.startBtn.inkRatio > 0.005, `中央离背景 ${menu.stats.center.bgDist.toFixed(1)}`);
check('菜单帧含「开始游戏」文案区墨迹', menu.stats.startBtn.inkRatio > 0.01, `墨迹占比 ${menu.stats.startBtn.inkRatio.toFixed(3)}`);

// ── 1) 点「开始游戏」，轮询等进游戏场景
await tap(360, 812, '开始游戏');
const entered = await waitForChange(menu.sha256, '点开始后进游戏场景');
const game = await shot('20-in-game', vw, vh);
check('点开始后画面变化（等场景切换完成）', entered.changed, entered.changed ? `${entered.waitedMs}ms` : '超时未变化');
check('游戏帧含刀数 HUD 墨迹', game.stats.knifeHud.inkRatio > 0.01, `墨迹占比 ${game.stats.knifeHud.inkRatio.toFixed(3)}`);
check('游戏帧中央有物体（远离背景色）', game.stats.center.bgDist > 15, `平均离背景 ${game.stats.center.bgDist.toFixed(1)}，均色 ${JSON.stringify(game.stats.center.mean)}`);

// ── 2) 挥一刀切正中（设计 y=640 中线水平划过），轮询等判定/结算画面
await swipe(30, 640, 690, 640);
const cutHappened = await waitForChange(game.sha256, '挥刀后判定/结算');
const afterCut = await shot('30-after-cut', vw, vh);
check('挥刀后画面变化（判定/结算）', cutHappened.changed, cutHappened.changed ? `${cutHappened.waitedMs}ms` : '超时未变化');

// ── 3) 等结算稳定（倒计时/面板阶段再截一帧），轮询等它离开挥刀瞬间的帧
const settleMoved = await waitForChange(afterCut.sha256, '结算稳定帧');
const settled = await shot('40-settled', vw, vh);
check('结算画面与挥刀瞬间不同', settleMoved.changed, settleMoved.changed ? `${settleMoved.waitedMs}ms` : '超时未变化');

// ── 4) 四帧两两互不相同（全排列比对，不只相邻）
const frames = [menu, game, afterCut, settled];
const names = ['菜单', '游戏', '切割后', '结算'];
let allDistinct = true;
const seen = new Map();
for (let i = 0; i < frames.length; i++) {
  if (seen.has(frames[i].sha256)) {
    allDistinct = false;
    check(`第 ${i + 1} 帧（${names[i]}）与第 ${seen.get(frames[i].sha256) + 1} 帧相同`, false, '同帧硬伤');
  }
  seen.set(frames[i].sha256, i);
}
if (allDistinct) check('四张截图 SHA-256 两两互不相同', true);

// ── 5) 汇总 + 逐帧哈希清单
console.log('[play2] 逐帧 SHA-256：');
for (const f of frames) console.log(`  ${f.name.padEnd(14)} ${f.sha256}`);
const pass = results.filter((r) => r.ok).length;
console.log(`[play2] 结果：${pass}/${results.length} 项通过；证据在 ${outDir}/`);
ws.close();
process.exit(pass === results.length ? 0 : 2);
