/**
 * 阶段 2：把 dist-tt/（带真实 AppID）导入抖音开发者工具并打开模拟器。
 *
 * 与 spike 版 ide-import.mjs 的差别：
 *   - 导入对话框有 **AppID 下拉框**（列出登录账号下的小游戏 + 「使用测试号」）。
 *     ⚠️ 选「使用测试号」会让 IDE 把 project.config.json 改写成 `testAppId`，
 *        之后「预览」生成的二维码会挂在**别的 appid** 上（实测踩过：
 *        请求打到 mix_preview?appid=tt975be1e608633d4202，而不是我们的 appid）。
 *        所以本脚本默认**按 appid 选中列表里那一条真实应用**（文本 = 「游戏名 - appid」）。
 *   - 每步都容错；缺按钮就跳过；每步之间打印可见文本（人可核对）。
 *
 * 前置：开发者工具已启动且带 remote debugging 端口。
 * 用法：node scripts/ide-import-stage2.mjs [port] [项目目录绝对路径] [appid]
 */

const port = process.argv[2] ?? '8107';
const projectDir =
  process.argv[3] ?? new URL('../dist-tt/', import.meta.url).pathname;
const wantAppid = process.argv[4] ?? 'tt893cff81174b525102';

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

// 3) 选 AppID：点开下拉框 → 选中包含目标 appid 的那一项（真实应用，不是测试号）
{
  const field = JSON.parse(
    (await evalPage(`
(() => {
  const out = [];
  document.querySelectorAll('*').forEach(e => {
    const t = (e.textContent || '').trim();
    if (t !== '请选择 AppID') return;
    const r = e.getBoundingClientRect();
    if (r.width <= 0) return;
    out.push({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), w: Math.round(r.width) });
  });
  out.sort((a, b) => a.w - b.w);
  return JSON.stringify(out[0] ?? null);
})()`)) ?? 'null',
  );
  if (!field) {
    console.log('[import2] 没找到 AppID 下拉框（可能已是真机账号默认项）');
  } else {
    await click(field.x, field.y);
    await sleep(1500);
    const opts = JSON.parse(
      (await evalPage(`
(() => {
  const out = [];
  document.querySelectorAll('*').forEach(e => {
    const t = (e.textContent || '').trim();
    if (!t || t.length > 60) return;
    const r = e.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    if (/appid|AppID/i.test(t)) return;
    out.push({ t, x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), area: r.width * r.height });
  });
  out.sort((a, b) => a.area - b.area);
  return JSON.stringify(out.slice(0, 40));
})()`)) ?? '[]',
    );
    const target = opts.find((o) => o.t.includes(wantAppid));
    console.log(`[import2] AppID 下拉项：${JSON.stringify(opts.map((o) => o.t).filter((t) => /tt[0-9a-f]|测试号/.test(t)))}`);
    if (target) {
      await click(target.x, target.y);
      console.log(`[import2] 已选 AppID：${target.t}`);
    } else {
      console.error(`[import2] ❌ 下拉里没有 ${wantAppid} —— 不能用测试号顶替（预览会挂错 appid）`);
      process.exit(3);
    }
    await sleep(1200);
  }
}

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

// 6) 校验：IDE 会不会把 project.config.json 改写成别的 appid（实测会，用测试号时）
{
  const { readFileSync } = await import('node:fs');
  const cfg = JSON.parse(readFileSync(`${projectDir}/project.config.json`, 'utf8'));
  if (cfg.appid === wantAppid) {
    console.log(`[import2] ✅ project.config.json appid = ${cfg.appid}（与目标一致）`);
  } else {
    console.error(
      `[import2] ❌ project.config.json appid = ${cfg.appid}，期望 ${wantAppid}\n` +
        '    IDE 在导入时改写了 appid（选「使用测试号」就会这样）→ 预览二维码会挂在别的 appid 上。\n' +
        '    修复：node scripts/pack-tt.mjs 重写配置后重新导入（并在导入对话框选真实 appid）。',
    );
    process.exit(4);
  }
}
console.log('[import2] 完成');
