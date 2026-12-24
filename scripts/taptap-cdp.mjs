/**
 * 极简 CDP（Chrome DevTools Protocol）客户端 —— TapTap 线自用。
 *
 * 复用仓库既有做法（scripts/ide-play-stage2.mjs 的取帧法），
 * 但抽成可复用模块：起无头 Chrome → 连上页面 → 发命令 → 截屏 / 求值。
 *
 * 依赖：Node 22 内置的全局 WebSocket（与 scripts/ide-play-stage2.mjs 一致）。
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];

/** 找一个可用的 Chrome；找不到就抛错（调用方自己决定要不要降级） */
export function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  for (const c of CHROME_CANDIDATES) if (existsSync(c)) return c;
  return null;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 起一个无头 Chrome，返回 { proc, port, close() }。
 * @param {object} opts
 * @param {string[]} opts.args 额外参数
 * @param {number} opts.port 调试端口（0 = 随机，由内核分配；用 --remote-debugging-port=0 时从 stderr 读）
 */
export async function launchChrome(opts = {}) {
  const chrome = findChrome();
  if (!chrome) throw new Error('找不到 Chrome/Chromium —— 用 CHROME=/path/to/chrome 指定');
  const port = opts.port ?? 9222 + Math.floor(Math.random() * 500);
  const profile = mkdtempSync(join(tmpdir(), 'cut-half-chrome-'));
  const args = [
    '--headless=new',
    '--disable-gpu-sandbox',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${port}`,
    ...(opts.args ?? []),
    'about:blank',
  ];
  const proc = spawn(chrome, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  proc.stderr.on('data', (d) => {
    stderr += d.toString();
  });
  // 等调试端口起来
  const deadline = Date.now() + 15000;
  let wsUrl = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      const j = await res.json();
      wsUrl = j.webSocketDebuggerUrl;
      if (wsUrl) break;
    } catch {
      /* 还没起来 */
    }
    await sleep(120);
  }
  if (!wsUrl) {
    try {
      proc.kill('SIGKILL');
    } catch {
      /* ignore */
    }
    throw new Error(`Chrome 调试端口没起来（port=${port}）。stderr:\n${stderr.slice(-800)}`);
  }
  return {
    proc,
    port,
    stderr: () => stderr,
    close() {
      try {
        proc.kill('SIGKILL');
      } catch {
        /* ignore */
      }
      try {
        rmSync(profile, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    },
  };
}

/**
 * 连上一个页面 target，返回 CDP 客户端。
 * @param {number} port 调试端口
 * @param {string} [urlMatch] 只连 URL 含这个串的 target
 */
export async function connectPage(port, urlMatch) {
  let target = null;
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      target = list.find(
        (t) => t.type === 'page' && (!urlMatch || (t.url || '').includes(urlMatch)),
      );
      if (!target) target = list.find((t) => t.type === 'page');
      if (target) break;
    } catch {
      /* ignore */
    }
    await sleep(150);
  }
  if (!target) throw new Error('找不到可连接的页面 target');

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  const pending = new Map();
  const listeners = new Map();
  let id = 0;
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  // 断线时把所有挂着的命令一并拒绝（否则每条都要白等 20s 超时）
  ws.addEventListener('close', () => {
    for (const [, { reject }] of pending) {
      reject(new Error('CDP WebSocket 已断开'));
    }
    pending.clear();
  });

  ws.addEventListener('message', (e) => {
    const d = JSON.parse(e.data);
    if (d.id && pending.has(d.id)) {
      const { resolve: res, reject: rej } = pending.get(d.id);
      pending.delete(d.id);
      if (d.error) rej(new Error(`${d.error.message}（${JSON.stringify(d.error.data ?? '')}）`));
      else res(d.result);
      return;
    }
    if (d.method) {
      const arr = listeners.get(d.method);
      if (arr) for (const cb of arr) cb(d.params);
    }
  });

  const client = {
    /** 发一条 CDP 命令 */
    send(method, params = {}, opts = {}) {
      const i = ++id;
      const timeoutMs = opts.timeoutMs ?? 45000;
      return new Promise((res, rej) => {
        pending.set(i, { resolve: res, reject: rej });
        ws.send(JSON.stringify({ id: i, method, params }));
        setTimeout(() => {
          if (pending.has(i)) {
            pending.delete(i);
            rej(new Error(`CDP ${method} 超时（${timeoutMs}ms）`));
          }
        }, timeoutMs);
      });
    },
    on(method, cb) {
      const arr = listeners.get(method) ?? [];
      arr.push(cb);
      listeners.set(method, arr);
    },
    /** 在页面里求值（返回 JS 值） */
    async evaluate(expression, { awaitPromise = false, returnByValue = true } = {}) {
      const r = await client.send('Runtime.evaluate', {
        expression,
        awaitPromise,
        returnByValue,
      });
      if (r.exceptionDetails) {
        throw new Error(
          `页面求值抛错：${r.exceptionDetails.text} ${r.exceptionDetails.exception?.description ?? ''}`,
        );
      }
      return r.result?.value;
    },
    /** 设置视口（CSS 像素 + 设备像素比） */
    async setViewport({ width, height, deviceScaleFactor = 1, mobile = false }) {
      await client.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor,
        mobile,
      });
    },
    /**
     * 截屏（可裁剪）→ Buffer。
     * 无头 Chrome 偶尔会因为合成器忙而超时 —— 重试两次再放弃。
     */
    async screenshot({ clip, format = 'png' } = {}) {
      const params = { format, captureBeyondViewport: false };
      if (clip) params.clip = { ...clip, scale: clip.scale ?? 1 };
      let lastErr = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          // 无头 Chrome 走 swiftshader 软渲染，一次截图往返可能好几秒 → 超时放宽到 60s
          const r = await client.send('Page.captureScreenshot', params, { timeoutMs: 60000 });
          return Buffer.from(r.data, 'base64');
        } catch (err) {
          lastErr = err;
          await new Promise((res) => setTimeout(res, 400));
        }
      }
      throw lastErr;
    },
    /**
     * 开始合成器录屏（Page.startScreencast）。
     *
     * @param {(frame: { data: string; ts: number }) => void} onFrame 每帧回调（data 为 base64 PNG）
     * @param {{maxWidth?: number, maxHeight?: number, format?: string}} [opts]
     * @returns {Promise<() => void>} 停止函数
     */
    async startScreencast(onFrame, opts = {}) {
      client.on('Page.screencastFrame', (p) => {
        try {
          onFrame({ data: p.data, ts: p.metadata?.timestamp ?? Date.now() });
        } catch {
          /* 帧处理出错不影响继续录 */
        }
        client.send('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => {});
      });
      await client.send('Page.startScreencast', {
        format: opts.format ?? 'png',
        maxWidth: opts.maxWidth ?? 1440,
        maxHeight: opts.maxHeight ?? 2560,
        everyNthFrame: 1,
      });
      return () => client.send('Page.stopScreencast', {}).catch(() => {});
    },

    close() {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    },
  };
  return client;
}
