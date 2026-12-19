/**
 * 在抖音开发者工具里点一下（视口坐标）。
 * 用法：node scripts/ide-click.mjs <x> <y> [port]
 */

const x = Number(process.argv[2]);
const y = Number(process.argv[3]);
const port = process.argv[4] ?? '8483';
if (!Number.isFinite(x) || !Number.isFinite(y)) {
  console.error('用法：node scripts/ide-click.mjs <x> <y>');
  process.exit(1);
}

const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = list.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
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
  }
});
await new Promise((r) => ws.addEventListener('open', r, { once: true }));

const base = { x, y, button: 'left', clickCount: 1 };
await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...base });
await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...base });
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...base });
console.log(`[ide-click] 已点击 (${x}, ${y})`);
ws.close();
