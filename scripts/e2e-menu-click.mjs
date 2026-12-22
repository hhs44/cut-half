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

  // DUAL-01 双切关（并排两块方糖）水平中轴一刀 → 两个物体都 50% → 通关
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
const passed = all.every((l) => l.includes('PASS |'));
console.log(`RESULT | ${passed ? 'ALL PASS' : 'HAS FAILURE'}`);
if (!passed) process.exit(1);
