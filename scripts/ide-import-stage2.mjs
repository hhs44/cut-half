/**
 * 阶段 2：把 dist-tt/（带真实 AppID）导入抖音开发者工具并打开模拟器。
 *
 * 与 spike 版 ide-import.mjs 的差别：
 *   - project.config.json 已带真实 AppID（tt893cff81174b525102），
 *     导入对话框可能不出现「使用测试号」—— 每一步都容错，缺按钮就跳过；
 *   - 每步之间把可见文本打出来（人可核对，截图另存 live-check-out/）。
 *
 * 前置：开发者工具已启动且带 remote debugging 端口。
 * 用法：node scripts/ide-import-stage2.mjs [port] [项目目录绝对路径]
 */

const port = process.argv[2] ?? '8107';
const projectDir =
  process.argv[3] ?? new URL('../dist-tt/', import.meta.url).pathname;

const pageOf = async () => {
  const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  return list.find((t) => (t.url || '').includes('#/projects')) ?? list.find((t) => t.type === 'page');
};

const withPage = async (fn) => {
  const page = await pageOf();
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
  try {
    return await fn(send);
  } finally {
    ws.close();
  }
};

const evalPage = (expression) =>
  withPage(async (send) => {
    const res = await send('Runtime.evaluate', { expression, returnByValue: true });
    if (res.exceptionDetails) throw new Error(JSON.stringify(res.exceptionDetails).slice(0, 400));
    return res.result?.value;
  });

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

const click = async (x, y) =>
  withPage(async (send) => {
    const base = { x, y, button: 'left', clickCount: 1 };
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...base });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...base });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...base });
  });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const clickText = async (texts, label, { optional = false } = {}) => {
  const raw = await evalPage(findText(texts));
  const found = JSON.parse(raw || '[]');
  if (found.length === 0) {
    if (optional) {
      console.log(`[import2] 跳过（没找到可选按钮）：${label}`);
      return null;
    }
    throw new Error(`没找到按钮：${label}`);
  }
  await click(found[0].x, found[0].y);
  console.log(`[import2] 点击 ${label} @ (${found[0].x}, ${found[0].y})`);
  return found[0];
};

const dump = async (label, n = 300) => {
  const text = await evalPage(`document.body.innerText.slice(0, ${n})`);
  console.log(`[import2] ---- ${label} ----\n${text}`);
};

console.log(`[import2] 项目目录：${projectDir}`);

// 0) 信任弹窗（本地包，代码我们自己写的）
await clickText(['信任并运行'], '信任并运行', { optional: true });
await sleep(1200);

// 1) 小游戏 tab（已经在小游戏列表页就跳过）
await clickText(['小游戏'], '小游戏 tab', { optional: true });
await sleep(1500);

// 2) 导入
await clickText(['导入'], '导入');
await sleep(1800);
await dump('导入对话框');

// 3) 使用测试号（真实 AppID 的包通常不需要这一步；出现才点）
await clickText(['使用测试号'], '使用测试号', { optional: true });
await sleep(1200);

// 4) 填目录 + 名称（输入框存在才填）
const set = await evalPage(`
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
  if (!dir) return 'no-dir-input';
  setVal(dir, ${JSON.stringify(projectDir)});
  if (name) setVal(name, '切得刚刚好');
  return 'ok: ' + dir.value;
})()`);
console.log(`[import2] 填表：${set}`);
await sleep(800);

// 5) 提交（同屏可能有多个「导入」，取最后一个 = 右下角提交）
{
  const raw = await evalPage(findText(['导入']));
  const found = JSON.parse(raw || '[]');
  const submit = found[found.length - 1];
  if (!submit) throw new Error('没找到提交按钮');
  await click(submit.x, submit.y);
  console.log(`[import2] 提交导入 @ (${submit.x}, ${submit.y})`);
}
await sleep(10000);
await dump('导入后', 500);
console.log('[import2] 完成');
