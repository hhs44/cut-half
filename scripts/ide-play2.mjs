/**
 * 在 tt 容器（模拟器）里驱动游戏：通过 CDP 的 Target.attachToTarget
 * 挂到游戏所在的 iframe 目标上，模拟触摸拖线 + 点切，再读回 core 状态。
 *
 * 用法：node scripts/ide-play2.mjs [port]
 */

const port = process.argv[2] ?? '8473';

const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
const browserWs = new WebSocket(version.webSocketDebuggerUrl);

let id = 0;
const pending = new Map();
const events = [];

const send = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    const msgId = ++id;
    pending.set(msgId, { resolve, reject });
    wsSend({ id: msgId, method, params, ...(sessionId ? { sessionId } : {}) });
  });

const wsSend = (obj) => browserWs.send(JSON.stringify(obj));

browserWs.addEventListener('message', (e) => {
  const d = JSON.parse(e.data);
  if (d.id && pending.has(d.id)) {
    const { resolve, reject } = pending.get(d.id);
    pending.delete(d.id);
    d.error ? reject(new Error(JSON.stringify(d.error))) : resolve(d.result);
    return;
  }
  events.push(d);
});

await new Promise((r) => browserWs.addEventListener('open', r, { once: true }));

// 找到游戏所在的 iframe / page 目标
const { targetInfos } = await send('Target.getTargets');
const candidates = targetInfos.filter((t) => t.attached === false || true);
console.log('[play2] 候选目标：');
for (const t of candidates) console.log(`  - [${t.type}] ${t.title} ${t.url.slice(0, 90)}`);

let gameSession = null;
for (const t of candidates) {
  try {
    const { sessionId } = await send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
    await send('Runtime.enable', {}, sessionId);
    const probe = await send('Runtime.evaluate', {
      expression: 'typeof cutHalf',
      returnByValue: true,
    }, sessionId);
    if (probe?.result?.value === 'object') {
      gameSession = sessionId;
      console.log(`[play2] 游戏在 [${t.type}] 里`);
      break;
    }
  } catch (err) {
    console.log(`[play2] 目标不可用：${err.message.slice(0, 120)}`);
  }
}
if (!gameSession) {
  console.error('[play2] 没找到游戏');
  process.exit(1);
}

const evalInGame = async (expression) => {
  const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, gameSession);
  if (res.exceptionDetails) throw new Error(JSON.stringify(res.exceptionDetails).slice(0, 300));
  return res.result?.value;
};

const input = async (type, x, y, extra = {}) =>
  send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...extra }, gameSession);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const info = JSON.parse(
  await evalInGame(
    'JSON.stringify({screen: cutHalf.platform.screen, shape: cutHalf.session.levelConfig.shape, cutY: cutHalf.session.cutY, status: cutHalf.session.status})',
  ),
);
const { screen, shape } = info;
console.log(`[play2] 屏幕 ${screen.width}x${screen.height}@${screen.pixelRatio}，初始 cutY=${info.cutY}`);

// fit=width：canvas 宽 = windowWidth × pixelRatio
const scale = (screen.width * screen.pixelRatio) / 720;
const offsetY = (screen.height * screen.pixelRatio - 1280 * scale) / 2;
const toLogical = (dx, dy) => ({
  x: Math.round((dx * scale) / screen.pixelRatio),
  y: Math.round((dy * scale + offsetY) / screen.pixelRatio),
});

const midX = shape.x + shape.width / 2;
const middleY = shape.y + shape.height / 2;
const lines = [];
const check = (name, ok, detail) => lines.push(`${ok ? 'PASS' : 'FAIL'} | ${name} | ${detail}`);

// 1) 拖切割线到正中间
{
  const a = toLogical(midX, shape.y + shape.height);
  const b = toLogical(midX, middleY);
  await input('mouseMoved', a.x, a.y);
  await input('mousePressed', a.x, a.y);
  for (let i = 1; i <= 8; i += 1) {
    const t = i / 8;
    await input('mouseMoved', Math.round(a.x + (b.x - a.x) * t), Math.round(a.y + (b.y - a.y) * t), { buttons: 1 });
    await sleep(70);
  }
  await input('mouseReleased', b.x, b.y);
  await sleep(400);
}
let st = JSON.parse(await evalInGame('JSON.stringify({ratio: cutHalf.session.ratio, cutY: cutHalf.session.cutY})'));
check('tt 容器：拖线到中间 → 比例 50', st.ratio === 50, `ratio=${st.ratio}`);
check('tt 容器：切割线吸附到中线', st.cutY === middleY, `cutY=${st.cutY} 中线=${middleY}`);

// 2) 点切
{
  const p = toLogical(360, 1186);
  await input('mouseMoved', p.x, p.y);
  await input('mousePressed', p.x, p.y);
  await input('mouseReleased', p.x, p.y);
}
await sleep(2500);
st = JSON.parse(
  await evalInGame(
    'JSON.stringify({status: cutHalf.session.status, knives: cutHalf.session.knives.remaining, ratio: cutHalf.session.ratio})',
  ),
);
check('tt 容器：切到 50% → 通关', st.status === 'cleared', `status=${st.status}`);
check('tt 容器：通关不消耗刀数', st.knives === 3, `knives=${st.knives}`);

console.log(lines.join('\n'));
console.log(`RESULT | ${lines.every((l) => l.startsWith('PASS')) ? 'ALL PASS' : 'HAS FAILURE'}`);
browserWs.close();
