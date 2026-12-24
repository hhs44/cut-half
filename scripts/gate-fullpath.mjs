#!/usr/bin/env node
/**
 * gate-fullpath —— 发版门禁「前半段」：本地构建产物的**真实指针全路径**复核。
 *
 * 与 live-check.mjs 的区别：live-check 只走「菜单 → 开始游戏 → 设置 → 挥刀」四步；
 * 这个脚本走**整条真实用户路径**，每一步都断言 + 留截图：
 *
 *   菜单 → 选关（进/退） → 设置面板（开/关） → 无尽模式**锁禁用态**
 *        → 开始游戏 → 挥刀（切出 50%） → 结算面板
 *        → 成就解锁 toast → 第二关再切 50% → 连击 HUD
 *        → 返回主菜单
 *
 * 所有点击都是 CDP `Input.dispatchMouseEvent`（真实指针事件，isTrusted=true），
 * 坐标由**页面内真实按钮矩形**（设计坐标 → 设备像素 → CSS 像素）换算，不是猜的。
 *
 * 用法：
 *   node scripts/gate-fullpath.mjs <url> [--out <dir>] [--width 390] [--height 844]
 *
 * 退出码：任一步失败 → 1；全过 → 0。零第三方依赖（Node 内置模块 + 系统 Chrome，
 * 路径不同用 CHROME=/path/to/chrome 指定）。
 *
 * 2026-12-25 起本脚本与 scripts/touch-check.mjs 一起是发版门禁的判定依据
 * （scripts/live-check.mjs 已标注弃用，见 docs/群组约定.md 第六节第 2 条）。
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
const URL_ = args.find((a) => !a.startsWith('--')) ?? 'http://localhost:4180/';
const flag = (name, dflt) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const OUT = flag('out', join(process.cwd(), 'gate-out'));
const W = Number(flag('width', 390));
const H = Number(flag('height', 844));

const CHROME_CANDIDATES = [
  process.env.CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 门禁报告（finish() 要读） */
let REPORT = null;

function findChrome() {
  for (const c of CHROME_CANDIDATES) if (existsSync(c)) return c;
  throw new Error('找不到 Chrome/Chromium');
}

/* ------------------------------------------------------------------ CDP */

class CDP {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.id = 0;
    this.pending = new Map();
    this.handlers = new Map();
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
        if (msg.error) rej(new Error(`${msg.error.message}`));
        else res(msg.result);
      } else if (msg.method) {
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
  await sleep(90);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await sleep(90);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(220);
}

async function realSwipe(cdp, x1, y1, x2, y2, steps = 26) {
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
  await sleep(260);
}

/* --------------------------------------------------------- 页面探针 */

/** 页面内通用工具：设计坐标 → CSS 坐标；枚举各类命中表里的按钮（含文案）。 */
const HELPERS = `(() => {
  const ch = window.cutHalf;
  if (!ch) return null;
  const r = ch.renderer;
  const designToCss = (dx, dy) => {
    const pr = r.platform?.screen?.pixelRatio ?? 1;
    const l = r.layout();
    const canvas = document.querySelector('#game-canvas') || document.querySelector('canvas');
    const cb = canvas ? canvas.getBoundingClientRect() : { left: 0, top: 0 };
    return {
      x: cb.left + (dx * l.scale + l.offsetX) / pr,
      y: cb.top + (dy * l.scale + l.offsetY) / pr,
    };
  };
  const labelOf = (container) => {
    let label = null;
    const walk = (node) => {
      if (!node) return;
      if (typeof node.text === 'string' && node.text.length) label = node.text;
      const kids = node.children;
      if (kids) for (const k of kids) walk(k);
    };
    walk(container);
    return label;
  };
  const collect = (arr) =>
    (arr ?? []).map((t) => ({
      label: t.button ? labelOf(t.button.container) : null,
      rect: t.rect ?? null,
      enabled: (() => {
        try { return t.enabled(); } catch { return null; }
      })(),
      // CSS 坐标在页面内算好再带出来（函数不能跨 CDP 传）
      css: (() => {
        const rc = t.rect;
        if (!rc) return null;
        const p = designToCss(rc.x + rc.w / 2, rc.y + rc.h / 2);
        return { x: p.x, y: p.y };
      })(),
    }));
  return { targets: {
    menu: collect(r.menuTargets),
    panel: collect(r.panelTargets),
    endless: collect(r.endlessTargets),
    achievements: collect(r.achievementsTargets),
  } };
})()`;

const PROBE = `(() => {
  const out = {};
  const re = document.getElementById('runtime-error');
  out.runtimeError = re ? String(re.textContent).slice(0, 300) : null;
  const pres = [...document.querySelectorAll('pre')].filter((p) => p.id !== 'autotest');
  out.bootFailure = pres.length ? String(pres[0].textContent).slice(0, 300) : null;
  const ch = window.cutHalf;
  if (!ch) return { booted: false, ...out };
  const r = ch.renderer;
  out.booted = true;
  out.scene = r.scene ?? null;
  out.panel = r.panel ?? null;
  out.layers = {
    menu: r.menuLayer?.visible ?? null,
    game: r.gameLayer?.visible ?? null,
    levelselect: r.levelSelectLayer?.visible ?? null,
    endless: r.endlessLayer?.visible ?? null,
    achievements: r.achievementsLayer?.visible ?? null,
  };
  out.session = {
    status: ch.session?.status ?? null,
    knives: ch.session?.knives ?? null,
    lastRatio: ch.session?.lastRatio ?? null,
    levelId: ch.session?.levelConfig?.id ?? null,
  };
  const shape = ch.session?.levelConfig?.shape ?? null;
  out.shape = shape ? { x: shape.x, y: shape.y, width: shape.width, height: shape.height } : null;
  out.resultText = r.resultText?.text ?? null;
  out.resultVisible = r.resultText?.visible ?? null;
  out.comboHud = r.comboHudText?.visible ? r.comboHudText.text : '';
  out.achievementToastActive = r.achievementToastActive === true;
  try { out.endlessUnlocked = r.isEndlessUnlocked(); } catch { out.endlessUnlocked = null; }
  try {
    const a = ch.achievements;
    out.achievements = {
      comboCurrent: a?.store?.combo?.current ?? null,
      unlocked: a?.store?.unlocked ? Object.keys(a.store.unlocked) : [],
      stats: a?.stats ?? null,
    };
  } catch (e) { out.achievementsError = String(e); }
  const canvas = document.querySelector('#game-canvas') || document.querySelector('canvas');
  if (canvas) {
    const cb = canvas.getBoundingClientRect();
    out.canvasRect = { left: cb.left, top: cb.top, width: cb.width, height: cb.height };
  }
  const pr = r.platform?.screen?.pixelRatio ?? 1;
  const l = r.layout();
  out.design = { scale: l.scale, offsetX: l.offsetX, offsetY: l.offsetY, pixelRatio: pr };
  return out;
})()`;

/* -------------------------------------------------------------- 主流程 */

async function main() {
  mkdirSync(OUT, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const report = { url: URL_, startedAt: new Date().toISOString(), viewport: { W, H }, steps: [], shots: [] };
  REPORT = report;

  const chrome = findChrome();
  const profile = mkdtempSync(join(tmpdir(), 'gate-fullpath-'));
  const port = 9400 + Math.floor(Math.random() * 400);
  report.chrome = chrome;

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
    if (p.entry.level === 'error') consoleErrors.push({ kind: `log.${p.source}`, text: p.entry.text, url: p.entry.url });
  });
  const responses = [];
  cdp.on('Network.responseReceived', (p) => responses.push({ status: p.response.status, url: p.response.url }));

  async function shot(name) {
    const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const file = join(OUT, `${stamp}-${name}.png`);
    writeFileSync(file, Buffer.from(r.data, 'base64'));
    report.shots.push(file);
    return file;
  }
  const probe = () => evaluate(cdp, PROBE);
  const step = (name, ok, detail) => {
    report.steps.push({ step: name, ok, detail });
    console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`);
  };

  /* --- 1. 加载（全新 profile = 干净缓存） --- */
  await cdp.send('Page.navigate', { url: URL_ });
  let booted = false;
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    const p = await probe().catch(() => null);
    if (p?.booted) {
      booted = true;
      report.loaded = p;
      break;
    }
  }
  if (!booted) {
    step('页面启动', false, '30 秒内 window.cutHalf 未出现');
    await finish(cdp, proc);
    return;
  }
  const menu = report.loaded;
  step(
    '页面启动（无错误浮层）',
    !menu.runtimeError && !menu.bootFailure,
    menu.runtimeError ? 'runtime-error: ' + menu.runtimeError.slice(0, 160) : menu.bootFailure ? '启动失败: ' + menu.bootFailure.slice(0, 160) : '无错误浮层',
  );
  step('初始场景 = 主菜单', menu.scene === 'menu', `scene=${menu.scene} layers=${JSON.stringify(menu.layers)}`);
  await shot('01-menu');

  /* --- 工具：按文案点按钮 --- */
  /**
   * 按文案点按钮。
   * @param expect 可选：{ ok: (state) => boolean, detail: string } —— 断言点击后的状态
   */
  async function clickByLabel(kind, prefix, expect) {
    const helpers = await evaluate(cdp, HELPERS);
    const list = helpers?.targets?.[kind] ?? [];
    const hit = list.find((t) => typeof t.label === 'string' && t.label.startsWith(prefix));
    if (!hit) {
      step(`点「${prefix}」`, false, `命中表 ${kind} 里没有文案以「${prefix}」开头的按钮（现有：${JSON.stringify(list.map((t) => t.label))}）`);
      return false;
    }
    const r = hit.rect;
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    const p = hit.css;
    report.clicks = report.clicks ?? [];
    report.clicks.push({ kind, label: hit.label, design: { x: cx, y: cy }, css: p, enabled: hit.enabled });
    await realClick(cdp, p.x, p.y);
    const after = await probe();
    if (expect) {
      const ok = expect.ok(after);
      step(
        `点「${prefix}」`,
        ok,
        `${ok ? '状态符合预期' : '状态不符：' + (expect.detail ?? '')}（文案=${hit.label}，点击 CSS 坐标 ${Math.round(p.x)},${Math.round(p.y)}）`,
      );
      return ok;
    }
    step(`点「${prefix}」`, true, `文案=${hit.label} enabled=${hit.enabled} 坐标 ${Math.round(p.x)},${Math.round(p.y)}`);
    return true;
  }

  /* --- 2. 选关：进 → 退 --- */
  const entered = await clickByLabel('menu', '选关', {
    ok: (st) => st.scene === 'levelselect',
    detail: '未进入选关场景',
  });
  if (entered) {
    const st = await probe();
    const ok = st.scene === 'levelselect' && st.layers.levelselect === true;
    report.levelSelect = st;
    step('选关场景打开', ok, ok ? `scene=${st.scene}` : `scene=${st.scene} levelselectLayer=${st.layers.levelselect}`);
    await shot('02-levelselect');
    // 返回键（选关顶栏，设计坐标 36,40,132,72）
    const view = await evaluate(cdp, `(() => {
      const r = window.cutHalf.renderer;
      const v = r.levelSelectView;
      if (!v) return null;
      const pr = r.platform?.screen?.pixelRatio ?? 1;
      const l = r.layout();
      const canvas = document.querySelector('#game-canvas') || document.querySelector('canvas');
      const cb = canvas ? canvas.getBoundingClientRect() : { left: 0, top: 0 };
      const b = v.backRect;
      return {
        backRect: b,
        cellCount: v.cells?.length ?? 0,
        locked: (v.cells ?? []).filter((c) => !c.unlocked).length,
        css: {
          x: cb.left + ((b.x + b.w / 2) * l.scale + l.offsetX) / pr,
          y: cb.top + ((b.y + b.h / 2) * l.scale + l.offsetY) / pr,
        },
      };
    })()`);
    report.levelSelectView = view;
    const back = view.css;
    await realClick(cdp, back.x, back.y);
    const st2 = await probe();
    const ok2 = st2.scene === 'menu';
    step('选关返回键 → 回主菜单', ok2, ok2 ? `scene=${st2.scene}` : `scene=${st2.scene}`);
    step('选关关卡格子数 = 40（未通关的关卡显示锁定态）', view.cellCount === 40 && view.locked > 0, `cells=${view.cellCount} locked=${view.locked}`);
  }

  /* --- 3. 设置面板：开 → 关 --- */
  await clickByLabel('menu', '设置', {
    ok: (st) => st.panel === 'settings',
    detail: '设置面板未打开',
  });
  {
    const st = await probe();
    const ok = st.panel === 'settings';
    step('设置面板打开', ok, `panel=${st.panel}`);
    await shot('03-settings');
    await clickByLabel('panel', '返回', { ok: (st) => st.panel === 'none', detail: '设置面板未关闭' });
    const st2 = await probe();
    const ok2 = st2.panel === 'none';
    step('设置面板关闭', ok2, `panel=${st2.panel}`);
  }

  /* --- 4. 无尽模式：锁禁用态 --- */
  {
    const st = await probe();
    const locked = st.endlessUnlocked === false;
    const helpers = await evaluate(cdp, HELPERS);
    const endlessBtn = (helpers?.targets?.menu ?? []).find((t) => typeof t.label === 'string' && t.label.startsWith('无尽模式'));
    const labelSaysLocked = typeof endlessBtn?.label === 'string' && endlessBtn.label.includes('未解锁');
    await clickByLabel('menu', '无尽模式', { ok: (st) => st.scene === 'menu', detail: '无尽模式按钮未命中' });
    const st2 = await probe();
    const staysMenu = st2.scene === 'menu' && st2.layers.endless === false;
    step(
      '无尽模式锁禁用态（未解锁时点了不进入）',
      locked && staysMenu && labelSaysLocked,
      `isEndlessUnlocked=${st.endlessUnlocked} 按钮文案=${JSON.stringify(endlessBtn?.label)} enabled=${endlessBtn?.enabled} 点击后 scene=${st2.scene} endlessLayer=${st2.layers.endless}`,
    );
    await shot('04-endless-locked');
  }

  /* --- 5. 开始游戏 --- */
  await clickByLabel('menu', '开始游戏', { ok: (st) => st.scene === 'game', detail: '未进入游戏场景' });
  {
    const st = await probe();
    const ok = st.scene === 'game' && st.layers.game === true;
    step('进入游戏场景', ok, `scene=${st.scene} level=${st.session.levelId} 刀=${st.session.knives}`);
    await shot('05-game');
  }

  /* --- 6. 挥刀切出 50% --- */
  async function cutFifty(st) {
    const shape = st.shape;
    if (!shape) return null;
    // 矩形水平切中线 → 两半各 50%
    const y = shape.y + shape.height / 2;
    const pts = await evaluate(cdp, `(() => {
      const r = window.cutHalf.renderer;
      const pr = r.platform?.screen?.pixelRatio ?? 1;
      const l = r.layout();
      const canvas = document.querySelector('#game-canvas') || document.querySelector('canvas');
      const cb = canvas ? canvas.getBoundingClientRect() : { left: 0, top: 0 };
      const s = window.cutHalf.session.levelConfig.shape;
      const yy = s.y + s.height / 2;
      const conv = (dx, dy) => ({
        x: cb.left + (dx * l.scale + l.offsetX) / pr,
        y: cb.top + (dy * l.scale + l.offsetY) / pr,
      });
      return { a: conv(s.x - 60, yy), b: conv(s.x + s.width + 60, yy) };
    })()`);
    const a = pts.a;
    const b = pts.b;
    report.swipes = report.swipes ?? [];
    report.swipes.push({ level: st.session.levelId, from: a, to: b, designY: y });
    await realSwipe(cdp, a.x, a.y, b.x, b.y);
    // 切割有动画（status=cutting），等它落定
    for (let i = 0; i < 40; i++) {
      await sleep(150);
      const s = await probe();
      if (s.session.status !== 'cutting' && s.session.status !== 'stroking') return s;
    }
    return (await probe());
  }

  {
    const st = await probe();
    const after = await cutFifty(st);
    // lastRatio 只在切错时写入（成功那刀的比例走 cut-result 事件）→ 用结算文案判 50%
    const ok =
      after.session.status === 'cleared' &&
      after.panel === 'clear' &&
      typeof after.resultText === 'string' &&
      after.resultText.includes('50%');
    step(
      '挥一刀 → 切出 50% → 通关',
      ok,
      `status=${after.session.status} panel=${after.panel} resultText=${JSON.stringify(after.resultText)}`,
    );
    await shot('06-clear-50');
    const ach = after.achievements;
    const comboOk = ach?.comboCurrent === 1;
    step('连击计数 +1', comboOk, `comboCurrent=${ach?.comboCurrent}`);
    const unlocked = (ach?.unlocked ?? []).includes('first-perfect-cut');
    step('成就「首刀即中」解锁 + toast', unlocked && after.achievementToastActive, `unlocked=${JSON.stringify(ach?.unlocked)} toastActive=${after.achievementToastActive}`);
    await shot('07-achievement-toast');
  }

  /* --- 7. 下一关 → 再切 50% → 连击 HUD --- */
  {
    await clickByLabel('panel', '下一关', { ok: (st) => st.scene === 'game', detail: '结算面板里没有「下一关」按钮' });
    const st = await probe();
    const inGame = st.scene === 'game';
    step('「下一关」→ 进入下一关', inGame, `scene=${st.scene} level=${st.session.levelId}`);
    const after = await cutFifty(st);
    const combo = after.achievements?.comboCurrent;
    const ok =
      after.session.status === 'cleared' &&
      after.panel === 'clear' &&
      typeof after.resultText === 'string' &&
      after.resultText.includes('50%') &&
      combo === 2;
    step(
      '第二关切 50% → 连击 ×2',
      ok,
      `status=${after.session.status} panel=${after.panel} resultText=${JSON.stringify(after.resultText)} comboCurrent=${combo} comboHud=${JSON.stringify(after.comboHud)}`,
    );
    step('连击 HUD 显示', after.comboHud.includes('×2'), `comboHud=${JSON.stringify(after.comboHud)}`);
    await shot('08-combo-hud');
  }

  /* --- 8. 返回主菜单 --- */
  {
    await clickByLabel('panel', '← 主菜单', { ok: (st) => st.scene === 'menu', detail: '结算面板里没有「← 主菜单」按钮' });
    const st = await probe();
    const ok = st.scene === 'menu';
    step('返回主菜单', ok, `scene=${st.scene}`);
    await shot('09-back-to-menu');
  }

  report.consoleErrors = consoleErrors;
  report.http4xx = responses.filter((r) => r.status >= 400).map((r) => `${r.status} ${r.url}`);
  step('无 HTTP ≥400（无 404 / 无失败资源）', report.http4xx.length === 0, JSON.stringify(report.http4xx));
  step('无控制台错误/警告', consoleErrors.length === 0, JSON.stringify(consoleErrors.slice(0, 5)));

  await finish(cdp, proc);
}

async function finish(cdp, proc) {
  const report = REPORT;
  const outFile = join(OUT, 'gate-fullpath-report.json');
  writeFileSync(outFile, JSON.stringify(report ?? {}, null, 2));
  const failed = (report?.steps ?? []).filter((s) => s.ok === false);
  const pass = failed.length === 0;
  console.log('\n=== 汇总 ===');
  console.log('HTTP>=400:', JSON.stringify(report?.http4xx ?? []));
  console.log('控制台错误:', JSON.stringify((report?.consoleErrors ?? []).slice(0, 8), null, 2));
  console.log('报告文件:', outFile);
  console.log(JSON.stringify(report?.steps ?? [], null, 2));
  console.log(`RESULT: ${pass ? 'PASS' : 'FAIL'}${pass ? '' : `（失败：${failed.map((f) => f.step).join('、')}）`}`);
  cdp.close();
  proc.kill();
  process.exit(pass ? 0 : 1);
}

main().catch((e) => {
  console.error('gate-fullpath 失败:', e);
  process.exit(1);
});
