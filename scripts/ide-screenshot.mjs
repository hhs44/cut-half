/**
 * 通过 CDP 给抖音开发者工具截个图（只读，不做任何操作）。
 *
 * 开发者工具是 Chromium 内核，会开一个 remote debugging 端口；
 * 这个脚本只用来把「当前界面长什么样」记录成证据，方便写进 spike 报告。
 *
 * 用法：node scripts/ide-screenshot.mjs [port]
 */

const port = process.argv[2] ?? '8483';

const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = list.find((t) => t.type === 'page');
if (!page) {
  console.error('[ide-shot] 没找到可截图的页面');
  process.exit(1);
}
console.log(`[ide-shot] 目标页面：${page.title} ${page.url}`);

const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();

const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const msgId = ++id;
    pending.set(msgId, { resolve, reject });
    ws.send(JSON.stringify({ id: msgId, method, params }));
  });

ws.addEventListener('message', (event) => {
  const data = JSON.parse(event.data);
  if (data.id && pending.has(data.id)) {
    const { resolve, reject } = pending.get(data.id);
    pending.delete(data.id);
    if (data.error) reject(new Error(JSON.stringify(data.error)));
    else resolve(data.result);
  }
});

await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }));

await send('Page.enable');
const shot = await send('Page.captureScreenshot', { format: 'png' });
const { writeFileSync } = await import('node:fs');
const out = process.argv[3] ?? '/tmp/ide-shot.png';
writeFileSync(out, Buffer.from(shot.data, 'base64'));
console.log(`[ide-shot] 已保存：${out}`);

// 顺便把页面上的可见文本抓出来（登录墙文案）
try {
  const text = await send('Runtime.evaluate', {
    expression: 'document.body.innerText.slice(0, 1500)',
    returnByValue: true,
  });
  console.log('---- 页面文本 ----');
  console.log(text.result?.value ?? '(取不到)');
} catch (err) {
  console.log('[ide-shot] 取文本失败：', err.message);
}

ws.close();
