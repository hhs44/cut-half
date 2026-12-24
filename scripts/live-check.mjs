#!/usr/bin/env node
/**
 * live-check —— 对线上 URL 做真实浏览器 + 真实指针路径复核（发版门禁用）。
 *
 * ⚠️ 已弃用（2026-12-25）：本脚本**不再作为放行依据**。缺陷：步骤顺序是
 * 「先进入游戏场景、再去找主菜单里的『设置』按钮」，所以「点设置无响应」与
 * 「挥一刀 ratio=0」两步会**假红** —— 同一脚本跑旧基准 dc82855 与 2026-12-25 的
 * 候选构建都复现同样两步红，而步骤顺序正确的 gate-fullpath.mjs + touch-check.mjs
 * 在同一线上 URL 25 步全 PASS（见 docs/群组约定.md 的门禁口径）。
 * 保留本脚本仅用于复现历史证据；发版与放行口径以 gate-fullpath.mjs + touch-check.mjs 为准。
 *
 * 做什么：
 *   1. 用全新的 --user-data-dir 启动系统 Chrome（干净缓存），无头模式
 *   2. 通过 CDP（Chrome DevTools Protocol）驱动：
 *        - Runtime.evaluate 读页面/游戏状态
 *        - Input.dispatchMouseEvent 发**真实可信**鼠标事件（isTrusted=true）
 *        - Page.captureScreenshot 存证据截图
 *   3. 走完整用户路径：菜单 →（点「开始游戏」）→ 游戏场景 →（点「设置」）→ 设置面板 → 挥刀 → 判定/结算
 *   4. 打印 JSON 报告（每一步的断言结果），汇总末尾给出一行 `RESULT: PASS|FAIL`
 *
 * 用法：
 *   node scripts/live-check.mjs <url> [--out <dir>] [--width 390] [--height 844] [--keep-open]
 *   url 缺省 https://hhs44.github.io/cut-half/ ；输出目录缺省 ./live-check-out/（相对当前工作目录）
 *
 * 退出码（发版门禁口径）：任何一步 ok:false（含启动失败分支）→ 退出码 1；全部通过 → 退出码 0。
 * 依赖：Node 18+（用内置 WebSocket / fetch），系统装有 Google Chrome（路径不同时用 CHROME=/path/to/chrome 指定）。
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
const URL_ = args.find((a) => !a.startsWith('--')) ?? 'https://hhs44.github.io/cut-half/';
const flag = (name, dflt) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const OUT = flag('out', join(process.cwd(), 'live-check-out'));
const W = Number(flag('width', 390));
const H = Number(flag('height', 844));
const KEEP_OPEN = args.includes('--keep-open');

const CHROME_CANDIDATES = [
  process.env.CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findChrome() {
  for (const c of CHROME_CANDIDATES) if (existsSync(c)) return c;
  throw new Error('找不到 Chrome/Chromium —— 用 CHROME=/path/to/chrome 指定');
}

/* ------------------------------------------------------------------ CDP */

class CDP {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.id = 0;
    this.pending = new Map();
    this.handlers = new Map();
    this.events = [];
  }
  async open() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true });
      this.ws.addEventListener('error', () => rej(new Error('CDP WebSocket 连接失败')), { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { res, rej } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) rej(new Error(`${msg.error.message} ${JSON.stringify(msg.error.data ?? {})}`));
        else res(msg.result);
      } else if (msg.method) {
        this.events.push({ method: msg.method, params: msg.params });
        for (const h of this.handlers.get(msg.method) ?? []) h(msg.params);
      }
    });
  }
  on(method, cb) {
    const a = this.handlers.get(method) ?? [];
    a.push(cb);
    this.handlers.set(method, a);
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          rej(new Error(`CDP 超时: ${method}`));
        }
      }, 30000);
    });
  }
  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

async function evaluate(cdp, expression) {
  const r = await cdp.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
  });
  if (r.exceptionDetails) {
    throw new Error(
      '页面内异常: ' +
        (r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? JSON.stringify(r.exceptionDetails)),
    );
  }
  return r.result.value;
}

/* ------------------------------------------------------- 真实指针事件 */

async function realClick(cdp, x, y) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
  await sleep(80);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await sleep(80);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(120);
}

/** 真实拖拽（挥刀）：按下 → 一串移动 → 抬起 */
async function realSwipe(cdp, x1, y1, x2, y2, steps = 24) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1, y: y1, button: 'none', buttons: 0 });
  await sleep(60);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y: y1, button: 'left', buttons: 1, clickCount: 1 });
  await sleep(60);
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: Math.round(x1 + (x2 - x1) * t),
      y: Math.round(y1 + (y2 - y1) * t),
      button: 'left',
      buttons: 1,
    });
    await sleep(16);
  }
  await sleep(60);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y: y2, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(200);
}

/* --------------------------------------------------------- 页面探针 */

const PROBE = `(() => {
  const out = { url: location.href, title: document.title, errors: [] };
  out.hasCanvas = !!document.querySelector('#game-canvas');
  out.canvasCount = document.querySelectorAll('canvas').length;
  const re = document.getElementById('runtime-error');
  out.runtimeError = re ? String(re.textContent).slice(0, 500) : null;
  const pres = [...document.querySelectorAll('pre')].filter(p => p.id !== 'autotest');
  out.bootFailure = pres.length ? String(pres[0].textContent).slice(0, 500) : null;
  const scripts = [...document.querySelectorAll('script[src]')].map(s => s.getAttribute('src'));
  out.scriptSrc = scripts;
  const ch = window.cutHalf;
  out.cutHalf = !!ch;
  if (!ch) return out;
  const r = ch.renderer;
  out.scene = r.scene ?? null;
  out.menuVisible = r.menuLayer?.visible ?? null;
  out.gameVisible = r.gameLayer?.visible ?? null;
  out.panel = r.panel ?? null;
  out.panelVisible = r.panelLayer?.visible ?? null;
  out.hitTargetCount = Array.isArray(r.hitTargets) ? r.hitTargets.length : null;
  out.hitTargetRects = Array.isArray(r.hitTargets) ? r.hitTargets.map(h => h.rect) : null;
  out.guideVisible = r.guideText?.visible ?? null;
  out.guideDone = r.guideDone ?? null;
  out.resultText = r.resultText?.text ?? null;
  out.resultVisible = r.resultText?.visible ?? null;
  out.session = { status: ch.session?.status ?? null, knives: ch.session?.knives ?? null, lastRatio: ch.session?.lastRatio ?? null };
  try { const l = r.layout(); out.layout = { scale: l.scale, offsetX: l.offsetX, offsetY: l.offsetY }; } catch (e) { out.layoutError = String(e); }
  try { out.screen = r.platform?.screen ?? null; } catch (e) {}
  const canvas = document.querySelector('#game-canvas') || document.querySelector('canvas');
  if (canvas) {
    const cb = canvas.getBoundingClientRect();
    out.canvasRect = { left: cb.left, top: cb.top, width: cb.width, height: cb.height, attrW: canvas.width, attrH: canvas.height };
  }
  out.buttons = {};
  for (const key of ['startButton', 'settingsButton']) {
    const b = r[key];
    if (!b) continue;
    let bnds = null;
    try { const g = b.container.getBounds(); bnds = { x: g.x, y: g.y, width: g.width, height: g.height }; } catch (e) {}
    out.buttons[key] = { rect: b.rect ?? null, bounds: bnds, visible: b.container?.visible ?? null };
  }
  out.shape = ch.session?.levelConfig?.shape ?? null;
  return out;
})()`;

/* -------------------------------------------------------------- 主流程 */

async function main() {
  mkdirSync(OUT, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const report = { url: URL_, startedAt: new Date().toISOString(), viewport: { W, H }, steps: [], shots: [], errors: [] };

  const chrome = findChrome();
  const profile = mkdtempSync(join(tmpdir(), 'live-check-'));
  const port = 9300 + Math.floor(Math.random() * 400);
  report.chrome = chrome;
  report.cleanProfile = profile;

  const proc = spawn(
    chrome,
    [
      '--headless=new',
      '--disable-gpu-sandbox',
      '--hide-scrollbars',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      `--window-size=${W},${H}`,
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${port}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  proc.stderr.on('data', () => {});

  // 等 CDP 端口就绪
  let target = null;
  for (let i = 0; i < 100; i++) {
    await sleep(200);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const list = await res.json();
      target = list.find((t) => t.type === 'page');
      if (target) break;
    } catch {}
  }
  if (!target) throw new Error('Chrome CDP 没起来');

  const cdp = new CDP(target.webSocketDebuggerUrl);
  await cdp.open();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  await cdp.send('Network.enable');

  const consoleErrors = [];
  cdp.on('Runtime.exceptionThrown', (p) => {
    consoleErrors.push({
      kind: 'exception',
      text: p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text,
    });
  });
  cdp.on('Runtime.consoleAPICalled', (p) => {
    if (p.type === 'error' || p.type === 'warning') {
      consoleErrors.push({ kind: `console.${p.type}`, text: p.args.map((a) => a.value ?? a.description).join(' ') });
    }
  });
  cdp.on('Log.entryAdded', (p) => {
    const e = p.entry;
    if (e.level === 'error') consoleErrors.push({ kind: `log.${e.source}`, text: e.text, url: e.url });
  });
  const failedRequests = [];
  cdp.on('Network.loadingFailed', (p) => failedRequests.push({ type: p.type, error: p.errorText, url: p.requestId }));
  const responses = [];
  cdp.on('Network.responseReceived', (p) => {
    responses.push({ status: p.response.status, url: p.response.url });
  });

  async function shot(name) {
    const r = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const file = join(OUT, `${stamp}-${name}.png`);
    writeFileSync(file, Buffer.from(r.data, 'base64'));
    report.shots.push(file);
    return file;
  }
  async function probe() {
    return await evaluate(cdp, PROBE);
  }

  /** 门禁收口：按各步 ok 判定 PASS/FAIL，打印 RESULT 行并以匹配的退出码结束进程 */
  function finish() {
    const failedSteps = report.steps.filter((s) => s.ok === false);
    const pass = failedSteps.length === 0;
    console.log(`RESULT: ${pass ? 'PASS' : 'FAIL'}${pass ? '' : `（失败步骤：${failedSteps.map((f) => f.step).join('、')}）`}`);
    if (!KEEP_OPEN) {
      cdp.close();
      proc.kill();
    }
    process.exit(pass ? 0 : 1);
  }

  /* --- 1. 加载线上页面（干净缓存） --- */
  report.steps.push({ step: 'load', action: `goto ${URL_}（全新 profile = 干净缓存）` });
  await cdp.send('Page.navigate', { url: URL_ });
  let booted = false;
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    const p = await probe().catch(() => null);
    if (p?.cutHalf) {
      booted = true;
      report.loaded = p;
      break;
    }
  }
  report.booted = booted;
  report.shots.push(await shot('01-menu'));

  const step = (name, ok, detail) => {
    report.steps.push({ step: name, ok, detail });
    console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`);
  };

  if (!booted) {
    step('启动', false, '30 秒内 window.cutHalf 未出现');
    report.consoleErrors = consoleErrors;
    report.failedRequests = failedRequests;
    const outFile = join(OUT, `${stamp}-report.json`);
    writeFileSync(outFile, JSON.stringify(report, null, 2));
    console.log('\n=== 汇总 ===');
    console.log('报告文件:', outFile);
    console.log('截图:', report.shots.join('\n     '));
    console.log(JSON.stringify({ steps: report.steps }, null, 2));
    finish();
    return;
  }

  const menu = report.loaded;
  step(
    '页面启动',
    !menu.runtimeError && !menu.bootFailure,
    menu.runtimeError ? '出现 #runtime-error 浮层：' + menu.runtimeError.slice(0, 200) : menu.bootFailure ? '启动失败浮层：' + menu.bootFailure.slice(0, 200) : '无错误浮层',
  );
  step('脚本入口', true, 'script src = ' + JSON.stringify(menu.scriptSrc));

  /* --- 2. 真实指针点「开始游戏」 --- */
  const startInfo = menu.buttons?.startButton;
  let startPoint = null;
  if (startInfo?.bounds) {
    const pr = menu.screen?.pixelRatio ?? 1;
    const b = startInfo.bounds;
    startPoint = {
      x: menu.canvasRect.left + (b.x + b.width / 2) / pr,
      y: menu.canvasRect.top + (b.y + b.height / 2) / pr,
    };
  }
  report.startPoint = startPoint;
  if (!startPoint) {
    step('点「开始游戏」', false, '拿不到按钮位置');
  } else {
    await realClick(cdp, startPoint.x, startPoint.y);
    const after = await probe();
    report.afterStart = after;
    report.shots.push(await shot('02-after-start-click'));
    const ok = after.scene === 'game' && after.gameVisible === true;
    step(
      '点「开始游戏」→ 进入游戏',
      ok,
      ok
        ? `scene=${after.scene}（菜单隐藏=${!after.menuVisible}）`
        : `点击坐标 (${Math.round(startPoint.x)},${Math.round(startPoint.y)}) 后 scene=${after.scene} menuVisible=${after.menuVisible} gameVisible=${after.gameVisible} —— 按钮无响应`,
    );
    report.menuHitTargets = menu.hitTargetCount;
  }

  /* --- 3. 真实指针点「设置」---（先重载回主菜单再点，避免「开始游戏」后菜单已隐藏） */
  await cdp.send('Page.navigate', { url: URL_ });
  let menuAgain = null;
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    menuAgain = await probe().catch(() => null);
    if (menuAgain?.cutHalf && menuAgain.scene === 'menu') break;
    menuAgain = null;
  }
  const menuNow = menuAgain ?? (await probe());
  report.shots.push(await shot('03-menu-before-settings'));
  const setInfo = menuNow.buttons?.settingsButton;
  if (!setInfo?.bounds) {
    step('点「设置」', false, '拿不到设置按钮位置');
  } else {
    const pr = menuNow.screen?.pixelRatio ?? 1;
    const b = setInfo.bounds;
    const p = { x: menuNow.canvasRect.left + (b.x + b.width / 2) / pr, y: menuNow.canvasRect.top + (b.y + b.height / 2) / pr };
    report.settingsPoint = p;
    await realClick(cdp, p.x, p.y);
    const after = await probe();
    report.afterSettings = after;
    report.shots.push(await shot('04-after-settings-click'));
    const ok = after.panel === 'settings' || after.panelVisible === true;
    step('点「设置」→ 设置面板打开', ok, ok ? `panel=${after.panel}` : `点击后 panel=${after.panel} panelVisible=${after.panelVisible} —— 按钮无响应`);
  }

  /* --- 4. 挥刀 → 判定/结算（重载回干净主菜单 → 点「开始游戏」→ 挥刀） --- */
  let state = await probe();
  if (state.scene !== 'game') {
    await cdp.send('Page.navigate', { url: URL_ });
    for (let i = 0; i < 60; i++) {
      await sleep(500);
      state = await probe().catch(() => null);
      if (state?.cutHalf && state.scene === 'menu' && state.panel !== 'settings') break;
    }
    state = (await probe());
    if (state.scene === 'menu' && state.buttons?.startButton?.bounds) {
      const pr = state.screen?.pixelRatio ?? 1;
      const b = state.buttons.startButton.bounds;
      await realClick(cdp, state.canvasRect.left + (b.x + b.width / 2) / pr, state.canvasRect.top + (b.y + b.height / 2) / pr);
      await sleep(600);
      state = await probe();
    }
  }
  if (state.scene === 'game' && state.shape) {
    const pr = state.screen?.pixelRatio ?? 1;
    const sh = state.shape;
    const s = state.layout?.scale ?? 1;
    const ox = state.layout?.offsetX ?? 0;
    const oy = state.layout?.offsetY ?? 0;
    // design → device → CSS
    const toCss = (dx, dy) => ({
      x: state.canvasRect.left + (dx * s + ox) / pr,
      y: state.canvasRect.top + (dy * s + oy) / pr,
    });
    const a = toCss(sh.x - 40, sh.y + sh.height / 2);
    const b = toCss(sh.x + sh.width + 40, sh.y + sh.height / 2);
    report.swipe = { from: a, to: b, shape: sh };
    await realSwipe(cdp, a.x, a.y, b.x, b.y);
    // 切割动画需要时间：轮询最多 6 秒等判定落地（status 离开 cutting / 出结算）
    let after = null;
    for (let i = 0; i < 30; i++) {
      after = await probe();
      const st = after.session?.status;
      if (st !== 'cutting' && st !== 'playing') break;
      await sleep(200);
    }
    await sleep(600);
    after = await probe();
    report.afterSwipe = after;
    report.shots.push(await shot('05-after-swipe'));
    const judged = after.session?.status === 'cleared' || after.session?.status === 'failed' || after.resultVisible === true || after.panel === 'clear' || after.panel === 'fail';
    step('挥一刀 → 出判定/结算', judged, `status=${after.session?.status} ratio=${after.session?.lastRatio} panel=${after.panel} resultText=${JSON.stringify(after.resultText)}`);
  } else {
    step('挥一刀 → 出判定/结算', false, `没进游戏场景（scene=${state.scene}），无法挥刀`);
  }

  report.consoleErrors = consoleErrors;
  report.failedRequests = failedRequests;
  report.responses = responses.map((r) => ({ status: r.status, url: r.url }));
  report.http4xx = responses.filter((r) => r.status >= 400).map((r) => `${r.status} ${r.url}`);

  const outFile = join(OUT, `${stamp}-report.json`);
  writeFileSync(outFile, JSON.stringify(report, null, 2));
  report.reportFile = outFile;

  console.log('\n=== 汇总 ===');
  console.log('页面脚本:', JSON.stringify(menu.scriptSrc));
  console.log('HTTP>=400:', JSON.stringify(report.http4xx));
  console.log('控制台错误:', JSON.stringify(consoleErrors.slice(0, 10), null, 2));
  console.log('报告文件:', outFile);
  console.log('截图:', report.shots.join('\n     '));
  console.log(JSON.stringify({ steps: report.steps }, null, 2));

  finish();
}

main().catch((e) => {
  console.error('live-check 失败:', e);
  process.exit(1);
});
