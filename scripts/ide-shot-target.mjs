/**
 * 给抖音开发者工具里的某个目标（模拟器 / 游戏 webview）截图 + 抓控制台日志。
 *
 * 用法：node scripts/ide-shot-target.mjs <标题正则> [输出png] [port]
 * 例：  node scripts/ide-shot-target.mjs 'cut-half' /tmp/sim.png
 */

const pattern = process.argv[2] ?? '.';
const out = process.argv[3] ?? '/tmp/ide-target.png';
const port = process.argv[4] ?? '8483';

const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const re = new RegExp(pattern);
const target = list.find((t) => re.test(t.title || '') || re.test(t.url || ''));
if (!target) {
  console.error(`[ide-shot] 没有匹配 "${pattern}" 的目标。现有目标：`);
  for (const t of list) console.error(`  - [${t.type}] ${t.title} ${t.url}`);
  process.exit(1);
}
console.log(`[ide-shot] 目标：[${target.type}] ${target.title}`);

const ws = new WebSocket(target.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const logs = [];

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
  if (d.method === 'Runtime.consoleAPICalled') {
    const text = (d.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
    logs.push(`[${d.params.type}] ${text}`);
  }
  if (d.method === 'Runtime.exceptionThrown') {
    const ex = d.params.exceptionDetails;
    logs.push(`[exception] ${ex?.exception?.description ?? ex?.text}`);
  }
});

await new Promise((r) => ws.addEventListener('open', r, { once: true }));
await send('Runtime.enable');
await send('Page.enable');

const shot = await send('Page.captureScreenshot', { format: 'png' });
const { writeFileSync } = await import('node:fs');
writeFileSync(out, Buffer.from(shot.data, 'base64'));
console.log(`[ide-shot] 已保存：${out}`);

if (logs.length) {
  console.log('---- 控制台 ----');
  for (const l of logs.slice(-60)) console.log(l);
}
ws.close();
