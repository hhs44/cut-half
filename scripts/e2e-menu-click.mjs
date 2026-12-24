/**
 * 真实指针路径 e2e —— 所有「能点的入口」都用真实指针过一遍。
 *
 * 用例编号与 docs/qa/pointer-e2e-cases.md 一一对应（清单 = 测试 = 证据）。
 *
 * 两轮都跑：
 *   · mouse 轮：桌面视口 + CDP 真实鼠标事件
 *   · touch 轮：手机视口（Emulation.setDeviceMetricsOverride mobile=true +
 *                setTouchEmulationEnabled）+ CDP 真实触摸事件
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

async function startStaticServer(root, options = {}) {
  const { createServer } = await import('node:http');
  const { createReadStream, existsSync, statSync } = await import('node:fs');
  const { extname, join, normalize, resolve } = await import('node:path');
  const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.webmanifest': 'application/manifest+json; charset=utf-8',
    '.wav': 'audio/wav',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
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
    // 钩子：PWA 段用它「换一份 sw.js」来模拟一次版本更新（验证旧缓存被清）
    const overridden = options.mutate ? options.mutate(path) : null;
    if (overridden) {
      res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
      res.end(overridden);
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
  const waitFor = async (predicateJs, timeoutMs = 12000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if ((await evalJs(predicateJs)) === true) return true;
      await sleep(120);
    }
    return (await evalJs(predicateJs)) === true;
  };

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
  const check = (caseId, name, ok, detail) => {
    lines.push(`${ok ? 'PASS' : 'FAIL'} | ${caseId} ${name} | ${detail}`);
  };

  await send('Page.navigate', { url }, sessionId);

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

  /** 用真实指针在给定设计稿高度上横扫一刀 */
  const swipeHorizontal = async (designY) => {
    const shape = JSON.parse(await evalJs('JSON.stringify(cutHalf.session.levelConfig.shape)'));
    const a = await toViewport(10, designY);
    const b = await toViewport(shape.x + shape.width + 10, designY);
    await press(a.x, a.y);
    const steps = 14;
    for (let i = 1; i <= steps; i += 1) {
      const t = i / steps;
      await move(a.x + (b.x - a.x) * t, a.y);
      await sleep(22);
    }
    await release(b.x, b.y);
  };

  const shapeInfo = JSON.parse(await evalJs('JSON.stringify(cutHalf.session.levelConfig.shape)'));
  const midY = shapeInfo.y + shapeInfo.height / 2;
  const offY = shapeInfo.y + shapeInfo.height * 0.25;

  /* ---------- MENU：主菜单两个按钮 ---------- */

  // MENU-01 初始在主菜单
  check(
    'MENU-01',
    '初始在主菜单',
    (await evalJs('cutHalf.renderer.currentScene')) === 'menu',
    `scene=${await evalJs('cutHalf.renderer.currentScene')}`,
  );

  // MENU-02 点「开始游戏」→ 进入游戏场景
  await tapDesign(360, 812);
  const afterStart = JSON.parse(
    await evalJs(
      'JSON.stringify({scene: cutHalf.renderer.currentScene, status: cutHalf.session.status, hasShape: cutHalf.renderer.hasShapeVisible(), knives: cutHalf.session.knives.remaining})',
    ),
  );
  check(
    'MENU-02',
    '点「开始游戏」→ 进入游戏场景',
    afterStart.scene === 'game' && afterStart.status === 'playing',
    `scene=${afterStart.scene} status=${afterStart.status}`,
  );
  check('MENU-03', '游戏场景里物体出现', afterStart.hasShape === true, `hasShape=${afterStart.hasShape}`);
  check('MENU-04', '刀数 HUD 显示 X/3', afterStart.knives === 3, `knives=${afterStart.knives}`);

  // MENU-05/06 回菜单再点「设置」→ 面板打开 → 关闭
  await evalJs('cutHalf.renderer.showMenuForTest()');
  await sleep(300);
  await tapDesign(360, 930);
  check(
    'MENU-05',
    '点「设置」→ 设置面板打开',
    (await evalJs('cutHalf.renderer.currentPanel')) === 'settings',
    `panel=${await evalJs('cutHalf.renderer.currentPanel')}`,
  );

  /* ---------- SET：设置开关 ---------- */

  // SET-01 音效开关
  const soundBefore = await evalJs('cutHalf.audio.soundEnabled');
  await tapDesign(465, 610);
  const soundAfter = await evalJs('cutHalf.audio.soundEnabled');
  const soundPersisted = JSON.parse(
    await evalJs(
      'JSON.parse(localStorage.getItem("cut-half.settings.v1") || "{}").soundEnabled',
    ),
  );
  check(
    'SET-01',
    '点「音效开关」→ 状态切换并持久化',
    soundBefore === true && soundAfter === false && soundPersisted === false,
    `before=${soundBefore} after=${soundAfter} localStorage=${soundPersisted}`,
  );
  await tapDesign(465, 610); // 切回开
  const soundRestored = await evalJs('cutHalf.audio.soundEnabled');
  check('SET-02', '再点一次音效开关 → 恢复开启', soundRestored === true, `sound=${soundRestored}`);

  // SET-03 音乐开关
  const musicBefore = await evalJs('cutHalf.audio.musicEnabled');
  await tapDesign(465, 710);
  const musicAfter = await evalJs('cutHalf.audio.musicEnabled');
  check(
    'SET-03',
    '点「音乐开关」→ 状态切换',
    musicBefore === true && musicAfter === false,
    `before=${musicBefore} after=${musicAfter}`,
  );
  await tapDesign(465, 710); // 切回开

  // SET-04 返回
  await tapDesign(360, 818);
  check(
    'SET-04',
    '点「返回」→ 面板关闭回到菜单',
    (await evalJs('cutHalf.renderer.currentPanel')) === 'none' &&
      (await evalJs('cutHalf.renderer.currentScene')) === 'menu',
    `panel=${await evalJs('cutHalf.renderer.currentPanel')} scene=${await evalJs('cutHalf.renderer.currentScene')}`,
  );

  /* ---------- GAME：挥刀与结算 ---------- */

  // GAME-01 从菜单真实指针进游戏
  await tapDesign(360, 812);
  check(
    'GAME-01',
    '再次点「开始游戏」进入游戏',
    (await evalJs('cutHalf.renderer.currentScene')) === 'game',
    `scene=${await evalJs('cutHalf.renderer.currentScene')}`,
  );

  // GAME-02 切中 50% → 通关面板
  await swipeHorizontal(midY);
  await waitFor('cutHalf.renderer.currentPanel === "clear"');
  const clearTexts = JSON.parse(await evalJs('JSON.stringify(cutHalf.renderer.panelTexts)'));
  check(
    'GAME-02',
    '切中 50% → 通关面板打开且有结算 UI',
    (await evalJs('cutHalf.renderer.currentPanel')) === 'clear' &&
      clearTexts.some((t) => /%/.test(t)) &&
      clearTexts.some((t) => /完美/.test(t)),
    `texts=${JSON.stringify(clearTexts)}`,
  );

  // GAME-03 通关面板「再来一局」
  await tapDesign(360, 768);
  check(
    'GAME-03',
    '通关面板点「再来一局」→ 回到游戏',
    (await evalJs('cutHalf.session.status')) === 'playing',
    `status=${await evalJs('cutHalf.session.status')}`,
  );

  // GAME-04 通关面板「← 主菜单」
  await evalJs('cutHalf.session.restart()');
  await sleep(300);
  await swipeHorizontal(midY);
  await waitFor('cutHalf.renderer.currentPanel === "clear"');
  await tapDesign(360, 856);
  check(
    'GAME-04',
    '通关面板点「← 主菜单」→ 回到菜单',
    (await evalJs('cutHalf.renderer.currentScene')) === 'menu',
    `scene=${await evalJs('cutHalf.renderer.currentScene')}`,
  );

  /* ---------- FAIL：失败面板 ---------- */

  await tapDesign(360, 812); // 开始游戏
  await swipeHorizontal(offY);
  await waitFor('cutHalf.renderer.currentPanel === "fail"');
  const failTexts = JSON.parse(await evalJs('JSON.stringify(cutHalf.renderer.panelTexts)'));
  check(
    'FAIL-01',
    '切偏 → 失败面板打开且有比例 / 剩余刀数',
    (await evalJs('cutHalf.renderer.currentPanel')) === 'fail' &&
      failTexts.some((t) => /%/.test(t)) &&
      failTexts.some((t) => /剩余刀数/.test(t)),
    `texts=${JSON.stringify(failTexts)}`,
  );
  check(
    'FAIL-02',
    '失败扣 1 刀（3 → 2）',
    (await evalJs('cutHalf.session.knives.remaining')) === 2,
    `knives=${await evalJs('cutHalf.session.knives.remaining')}`,
  );
  check(
    'FAIL-03',
    '3 秒倒计时在走',
    (await evalJs('cutHalf.session.countdown.running')) === true &&
      (await evalJs('cutHalf.session.countdown.total')) === 3,
    `countdown=${await evalJs('JSON.stringify(cutHalf.session.countdown)')}`,
  );

  // FAIL-04 撤销剑
  await tapDesign(288, 650);
  const afterUndo = JSON.parse(
    await evalJs(
      'JSON.stringify({status: cutHalf.session.status, knives: cutHalf.session.knives.remaining, panel: cutHalf.renderer.currentPanel})',
    ),
  );
  check(
    'FAIL-04',
    '失败面板点「撤销剑」→ 回游戏且刀数恢复',
    afterUndo.status === 'playing' && afterUndo.knives === 3 && afterUndo.panel === 'none',
    `status=${afterUndo.status} knives=${afterUndo.knives} panel=${afterUndo.panel}`,
  );

  // FAIL-05 再切一刀（底部按钮）
  await swipeHorizontal(offY);
  await waitFor('cutHalf.renderer.currentPanel === "fail"');
  await tapDesign(360, 880);
  const afterAgain = await evalJs('cutHalf.session.status');
  check(
    'FAIL-05',
    '失败面板点「再切一刀」→ 回游戏继续',
    afterAgain === 'playing',
    `status=${afterAgain}`,
  );

  /* ---------- OVER：GameOver ---------- */

  await evalJs('cutHalf.session.restart()');
  await sleep(300);

  // 第 1 刀：失败 → 撤销（把撤销剑用掉）
  await swipeHorizontal(offY);
  await waitFor('cutHalf.renderer.currentPanel === "fail"');
  await tapDesign(288, 650);
  // 第 2~4 刀：失败 → 再切一刀（继续）
  for (let i = 0; i < 3; i += 1) {
    await swipeHorizontal(offY);
    await waitFor('cutHalf.renderer.currentPanel === "fail"');
    await tapDesign(360, 898);
    await waitFor('cutHalf.session.status === "playing"');
  }
  // 第 5 刀：失败（0 刀）→ recut 道具（🔪）→ +1 刀
  await swipeHorizontal(offY);
  await waitFor('cutHalf.renderer.currentPanel === "fail"');
  await tapDesign(432, 650);
  await waitFor('cutHalf.session.status === "playing"');
  // 第 6 刀：失败（0 刀、道具耗尽）→ 等 3 秒倒计时 → GameOver
  await swipeHorizontal(offY);
  await waitFor('cutHalf.renderer.currentPanel === "fail"');
  await waitFor('cutHalf.renderer.currentPanel === "gameover"', 8000);
  const overPanel = await evalJs('cutHalf.renderer.currentPanel');
  check(
    'OVER-01',
    '刀用完 + 道具耗尽 → GameOver 画面',
    overPanel === 'gameover',
    `panel=${overPanel} status=${await evalJs('cutHalf.session.status')}`,
  );
  if (overPanel === 'gameover') {
    const overTexts = JSON.parse(await evalJs('JSON.stringify(cutHalf.renderer.panelTexts)'));
    check(
      'OVER-02',
      'GameOver 画面有结算 UI（游戏失败 / 比例）',
      overTexts.some((t) => /游戏失败/.test(t)) && overTexts.some((t) => /%/.test(t)),
      `texts=${JSON.stringify(overTexts)}`,
    );
    await tapDesign(360, 768);
    check(
      'OVER-03',
      'GameOver 画面点「再来一局」→ 回游戏',
      (await evalJs('cutHalf.session.status')) === 'playing' &&
        (await evalJs('cutHalf.session.knives.remaining')) === 3,
      `status=${await evalJs('cutHalf.session.status')} knives=${await evalJs('cutHalf.session.knives.remaining')}`,
    );
  }

  /* ---------- TOUCH：触摸不吃手势 ---------- */

  const scroll = JSON.parse(
    await evalJs(
      'JSON.stringify({y: window.scrollY, docH: document.documentElement.scrollHeight, innerH: window.innerHeight, touchAction: getComputedStyle(document.getElementById("game-canvas")).touchAction})',
    ),
  );
  check(
    'TOUCH-01',
    '页面未因触摸/手势滚动',
    scroll.y === 0 && scroll.docH <= scroll.innerH + 2,
    `scrollY=${scroll.y} docH=${scroll.docH} innerH=${scroll.innerH}`,
  );
  check(
    'TOUCH-02',
    'canvas 的 touch-action 生效',
    scroll.touchAction === 'none',
    `touch-action=${scroll.touchAction}`,
  );

  /* ---------- LSEL：选关场景（阶段 2 C1-render 追加用例） ---------- */

  // 回主菜单（测试钩子：等价于从结算面板点「← 主菜单」；游戏场景内没有菜单按钮）
  await evalJs('cutHalf.renderer.showMenuForTest()');
  await sleep(300);

  // LSEL-01 主菜单点「选关」→ 选关场景出现
  await tapDesign(360, 1034); // 「选关」按钮中心
  const lselScene = await evalJs('cutHalf.renderer.currentScene');
  const lselVisible = await evalJs('cutHalf.renderer.isLevelSelectVisible === true');
  check(
    'LSEL-01',
    '主菜单点「选关」→ 选关场景出现',
    lselScene === 'levelselect' && lselVisible === true,
    `scene=${lselScene} visible=${lselVisible}`,
  );

  // LSEL-02 通关过的关卡显示已得星级（本轮 GAME-02 已通关第 1 关）
  const starsOfFirst = JSON.parse(
    await evalJs(
      'JSON.stringify(cutHalf.renderer.levelSelectCells.filter((c) => c.id === "mvp-rect-01").map((c) => c.stars))',
    ),
  );
  check(
    'LSEL-02',
    '通关过的关卡在选关场景显示已得星级',
    starsOfFirst.length === 1 && starsOfFirst[0] >= 1,
    `stars=${JSON.stringify(starsOfFirst)}`,
  );

  // LSEL-03 锁定关点击无反应（第 2 大关未解锁）
  const lockedCell = JSON.parse(
    await evalJs('JSON.stringify(cutHalf.renderer.levelSelectCellRect("ch2-01-pentagon"))'),
  );
  const lockedScrollY = await evalJs('cutHalf.renderer.levelSelectScrollY');
  const beforeLocked = JSON.parse(
    await evalJs(
      'JSON.stringify({scene: cutHalf.renderer.currentScene, id: cutHalf.session.levelConfig.id})',
    ),
  );
  await tapDesign(lockedCell.x + lockedCell.w / 2, lockedCell.y + lockedCell.h / 2 + lockedScrollY);
  const afterLocked = JSON.parse(
    await evalJs(
      'JSON.stringify({scene: cutHalf.renderer.currentScene, id: cutHalf.session.levelConfig.id})',
    ),
  );
  check(
    'LSEL-03',
    '锁定关点击无反应（仍停在选关场景）',
    afterLocked.scene === 'levelselect' && afterLocked.id === beforeLocked.id,
    `scene=${afterLocked.scene} session=${afterLocked.id}`,
  );

  // LSEL-04 点第 1 关 → 进入该关
  const firstCell = JSON.parse(
    await evalJs('JSON.stringify(cutHalf.renderer.levelSelectCellRect("mvp-rect-01"))'),
  );
  const firstScrollY = await evalJs('cutHalf.renderer.levelSelectScrollY');
  await tapDesign(firstCell.x + firstCell.w / 2, firstCell.y + firstCell.h / 2 + firstScrollY);
  const afterPick = JSON.parse(
    await evalJs(
      'JSON.stringify({scene: cutHalf.renderer.currentScene, id: cutHalf.session.levelConfig.id, status: cutHalf.session.status})',
    ),
  );
  check(
    'LSEL-04',
    '选关场景点第 1 关 → 进入该关',
    afterPick.scene === 'game' && afterPick.id === 'mvp-rect-01' && afterPick.status === 'playing',
    `scene=${afterPick.scene} id=${afterPick.id} status=${afterPick.status}`,
  );

  // LSEL-05 选关场景可上下滚动（自己实现的滚动：touch-action 是 none）
  await evalJs('cutHalf.renderer.showMenuForTest()');
  await sleep(250);
  await tapDesign(360, 1034);
  const scrollBefore = await evalJs('cutHalf.renderer.levelSelectScrollY');
  const dragFrom = await toViewport(360, 900);
  const dragTo = await toViewport(360, 700);
  await press(dragFrom.x, dragFrom.y);
  for (let i = 1; i <= 10; i += 1) {
    await move(dragFrom.x, dragFrom.y + ((dragTo.y - dragFrom.y) * i) / 10);
    await sleep(20);
  }
  await release(dragTo.x, dragTo.y);
  await sleep(300);
  const scrollAfter = await evalJs('cutHalf.renderer.levelSelectScrollY');
  check(
    'LSEL-05',
    '选关场景可上下滚动',
    scrollAfter < scrollBefore,
    `before=${scrollBefore} after=${scrollAfter}`,
  );

  // LSEL-06 通关面板「下一关」→ 进入下一关
  await evalJs('cutHalf.renderer.showMenuForTest()');
  await sleep(250);
  await tapDesign(360, 812); // 「开始游戏」→ 下一未通关关（本轮应为第 2 关）
  const startedId = await evalJs('cutHalf.session.levelConfig.id');
  const startedShape = JSON.parse(
    await evalJs('JSON.stringify(cutHalf.session.levelConfig.shape)'),
  );
  await swipeHorizontal(startedShape.y + startedShape.height / 2);
  await waitFor('cutHalf.renderer.currentPanel === "clear"');
  await tapDesign(360, 670); // 「下一关 →」按钮中心
  const afterNext = JSON.parse(
    await evalJs(
      'JSON.stringify({scene: cutHalf.renderer.currentScene, id: cutHalf.session.levelConfig.id, status: cutHalf.session.status})',
    ),
  );
  check(
    'LSEL-06',
    '通关面板点「下一关」→ 进入下一关',
    afterNext.scene === 'game' && afterNext.status === 'playing' && afterNext.id !== startedId,
    `from=${startedId} to=${afterNext.id} status=${afterNext.status}`,
  );

  /* ---------- HOLE：镂空形状（阶段 2 C2-render 追加用例） ---------- */

  /** 用真实指针在**所有物体并集包围盒**上横扫一刀（一刀双切要划到每一个物体） */
  const swipeAcross = async (designY) => {
    const boxes = JSON.parse(await evalJs('JSON.stringify(cutHalf.session.objects.map((o) => o.box))'));
    const minX = Math.min(...boxes.map((b) => b.x));
    const maxX = Math.max(...boxes.map((b) => b.x + b.width));
    const a = await toViewport(minX - 24, designY);
    const b = await toViewport(maxX + 24, designY);
    await press(a.x, a.y);
    const steps = 16;
    for (let i = 1; i <= steps; i += 1) {
      await move(a.x + ((b.x - a.x) * i) / steps, a.y);
      await sleep(20);
    }
    await release(b.x, b.y);
  };

  // HOLE-01 镂空形状（甜甜圈）水平中轴切中 50% → 通关
  await evalJs('cutHalf.renderer.startLevelForTest("ch4-01-ring")');
  await sleep(500);
  const ringBox = JSON.parse(await evalJs('JSON.stringify(cutHalf.session.objects[0].box)'));
  await swipeAcross(ringBox.y + ringBox.height / 2);
  await waitFor('cutHalf.renderer.currentPanel === "clear"');
  const holePanel = await evalJs('cutHalf.renderer.currentPanel');
  const holeTexts = JSON.parse(await evalJs('JSON.stringify(cutHalf.renderer.panelTexts)'));
  check(
    'HOLE-01',
    '镂空形状（甜甜圈）切中 50% → 通关',
    holePanel === 'clear' && holeTexts.some((t) => t === '50%'),
    `panel=${holePanel} texts=${JSON.stringify(holeTexts)}`,
  );

  /* ---------- DUAL：一刀双切（阶段 2 C2-render 追加用例） ---------- */

  // DUAL-01 双切关（并排两块华夫饼）水平中轴一刀 → 两个物体都 50% → 通关
  await evalJs('cutHalf.renderer.startLevelForTest("ch5-01-dual-square")');
  await sleep(500);
  const dualBoxes = JSON.parse(await evalJs('JSON.stringify(cutHalf.session.objects.map((o) => o.box))'));
  const dualMidY =
    (Math.min(...dualBoxes.map((b) => b.y)) + Math.max(...dualBoxes.map((b) => b.y + b.height))) / 2;
  await swipeAcross(dualMidY);
  await waitFor('cutHalf.renderer.currentPanel === "clear"');
  const dualClear = await evalJs('cutHalf.renderer.currentPanel');
  check(
    'DUAL-01',
    '双切关一刀两物体都达 50% → 通关',
    dualClear === 'clear' && (await evalJs('cutHalf.session.knives.remaining')) === 3,
    `panel=${dualClear} knives=${await evalJs('cutHalf.session.knives.remaining')}`,
  );

  // DUAL-02 双切切偏 → 失败面板逐物体展示「各偏了多少」
  await evalJs('cutHalf.session.restart()');
  await sleep(400);
  await swipeAcross(dualMidY - 50);
  await waitFor('cutHalf.renderer.currentPanel === "fail"');
  const dualFailTexts = JSON.parse(await evalJs('JSON.stringify(cutHalf.renderer.panelTexts)'));
  const dualObjs = JSON.parse(await evalJs('JSON.stringify(cutHalf.renderer.lastObjectResults)'));
  check(
    'DUAL-02',
    '双切切偏 → 失败面板逐物体展示偏差',
    (await evalJs('cutHalf.renderer.currentPanel')) === 'fail' &&
      dualFailTexts.some((t) => /第一个/.test(t) && /第二个/.test(t)) &&
      dualObjs !== null &&
      dualObjs.length === 2,
    `texts=${JSON.stringify(dualFailTexts)} objs=${JSON.stringify(dualObjs)}`,
  );

  /* ---------- TMR：每刀限时（阶段 2 C2-render 追加用例） ---------- */

  // TMR-01/TMR-02/TMR-03 都在 ch4-02-frame（方框窗：镂空 + 每刀限时 5 秒）上做
  await evalJs('cutHalf.renderer.startLevelForTest("ch4-02-frame")');
  await sleep(500);

  // TMR-01 按住不放 → 限时 HUD 出现并往下走
  const frameBox = JSON.parse(await evalJs('JSON.stringify(cutHalf.session.objects[0].box)'));
  const holdPt = await toViewport(frameBox.x + frameBox.width / 2, frameBox.y - 60);
  await press(holdPt.x, holdPt.y);
  const timerA = await evalJs('cutHalf.renderer.hudTimerText');
  await sleep(1400);
  const timerB = await evalJs('cutHalf.renderer.hudTimerText');
  const parseSec = (t) => Number.parseFloat(String(t).replace('⏱', '').trim());
  check(
    'TMR-01',
    '限时 HUD 显示剩余秒数并倒数',
    /^⏱ \d/.test(timerA) && parseSec(timerB) < parseSec(timerA) && parseSec(timerB) > 0,
    `first=${timerA} second=${timerB}`,
  );

  // TMR-02 按到超时 → 失败且面板文案是「超时」（不出现比例数字）
  await sleep(4200);
  await release(holdPt.x, holdPt.y);
  await waitFor('cutHalf.renderer.currentPanel === "fail"', 4000);
  const tmrPanel = await evalJs('cutHalf.renderer.currentPanel');
  const tmrTexts = JSON.parse(await evalJs('JSON.stringify(cutHalf.renderer.panelTexts)'));
  check(
    'TMR-02',
    '限时到点 → 判失败且面板文案是「超时」',
    tmrPanel === 'fail' &&
      tmrTexts.some((t) => /超时/.test(t)) &&
      tmrTexts.every((t) => !/^\d+%$/.test(t)) &&
      (await evalJs('cutHalf.renderer.lastFailureReason')) === 'timeout',
    `panel=${tmrPanel} texts=${JSON.stringify(tmrTexts)}`,
  );

  // TMR-03 超时那一刀不污染「最佳成绩」（渲染层按 reason=timeout 跳过记账）
  const frameProgress = JSON.parse(
    await evalJs(
      'JSON.parse(localStorage.getItem("cut-half.progress.v1") || "{}").levels?.["ch4-02-frame"] ?? null',
    ),
  );
  check(
    'TMR-03',
    '超时不进最佳成绩（该关进度仍为空）',
    frameProgress === null,
    `progress=${JSON.stringify(frameProgress)}`,
  );

  /* ---------- END：无尽模式（阶段 2 C2-render 追加用例） ---------- */

  // END 用例需要调试参数 `?endless=1`（开放条件是通关全部 40 关，自动化里不现实）
  // —— 重新导航一次；进度在同一个浏览器 profile 里，前面的用例不受影响。
  await send('Page.navigate', { url: `${url}?endless=1` }, sessionId);
  for (let i = 0; i < 80; i += 1) {
    await sleep(250);
    try {
      if ((await evalJs('typeof cutHalf === "object" && !!cutHalf.renderer')) === true) break;
    } catch {
      /* 还没起来 */
    }
  }
  await sleep(600);

  // END-01 `?endless=1` → 无尽入口解锁 + 直接进无尽场景
  check(
    'END-01',
    '调试参数直达：无尽入口解锁且直接进无尽场景',
    (await evalJs('cutHalf.renderer.endlessUnlocked')) === true &&
      (await evalJs('cutHalf.renderer.isEndlessVisible')) === true &&
      (await evalJs('cutHalf.renderer.currentScene')) === 'endless',
    `unlocked=${await evalJs('cutHalf.renderer.endlessUnlocked')} scene=${await evalJs('cutHalf.renderer.currentScene')}`,
  );

  // END-02 无尽场景已生成当前这一局（种子 / 局数 / 形状机制摘要）
  const endless1 = JSON.parse(await evalJs('JSON.stringify(cutHalf.renderer.endlessSummary)'));
  check(
    'END-02',
    '无尽场景生成了一局（有种子与摘要）',
    endless1 !== null &&
      endless1.id.startsWith('endless-') &&
      endless1.round === 1 &&
      endless1.objectCount >= 1 &&
      typeof endless1.seed === 'number',
    `summary=${JSON.stringify(endless1)}`,
  );

  // END-03 点「开始这一局」→ 进入游戏场景，关卡是 endless- 关
  const endlessRects = JSON.parse(await evalJs('JSON.stringify(cutHalf.renderer.endlessButtonRects())'));
  await tapDesign(endlessRects.start.x + endlessRects.start.w / 2, endlessRects.start.y + endlessRects.start.h / 2);
  const endlessGame = JSON.parse(
    await evalJs(
      'JSON.stringify({scene: cutHalf.renderer.currentScene, id: cutHalf.session.levelConfig.id, status: cutHalf.session.status})',
    ),
  );
  check(
    'END-03',
    '无尽场景点「开始这一局」→ 进入游戏',
    endlessGame.scene === 'game' &&
      endlessGame.status === 'playing' &&
      endlessGame.id.startsWith('endless-'),
    `scene=${endlessGame.scene} id=${endlessGame.id} status=${endlessGame.status}`,
  );

  // END-04 回主菜单再点「无尽模式」入口 → 仍能进无尽场景（入口可点）
  await evalJs('cutHalf.renderer.showMenuForTest()');
  await sleep(300);
  const menuEndless = JSON.parse(await evalJs('JSON.stringify(cutHalf.renderer.endlessMenuRect)'));
  await tapDesign(menuEndless.x + menuEndless.w / 2, menuEndless.y + menuEndless.h / 2);
  check(
    'END-04',
    '主菜单「无尽模式」入口可点 → 回到无尽场景',
    (await evalJs('cutHalf.renderer.isEndlessVisible')) === true,
    `visible=${await evalJs('cutHalf.renderer.isEndlessVisible')}`,
  );

  // END-05 点「换一局」→ 换新种子（新的一局）
  const endlessRects2 = JSON.parse(await evalJs('JSON.stringify(cutHalf.renderer.endlessButtonRects())'));
  const beforeReroll = JSON.parse(await evalJs('JSON.stringify(cutHalf.renderer.endlessSummary)'));
  await tapDesign(endlessRects2.reroll.x + endlessRects2.reroll.w / 2, endlessRects2.reroll.y + endlessRects2.reroll.h / 2);
  await sleep(300);
  const afterReroll = JSON.parse(await evalJs('JSON.stringify(cutHalf.renderer.endlessSummary)'));
  check(
    'END-05',
    '无尽场景点「换一局」→ 换新种子',
    afterReroll !== null &&
      beforeReroll !== null &&
      afterReroll.seed !== beforeReroll.seed &&
      afterReroll.round === beforeReroll.round + 1,
    `before=${JSON.stringify(beforeReroll)} after=${JSON.stringify(afterReroll)}`,
  );

  /* ---------- C3：成就 / 高光 / 完美连击（阶段 2 C3 追加用例） ---------- */

  // C3 用例需要**干净的连击 / 成就存档**（前面的用例把连击打断了）：
  // 清掉成就存档键 → 重新导航（LevelApp 启动时重新读档）。
  // 关卡进度保留在同一 profile 里（不影响下面的断言）。
  await evalJs('localStorage.removeItem("cut-half.achievements.v1")');
  await send('Page.navigate', { url }, sessionId);
  for (let i = 0; i < 80; i += 1) {
    await sleep(250);
    try {
      if ((await evalJs('typeof cutHalf === "object" && !!cutHalf.renderer')) === true) break;
    } catch {
      /* 还没起来 */
    }
  }
  await sleep(600);

  /** 某关的物体并集包围盒（设计稿） */
  const levelShapeBox = async () => {
    const boxes = JSON.parse(await evalJs('JSON.stringify(cutHalf.session.objects.map((o) => o.box))'));
    return {
      x: Math.min(...boxes.map((b) => b.x)),
      y: Math.min(...boxes.map((b) => b.y)),
      w: Math.max(...boxes.map((b) => b.x + b.width)) - Math.min(...boxes.map((b) => b.x)),
      h: Math.max(...boxes.map((b) => b.y + b.height)) - Math.min(...boxes.map((b) => b.y)),
    };
  };

  /** 在并集包围盒水平中轴真实指针横扫一刀（必中：教学三关都是矩形，水平中轴 === 50） */
  const clearCurrentLevel = async () => {
    const box = await levelShapeBox();
    await swipeHorizontal(box.y + box.h / 2);
    await waitFor('cutHalf.renderer.currentPanel === "clear"');
  };

  // CMB-01 首刀即中 → game:perfect-cut + 连击计数 1 + 成就解锁 toast
  await evalJs('cutHalf.renderer.startLevelForTest("mvp-rect-01")');
  await sleep(500);
  await clearCurrentLevel();
  const perfect1 = JSON.parse(
    await evalJs(
      'JSON.stringify({perfect: cutHalf.renderer.lastPerfectCut, combo: cutHalf.renderer.comboCount, store: cutHalf.achievements.store.combo.current, toast: cutHalf.renderer.lastAchievementToastName})',
    ),
  );
  check(
    'CMB-01',
    '首刀即中触发 perfect-cut 与连击计数',
    perfect1.perfect !== null &&
      perfect1.perfect.levelId === 'mvp-rect-01' &&
      perfect1.combo === 1 &&
      perfect1.store === 1,
    `perfect=${JSON.stringify(perfect1)}`,
  );
  check(
    'CMB-01b',
    '首刀即中解锁成就 → toast 出现（名称来自 core）',
    perfect1.toast === '首刀即中',
    `toast=${JSON.stringify(perfect1.toast)}`,
  );

  // HL-01 ≤1% 通关（命中刀差距恒 0 ≤ 阈值 1）→ 通关面板出现高光文案
  const hlTexts = JSON.parse(await evalJs('JSON.stringify(cutHalf.renderer.panelTexts)'));
  check(
    'HL-01',
    '≤1% 通关 → 高光文案出现在通关面板',
    hlTexts.some((t) => /完美命中/.test(t)),
    `texts=${JSON.stringify(hlTexts)}`,
  );

  // HL-03 浏览器端通关面板有「复制战绩」按钮（tt 端分享走系统菜单，不放游戏内按钮）
  check(
    'HL-03',
    '通关面板有「复制战绩」（浏览器端分享文案入口）',
    hlTexts.some((t) => /复制战绩/.test(t)),
    `texts=${JSON.stringify(hlTexts)}`,
  );

  // CMB-02 「下一关」推进 → 再一刀命中 → 连击 2 → HUD 显示「连击 ×2」
  await tapDesign(360, 670); // 通关面板「下一关 →」
  await waitFor('cutHalf.session.status === "playing"');
  await clearCurrentLevel();
  const combo2 = await evalJs('cutHalf.renderer.comboCount');
  const comboHud = await evalJs('cutHalf.renderer.hudComboText');
  check(
    'CMB-02',
    '连击 ×2 时 HUD 显示连击数',
    combo2 === 2 && comboHud === '连击 ×2',
    `combo=${combo2} hud=${JSON.stringify(comboHud)}`,
  );

  // CMB-03 第三连 → 连击达 3（data 配置 rewardEvery）→ 「下一关」+1 刀开局
  await tapDesign(360, 670);
  await waitFor('cutHalf.session.status === "playing"');
  await clearCurrentLevel();
  await tapDesign(360, 670); // 消费连击奖励 → 下一关（ch1-04-square）4 刀开局
  await waitFor('cutHalf.session.status === "playing"');
  const bonusState = JSON.parse(
    await evalJs(
      'JSON.stringify({knives: cutHalf.session.knives.remaining, cap: cutHalf.session.knives.cap, base: cutHalf.session.levelConfig.initialKnives, has: cutHalf.renderer.hasComboKnifeBonus, pending: cutHalf.achievements.store.combo.pendingKnifeBonus})',
    ),
  );
  check(
    'CMB-03',
    '连击达 3 → 下一关初始刀数 +1（奖励刀，判定口径不变）',
    bonusState.knives === 4 &&
      bonusState.cap === 4 &&
      bonusState.base === 3 &&
      bonusState.has === true &&
      bonusState.pending === 0,
    `state=${JSON.stringify(bonusState)}`,
  );

  // CMB-04 失手一刀 → 连击打断（HUD 静默消失，不惩罚不提示）
  {
    const box = await levelShapeBox();
    await swipeHorizontal(box.y + box.h * 0.25); // 切偏
    await waitFor('cutHalf.renderer.currentPanel === "fail"');
  }
  const afterBreak = JSON.parse(
    await evalJs(
      'JSON.stringify({combo: cutHalf.renderer.comboCount, hud: cutHalf.renderer.hudComboText, store: cutHalf.achievements.store.combo.current})',
    ),
  );
  check(
    'CMB-04',
    '失手打断连击（HUD 静默消失）',
    afterBreak.combo === 0 && afterBreak.store === 0 && afterBreak.hud === '',
    `after=${JSON.stringify(afterBreak)}`,
  );

  // HL-02 险刀（|比例−50| = 1 ≤ 阈值）→ 高光横幅 + 慢放（比例 51/49 的刀路是
  // mvp-rect-01 的 y=527：上侧 147/300 = 49% —— 1 设计像素精度的确定性刀路）
  await evalJs('cutHalf.renderer.startLevelForTest("mvp-rect-01")');
  await sleep(500);
  await swipeHorizontal(527);
  await waitFor('cutHalf.renderer.currentPanel === "fail" || cutHalf.renderer.currentPanel === "clear"');
  const hl2 = JSON.parse(
    await evalJs(
      'JSON.stringify({panel: cutHalf.renderer.currentPanel, banner: cutHalf.renderer.lastHighlightBanner})',
    ),
  );
  check(
    'HL-02',
    '差 1% 险刀 → 高光横幅「就差这么一点」',
    hl2.panel === 'fail' && hl2.banner === '差 1%！就差这么一点',
    `state=${JSON.stringify(hl2)}`,
  );

  // ACH：成就面板（阶段 2 C3）
  await evalJs('cutHalf.renderer.showMenuForTest()');
  await sleep(300);
  const achRect = JSON.parse(await evalJs('JSON.stringify(cutHalf.renderer.achievementsMenuRect)'));
  await tapDesign(achRect.x + achRect.w / 2, achRect.y + achRect.h / 2);
  const achVisible = await evalJs('cutHalf.renderer.isAchievementsVisible === true');
  check(
    'ACH-01',
    '主菜单点「成就」→ 成就面板打开',
    (await evalJs('cutHalf.renderer.currentScene')) === 'achievements' && achVisible === true,
    `scene=${await evalJs('cutHalf.renderer.currentScene')} visible=${achVisible}`,
  );

  // ACH-02 面板列出全部 8 个成就（名字与 data/achievements.json 一致）
  const achState = JSON.parse(
    await evalJs(
      'JSON.stringify({lines: cutHalf.renderer.achievementsLines, summary: cutHalf.renderer.achievementsSummary, defs: cutHalf.achievements.defs.map((d) => d.name)})',
    ),
  );
  check(
    'ACH-02',
    '成就面板列出 8 条（名字来自 data）',
    achState.defs.length === 8 && achState.defs.every((n) => achState.lines.includes(n)),
    `defs=${JSON.stringify(achState.defs)} lines=${JSON.stringify(achState.lines)}`,
  );

  // ACH-03 已解锁亮色 + 日期；未解锁灰显 + 条件描述（本轮只解锁了首刀即中）
  check(
    'ACH-03',
    '已解锁显示 ✓ 日期，汇总为 1 / 8',
    achState.summary === '1 / 8' &&
      achState.lines.some((t) => /^✓ \d{4}\/\d+\/\d+$/.test(t)) &&
      achState.lines.some((t) => /一刀就切出完美的 50%/.test(t)),
    `summary=${achState.summary} lines=${JSON.stringify(achState.lines)}`,
  );

  // ACH-04 返回键回主菜单（四个既有入口坐标一个字没动）
  const achBack = JSON.parse(await evalJs('JSON.stringify(cutHalf.renderer.achievementsBackRect)'));
  await tapDesign(achBack.x + achBack.w / 2, achBack.y + achBack.h / 2);
  check(
    'ACH-04',
    '成就面板「← 返回主菜单」→ 回主菜单',
    (await evalJs('cutHalf.renderer.currentScene')) === 'menu',
    `scene=${await evalJs('cutHalf.renderer.currentScene')}`,
  );

  /* ---------- UNDO：撤销剑 × 星级口径（阶段 2 QA 修正的直接回归用例） ---------- */

  // 星级口径要**从零开始的关卡进度**：该关此前的 3 星记录会让「存档侧」的
  // 断言失去意义（max 合并会盖住 2 星）。只清 progress 键 → 重新导航
  //（成就 / 无尽存档不动；PROG 段在全清单最后仍会全清一次）。
  await evalJs('localStorage.removeItem("cut-half.progress.v1")');
  await send('Page.navigate', { url }, sessionId);
  for (let i = 0; i < 80; i += 1) {
    await sleep(250);
    try {
      if ((await evalJs('typeof cutHalf === "object" && !!cutHalf.renderer')) === true) break;
    } catch {
      /* 还没起来 */
    }
  }
  await sleep(600);
  await evalJs('cutHalf.renderer.startLevelForTest("mvp-rect-01")');
  await sleep(500);

  // UNDO-01 切偏 → 点「撤销剑」→ 回游戏、刀数恢复、有效出刀数归零
  {
    const box = await levelShapeBox();
    await swipeHorizontal(box.y + box.h * 0.25); // 切偏 → 失败面板
    await waitFor('cutHalf.renderer.currentPanel === "fail"');
  }
  await tapDesign(288, 650); // 失败面板「撤销剑」（与 FAIL-04 同一坐标）
  const undoState = JSON.parse(
    await evalJs(
      'JSON.stringify({status: cutHalf.session.status, knives: cutHalf.session.knives.remaining,'
        + ' cuts: cutHalf.session.cutsThisRun})',
    ),
  );
  check(
    'UNDO-01',
    '切偏→点「撤销剑」→ 回游戏且刀数恢复，撤销的那一刀不计入有效出刀数',
    undoState.status === 'playing' && undoState.knives === 3 && undoState.cuts === 0,
    `state=${JSON.stringify(undoState)}`,
  );

  // UNDO-02 撤销后再一刀命中 = 一刀命中：通关面板 ⭐⭐⭐ + 「首刀即中」徽标
  //（修正前面板会显示 2 颗 ★ 且无徽标 —— 这条就是那次「首刀即中只给 2 星」的锁）
  await clearCurrentLevel();
  const undoClear = JSON.parse(
    await evalJs(
      'JSON.stringify({texts: cutHalf.renderer.panelTexts, cuts: cutHalf.session.cutsThisRun})',
    ),
  );
  const undoStars = undoClear.texts.filter((t) => t === '★').length;
  const undoDim = undoClear.texts.filter((t) => t === '☆').length;
  check(
    'UNDO-02',
    '撤销后再一刀命中 = 一刀命中：面板 3 颗 ★（3 星）+「首刀即中」徽标',
    undoClear.cuts === 1 &&
      undoStars === 3 &&
      undoDim === 0 &&
      undoClear.texts.includes('首刀即中！'),
    `cuts=${undoClear.cuts} ★=${undoStars} ☆=${undoDim} texts=${JSON.stringify(undoClear.texts)}`,
  );

  // UNDO-03 存档与面板同源：撤销的那一刀不进星级 —— 该关记 3 星、全档总星数 3
  const undoSaved = JSON.parse(
    await evalJs(
      '(() => { const l = cutHalf.progress.levels; let total = 0;'
        + ' for (const k of Object.keys(l)) total += l[k].stars;'
        + ' return JSON.stringify({entry: l["mvp-rect-01"] || null, total}); })()',
    ),
  );
  check(
    'UNDO-03',
    '存档侧同源：该关 stars === 3（一刀命中），全档总星数 3',
    undoSaved.entry !== null &&
      undoSaved.entry.cleared === true &&
      undoSaved.entry.stars === 3 &&
      undoSaved.total === 3,
    `saved=${JSON.stringify(undoSaved)}`,
  );

  /* ---------- ACH2：长线成就的真触发路径（阶段 2 QA 追加） ---------- */

  // 长线成就要**从零开始的成就存档**（连败 / 素手计数要干净起步）：
  // 只清成就键 → 重新导航（关卡进度保留 —— UNDO 段刚记的那颗星不影响这里；
  // PROG 段最后仍会全清）。全部走**真实出刀路径**，不用 ?debug= 的视图叠加。
  await evalJs('localStorage.removeItem("cut-half.achievements.v1")');
  await send('Page.navigate', { url }, sessionId);
  for (let i = 0; i < 80; i += 1) {
    await sleep(250);
    try {
      if ((await evalJs('typeof cutHalf === "object" && !!cutHalf.renderer')) === true) break;
    } catch {
      /* 还没起来 */
    }
  }
  await sleep(600);
  await evalJs('cutHalf.renderer.startLevelForTest("mvp-rect-01")');
  await sleep(500);

  // ACH2-01 百折不挠：连续 10 刀失手（每刀都是真实指针切偏）→ 仍通关
  {
    const box = await levelShapeBox();
    for (let i = 0; i < 10; i += 1) {
      await swipeHorizontal(box.y + box.h * 0.25); // 切偏 → 失败面板
      await waitFor('cutHalf.renderer.currentPanel === "fail"');
      await evalJs('cutHalf.session.restart()'); // 重开（重开不是道具，连败不清零）
      await waitFor('cutHalf.session.status === "playing"');
    }
  }
  const failStreakBeforeClear = await evalJs('cutHalf.achievements.store.counters.failStreak');
  await clearCurrentLevel(); // 连败 10 刀后的这一次通关（没用任何道具）
  const comeback = JSON.parse(
    await evalJs(
      'JSON.stringify({flag: cutHalf.achievements.store.flags.overcameFailStreak,'
        + ' unlocked: cutHalf.achievements.store.unlocked["comeback-ten"] !== undefined,'
        + ' toast: cutHalf.renderer.lastAchievementToastName})',
    ),
  );
  check(
    'ACH2-01',
    '连续 10 刀失手后通关 → 「百折不挠」真触发（旗标 + 解锁 + toast）',
    failStreakBeforeClear === 10 &&
      comeback.flag === true &&
      comeback.unlocked === true &&
      comeback.toast === '百折不挠',
    `failStreak=${failStreakBeforeClear} state=${JSON.stringify(comeback)}`,
  );

  // ACH2-02 素手通关：连续 5 次不用道具通关（上面那次是第 1 次，再补 4 次）
  for (let i = 0; i < 4; i += 1) {
    await tapDesign(360, 768); // 通关面板「再来一局」（重开不算道具）
    await waitFor('cutHalf.session.status === "playing"');
    await clearCurrentLevel();
  }
  const clean = JSON.parse(
    await evalJs(
      'JSON.stringify({count: cutHalf.achievements.store.counters.cleanClearStreak,'
        + ' unlocked: cutHalf.achievements.store.unlocked["clean-clears-5"] !== undefined,'
        + ' toast: cutHalf.renderer.lastAchievementToastName})',
    ),
  );
  check(
    'ACH2-02',
    '连续 5 次不用道具通关 → 「素手通关」真触发（计数 + 解锁 + toast）',
    clean.count === 5 && clean.unlocked === true && clean.toast === '素手通关',
    `state=${JSON.stringify(clean)}`,
  );

  /* ---------- PROG：关卡进程链路（质检官第二轮门禁追加用例） ---------- */

  // 进程链路要**从零开始**的进度（连清 3 关 → 9 星 → 解锁链 → 无尽锁定），
  // 且不能被前面用例污染（GAME/LSEL/HOLE/DUAL/CMB 已经清过一堆关）：
  // 清空全部存档键 → 重新导航（与 C3 段同一手法）。本段放在最后，
  // 清档不影响任何前面的用例；mouse / touch 两轮各自全新 profile，互不干扰。
  await evalJs(
    '["cut-half.progress.v1", "cut-half.endless.v1", "cut-half.achievements.v1", "cut-half.hints.v1"]'
      + '.forEach((k) => localStorage.removeItem(k))',
  );
  await send('Page.navigate', { url }, sessionId);
  for (let i = 0; i < 80; i += 1) {
    await sleep(250);
    try {
      if ((await evalJs('typeof cutHalf === "object" && !!cutHalf.renderer')) === true) break;
    } catch {
      /* 还没起来 */
    }
  }
  await sleep(600);

  /**
   * 选关场景：把某格（内容坐标）滚进可视区再点它。
   * 第 2 大关的格子（内容 y ≈ 680+）在 scrollY=0 时通常已可见 ——
   * 这里仍做防御性滚动（万一布局改动把格子挤到折叠线下）。
   */
  const tapLevelCell = async (levelId) => {
    const cell = JSON.parse(await evalJs(`JSON.stringify(cutHalf.renderer.levelSelectCellRect("${levelId}"))`));
    const scrollY = await evalJs('cutHalf.renderer.levelSelectScrollY');
    const top = cell.y + scrollY;
    const bottom = cell.y + cell.h + scrollY;
    if (bottom > 1150 || top < 200) {
      const need = bottom > 1150 ? bottom - 1150 : 200 - top;
      const a = await toViewport(360, 850);
      const b = await toViewport(360, 850 - need);
      await press(a.x, a.y);
      for (let i = 1; i <= 10; i += 1) {
        await move(a.x, a.y + ((b.y - a.y) * i) / 10);
        await sleep(20);
      }
      await release(b.x, b.y);
      await sleep(300);
    }
    const finalScrollY = await evalJs('cutHalf.renderer.levelSelectScrollY');
    await tapDesign(cell.x + cell.w / 2, cell.y + cell.h / 2 + finalScrollY);
  };

  // PROG-01 菜单 → 选关 → 点小关 1 → 一刀命中通关（全程真实指针）
  await tapDesign(360, 1034); // 主菜单「选关」
  await waitFor('cutHalf.renderer.isLevelSelectVisible === true');
  await tapLevelCell('mvp-rect-01');
  const progEnter = JSON.parse(
    await evalJs(
      'JSON.stringify({scene: cutHalf.renderer.currentScene, id: cutHalf.session.levelConfig.id, status: cutHalf.session.status})',
    ),
  );
  const progShape1 = JSON.parse(await evalJs('JSON.stringify(cutHalf.session.levelConfig.shape)'));
  await swipeHorizontal(progShape1.y + progShape1.height / 2);
  await waitFor('cutHalf.renderer.currentPanel === "clear"');
  check(
    'PROG-01',
    '菜单→选关→点小关 1 进入并一刀命中通关',
    progEnter.scene === 'game' &&
      progEnter.id === 'mvp-rect-01' &&
      progEnter.status === 'playing' &&
      (await evalJs('cutHalf.renderer.currentPanel')) === 'clear',
    `enter=${JSON.stringify(progEnter)} panel=${await evalJs('cutHalf.renderer.currentPanel')}`,
  );

  // PROG-02 通关面板「下一关」连续推进：小关 2 → 小关 3，都一刀命中
  const progChain = [];
  for (let step = 0; step < 2; step += 1) {
    await tapDesign(360, 670); // 通关面板「下一关 →」
    await waitFor('cutHalf.session.status === "playing"');
    progChain.push(await evalJs('cutHalf.session.levelConfig.id'));
    const shape = JSON.parse(await evalJs('JSON.stringify(cutHalf.session.levelConfig.shape)'));
    await swipeHorizontal(shape.y + shape.height / 2);
    await waitFor('cutHalf.renderer.currentPanel === "clear"');
  }
  check(
    'PROG-02',
    '通关面板「下一关」→ 小关 2 → 一刀命中 → 下一关 → 小关 3 → 一刀命中',
    progChain[0] === 'mvp-rect-02' &&
      progChain[1] === 'mvp-rect-03' &&
      (await evalJs('cutHalf.renderer.currentPanel')) === 'clear',
    `chain=${JSON.stringify(progChain)} panel=${await evalJs('cutHalf.renderer.currentPanel')}`,
  );

  // PROG-03 三星累计：3 关全一刀命中 = 9 星（core 进度的 totalStars 口径）
  const progStars = JSON.parse(
    await evalJs(
      'JSON.stringify((() => {'
        + ' const l = cutHalf.progress.levels;'
        + ' const ids = ["mvp-rect-01", "mvp-rect-02", "mvp-rect-03"];'
        + ' return {'
        + '   stars: ids.map((i) => (l[i] || {}).stars || 0),'
        + '   total: ids.reduce((s, i) => s + ((l[i] || {}).stars || 0), 0),'
        + '   cleared: ids.map((i) => !!((l[i] || {}).cleared)),'
        + '   firstCut: cutHalf.achievements.stats.firstCutClearLevels,'
        + ' };'
        + '})())',
    ),
  );
  check(
    'PROG-03',
    '三星累计：连清 3 关全一刀命中 = 9 星',
    progStars.total === 9 &&
      progStars.stars.every((s) => s === 3) &&
      progStars.cleared.every(Boolean) &&
      progStars.firstCut === 3,
    `stars=${JSON.stringify(progStars)}`,
  );

  // PROG-04 第 2 大关仍锁定（8 关制只清了 3 关）：点锁定格无反应；
  // 已清的三关在选关场景显示三星（选关侧的星数交叉验证）
  await tapDesign(360, 856); // 通关面板「← 主菜单」
  await waitFor('cutHalf.renderer.currentScene === "menu"');
  await tapDesign(360, 1034); // 「选关」
  await waitFor('cutHalf.renderer.isLevelSelectVisible === true');
  const progCells = JSON.parse(
    await evalJs(
      'JSON.stringify(cutHalf.renderer.levelSelectCells'
        + '.filter((c) => ["mvp-rect-01", "mvp-rect-02", "mvp-rect-03"].includes(c.id)))',
    ),
  );
  const ch2Cell = JSON.parse(
    await evalJs(
      'JSON.stringify(cutHalf.renderer.levelSelectCells.find((c) => c.id === "ch2-01-pentagon"))',
    ),
  );
  const beforeLock = await evalJs('cutHalf.session.levelConfig.id');
  await tapLevelCell('ch2-01-pentagon');
  const afterLock = JSON.parse(
    await evalJs(
      'JSON.stringify({scene: cutHalf.renderer.currentScene, id: cutHalf.session.levelConfig.id})',
    ),
  );
  check(
    'PROG-04',
    '第 2 大关仍锁定（8 关制只清 3 关）：锁定格点击无反应，已清三关显示三星',
    ch2Cell !== null &&
      ch2Cell.unlocked === false &&
      afterLock.scene === 'levelselect' &&
      afterLock.id === beforeLock &&
      progCells.length === 3 &&
      progCells.every((c) => c.stars === 3),
    `ch2=${JSON.stringify(ch2Cell)} after=${JSON.stringify(afterLock)} cells=${JSON.stringify(progCells)}`,
  );

  // PROG-05 无尽入口存在且未解锁（通关全部 40 关前锁定；不用 ?endless=1 调试路径）
  await tapDesign(102, 76); // 选关场景顶栏「← 返回」
  await waitFor('cutHalf.renderer.currentScene === "menu"');
  const endlessLocked = await evalJs('cutHalf.renderer.endlessUnlocked');
  const menuEndlessRect2 = JSON.parse(
    await evalJs('JSON.stringify(cutHalf.renderer.endlessMenuRect)'),
  );
  await tapDesign(menuEndlessRect2.x + menuEndlessRect2.w / 2, menuEndlessRect2.y + menuEndlessRect2.h / 2);
  await sleep(400);
  check(
    'PROG-05',
    '无尽入口存在且未解锁（点了一行提示，不进无尽场景）',
    endlessLocked === false &&
      (await evalJs('cutHalf.renderer.currentScene')) === 'menu' &&
      (await evalJs('cutHalf.renderer.isEndlessVisible')) === false,
    `unlocked=${endlessLocked} scene=${await evalJs('cutHalf.renderer.currentScene')}`,
  );

  ws.close();
  chrome.kill();
  return lines.map((l) => `[${mode}] ${l}`);
}

/* ------------------------------------------------- 移动端触摸轮（MOB 段） */

/**
 * 移动端触摸路径回归轮（阶段 2 P0：手机上「划不动」）。
 *
 * **独立浏览器 profile** + 移动端模拟（390×844 / dpr=3 / 触摸仿真）。
 *
 * 这一轮专门补既有 touch 轮**覆盖不到**的三件事 —— 既有 touch 轮只发
 * `Input.dispatchTouchEvent`，浏览器不会把手势判成滚动，于是**永远收不到
 * `pointercancel`**（这正是它当初 PASS 却没抓到真机 bug 的原因）：
 *
 *   1. **浏览器把手势判成滚动** → 浏览器收走指针流（`pointercancel`）
 *      —— 真机上「划了没反应」的成因；
 *   2. **合并事件**（一次 `pointermove` 携带多个 coalesced 采样点）
 *      —— 真机快速划时中间的点只在 `getCoalescedEvents()` 里；
 *   3. **contain 模式下的坐标换算**（画布上下沿附近落刀，验证 offset/scale）。
 *
 * 编号 MOB-01 ~ MOB-05，与 docs/qa/pointer-e2e-cases.md 一一对应。
 */
async function runMobileRound(url) {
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
  // 移动端模拟：390×844、dpr=3、触摸仿真（真实触摸 → 浏览器生成 pointer 事件）
  await send(
    'Emulation.setDeviceMetricsOverride',
    { ...MOBILE, screenWidth: MOBILE.width, screenHeight: MOBILE.height },
    sessionId,
  );
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 }, sessionId);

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
  const waitFor = async (predicateJs, timeoutMs = 12000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if ((await evalJs(predicateJs)) === true) return true;
      await sleep(120);
    }
    return (await evalJs(predicateJs)) === true;
  };

  const lines = [];
  const check = (caseId, name, ok, detail) => {
    lines.push(`${ok ? 'PASS' : 'FAIL'} | ${caseId} ${name} | ${detail}`);
  };

  /* ---- 页面内的指针事件计数（证明「浏览器有没有收走指针流」） ---- */
  const INSTRUMENT = `(() => {
    const c = { down: 0, move: 0, up: 0, cancel: 0 };
    window.__ptr = c;
    for (const t of ['pointerdown','pointermove','pointerup','pointercancel']) {
      window.addEventListener(t, () => { c[t.replace('pointer','')] += 1; }, true);
    }
  })();`;
  await send('Page.addScriptToEvaluateOnNewDocument', { source: INSTRUMENT }, sessionId);

  await send('Page.navigate', { url }, sessionId);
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
  await sleep(600);

  const toViewport = async (dx, dy) =>
    JSON.parse(
      await evalJs(`(() => {
        const pt = cutHalf.renderer.designToCanvas(${dx}, ${dy});
        const r = document.getElementById('game-canvas').getBoundingClientRect();
        return JSON.stringify({ x: pt.x + r.left, y: pt.y + r.top });
      })()`),
    );

  /* ---- 只发 touch 事件的三个手势原语 ---- */
  const touchStart = async (x, y) =>
    send(
      'Input.dispatchTouchEvent',
      { type: 'touchStart', touchPoints: [{ x, y, radiusX: 12, radiusY: 12, force: 1 }] },
      sessionId,
    );
  const touchMove = async (x, y) =>
    send(
      'Input.dispatchTouchEvent',
      { type: 'touchMove', touchPoints: [{ x, y, radiusX: 12, radiusY: 12, force: 1 }] },
      sessionId,
    );
  const touchEnd = async () => send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }, sessionId);
  /** 浏览器把手势收走（真机上 = 手势被判成滚动 / 系统打断）→ pointercancel + touchcancel */
  const touchCancel = async () =>
    send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] }, sessionId);

  /** 真实手指横扫一刀（只发 touch 事件） */
  const swipeTouch = async (designY, steps = 14, fromX = 10, toX = 600) => {
    const a = await toViewport(fromX, designY);
    const b = await toViewport(toX, designY);
    await touchStart(a.x, a.y);
    for (let i = 1; i <= steps; i += 1) {
      const t = i / steps;
      await touchMove(a.x + (b.x - a.x) * t, a.y);
      await sleep(22);
    }
    await touchEnd(b.x, b.y);
    await sleep(500);
  };

  /** 记录这一刀的采样点（设计稿坐标）与判定结果（换关后要重新订阅） */
  const watchStroke = async () => {
    await evalJs(`(() => {
      if (window.__unwatch) { window.__unwatch(); window.__unwatch = null; }
      window.__moves = [];
      window.__ended = [];
      const un1 = cutHalf.session.events.on('game:stroke-moved', (p) => { window.__moves.push({ x: p.x, y: p.y }); });
      const un2 = cutHalf.session.events.on('game:stroke-ended', (p) => { window.__ended.push(p.result); });
      window.__unwatch = () => { un1(); un2(); };
    })()`);
  };
  const strokeMoves = async () => JSON.parse(await evalJs('JSON.stringify(window.__moves || [])'));
  const strokeEnded = async () => JSON.parse(await evalJs('JSON.stringify(window.__ended || [])'));
  const ptrCounts = async () => JSON.parse(await evalJs('JSON.stringify(window.__ptr || {})'));

  /* ---------- MOB-01：移动端触摸路径真实滑一刀 → 出判定 / 切割效果 ---------- */

  await evalJs(`cutHalf.renderer.startLevelForTest('mvp-rect-01')`);
  await sleep(600);
  await watchStroke();
  const mobShape = JSON.parse(await evalJs('JSON.stringify(cutHalf.session.levelConfig.shape)'));
  const mobMidY = mobShape.y + mobShape.height / 2;
  await swipeTouch(mobMidY);
  await waitFor('cutHalf.renderer.currentPanel === "clear"', 5000);
  const mob01 = JSON.parse(
    await evalJs(`JSON.stringify({
      ended: window.__ended,
      moves: (window.__moves || []).length,
      panel: cutHalf.renderer.currentPanel,
      status: cutHalf.session.status,
      cuts: cutHalf.session.cutsThisRun,
    })`),
  );
  check(
    'MOB-01',
    '移动端触摸路径（390×844 / dpr=3 / 只发 touch 事件）真实滑一刀 → 出判定与切割',
    mob01.ended.length === 1 &&
      mob01.ended[0].kind === 'cut' &&
      mob01.ended[0].ratio === 50 &&
      mob01.ended[0].hit === true &&
      mob01.panel === 'clear' &&
      mob01.moves >= 3,
    `kind=${mob01.ended[0]?.kind} ratio=${mob01.ended[0]?.ratio} hit=${mob01.ended[0]?.hit} `
      + `panel=${mob01.panel} samples=${mob01.moves}`,
  );

  /* ---------- MOB-02：触摸中途被取消 → 不出刀 + 应用状态干净 ---------- */

  await evalJs(`cutHalf.session.restart()`);
  await sleep(400);
  await watchStroke();
  {
    const a = await toViewport(10, mobMidY);
    const b = await toViewport(600, mobMidY);
    await touchStart(a.x, a.y);
    for (let i = 1; i <= 5; i += 1) {
      await touchMove(a.x + (b.x - a.x) * (i / 14), a.y);
      await sleep(22);
    }
    // 浏览器把手势收走：pointercancel + touchcancel
    await touchCancel();
    await sleep(700);
  }
  const mob02 = JSON.parse(
    await evalJs(`JSON.stringify({
      ended: window.__ended,
      panel: cutHalf.renderer.currentPanel,
      status: cutHalf.session.status,
      knives: cutHalf.session.knives.remaining,
      cuts: cutHalf.session.cutsThisRun,
    })`),
  );
  check(
    'MOB-02a',
    '触摸中途被取消（pointercancel）→ 这一笔作废：不出刀、不耗刀',
    mob02.ended.length === 0 &&
      mob02.cuts === 0 &&
      mob02.knives === 3 &&
      mob02.panel === 'none',
    `ended=${mob02.ended.length} cuts=${mob02.cuts} knives=${mob02.knives} panel=${mob02.panel}`,
  );
  // 取消之后立刻再滑一刀：应用不能卡在「按着」，下一笔必须照常判定
  await watchStroke();
  await swipeTouch(mobMidY);
  await waitFor('cutHalf.renderer.currentPanel === "clear"', 5000);
  const mob02b = JSON.parse(
    await evalJs(`JSON.stringify({
      ended: window.__ended,
      panel: cutHalf.renderer.currentPanel,
      status: cutHalf.session.status,
    })`),
  );
  check(
    'MOB-02b',
    '取消后应用状态干净（没卡在「按着」）：状态回到 playing，下一刀还能正常切',
    mob02.status === 'playing' &&
      mob02b.ended.length === 1 &&
      mob02b.ended[0].kind === 'cut' &&
      mob02b.panel === 'clear',
    `取消后 status=${mob02.status}；再切一刀 kind=${mob02b.ended[0]?.kind} panel=${mob02b.panel}`,
  );

  /* ---------- MOB-03：合并事件（一次 move 携带多个 coalesced 点） ---------- */

  await evalJs(`cutHalf.session.restart()`);
  await sleep(400);
  await watchStroke();
  {
    const a = await toViewport(10, mobMidY);
    const b = await toViewport(600, mobMidY);
    // 合成一串 pointermove：每个 move 携带 5 个 coalesced 采样点
    await evalJs(`(() => {
      const canvas = document.getElementById('game-canvas');
      const down = new PointerEvent('pointerdown', { pointerId: 11, pointerType: 'touch', isPrimary: true,
        clientX: ${a.x}, clientY: ${a.y}, bubbles: true, cancelable: true });
      canvas.dispatchEvent(down);
      const steps = 8;
      for (let i = 1; i <= steps; i += 1) {
        const t = i / steps;
        const pts = [];
        for (let k = 0; k < 5; k += 1) {
          const tt = (i - 1 + (k + 1) / 5) / steps;
          pts.push(new PointerEvent('pointermove', { pointerId: 11, pointerType: 'touch', isPrimary: true,
            clientX: ${a.x} + (${b.x} - ${a.x}) * tt, clientY: ${a.y}, bubbles: true }));
        }
        const ev = new PointerEvent('pointermove', { pointerId: 11, pointerType: 'touch', isPrimary: true,
          clientX: ${a.x} + (${b.x} - ${a.x}) * t, clientY: ${a.y}, bubbles: true });
        Object.defineProperty(ev, 'getCoalescedEvents', { value: () => pts });
        window.dispatchEvent(ev);
      }
      const up = new PointerEvent('pointerup', { pointerId: 11, pointerType: 'touch', isPrimary: true,
        clientX: ${b.x}, clientY: ${a.y}, bubbles: true });
      window.dispatchEvent(up);
    })()`);
    await sleep(700);
  }
  const mob03 = JSON.parse(
    await evalJs(`JSON.stringify({
      ended: window.__ended,
      moves: (window.__moves || []).length,
      panel: cutHalf.renderer.currentPanel,
    })`),
  );
  check(
    'MOB-03',
    '快速滑（一次 move 携带多个 coalesced 点）→ 采样点被展开，切得动',
    mob03.moves >= 25 && mob03.ended.length === 1 && mob03.ended[0].kind === 'cut',
    `采样点=${mob03.moves}（派发的 pointermove 只有 8 个）kind=${mob03.ended[0]?.kind} `
      + `ratio=${mob03.ended[0]?.ratio} panel=${mob03.panel}`,
  );

  /* ---------- MOB-04：contain 模式下的坐标换算（上沿 / 下沿落刀） ---------- */

  await evalJs(`cutHalf.session.restart()`);
  await sleep(400);
  const coordCase = async (designY) => {
    await watchStroke();
    await swipeTouch(designY, 10, 40, 560);
    const moves = await strokeMoves();
    const ys = moves.map((m) => m.y);
    const xs = moves.map((m) => m.x);
    return {
      count: moves.length,
      avgY: ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : null,
      minY: ys.length ? Math.min(...ys) : null,
      maxY: ys.length ? Math.max(...ys) : null,
      minX: xs.length ? Math.min(...xs) : null,
      maxX: xs.length ? Math.max(...xs) : null,
    };
  };
  const coordTop = await coordCase(40);
  const coordBottom = await coordCase(1240);
  const near = (v, target, tol = 2) => v !== null && Math.abs(v - target) <= tol;
  check(
    'MOB-04',
    'contain 模式坐标换算：画布上沿 / 下沿附近落刀，判定坐标与设计坐标一致',
    near(coordTop.avgY, 40) && near(coordBottom.avgY, 1240) && coordTop.count >= 3 && coordBottom.count >= 3,
    `上沿: 采样 y=${coordTop.avgY}（设计 40，范围 ${coordTop.minY}~${coordTop.maxY}）`
      + ` / 下沿: 采样 y=${coordBottom.avgY}（设计 1240，范围 ${coordBottom.minY}~${coordBottom.maxY}）`,
  );

  /* ---------- MOB-05：浏览器把手势判成滚动（touch-action 失效）→ 仍切得动 ---------- */

  // 模拟「浏览器 / WebView 不认 touch-action:none」：把画布的 touch-action 改回 auto，
  // 浏览器就有权把手势判成滚动 → 收走指针流（pointercancel）。
  // 修好之后，平台层的 touchstart/touchmove preventDefault 会挡住滚动 → 不会收走。
  await evalJs(`(() => {
    const c = document.getElementById('game-canvas');
    c.style.touchAction = 'auto';
    document.body.style.touchAction = 'auto';
    document.documentElement.style.touchAction = 'auto';
  })()`);
  await evalJs(`cutHalf.session.restart()`);
  await sleep(400);
  await watchStroke();
  await evalJs('window.__ptr = { down: 0, move: 0, up: 0, cancel: 0 }'); // 计数从这一笔重新开始
  await swipeTouch(mobMidY);
  await waitFor('cutHalf.renderer.currentPanel === "clear"', 5000);
  const mob05 = JSON.parse(
    await evalJs(`JSON.stringify({
      ended: window.__ended,
      panel: cutHalf.renderer.currentPanel,
      ptr: window.__ptr,
    })`),
  );
  check(
    'MOB-05',
    '浏览器有权把手势判成滚动时（touch-action 失效）→ 手指滑动仍然切得动',
    mob05.ended.length === 1 && mob05.ended[0].kind === 'cut' && mob05.ended[0].hit === true,
    `kind=${mob05.ended[0]?.kind} ratio=${mob05.ended[0]?.ratio} hit=${mob05.ended[0]?.hit} `
      + `pointercancel=${mob05.ptr?.cancel}`,
  );

  /* ---------- MOB-06：指针流被整个吃掉 → 下一笔自愈，不卡住 ---------- */

  // 真机症状：「划一次之后就卡住了」—— 浏览器把指针流吃掉（既没 pointerup
  // 也没 pointercancel），那一笔永远停在「进行中」，后续每一笔的采样都追加到
  // 那一笔里（看得见刀痕，就是不切）。这里用合成 pointer 事件复现：
  //   pointerdown → 若干 pointermove → **什么都不发**（笔画画在「进行中」）
  await evalJs(`cutHalf.session.restart()`);
  await sleep(400);
  await watchStroke();
  {
    // 卡住的那一笔划在**另一个高度**（设计 y=200）：这样「残留点混进新一笔」
    // 会把拟合直线拉歪（判定就歪了），新旧实现的差别一眼可见
    const a = await toViewport(10, 200);
    const b = await toViewport(600, 200);
    await evalJs(`(() => {
      const canvas = document.getElementById('game-canvas');
      const down = new PointerEvent('pointerdown', { pointerId: 21, pointerType: 'touch', isPrimary: true,
        clientX: ${a.x}, clientY: ${a.y}, bubbles: true, cancelable: true });
      canvas.dispatchEvent(down);
      for (let i = 1; i <= 5; i += 1) {
        const t = i / 14;
        window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 21, pointerType: 'touch',
          isPrimary: true, clientX: ${a.x} + (${b.x} - ${a.x}) * t, clientY: ${a.y}, bubbles: true }));
      }
      // 故意不发 pointerup / pointercancel —— 指针流被吃掉
    })()`);
    await sleep(300);
  }
  const stuckState = JSON.parse(
    await evalJs(`JSON.stringify({ status: cutHalf.session.status, moves: (window.__moves || []).length })`),
  );
  check(
    'MOB-06a',
    '指针流被吃掉（既没 pointerup 也没 pointercancel）→ 那一笔停在「进行中」',
    stuckState.status === 'stroking',
    `status=${stuckState.status} samples=${stuckState.moves}`,
  );
  // 下一笔（新的 pointerdown）必须自愈：作废卡住的那一笔，重新开一笔
  await watchStroke();
  {
    const a = await toViewport(10, mobMidY);
    const b = await toViewport(600, mobMidY);
    await evalJs(`(() => {
      const canvas = document.getElementById('game-canvas');
      canvas.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 22, pointerType: 'touch',
        isPrimary: true, clientX: ${a.x}, clientY: ${a.y}, bubbles: true, cancelable: true }));
      for (let i = 1; i <= 10; i += 1) {
        const t = i / 14;
        window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 22, pointerType: 'touch',
          isPrimary: true, clientX: ${a.x} + (${b.x} - ${a.x}) * t, clientY: ${a.y}, bubbles: true }));
      }
      window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 22, pointerType: 'touch',
        isPrimary: true, clientX: ${b.x}, clientY: ${a.y}, bubbles: true }));
    })()`);
    await sleep(900);
  }
  const mob06 = JSON.parse(
    await evalJs(`JSON.stringify({
      ended: window.__ended,
      moves: (window.__moves || []).length,
      status: cutHalf.session.status,
      panel: cutHalf.renderer.currentPanel,
    })`),
  );
  check(
    'MOB-06b',
    '下一笔自愈：卡住的那一笔被作废，新的一笔正常判定（不再卡住）',
    mob06.ended.length === 1 &&
      mob06.ended[0].kind === 'cut' &&
      mob06.ended[0].hit === true &&
      mob06.moves >= 3 &&
      mob06.moves <= 12,
    `kind=${mob06.ended[0]?.kind} hit=${mob06.ended[0]?.hit} 新一笔的采样点=${mob06.moves}`
      + `（卡住那一笔的残留点没有混进来）`,
  );

  ws.close();
  chrome.kill();
  return lines.map((l) => `[mobile] ${l}`);
}

/* ------------------------------------------------- 贴图轮（TEX 段） */

/**
 * 贴图轮（阶段 2 贴图挂点线：美术方向变更「纯色卡片 + emoji」→「实物感贴图」）。
 *
 * 测三件事：
 *   TEX-01 有贴图时：贴图加载成功 + 进游戏 + 物体走**贴图模式**（不是纯色 + emoji）
 *   TEX-02 贴图模式下切一刀：判定与结算**照常**（切中 50% → 通关面板）
 *   TEX-03 贴图**缺文件**时：静默**降级**为纯色 + emoji，游戏照常能进能玩
 *
 * ## 这一轮为什么要动构建产物
 *
 * 运行时就是按 `data/textures.json` 这个**相对路径**拉清单的
 * （构建时复制进 `dist/data/`），所以这一轮临时改 `dist/` 里的两样东西：
 *   - `dist/data/textures.json`  —— 测试清单（形状 id → 贴图）
 *   - `dist/textures/test-*.png` —— 纯代码画的测试贴图（scripts/gen-textures.mjs）
 * 跑完**还原清单**（测试贴图是构建产物里的一次性文件，删掉即可）。
 *
 * 这样测的是**真实链路**（清单 → 预载 → 贴图精灵 → 判定轮廓遮罩 → 切开两半），
 * 不是「测试专用后门」。
 *
 * ⚠️ 这一轮**跑在最后**：前面的轮次必须保持出厂行为（清单为空 = 纯色 + emoji）。
 */
async function runTextureRound(url) {
  const { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const distDir = resolve('dist');
  if (!existsSync(distDir)) {
    console.log('[e2e] 跳过贴图轮：没有 dist/（先 npm run build）');
    return [];
  }

  /** 测试清单：形状 id → 贴图（第 1 关的 🍞 → 测试贴图） */
  const TEST_MANIFEST = {
    version: 1,
    base: 'textures/',
    note: 'e2e 测试清单（临时写进 dist/data/，跑完还原）',
    textures: {
      'emoji:🍞': { file: 'test-orange.png' },
      'emoji:🥒': { file: 'test-cucumber.png' },
      'shape:circle': { file: 'test-lemon.png' },
    },
  };
  /** 坏清单：贴图文件不存在 → 必须降级（不能崩、不能白屏） */
  const BROKEN_MANIFEST = {
    version: 1,
    base: 'textures/',
    note: 'e2e 坏清单（贴图文件不存在 → 降级）',
    textures: {
      'emoji:🍞': { file: 'no-such-texture.png' },
    },
  };

  const manifestPath = resolve(distDir, 'data/textures.json');
  const originalManifest = existsSync(manifestPath) ? readFileSync(manifestPath, 'utf8') : null;
  const { generateTextures } = await import('./gen-textures.mjs');
  mkdirSync(resolve(distDir, 'data'), { recursive: true });
  writeFileSync(manifestPath, JSON.stringify(TEST_MANIFEST, null, 2));
  generateTextures(resolve(distDir, 'textures'));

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
  const waitFor = async (predicateJs, timeoutMs = 12000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if ((await evalJs(predicateJs)) === true) return true;
      await sleep(120);
    }
    return (await evalJs(predicateJs)) === true;
  };

  const lines = [];
  const check = (caseId, name, ok, detail) => {
    lines.push(`${ok ? 'PASS' : 'FAIL'} | ${caseId} ${name} | ${detail}`);
  };

  /** 等页面起来（cutHalf 就绪） */
  const waitBoot = async () => {
    for (let i = 0; i < 80; i += 1) {
      await sleep(250);
      try {
        if ((await evalJs('typeof cutHalf === "object" && !!cutHalf.renderer')) === true) return true;
      } catch {
        /* 页面还没就绪 */
      }
    }
    return false;
  };

  const toViewport = async (dx, dy) =>
    JSON.parse(
      await evalJs(`(() => {
        const pt = cutHalf.renderer.designToCanvas(${dx}, ${dy});
        const r = document.getElementById('game-canvas').getBoundingClientRect();
        return JSON.stringify({ x: pt.x + r.left, y: pt.y + r.top });
      })()`),
    );

  /** 真实指针点一下（设计稿坐标） */
  const tapDesign = async (dx, dy) => {
    const p = await toViewport(dx, dy);
    await send(
      'Input.dispatchMouseEvent',
      { type: 'mouseMoved', x: p.x, y: p.y, button: 'none' },
      sessionId,
    );
    await send(
      'Input.dispatchMouseEvent',
      { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1, buttons: 1 },
      sessionId,
    );
    await sleep(60);
    await send(
      'Input.dispatchMouseEvent',
      { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 },
      sessionId,
    );
    await sleep(450);
  };

  /** 用真实指针在给定设计稿高度上横扫一刀 */
  const swipeHorizontal = async (designY) => {
    const shape = JSON.parse(await evalJs('JSON.stringify(cutHalf.session.levelConfig.shape)'));
    const a = await toViewport(10, designY);
    const b = await toViewport(shape.x + shape.width + 10, designY);
    await send(
      'Input.dispatchMouseEvent',
      { type: 'mouseMoved', x: a.x, y: a.y, button: 'none' },
      sessionId,
    );
    await send(
      'Input.dispatchMouseEvent',
      { type: 'mousePressed', x: a.x, y: a.y, button: 'left', clickCount: 1, buttons: 1 },
      sessionId,
    );
    const steps = 14;
    for (let i = 1; i <= steps; i += 1) {
      const t = i / steps;
      await send(
        'Input.dispatchMouseEvent',
        { type: 'mouseMoved', x: a.x + ((b.x - a.x) * t), y: a.y, button: 'left', buttons: 1 },
        sessionId,
      );
      await sleep(22);
    }
    await send(
      'Input.dispatchMouseEvent',
      { type: 'mouseReleased', x: b.x, y: b.y, button: 'left', clickCount: 1 },
      sessionId,
    );
  };

  try {
    await send('Page.navigate', { url }, sessionId);
    const booted = await waitBoot();
    if (!booted) {
      chrome.kill();
      throw new Error('贴图轮：页面没启动起来（cutHalf 未就绪）');
    }
    await sleep(400);

    // 贴图预载是异步的（游戏不等它）→ 等它结束
    const ready = await waitFor('cutHalf.renderer.texturesReady === true', 15000);
    const status = JSON.parse(await evalJs('JSON.stringify(cutHalf.renderer.textureStatus)'));

    // 进游戏（第 1 关 = mvp-rect-01，emoji 🍞 → 测试贴图）
    await tapDesign(360, 812);
    const inGame = JSON.parse(
      await evalJs(
        'JSON.stringify({scene: cutHalf.renderer.currentScene, status: cutHalf.session.status, modes: cutHalf.renderer.objectTextureModes, keys: cutHalf.renderer.objectTextureKeys})',
      ),
    );

    check(
      'TEX-01',
      '有贴图时：贴图加载成功 + 进游戏 + 物体走贴图模式（不是纯色 + emoji）',
      ready === true &&
        status.manifestLoaded === true &&
        status.loaded >= 1 &&
        inGame.scene === 'game' &&
        Array.isArray(inGame.modes) &&
        inGame.modes.length > 0 &&
        inGame.modes.every((m) => m === 'sprite'),
      `ready=${ready} status=${JSON.stringify(status)} scene=${inGame.scene} modes=${JSON.stringify(inGame.modes)} keys=${JSON.stringify(inGame.keys)}`,
    );

    // 贴图模式下切一刀：判定与结算照常
    const shapeInfo = JSON.parse(await evalJs('JSON.stringify(cutHalf.session.levelConfig.shape)'));
    const midY = shapeInfo.y + shapeInfo.height / 2;
    await swipeHorizontal(midY);
    await waitFor('cutHalf.renderer.currentPanel === "clear"');
    const cutInfo = JSON.parse(
      await evalJs(
        'JSON.stringify({panel: cutHalf.renderer.currentPanel, status: cutHalf.session.status, texts: cutHalf.renderer.panelTexts})',
      ),
    );
    check(
      'TEX-02',
      '贴图模式下切一刀：判定照常（切中 50% → 通关面板打开）',
      cutInfo.panel === 'clear' &&
        cutInfo.status === 'cleared' &&
        cutInfo.texts.some((t) => t === '50%') &&
        cutInfo.texts.some((t) => /完美/.test(t)),
      `panel=${cutInfo.panel} status=${cutInfo.status} texts=${JSON.stringify(cutInfo.texts)}`,
    );

    // 缺贴图 → 降级：清单里的文件不存在 → 物体回落到纯色 + emoji，游戏照常
    writeFileSync(manifestPath, JSON.stringify(BROKEN_MANIFEST, null, 2));
    await send('Page.reload', { ignoreCache: true }, sessionId);
    const rebooted = await waitBoot();
    await sleep(400);
    const degradedReady = rebooted
      ? await waitFor('cutHalf.renderer.texturesReady === true', 15000)
      : false;
    const degradedStatus = rebooted
      ? JSON.parse(await evalJs('JSON.stringify(cutHalf.renderer.textureStatus)'))
      : { loaded: -1, failed: -1 };
    await tapDesign(360, 812);
    const degraded = JSON.parse(
      await evalJs(
        'JSON.stringify({scene: cutHalf.renderer.currentScene, hasShape: cutHalf.renderer.hasShapeVisible(), modes: cutHalf.renderer.objectTextureModes})',
      ),
    );
    check(
      'TEX-03',
      '贴图缺文件：静默降级为纯色 + emoji（不崩、能进游戏）',
      rebooted === true &&
        degradedReady === true &&
        degradedStatus.failed >= 1 &&
        degraded.scene === 'game' &&
        degraded.hasShape === true &&
        Array.isArray(degraded.modes) &&
        degraded.modes.length > 0 &&
        degraded.modes.every((m) => m === 'color'),
      `rebooted=${rebooted} status=${JSON.stringify(degradedStatus)} scene=${degraded.scene} hasShape=${degraded.hasShape} modes=${JSON.stringify(degraded.modes)}`,
    );
  } finally {
    // 还原清单（构建产物里的出厂清单）
    if (originalManifest === null) rmSync(manifestPath, { force: true });
    else writeFileSync(manifestPath, originalManifest);
    // 测试贴图是一次性文件（纯代码生成，不入 git）
    for (const name of ['test-orange.png', 'test-lemon.png', 'test-cucumber.png', 'test-grid.png']) {
      rmSync(resolve(distDir, 'textures', name), { force: true });
    }
    ws.close();
    chrome.kill();
  }

  return lines.map((l) => `[texture] ${l}`);
}

/* ------------------------------------------------- PWA 轮（PWA 段） */

/**
 * PWA 轮（可安装化 + 离线 + 旧 chunk 失效）。
 *
 * **独立静态服务 + 独立浏览器 profile**：Service Worker 的注册是「按源」的，
 * 独立端口 = 独立源 → 这一轮的 SW 不会影响 mouse / touch 两轮。
 *
 * 覆盖：
 *   · PWA-01 manifest 字段正确（相对 start_url / scope）
 *   · PWA-02 图标可达且尺寸正确（读 PNG 的 IHDR）
 *   · PWA-03 Service Worker 注册并激活
 *   · PWA-04 断网后仍能启动并玩（离线首屏 + 核心代码在缓存里）
 *   · PWA-05 旧 chunk 失效：版本更新后旧缓存被清掉、缓存里没有服务器已删除的文件
 */
async function runPwaRound() {
  const { readFileSync } = await import('node:fs');
  const { join } = await import('node:path');

  /* --- 服务端钩子：把 sw.js + index.html 换成「另一个版本」，用来模拟一次发布 --- */
  let swVariant = null;
  const { server, url } = await startStaticServer('dist', {
    mutate: (path) => {
      if (!swVariant) return null;
      if (path === '/sw.js') {
        const original = readFileSync(join(process.cwd(), 'dist', 'sw.js'), 'utf8');
        return original.replace(/const VERSION = '[^']*';/, `const VERSION = '${swVariant}';`);
      }
      if (path === '/index.html') {
        // 新版本的 html 会用**新的注册 URL**（sw.js?v=新版本号）→ 浏览器必定重装
        const original = readFileSync(join(process.cwd(), 'dist', 'index.html'), 'utf8');
        return original.replace(/var raw = '[^']*';/, `var raw = '${swVariant}';`);
      }
      return null;
    },
  });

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
  await send('Network.enable', {}, sessionId);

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
  const waitFor = async (predicateJs, timeoutMs = 20000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if ((await evalJs(predicateJs)) === true) return true;
      await sleep(150);
    }
    return (await evalJs(predicateJs)) === true;
  };

  const lines = [];
  const check = (caseId, name, ok, detail) => {
    lines.push(`${ok ? 'PASS' : 'FAIL'} | ${caseId} ${name} | ${detail}`);
  };

  /* ---------- PWA-01：manifest 可达且字段正确 ---------- */

  const manifestRes = await fetch(`${url}manifest.webmanifest`);
  const manifestText = await manifestRes.text();
  let manifest = null;
  try {
    manifest = JSON.parse(manifestText);
  } catch {
    manifest = null;
  }
  const iconList = manifest?.icons ?? [];
  check(
    'PWA-01',
    'manifest 可达且字段正确（相对 start_url / scope、standalone、portrait、主题色）',
    manifestRes.status === 200 &&
      manifest !== null &&
      manifest.name === '切得刚刚好' &&
      manifest.short_name === '切得刚刚好' &&
      manifest.start_url === './' &&
      manifest.scope === './' &&
      manifest.display === 'standalone' &&
      manifest.orientation === 'portrait' &&
      manifest.background_color === '#FFF8F0' &&
      manifest.theme_color === '#FF7F50' &&
      iconList.some((i) => i.sizes === '192x192') &&
      iconList.some((i) => i.sizes === '512x512') &&
      iconList.some((i) => i.purpose === 'maskable'),
    `status=${manifestRes.status} name=${manifest?.name} start_url=${manifest?.start_url} `
      + `scope=${manifest?.scope} display=${manifest?.display} icons=${iconList.length}`,
  );

  /* ---------- PWA-02：图标可达且尺寸正确 ---------- */

  const iconSizes = {};
  for (const icon of iconList) {
    const res = await fetch(new URL(icon.src, url).href);
    if (res.status !== 200) {
      iconSizes[icon.src] = `HTTP ${res.status}`;
      continue;
    }
    const buf = Buffer.from(await res.arrayBuffer());
    // PNG IHDR：宽在 16..19，高在 20..23
    const w = buf.readUInt32BE(16);
    const h = buf.readUInt32BE(20);
    iconSizes[icon.src] = `${w}x${h}`;
  }
  const sizeOk = (src, expect) => iconSizes[src] === expect;
  check(
    'PWA-02',
    '图标全部 200 且尺寸正确（192 / 512 / maskable 512 / apple-touch 180）',
    sizeOk('./icons/icon-192.png', '192x192') &&
      sizeOk('./icons/icon-512.png', '512x512') &&
      sizeOk('./icons/icon-maskable-512.png', '512x512') &&
      sizeOk('./icons/apple-touch-icon.png', '180x180'),
    JSON.stringify(iconSizes),
  );

  /* ---------- PWA-03：Service Worker 注册并激活 ---------- */

  await send('Page.navigate', { url }, sessionId);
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
    server.close();
    throw new Error('页面没启动起来（cutHalf 未就绪）');
  }
  await sleep(600);

  const swReady = await waitFor(
    `(async () => {
      if (!('serviceWorker' in navigator)) return false;
      const reg = await navigator.serviceWorker.ready;
      return !!(reg && reg.active);
    })()`,
    20000,
  );
  const swState = JSON.parse(
    await evalJs(`(async () => JSON.stringify(await (async () => {
      if (!('serviceWorker' in navigator)) return { supported: false };
      const reg = await navigator.serviceWorker.getRegistration();
      return {
        supported: true,
        active: !!(reg && reg.active),
        state: reg && reg.active ? reg.active.state : (reg && reg.installing ? reg.installing.state : 'none'),
        scriptURL: reg && reg.active ? reg.active.scriptURL : '',
        controlled: !!navigator.serviceWorker.controller,
        caches: await caches.keys(),
      };
    })()))()`),
  );
  check(
    'PWA-03',
    'Service Worker 注册成功并进入 activated（缓存名带版本号）',
    swReady &&
      swState.supported === true &&
      swState.active === true &&
      swState.state === 'activated' &&
      /\?v=[0-9a-f]{6,}/.test(swState.scriptURL) &&
      swState.caches.length === 1 &&
      swState.caches[0].startsWith('cut-half-'),
    `state=${swState.state} scriptURL=${swState.scriptURL} controlled=${swState.controlled} `
      + `caches=${JSON.stringify(swState.caches)}`,
  );

  /* ---------- PWA-05a：缓存里没有服务器上已经删掉的文件（= 没有旧 chunk） ---------- */

  const stale = JSON.parse(
    await evalJs(`(async () => JSON.stringify(await (async () => {
      const names = await caches.keys();
      const cache = await caches.open(names[0]);
      const requests = await cache.keys();
      const out = [];
      for (const r of requests) {
        const res = await fetch(r.url, { cache: 'no-store' });
        if (!res.ok) out.push({ url: r.url, status: res.status });
      }
      return { names, total: requests.length, stale: out };
    })()))()`),
  );
  check(
    'PWA-05a',
    '缓存里没有服务器上已失效的文件（旧 chunk 不会留在缓存里被继续使用）',
    stale.total > 0 && stale.stale.length === 0,
    `缓存条目=${stale.total} 其中服务器已 404 的=${stale.stale.length} ${JSON.stringify(stale.stale)}`,
  );

  /* ---------- PWA-04：断网后仍能启动并玩 ---------- */

  // 等缓存把核心资源都收进来
  const cachedOk = await waitFor(
    `(async () => {
      const names = await caches.keys();
      if (!names.length) return false;
      const cache = await caches.open(names[0]);
      const keys = await cache.keys();
      return keys.length >= 5;
    })()`,
    20000,
  );
  // 断网（CDP 网络条件）→ 带 ignoreCache 重新加载（绕过 HTTP 缓存，只可能由 SW 供给）
  await send('Network.emulateNetworkConditions', {
    offline: true,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  }, sessionId);
  await send('Page.reload', { ignoreCache: true }, sessionId);
  let offlineBooted = false;
  for (let i = 0; i < 80 && !offlineBooted; i += 1) {
    await sleep(250);
    try {
      offlineBooted =
        (await evalJs('typeof cutHalf === "object" && !!cutHalf.renderer')) === true;
    } catch {
      /* 还没起来 */
    }
  }
  await sleep(600);
  const offlineBoot = JSON.parse(
    await evalJs(`JSON.stringify({
      scene: typeof cutHalf === 'object' ? cutHalf.renderer.currentScene : null,
      hasRenderer: typeof cutHalf === 'object' && !!cutHalf.renderer,
    })`),
  );
  // 断网状态下真的玩一刀（真实指针）
  let offlineCut = { kind: null };
  let offlineScene = null;
  if (offlineBoot.hasRenderer) {
    const toViewport = async (dx, dy) =>
      JSON.parse(
        await evalJs(`(() => {
          const pt = cutHalf.renderer.designToCanvas(${dx}, ${dy});
          const r = document.getElementById('game-canvas').getBoundingClientRect();
          return JSON.stringify({ x: pt.x + r.left, y: pt.y + r.top });
        })()`),
      );
    await evalJs(`cutHalf.renderer.startLevelForTest('mvp-rect-01')`);
    await sleep(600);
    offlineScene = await evalJs('cutHalf.renderer.currentScene');
    await evalJs(`(() => {
      window.__offlineEnded = [];
      cutHalf.session.events.on('game:stroke-ended', (p) => { window.__offlineEnded.push(p.result); });
    })()`);
    const shape = JSON.parse(await evalJs('JSON.stringify(cutHalf.session.levelConfig.shape)'));
    const midY = shape.y + shape.height / 2;
    const a = await toViewport(10, midY);
    const b = await toViewport(shape.x + shape.width + 10, midY);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x, y: a.y, button: 'none' }, sessionId);
    await send(
      'Input.dispatchMouseEvent',
      { type: 'mousePressed', x: a.x, y: a.y, button: 'left', clickCount: 1, buttons: 1 },
      sessionId,
    );
    for (let i = 1; i <= 14; i += 1) {
      const t = i / 14;
      await send(
        'Input.dispatchMouseEvent',
        { type: 'mouseMoved', x: a.x + (b.x - a.x) * t, y: a.y, button: 'left', buttons: 1 },
        sessionId,
      );
      await sleep(22);
    }
    await send(
      'Input.dispatchMouseEvent',
      { type: 'mouseReleased', x: b.x, y: b.y, button: 'left', clickCount: 1 },
      sessionId,
    );
    await sleep(700);
    const ended = JSON.parse(await evalJs('JSON.stringify(window.__offlineEnded || [])'));
    offlineCut = ended[0] ?? { kind: null };
  }
  check(
    'PWA-04',
    '断网后仍能启动并玩（离线首屏 + 核心代码在缓存里 + 能切一刀）',
    cachedOk &&
      offlineBooted &&
      offlineBoot.hasRenderer === true &&
      offlineBoot.scene === 'menu' &&
      offlineScene === 'game' &&
      offlineCut.kind === 'cut' &&
      offlineCut.ratio === 50,
    `缓存就绪=${cachedOk} 启动=${offlineBooted} 首屏scene=${offlineBoot.scene} `
      + `进游戏scene=${offlineScene} 离线切刀 kind=${offlineCut.kind} ratio=${offlineCut.ratio}`,
  );

  /* ---------- PWA-05b：版本更新后旧缓存被清掉 ---------- */

  // 恢复网络
  await send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  }, sessionId);
  // 造一个「上个版本」的假缓存（模拟主人手机上留着旧 bundle 的情况）
  await evalJs(`(async () => {
    const old = await caches.open('cut-half-zzz-oldversion');
    await old.put('./assets/index-STALE.js', new Response('stale chunk'));
    await old.put('./index.html', new Response('<html>stale</html>'));
    return true;
  })()`);
  const beforeUpdate = JSON.parse(
    await evalJs('(async () => JSON.stringify(await caches.keys()))()'),
  );
  // 服务端换一份 sw.js（版本号不同 → 字节不同 → 浏览器必定重装）
  swVariant = 'updated001';
  await send('Page.reload', { ignoreCache: true }, sessionId);
  for (let i = 0; i < 80; i += 1) {
    await sleep(250);
    try {
      if ((await evalJs('typeof cutHalf === "object" && !!cutHalf.renderer')) === true) break;
    } catch {
      /* 等 */
    }
  }
  const afterUpdate = JSON.parse(
    await evalJs(`(async () => JSON.stringify(await (async () => {
      const reg = await navigator.serviceWorker.ready;
      // 等新 SW 接管并清缓存
      for (let i = 0; i < 60; i += 1) {
        const names = await caches.keys();
        if (names.length === 1 && names[0].includes('updated001')) {
          return { names, scriptURL: reg.active ? reg.active.scriptURL : '', waited: i };
        }
        await new Promise((r) => setTimeout(r, 200));
      }
      return { names: await caches.keys(), scriptURL: reg.active ? reg.active.scriptURL : '', waited: -1 };
    })()))()`),
  );
  check(
    'PWA-05b',
    '版本更新后：旧版本缓存被清掉（只剩新版本的缓存）',
    beforeUpdate.length >= 2 &&
      beforeUpdate.includes('cut-half-zzz-oldversion') &&
      afterUpdate.names.length === 1 &&
      afterUpdate.names[0] === 'cut-half-updated001',
    `更新前缓存=${JSON.stringify(beforeUpdate)} 更新后缓存=${JSON.stringify(afterUpdate.names)}`,
  );

  ws.close();
  chrome.kill();
  server.close();
  return lines.map((l) => `[pwa] ${l}`);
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
all.push(...(await runMobileRound(baseUrl)));
all.push(...(await runPwaRound()));
// 贴图轮跑在最后：它会临时改 dist/ 里的清单与测试贴图（跑完还原）
all.push(...(await runTextureRound(baseUrl)));
ownServer?.server.close();

for (const l of all) console.log(l);
const passed = all.every((l) => l.includes('PASS |'));
console.log(`RESULT | ${passed ? 'ALL PASS' : 'HAS FAILURE'}`);
if (!passed) process.exit(1);
