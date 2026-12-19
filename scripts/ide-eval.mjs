/**
 * 在抖音开发者工具里执行一段 JS（只读/诊断用）。
 * 用法：node scripts/ide-eval.mjs '<expression>' [port]
 */

const expression = process.argv[2];
const port = process.argv[3] ?? '8483';
if (!expression) {
  console.error("用法：node scripts/ide-eval.mjs '<expression>'");
  process.exit(1);
}

const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = list.find((t) => t.type === 'page');
if (!page) {
  console.error('[ide-eval] 没找到页面');
  process.exit(1);
}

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

try {
  const res = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (res.exceptionDetails) {
    console.error('[ide-eval] 异常：', JSON.stringify(res.exceptionDetails).slice(0, 800));
    process.exitCode = 1;
  } else {
    console.log(typeof res.result?.value === 'string' ? res.result.value : JSON.stringify(res.result?.value, null, 2));
  }
} catch (err) {
  console.error('[ide-eval] 失败：', err.message);
  process.exitCode = 1;
}
ws.close();
