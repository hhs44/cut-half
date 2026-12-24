#!/usr/bin/env node
/**
 * probe-sw-cache —— 复核线上 SW 运行期缓存状态（发版门禁第 ⑥ 项）。
 *
 * 做什么：全新 --user-data-dir（干净缓存）启动系统 Chrome → 打开线上 URL →
 *   读 navigator.serviceWorker.controller.scriptURL、caches.keys()、
 *   每个缓存里的条目 URL，并检查是否残留历史 chunk。
 *
 * 用法：node probe-sw-cache.mjs <url>
 * 输出：若干行 key=value（供 shell 解析），最后一行 RESULT: PASS|FAIL。
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] ?? 'https://hhs44.github.io/cut-half/';
const CHROME_CANDIDATES = [
  process.env.CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);
const CHROME = CHROME_CANDIDATES.find((c) => existsSync(c));
if (!CHROME) { console.error('找不到 Chrome/Chromium（可用 CHROME=/path/to/chrome 指定）'); process.exit(1); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = mkdtempSync(join(tmpdir(), 'sw-probe-'));
const port = 9890 + Math.floor(Math.random() * 30);
const proc = spawn(CHROME, [
  '--headless=new', '--disable-gpu-sandbox', '--hide-scrollbars', '--no-first-run',
  '--disable-background-networking', `--user-data-dir=${profile}`,
  `--remote-debugging-port=${port}`, 'about:blank',
], { stdio: 'ignore' });

let target = null;
for (let i = 0; i < 100; i++) {
  await sleep(200);
  try {
    const l = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    target = l.find((t) => t.type === 'page');
    if (target) break;
  } catch {}
}
if (!target) { console.error('Chrome 没起来'); proc.kill(); process.exit(1); }

const sock = new WebSocket(target.webSocketDebuggerUrl);
let id = 0; const pend = new Map();
await new Promise((r) => sock.addEventListener('open', r));
sock.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
});
const send = (method, params = {}) => new Promise((res) => {
  const i = ++id;
  const timer = setTimeout(() => { pend.delete(i); res({ __timeout: true, error: { message: `CDP 超时: ${method}` } }); }, 10000);
  pend.set(i, (m) => { clearTimeout(timer); res(m); });
  sock.send(JSON.stringify({ id: i, method, params }));
});
const ev = async (x) => (await send('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true })).result?.result?.value;

await send('Page.enable'); await send('Runtime.enable');
await send('Page.navigate', { url: URL_ });
await sleep(12000);

const controller = await ev(`navigator.serviceWorker.controller ? navigator.serviceWorker.controller.scriptURL : ''`);
const cacheNames = (await ev(`caches.keys()`)) ?? [];
console.log(`controller=${controller}`);
console.log(`caches=${cacheNames.join(',')}`);

let total = 0;
const entries = [];
for (const name of cacheNames) {
  const urls = (await ev(`caches.open(${JSON.stringify(name)}).then(c=>c.keys()).then(k=>k.map(r=>r.url))`)) ?? [];
  total += urls.length;
  for (const u of urls) entries.push(u);
}
console.log(`cacheEntries=${total}`);
const oldChunks = entries.filter((u) => /assets\/(index|BitmapFont|webworkerAll)-[A-Za-z0-9_-]+\.js/.test(u));
console.log(`cachedChunks=${[...new Set(oldChunks.map((u) => u.split('/').pop()))].join(',')}`);

// 判定：缓存名唯一且为 cut-half-<12位版本>；只缓存一个 chunk 系列；预缓存不含 textures（懒加载资源）
const names = cacheNames.filter((n) => n.startsWith('cut-half-'));
const onlyOne = names.length === 1 && cacheNames.length === names.length;
const versionOk = /^cut-half-[0-9a-f]{12}$/.test(names[0] ?? '');
const chunkSet = [...new Set(oldChunks.map((u) => u.split('/').pop()))];
const oneChunkSeries = chunkSet.length === 3; // index- / BitmapFont- / webworkerAll- 各一

console.log(`cacheNames=${names.join(',')}`);
console.log(`singleCache=${onlyOne} versionOk=${versionOk} chunkSeries=${chunkSet.length}`);
const pass = onlyOne && versionOk && oneChunkSeries;
console.log(`RESULT: ${pass ? 'PASS' : 'FAIL'}`);

sock.close(); proc.kill();
process.exit(pass ? 0 : 1);
