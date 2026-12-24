#!/usr/bin/env node
/**
 * touch-check —— 发版门禁「移动端触摸路径」复核（真实触摸事件 + 移动视口）。
 *
 * 做什么：用 CDP `Input.dispatchTouchEvent`（isTrusted=true）在 390×844 视口上走
 * 路径：主菜单 → 点「开始游戏」→ 真实手指划一刀 → 结算面板（判定 50%）→ 点「← 主菜单」回主菜单；
 * 每步打印断言并截图，最后输出 `RESULT: PASS|FAIL`，报告写到 <out>/touch-report.json。
 *
 * 与 gate-fullpath.mjs 的分工：gate-fullpath 走**鼠标**全路径（菜单→选关→设置→无尽锁→开始游戏→
 * 挥刀→结算→成就→第二关→回主菜单），touch-check 补**触摸**路径与移动视口。两者都是发版门禁判定依据。
 *
 * 用法：
 *   node scripts/touch-check.mjs <url> [<out-dir>]
 *   url 缺省 http://localhost:4190/ ；输出目录缺省 /tmp/touch-out
 *
 * 退出码：任一步失败 → 1；全过 → 0。依赖：Node 18+（内置 WebSocket/fetch）+ 系统 Chrome
 *（路径不同时用 CHROME=/path/to/chrome 指定）。零第三方依赖。
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME_CANDIDATES = [
  process.env.CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);
const CHROME = CHROME_CANDIDATES.find((c) => existsSync(c));
if (!CHROME) throw new Error('找不到 Chrome/Chromium（可用 CHROME=/path/to/chrome 指定）');
const URL_ = process.argv[2] || 'http://localhost:4190/';
const OUT = process.argv[3] || '/tmp/touch-out';
const W = 390, H = 844;
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const steps = [];
const step = (name, ok, detail) => { steps.push({ name, ok, detail }); console.log(`${ok ? '✅' : '❌'} ${name} — ${detail}`); };
// 失败也要优雅收尾：写报告 + 打印 RESULT: FAIL + 退出码 1（与 gate-fullpath 口径一致）
const writeReport = () => writeFileSync(join(OUT, 'touch-report.json'), JSON.stringify({ url: URL_, viewport: { W, H }, steps }, null, 2));
const finish = (ok) => { writeReport(); console.log(`RESULT: ${ok ? 'PASS' : 'FAIL'}`); sock.close(); proc.kill(); process.exit(ok ? 0 : 1); };

const profile = mkdtempSync(join(tmpdir(), 'touch-'));
const port = 9800 + Math.floor(Math.random() * 150);
const proc = spawn(CHROME, ['--headless=new','--disable-gpu-sandbox','--hide-scrollbars','--no-first-run','--no-default-browser-check','--disable-background-networking',`--window-size=${W},${H}`,`--user-data-dir=${profile}`,`--remote-debugging-port=${port}`,'about:blank'], { stdio: 'ignore' });
let target = null;
for (let i = 0; i < 100; i++) { await sleep(200); try { const r = await fetch(`http://127.0.0.1:${port}/json/list`); const l = await r.json(); target = l.find(t => t.type === 'page'); if (target) break; } catch {} }
const sock = new WebSocket(target.webSocketDebuggerUrl);
let id = 0; const pend = new Map();
await new Promise(r => sock.addEventListener('open', r));
sock.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
// 每条 CDP 命令 10 秒超时：Chrome 不回包时不能无限挂死（本次落库前的实测踩过）
const send = (method, params = {}) => new Promise(res => {
  const i = ++id;
  const timer = setTimeout(() => { pend.delete(i); res({ __timeout: true, error: { message: `CDP 超时: ${method}` } }); }, 10000);
  pend.set(i, (m) => { clearTimeout(timer); res(m); });
  sock.send(JSON.stringify({ id: i, method, params }));
});
const evaluate = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true }); return r.result?.result?.value; };
const touch = async (type, x, y) => {
  await send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, radiusX: 12, radiusY: 12, force: 1, id: 1 }] });
};
const tap = async (x, y) => { await touch('touchStart', x, y); await sleep(60); await touch('touchEnd', x, y); await sleep(350); };
const swipe = async (x1, y1, x2, y2) => {
  await touch('touchStart', x1, y1);
  const N = 12;
  for (let i = 1; i <= N; i++) { await touch('touchMove', x1 + (x2 - x1) * i / N, y1 + (y2 - y1) * i / N); await sleep(16); }
  await touch('touchEnd', x2, y2);
};
const shot = async (n) => { const r = await send('Page.captureScreenshot', { format: 'png' }); const p = join(OUT, `${n}.png`); writeFileSync(p, Buffer.from(r.result.data, 'base64')); return p; };

await send('Page.enable'); await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 2, mobile: true });
await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
await send('Page.navigate', { url: URL_ });
await sleep(5000);

const probe = () => evaluate(`(() => { const ch = window.cutHalf; if (!ch) return null; const r = ch.renderer;
  const pr = r.platform?.screen?.pixelRatio ?? 1; const l = r.layout();
  const cv = document.querySelector('#game-canvas') || document.querySelector('canvas');
  const cb = cv ? cv.getBoundingClientRect() : { left: 0, top: 0 };
  const conv = (x, y) => ({ x: cb.left + (x * l.scale + l.offsetX) / pr, y: cb.top + (y * l.scale + l.offsetY) / pr });
  const labelOf = (c) => { let t = null; const walk = (n) => { if (!n) return; if (typeof n.text === 'string' && n.text.length) t = n.text; (n.children ?? []).forEach(walk); }; walk(c); return t; };
  const targets = (arr) => (arr ?? []).map(x => ({ label: x.button ? labelOf(x.button.container) : null, rect: x.rect, css: x.rect ? conv(x.rect.x + x.rect.w/2, x.rect.y + x.rect.h/2) : null }));
  const s = ch.session?.levelConfig?.shape;
  return { scene: r.scene, panel: r.panel, layers: { menu: r.menuLayer?.visible, game: r.gameLayer?.visible },
    menu: targets(r.menuTargets), panelT: targets(r.panelTargets), status: ch.session?.status,
    resultText: r.resultText?.text ?? null, shape: s ? { x: s.x, y: s.y, width: s.width, height: s.height } : null,
    conv: (x,y)=>conv(x,y) }; })()`);

let st = await probe();
step('页面启动（触摸视口 390×844）', !!st && st.scene === 'menu', `scene=${st?.scene}`);
await shot('01-menu');
if (!st) { step('页面可用性', false, 'window.cutHalf 未出现，页面未启动'); finish(false); }

const find = (list, prefix) => (list ?? []).find(t => typeof t.label === 'string' && t.label.startsWith(prefix));
const start = find(st.menu, '开始游戏');
if (!start) { step('触摸点「开始游戏」', false, '主菜单里没有「开始游戏」按钮'); finish(false); }
await tap(start.css.x, start.css.y);
st = await probe();
if (!st) { step('触摸点「开始游戏」→ 进入游戏', false, '页面失去响应（window.cutHalf 消失）'); finish(false); }
step('触摸点「开始游戏」→ 进入游戏', st.scene === 'game', `scene=${st.scene}`);
if (st.scene !== 'game') { finish(false); }
await shot('02-game');

// 真实手指划一刀：矩形水平切中线
const shape = st.shape;
const y = shape.y + shape.height / 2;
const pts = await evaluate(`(() => { const r = window.cutHalf.renderer; const pr = r.platform?.screen?.pixelRatio ?? 1; const l = r.layout();
  const cv = document.querySelector('#game-canvas') || document.querySelector('canvas'); const cb = cv ? cv.getBoundingClientRect() : { left: 0, top: 0 };
  const s = window.cutHalf.session.levelConfig.shape; const yy = s.y + s.height / 2;
  const conv = (x, y) => ({ x: cb.left + (x * l.scale + l.offsetX) / pr, y: cb.top + (y * l.scale + l.offsetY) / pr });
  return { a: conv(s.x - 60, yy), b: conv(s.x + s.width + 60, yy) }; })()`);
const a = pts.a, b = pts.b;
await swipe(a.x, a.y, b.x, b.y);
for (let i = 0; i < 40; i++) { await sleep(150); st = await probe(); if (!st || (st.status !== 'cutting' && st.status !== 'stroking')) break; }
if (!st) { step('触摸划一刀 → 通关 50%', false, '页面失去响应（window.cutHalf 消失）'); finish(false); }
step('触摸划一刀 → 通关 50%', st.status === 'cleared' && String(st.resultText).includes('50%'), `status=${st.status} resultText=${JSON.stringify(st.resultText)}`);
if (st.status !== 'cleared') { finish(false); }
await shot('03-clear');

const back = find(st.panelT, '← 主菜单');
if (!back) { step('触摸点「← 主菜单」', false, '结算面板里没有「← 主菜单」按钮'); finish(false); }
await tap(back.css.x, back.css.y);
st = await probe();
if (!st) { step('触摸点「← 主菜单」→ 回主菜单', false, '页面失去响应（window.cutHalf 消失）'); finish(false); }
step('触摸点「← 主菜单」→ 回主菜单', st.scene === 'menu', `scene=${st.scene}`);
if (st.scene !== 'menu') { finish(false); }
await shot('04-back');

finish(steps.every(s => s.ok));
