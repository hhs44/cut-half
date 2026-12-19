/**
 * 在 tt 模拟器里真实驱动一次挥刀（CDP Input → 模拟器 iframe），
 * 验证阶段 1 的交互在 tt 容器里可玩。
 *
 * 用法：node scripts/ide-play-stage1.mjs [port]
 */

const port = process.argv[2] ?? '8050';

const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
const browserWs = new WebSocket(version.webSocketDebuggerUrl);

let id = 0;
const pending = new Map();
const send = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    const msgId = ++id;
    pending.set(msgId, { resolve, reject });
    browserWs.send(JSON.stringify({ id: msgId, method, params, ...(sessionId ? { sessionId } : {}) }));
  });

browserWs.addEventListener('message', (e) => {
  const d = JSON.parse(e.data);
  if (d.id && pending.has(d.id)) {
    const { resolve, reject } = pending.get(d.id);
    pending.delete(d.id);
    d.error ? reject(new Error(JSON.stringify(d.error))) : resolve(d.result);
  }
});

await new Promise((r) => browserWs.addEventListener('open', r, { once: true }));

const { targetInfos } = await send('Target.getTargets');
const candidates = targetInfos.filter((t) => ['webview', 'iframe', 'page'].includes(t.type));
console.log('[play-tt] 候选目标：');
for (const t of candidates) console.log(`  - [${t.type}] ${(t.title || '').slice(0, 30)} ${t.url.slice(0, 70)}`);

let session = null;
for (const t of candidates) {
  try {
    const { sessionId } = await send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
    await send('Runtime.enable', {}, sessionId);
    const probe = await send('Runtime.evaluate', { expression: 'typeof cutHalf', returnByValue: true }, sessionId);
    if (probe?.result?.value === 'object') {
      session = sessionId;
      console.log(`[play-tt] 游戏在 [${t.type}] 里`);
      break;
    }
    await send('Runtime.disable', {}, sessionId).catch(() => undefined);
  } catch (err) {
    console.log(`[play-tt] 目标不可用：${String(err.message).slice(0, 100)}`);
  }
}
if (!session) {
  console.error('[play-tt] 没找到游戏上下文');
  process.exit(1);
}

const evalInGame = async (expression) => {
  const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, session);
  if (res.exceptionDetails) throw new Error(JSON.stringify(res.exceptionDetails).slice(0, 300));
  return res.result?.value;
};
const input = (type, x, y, extra = {}) =>
  send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...extra }, session);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const info = JSON.parse(
  await evalInGame(
    'JSON.stringify({screen: cutHalf.platform.screen, shape: cutHalf.session.levelConfig.shape, status: cutHalf.session.status})',
  ),
);
const { screen, shape } = info;
console.log(`[play-tt] 屏幕 ${screen.width}x${screen.height}@${screen.pixelRatio} status=${info.status}`);

const scale = (screen.width * screen.pixelRatio) / 720;
const offsetY = (screen.height * screen.pixelRatio - 1280 * scale) / 2;
const toLogical = (dx, dy) => ({
  x: Math.round((dx * scale) / screen.pixelRatio),
  y: Math.round((dy * scale + offsetY) / screen.pixelRatio),
});

const swipe = async (x1, y1, x2, y2, steps = 12) => {
  const a = toLogical(x1, y1);
  const b = toLogical(x2, y2);
  await input('mouseMoved', a.x, a.y);
  await input('mousePressed', a.x, a.y);
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    await input('mouseMoved', Math.round(a.x + (b.x - a.x) * t), Math.round(a.y + (b.y - a.y) * t), { buttons: 1 });
    await sleep(60);
  }
  await input('mouseReleased', b.x, b.y);
};

// 1) 点「开始游戏」
{
  const p = toLogical(360, 812);
  await input('mouseMoved', p.x, p.y);
  await input('mousePressed', p.x, p.y);
  await input('mouseReleased', p.x, p.y);
  await sleep(1200);
}
let st = await evalInGame('cutHalf.session.status');
console.log(`[play-tt] 点开始后 status=${st}`);
if (st !== 'playing') {
  console.error('[play-tt] 没进游戏场景');
  process.exit(1);
}

// 2) 挥一刀切正中
const cy = shape.y + shape.height / 2;
await swipe(20, cy, 700, cy);
await sleep(2500);
st = await evalInGame('cutHalf.session.status');
const knives = await evalInGame('cutHalf.session.knives.remaining');
console.log(`[play-tt] 水平挥刀后 status=${st} knives=${knives}`);

// 3) 再来一局，挥一刀切偏
await evalInGame('cutHalf.session.restart()');
await sleep(400);
await swipe(20, shape.y + shape.height * 0.25, 700, shape.y + shape.height * 0.25);
await sleep(2500);
st = await evalInGame('cutHalf.session.status');
const ratio = await evalInGame('cutHalf.session.lastRatio');
console.log(`[play-tt] 切偏后 status=${st} ratio=${ratio}`);

console.log('[play-tt] 完成');
browserWs.close();
