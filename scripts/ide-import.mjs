/**
 * 在抖音开发者工具里自动导入 dist-tt 小游戏包并打开模拟器。
 *
 * 前置：开发者工具已启动（带 remote debugging 端口）。
 * 用法：node scripts/ide-import.mjs [port] [项目目录]
 *
 * 这是个 spike 辅助脚本：只做「导入项目」这一件事，不上传、不发布。
 */

const port = process.argv[2] ?? '8484';
const projectDir = process.argv[3] ?? '/tmp/cut-half-tt-game';

const call = async (expression) => {
  const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const page = list.find((t) => (t.url || '').includes('#/projects')) ?? list.find((t) => t.type === 'page');
  if (!page) throw new Error('没找到页面目标');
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
  const res = await send('Runtime.evaluate', { expression, returnByValue: true });
  ws.close();
  if (res.exceptionDetails) throw new Error(JSON.stringify(res.exceptionDetails).slice(0, 400));
  return res.result?.value;
};

const findText = (texts) => `
(() => {
  const want = ${JSON.stringify(texts)};
  const out = [];
  document.querySelectorAll('*').forEach(e => {
    const t = (e.textContent || '').trim();
    if (!want.includes(t)) return;
    const r = e.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    out.push({ txt: t, x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), area: Math.round(r.width * r.height) });
  });
  out.sort((a, b) => a.area - b.area);
  return JSON.stringify(out);
})()`;

const click = async (x, y) => {
  const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const page = list.find((t) => (t.url || '').includes('#/projects')) ?? list.find((t) => t.type === 'page');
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
  ws.close();
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const clickText = async (texts, label) => {
  const raw = await call(findText(texts));
  const found = JSON.parse(raw || '[]');
  if (found.length === 0) throw new Error(`没找到按钮：${label}`);
  await click(found[0].x, found[0].y);
  console.log(`[import] 点击 ${label} @ (${found[0].x}, ${found[0].y})`);
  await sleep(1500);
  return found[0];
};

// 0) 若有「是否信任此项目」弹窗，直接点「信任并运行」（本地 spike 包，代码我们自己写的）
try {
  await clickText(['信任并运行'], '信任并运行');
} catch {
  /* 没有弹窗就继续 */
}

// 1) 小游戏 tab
await clickText(['小游戏'], '小游戏 tab');
await sleep(1500);
// 2) 导入
await clickText(['导入'], '导入');
await sleep(1500);
// 3) 使用测试号
await clickText(['使用测试号'], '使用测试号');
await sleep(1200);
// 4) 填目录 + 名称
const set = await call(`
(() => {
  const setVal = (input, value) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const inputs = Array.from(document.querySelectorAll('input'));
  const dir = inputs.find(i => i.placeholder === '请选择项目');
  const name = inputs.find(i => i.placeholder === '请输入项目名称');
  if (!dir || !name) return 'inputs missing';
  setVal(dir, ${JSON.stringify(projectDir)});
  setVal(name, 'cut-half-spike');
  return 'ok: ' + dir.value;
})()`);
console.log(`[import] 填表：${set}`);
await sleep(800);
// 5) 提交（右下角的「导入」）
const raw = await call(findText(['导入']));
const found = JSON.parse(raw || '[]');
const submit = found[found.length - 1];
if (!submit) throw new Error('没找到提交按钮');
await click(submit.x, submit.y);
console.log(`[import] 提交导入 @ (${submit.x}, ${submit.y})`);
await sleep(8000);
const text = await call('document.body.innerText.slice(0, 400)');
console.log('[import] 当前页面文本：\n' + text);
