/**
 * 在抖音开发者工具的模拟器里，用 CDP 模拟触摸，驱动游戏走一遍
 * 「拖线 → 切」的完整流程，然后读回 core 的状态。
 *
 * 这是 tt 容器侧的端到端验证（浏览器侧的等价物是 src/autotest.ts）。
 *
 * 用法：node scripts/ide-play.mjs [port]
 */

const port = process.argv[2] ?? '8473';

const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const host = list.find((t) => (t.title || '').includes('MiniApp Webview'));
if (!host) {
  console.error('[play] 没找到 MiniApp Webview');
  process.exit(1);
}

const ws = new WebSocket(host.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const contexts = [];

const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const msgId = ++id;
    pending.set(msgId, { resolve, reject });
    ws.send(JSON.stringify({ id: msgId, method, params }));
  });

ws.addEventListener('message', (e) => {
  const d = JSON.parse(e.data);
  if (d.id && pending.has(d.id)) {
    const { resolve, reject } = pending.get(d.id);
    pending.delete(d.id);
    d.error ? reject(new Error(JSON.stringify(d.error))) : resolve(d.result);
    return;
  }
  if (d.method === 'Runtime.executionContextCreated') contexts.push(d.params.context);
});
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
await send('Runtime.enable');
await new Promise((r) => setTimeout(r, 1200));

const gameCtx = contexts.find((c) => c.auxData?.isDefault !== undefined) ?? contexts[0];
let gameContextId = null;
for (const c of contexts) {
  try {
    const p = await send('Runtime.evaluate', {
      expression: 'typeof cutHalf',
      contextId: c.id,
      returnByValue: true,
    });
    if (p?.result?.value === 'object') {
      gameContextId = c.id;
      break;
    }
  } catch {
    /* skip */
  }
}
if (gameContextId === null) {
  console.error('[play] 游戏没在跑（找不到 cutHalf 全局）');
  process.exit(1);
}
console.log('[play] 找到游戏上下文');

const evalInGame = async (expression) => {
  const res = await send('Runtime.evaluate', { expression, contextId: gameContextId, returnByValue: true });
  return res?.result?.value;
};

// 读屏幕信息，算设计稿 → 逻辑像素 的映射
const info = await evalInGame(
  'JSON.stringify({screen: cutHalf.platform.screen, cutY: cutHalf.session.cutY, shape: cutHalf.session.levelConfig.shape, status: cutHalf.session.status})',
);
const { screen, shape } = JSON.parse(info);
console.log(`[play] 屏幕：${screen.width}x${screen.height}@${screen.pixelRatio}`);

// fit=width：scale = (windowWidth*pixelRatio)/720
const scale = (screen.width * screen.pixelRatio) / 720;
const offsetY = (screen.height * screen.pixelRatio - 1280 * scale) / 2;
const toLogical = (dx, dy) => ({
  x: (dx * scale) / screen.pixelRatio,
  y: (dy * scale + offsetY) / screen.pixelRatio,
});

const tap = async (dx, dy) => {
  const p = toLogical(dx, dy);
  const base = { x: p.x, y: p.y, button: 'left', clickCount: 1 };
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...base });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...base });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...base });
};

const drag = async (from, to, steps = 6) => {
  const a = toLogical(...from);
  const b = toLogical(...to);
  const start = { x: a.x, y: a.y, button: 'left', clickCount: 1 };
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...start });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...start });
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    await send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    });
    await new Promise((r) => setTimeout(r, 60));
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...{ x: b.x, y: b.y, button: 'left', clickCount: 1 } });
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const midX = shape.x + shape.width / 2;
const middleY = shape.y + shape.height / 2;

const lines = [];
const check = (name, ok, detail) => {
  lines.push(`${ok ? 'PASS' : 'FAIL'} | ${name} | ${detail}`);
};

// 1) 拖到中间
await drag([midX, shape.y + shape.height], [midX, middleY]);
await sleep(400);
let st = JSON.parse(await evalInGame('JSON.stringify({ratio: cutHalf.session.ratio, cutY: cutHalf.session.cutY})'));
check('拖到中间 → 比例 50', st.ratio === 50, `ratio=${st.ratio}`);
check('切割线落在物体中线', st.cutY === middleY, `cutY=${st.cutY} 中线=${middleY}`);

// 2) 点切
await tap(360, 1186);
await sleep(2500);
st = JSON.parse(
  await evalInGame('JSON.stringify({status: cutHalf.session.status, knives: cutHalf.session.knives.remaining, countdown: cutHalf.session.countdown})'),
);
check('切到 50% → 通关', st.status === 'cleared', `status=${st.status}`);
check('通关不消耗刀数', st.knives === 3, `knives=${st.knives}`);

console.log(lines.join('\n'));
console.log(`RESULT | ${lines.every((l) => l.startsWith('PASS')) ? 'ALL PASS' : 'HAS FAILURE'}`);
ws.close();
