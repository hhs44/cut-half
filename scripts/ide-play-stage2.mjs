/**
 * 阶段 2：在抖音开发者工具模拟器里实跑 菜单 → 「开始游戏」→ 挥刀 → 结算。
 *
 * 与阶段 1 版（ide-play-stage1.mjs）的差别：阶段 2 的包跑在 helium 引擎里，
 * `cutHalf` 调试钩子不在任何 CDP 可见的 JS 上下文里，canvas.toDataURL 也读不到
 * WebGL 内容（preserveDrawingBuffer=false）—— 状态改用**合成器截图取证**：
 *   - 输入：CDP Input.dispatchMouseEvent（鼠标 → 容器转触摸）打在模拟器画布上；
 *   - 断言：Page.captureScreenshot（合成器层，含 WebGL 画面）+ 本地 PNG 像素统计
 *     （亮区占比 / 3x3 块平均色 / 颜色多样性），每步存 PNG 到 live-check-out/stage2-tt/。
 *
 * 用法：node scripts/ide-play-stage2.mjs [port] [证据目录]
 * 退出码：全部断言通过 = 0，否则 2。
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';

const port = process.argv[2] ?? '8107';
const outDir = process.argv[3] ?? 'live-check-out/stage2-tt';
mkdirSync(outDir, { recursive: true });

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

// 找到带 canvas 的执行上下文（拿画布在视口里的位置，输入坐标要用）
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

/* ---------- 极简 PNG 像素统计（8-bit 非隔行 RGB/RGBA） ---------- */

function pngStats(buf) {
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
  const px = (x, y) => {
    const i = y * stride + x * channels;
    return [out[i], out[i + 1], out[i + 2]];
  };
  let lit = 0, total = 0;
  for (let i = 0; i < out.length; i += channels * 37) {
    total++;
    if (out[i] + out[i + 1] + out[i + 2] > 45) lit++;
  }
  const blocks = [];
  for (let by = 0; by < 3; by++)
    for (let bx = 0; bx < 3; bx++) {
      const cx = Math.floor(((bx + 0.5) * width) / 3);
      const cy = Math.floor(((by + 0.5) * height) / 3);
      let r = 0, g = 0, b = 0, n = 0;
      for (let dy = -20; dy <= 20; dy += 5)
        for (let dx = -20; dx <= 20; dx += 5) {
          const s = px(Math.max(0, Math.min(width - 1, cx + dx)), Math.max(0, Math.min(height - 1, cy + dy)));
          r += s[0]; g += s[1]; b += s[2]; n++;
        }
      blocks.push([Math.round(r / n), Math.round(g / n), Math.round(b / n)]);
    }
  const colorCount = new Map();
  for (let i = 0; i < out.length; i += channels * 11) {
    const key = `${out[i] >> 4},${out[i + 1] >> 4},${out[i + 2] >> 4}`;
    colorCount.set(key, (colorCount.get(key) ?? 0) + 1);
  }
  const distinctColors = colorCount.size;
  return { width, height, litRatio: lit / total, blocks, distinctColors };
}

/** 画面取证：合成器截图 → 存 PNG + 像素统计 + 哈希 */
const shot = async (name) => {
  const s = await send('Page.captureScreenshot', { format: 'png' });
  const buf = Buffer.from(s.data, 'base64');
  const path = `${outDir}/${name}.png`;
  writeFileSync(path, buf);
  const hash = createHash('sha256').update(buf).digest('hex').slice(0, 16);
  const stats = pngStats(buf);
  console.log(
    `[play2] 画面 ${name}：sha256:${hash} ${stats.width}x${stats.height} 亮区${stats.litRatio.toFixed(2)} 色数${stats.distinctColors} 中块${JSON.stringify(stats.blocks[4])} → ${path}`,
  );
  return { hash, ...stats, path };
};

/** 设计坐标（720x1280）→ 视口坐标（canvas 按宽对齐 + 上下留黑边） */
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

// ── 0) 主菜单
const menu = await shot('10-menu');
check('模拟器出画面（非空白）', menu.litRatio > 0.05, `亮区占比 ${menu.litRatio.toFixed(2)}`);

// ── 1) 点「开始游戏」（设计坐标来自阶段 1 脚本：360,812）
await tap(360, 812, '开始游戏');
await sleep(1500);
const game = await shot('20-in-game');
check('点开始后画面变化（进游戏场景）', game.hash !== menu.hash);

// ── 2) 挥一刀切正中（设计 y=640 中线水平划过）
await swipe(30, 640, 690, 640);
await sleep(2800); // 分离/掉落动画 + 倒计时
const afterCut = await shot('30-after-cut');
check('挥刀后画面变化（判定/结算）', afterCut.hash !== game.hash);

// ── 3) 等倒计时走完，再截一帧（失败面板 / 通关画面的稳定态）
await sleep(4500);
const settle = await shot('40-settled');
check('结算画面稳定（与挥刀瞬间不同）', settle.hash !== afterCut.hash);

// ── 4) 汇总
const pass = results.filter((r) => r.ok).length;
console.log(`[play2] 结果：${pass}/${results.length} 项通过；证据在 ${outDir}/`);
ws.close();
process.exit(pass === results.length ? 0 : 2);
