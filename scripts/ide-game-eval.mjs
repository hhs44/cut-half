/**
 * 在抖音开发者工具模拟器里跑一段 JS（在**游戏所在 iframe** 的执行上下文里）。
 *
 * 背景：模拟器是 `MiniApp Webview` 这个页面目标，游戏本身跑在其中的跨源 iframe 里，
 * 直接 evaluate 只能碰到外壳；这里通过 Runtime 的 executionContext 找到 iframe 的上下文。
 *
 * 用法：node scripts/ide-game-eval.mjs '<expression>' [port]
 */

const expression = process.argv[2];
const port = process.argv[3] ?? '8483';
if (!expression) {
  console.error("用法：node scripts/ide-game-eval.mjs '<expression>'");
  process.exit(1);
}

const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const host = list.find((t) => (t.title || '').includes('MiniApp Webview'));
if (!host) {
  console.error('[game-eval] 没找到 MiniApp Webview 目标');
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
  if (d.method === 'Runtime.executionContextCreated') {
    const ctx = d.params.context;
    contexts.push(ctx);
    console.error(`[ctx] id=${ctx.id} origin=${ctx.origin} name=${ctx.name || '(main)'}`);
  }
  if (d.method === 'Runtime.consoleAPICalled') {
    const text = (d.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
    console.log(`[console.${d.params.type}] ${text}`);
  }
  if (d.method === 'Runtime.exceptionThrown') {
    const ex = d.params.exceptionDetails;
    console.log(`[exception] ${ex?.exception?.description ?? ex?.text}`);
  }
});

await new Promise((r) => ws.addEventListener('open', r, { once: true }));
await send('Runtime.enable');

// 给上下文一点时间注册
await new Promise((r) => setTimeout(r, 1500));

if (contexts.length === 0) {
  console.error('[game-eval] 没有任何执行上下文');
  process.exit(1);
}

// 逐个上下文尝试，找到游戏所在的那个（有 cutHalf 全局）
let done = false;
for (const ctx of contexts) {
  try {
    const probe = await send('Runtime.evaluate', {
      expression: 'typeof cutHalf',
      contextId: ctx.id,
      returnByValue: true,
    });
    if (probe?.result?.value !== 'object') continue;
    const res = await send('Runtime.evaluate', {
      expression,
      contextId: ctx.id,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      console.log(`[game-eval] 异常：${JSON.stringify(res.exceptionDetails).slice(0, 600)}`);
    } else {
      const v = res?.result?.value;
      console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 2));
    }
    done = true;
    break;
  } catch {
    /* 该上下文不可用，跳过 */
  }
}
if (!done) {
  console.error('[game-eval] 没找到游戏所在的执行上下文（游戏可能没跑起来）');
  console.error(`[game-eval] 一共有 ${contexts.length} 个上下文可试`);
}
ws.close();
