/**
 * 真实指针路径 e2e —— 菜单 → 游戏 → 挥刀 → 结算，整局跑通。
 *
 * 两轮都跑：
 *   · mouse 轮：桌面视口 + CDP 真实鼠标事件
 *   · touch 轮：手机视口（Emulation.setDeviceMetricsOverride mobile=true
 *                + setTouchEmulationEnabled）+ CDP 真实触摸事件
 *                （触摸由浏览器自己转成 pointer 事件，验的是玩家真实路径）
 *
 * 断言链：
 *   1) 初始在主菜单
 *   2) 真实指针点「开始游戏」→ 进入游戏场景（物体可见、刀数有值）
 *   3) 真实指针点「设置」→ 设置面板打开 → 点「返回」→ 面板关闭
 *   4) 真实指针挥一刀（触发 ADR-0003 判定）→ 进入结算画面，
 *      且结算画面上有可见的结算 UI（比例大字 / 剩余刀数 / 文案）
 *   5) 页面没有因为触摸而滚动（touch-action 生效）
 *
 * 用法：
 *   node scripts/e2e-menu-click.mjs            # 自带静态服务（dist/）
 *   node scripts/e2e-menu-click.mjs <baseUrl>  # 用现成的静态服务
 */

import { spawn } from 'node:child_process';

const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const DESKTOP = { width: 390, height: 844 };
const MOBILE = { width: 390, height: 844, deviceScaleFactor: 3, mobile: true };

let baseUrl = process.argv[2] ?? '';

/* ------------------------------------------------------------ 静态服务 */

async function startStaticServer(root) {
  const { createServer } = await import('node:http');
  const { createReadStream, existsSync, statSync } = await import('node:fs');
  const { extname, join, normalize, resolve } = await import('node:path');
  const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.wav': 'audio/wav',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
  };
  const dir = resolve(root);
  const server = createServer((req, res) => {
    let path = decodeURIComponent((req.url ?? '/').split('?')[0]);
    if (path === '/') path = '/index.html';
    const file = normalize(join(dir, path));
    if (!file.startsWith(dir) || !existsSync(file) || statSync(file).isDirectory()) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, url: `http://127.0.0.1:${server.address().port}/` };
}

/* -------------------------------------------------------------- CDP */

async function launchChrome() {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const userDir = mkdtempSync(join(tmpdir(), 'cut-half-e2e-'));
  const port = 9300 + Math.floor(Math.random() * 400);
  const chrome = spawn(
    CHROME,
    [
      '--headless=new',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDir}`,
      `--window-size=${DESKTOP.width},${DESKTOP.height}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'ignore'] },
  );
  let wsUrl = null;
  for (let i = 0; i < 60 && !wsUrl; i += 1) {
    await new Promise((r) => setTimeout(r, 250));
    try {
      wsUrl = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl;
    } catch {
      /* 还没起来 */
    }
  }
  if (!wsUrl) {
    chrome.kill();
    throw new Error('Chrome 没起来（CDP 不可用）');
  }
  return { chrome, wsUrl };
}

/* ------------------------------------------------------------ 一轮 e2e */

async function runRound(mode, url) {
  const { chrome, wsUrl } = await launchChrome();
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const msgId = ++id;
      pending.set(msgId, { resolve, reject });
      ws.send(JSON.stringify({ id: msgId, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  ws.addEventListener('message', (e) => {
    const d = JSON.parse(e.data);
    if (d.id && pending.has(d.id)) {
      const { resolve, reject } = pending.get(d.id);
      pending.delete(d.id);
      d.error ? reject(new Error(JSON.stringify(d.error))) : resolve(d.result);
    }
  });
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));

  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Page.enable', {}, sessionId);
  await send('Runtime.enable', {}, sessionId);

  if (mode === 'touch') {
    await send(
      'Emulation.setDeviceMetricsOverride',
      { ...MOBILE, screenWidth: MOBILE.width, screenHeight: MOBILE.height },
      sessionId,
    );
    await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 }, sessionId);
  }

  const evalJs = async (expression) => {
    const res = await send(
      'Runtime.evaluate',
      { expression, returnByValue: true, awaitPromise: true },
      sessionId,
    );
    if (res.exceptionDetails) throw new Error(JSON.stringify(res.exceptionDetails).slice(0, 300));
    return res.result?.value;
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // 真实指针：鼠标 or 触摸
  const press = async (x, y) => {
    if (mode === 'touch') {
      await send(
        'Input.dispatchTouchEvent',
        { type: 'touchStart', touchPoints: [{ x, y, radiusX: 12, radiusY: 12, force: 1 }] },
        sessionId,
      );
    } else {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' }, sessionId);
      await send(
        'Input.dispatchMouseEvent',
        { type: 'mousePressed', x, y, button: 'left', clickCount: 1, buttons: 1 },
        sessionId,
      );
    }
  };
  const move = async (x, y) => {
    if (mode === 'touch') {
      await send(
        'Input.dispatchTouchEvent',
        { type: 'touchMove', touchPoints: [{ x, y, radiusX: 12, radiusY: 12, force: 1 }] },
        sessionId,
      );
    } else {
      await send(
        'Input.dispatchMouseEvent',
        { type: 'mouseMoved', x, y, button: 'left', buttons: 1 },
        sessionId,
      );
    }
  };
  const release = async (x, y) => {
    if (mode === 'touch') {
      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }, sessionId);
    } else {
      await send(
        'Input.dispatchMouseEvent',
        { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 },
        sessionId,
      );
    }
  };

  const lines = [];
  const check = (name, ok, detail) => {
    lines.push(`${ok ? 'PASS' : 'FAIL'} | ${name} | ${detail}`);
  };

  await send('Page.navigate', { url }, sessionId);

  // 等游戏启动完成
  let booted = false;
  for (let i = 0; i < 80 && !booted; i += 1) {
    await sleep(250);
    try {
      booted = (await evalJs('typeof cutHalf === "object" && !!cutHalf.renderer')) === true;
    } catch {
      /* 页面还没就绪 */
    }
  }
  if (!booted) {
    chrome.kill();
    throw new Error('页面没启动起来（cutHalf 未就绪）');
  }
  await sleep(400);

  // 设计稿坐标 → 视口坐标（含 canvas 在页面里的偏移）
  const toViewport = async (dx, dy) =>
    JSON.parse(
      await evalJs(`(() => {
        const pt = cutHalf.renderer.designToCanvas(${dx}, ${dy});
        const r = document.getElementById('game-canvas').getBoundingClientRect();
        return JSON.stringify({ x: pt.x + r.left, y: pt.y + r.top });
      })()`),
    );

  const tapDesign = async (dx, dy) => {
    const p = await toViewport(dx, dy);
    await press(p.x, p.y);
    await sleep(60);
    await release(p.x, p.y);
    await sleep(450);
  };

  // 1) 初始在主菜单
  const scene0 = await evalJs('cutHalf.renderer.currentScene');
  check(`[${mode}] 初始在主菜单`, scene0 === 'menu', `scene=${scene0}`);

  // 2) 点「开始游戏」→ 进入游戏
  await tapDesign(360, 812);
  const afterStart = JSON.parse(
    await evalJs(
      'JSON.stringify({scene: cutHalf.renderer.currentScene, status: cutHalf.session.status, hasShape: cutHalf.renderer.hasShapeVisible(), knives: cutHalf.session.knives.remaining})',
    ),
  );
  check(
    `[${mode}] 点「开始游戏」→ 进入游戏场景`,
    afterStart.scene === 'game' && afterStart.status === 'playing',
    `scene=${afterStart.scene} status=${afterStart.status}`,
  );
  check(`[${mode}] 游戏场景里物体可见`, afterStart.hasShape === true, `hasShape=${afterStart.hasShape}`);
  check(`[${mode}] 刀数 HUD 有值`, afterStart.knives === 3, `knives=${afterStart.knives}`);

  // 3) 设置面板开 / 关
  await evalJs('cutHalf.renderer.showMenuForTest()');
  await sleep(300);
  await tapDesign(360, 930);
  const panel = await evalJs('cutHalf.renderer.currentPanel');
  check(`[${mode}] 点「设置」→ 设置面板打开`, panel === 'settings', `panel=${panel}`);
  await tapDesign(360, 818);
  const panel2 = await evalJs('cutHalf.renderer.currentPanel');
  check(`[${mode}] 点「返回」→ 面板关闭`, panel2 === 'none', `panel=${panel2}`);

  // 4) 真实指针挥一刀 → 结算画面
  await evalJs('cutHalf.renderer.showMenuForTest()');
  await sleep(200);
  await tapDesign(360, 812); // 开始游戏
  const shape = JSON.parse(
    await evalJs(
      'JSON.stringify({shape: cutHalf.session.levelConfig.shape, w: innerWidth, h: innerHeight})',
    ),
  );
  const cy = shape.shape.y + shape.shape.height / 2;
  const a = await toViewport(10, cy);
  const b = await toViewport(shape.shape.x + shape.shape.width + 10, cy);
  await press(a.x, a.y);
  for (let i = 1; i <= 16; i += 1) {
    const t = i / 16;
    await move(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
    await sleep(25);
  }
  await release(b.x, b.y);
  await sleep(1800); // 等切割动画 + 判定

  const settle = JSON.parse(
    await evalJs(
      'JSON.stringify({status: cutHalf.session.status, panel: cutHalf.renderer.currentPanel, texts: cutHalf.renderer.panelTexts, ratio: cutHalf.session.lastRatio})',
    ),
  );
  check(
    `[${mode}] 挥一刀 → 进入结算画面`,
    settle.panel === 'clear' || settle.panel === 'fail' || settle.panel === 'gameover',
    `status=${settle.status} panel=${settle.panel} ratio=${settle.ratio}`,
  );
  const hasSettlementUi =
    Array.isArray(settle.texts) &&
    settle.texts.length > 0 &&
    settle.texts.some((t) => /%|剩余刀数|完美|游戏失败|再来/.test(t));
  check(
    `[${mode}] 结算画面上有可见结算 UI`,
    hasSettlementUi,
    `texts=${JSON.stringify(settle.texts)}`,
  );

  // 5) 触摸没有被浏览器吃掉（页面没滚动）
  const scroll = JSON.parse(
    await evalJs(
      'JSON.stringify({y: window.scrollY, docH: document.documentElement.scrollHeight, innerH: window.innerHeight, touchAction: getComputedStyle(document.getElementById("game-canvas")).touchAction})',
    ),
  );
  check(
    `[${mode}] 页面未因触摸/手势滚动`,
    scroll.y === 0 && scroll.docH <= scroll.innerH + 2,
    `scrollY=${scroll.y} docH=${scroll.docH} innerH=${scroll.innerH}`,
  );
  check(
    `[${mode}] canvas 的 touch-action 生效`,
    scroll.touchAction === 'none',
    `touch-action=${scroll.touchAction}`,
  );

  ws.close();
  chrome.kill();
  return lines;
}

/* -------------------------------------------------------------- main */

let ownServer = null;
if (!baseUrl) {
  ownServer = await startStaticServer('dist');
  baseUrl = ownServer.url;
  console.log(`[e2e] 自带静态服务：${baseUrl}`);
}

const all = [];
all.push(...(await runRound('mouse', baseUrl)));
all.push(...(await runRound('touch', baseUrl)));
ownServer?.server.close();

for (const l of all) console.log(l);
const passed = all.every((l) => l.startsWith('PASS'));
console.log(`RESULT | ${passed ? 'ALL PASS' : 'HAS FAILURE'}`);
if (!passed) process.exit(1);
