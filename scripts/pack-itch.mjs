/**
 * itch.io 可分发 zip 打包（产物与 TapTap 包**完全独立**，不改 TapTap 脚本）。
 *
 * 产出：
 *   dist-itch/        暂存目录（= zip 内容，全部相对路径）
 *   dist-itch.zip     可直接上传 itch.io 的包
 *   dist-itch.manifest.json   文件清单 + 体积（便于 QA 与主人核对）
 *
 * 与 Pages 的差别只有一处：**路径全部相对**（`./assets/...`）——
 * itch 的托管路径与 Pages 子路径（/cut-half/）不同，相对路径一份产物两处都能用。
 *
 * 打包完会做**解包冒烟**：把 zip 解到临时目录 → 起静态服务 → 无头 Chrome 打开 →
 * 断言「能进游戏」（与 taptap:pack 的做法对齐，但产物独立）。
 *
 * 用法：
 *   node scripts/pack-itch.mjs              # 构建 + 打包 + 冒烟
 *   node scripts/pack-itch.mjs --no-build   # 用现成的 dist/
 *   node scripts/pack-itch.mjs --no-smoke   # 打包但不做冒烟
 */

import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { extname, join, normalize, relative, resolve } from 'node:path';

const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const NO_BUILD = args.includes('--no-build');
const NO_SMOKE = args.includes('--no-smoke');
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const ROOT = process.cwd();
const DIST = resolve(ROOT, 'dist');
const STAGE = resolve(ROOT, 'dist-itch');
const ZIP_PATH = resolve(ROOT, 'dist-itch.zip');
const MANIFEST_PATH = resolve(ROOT, 'dist-itch.manifest.json');

const die = (msg) => {
  console.error(`[pack-itch] ❌ ${msg}`);
  process.exit(1);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------- 工具 */

function listFiles(dir, base = dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listFiles(full, base));
    else out.push(relative(base, full).split(/[\\/]/).join('/'));
  }
  return out;
}

/* --------------------------------------------------------- 最小 zip 写 */

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

/** 写 zip（deflate 压缩，PKZIP 2.0 规范；时间戳固定 → 可复现构建） */
function writeZip(files, outPath) {
  const chunks = [];
  const central = [];
  let offset = 0;

  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf8');
    const crc = crc32(f.data);
    const deflated = deflateRawSync(f.data, { level: 9 });
    const useDeflate = deflated.length < f.data.length;
    const body = useDeflate ? deflated : f.data;
    const method = useDeflate ? 8 : 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 名字
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12); // 固定日期 → 可复现
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(f.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);

    chunks.push(local, nameBuf, body);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0x21, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(body.length, 20);
    cd.writeUInt32LE(f.data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0o644 << 16, 38);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);

    offset += local.length + nameBuf.length + body.length;
  }

  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  writeFileSync(outPath, Buffer.concat([...chunks, centralBuf, end]));
}

/* --------------------------------------------------- 最小 zip 读（冒烟用） */

/** 读 zip（只支持 store / deflate，够冒烟用） */
function readZip(buf) {
  const out = new Map();
  let i = 0;
  while (i + 4 <= buf.length && buf.readUInt32LE(i) === 0x04034b50) {
    const method = buf.readUInt16LE(i + 8);
    const compSize = buf.readUInt32LE(i + 18);
    const nameLen = buf.readUInt16LE(i + 26);
    const extraLen = buf.readUInt16LE(i + 28);
    const name = buf.slice(i + 30, i + 30 + nameLen).toString('utf8');
    const dataStart = i + 30 + nameLen + extraLen;
    const data = buf.slice(dataStart, dataStart + compSize);
    out.set(name, method === 8 ? inflateRawSync(data) : data);
    i = dataStart + compSize;
  }
  return out;
}

/* ------------------------------------------------------- 1. 构建产物 */

if (!NO_BUILD) {
  console.log('[pack-itch] 运行 npm run build …');
  const r = spawnSync('npm', ['run', 'build'], { stdio: 'inherit', shell: true });
  if (r.status !== 0) die('构建失败');
}
if (!existsSync(join(DIST, 'index.html'))) die(`${DIST}/index.html 不存在 —— 先 npm run build`);

/* ------------------------------- 2. 校验：相对路径 + 资源自洽 + 无调试产物 */

const problems = [];
const html = readFileSync(join(DIST, 'index.html'), 'utf8');

for (const m of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
  const ref = m[1];
  if (ref.startsWith('http://') || ref.startsWith('https://') || ref.startsWith('//')) {
    problems.push(`index.html 引用了外链：${ref}（itch 包内不允许依赖外网资源）`);
    continue;
  }
  if (ref.startsWith('/')) {
    problems.push(`index.html 用了绝对路径：${ref}（itch 托管路径不同，必须相对）`);
    continue;
  }
  if (ref.startsWith('./sw.js')) continue; // sw.js 带版本号 query（?v=…），文件本身在
  const target = join(DIST, ref.replace(/^\.\//, ''));
  if (!existsSync(target)) problems.push(`index.html 引用的 ${ref} 在 dist/ 里不存在`);
}

// JS 里也不能有绝对路径引用
for (const f of listFiles(join(DIST, 'assets'))) {
  if (!f.endsWith('.js')) continue;
  const content = readFileSync(join(DIST, 'assets', f), 'utf8');
  for (const m of content.matchAll(/(?:from|import\()\s*["'](\/[^"']+)["']/g)) {
    problems.push(`${f} 里有绝对路径引用：${m[1]}`);
  }
}

// PWA 三件套必须在（itch 上也要能装成 App / 离线可开）
for (const need of ['manifest.webmanifest', 'sw.js', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png', 'icons/apple-touch-icon.png']) {
  if (!existsSync(join(DIST, need))) problems.push(`PWA 产物缺失：${need}`);
}

// 产物里不该有调试 / 探针文件
for (const f of listFiles(DIST)) {
  const base = f.split('/').pop() ?? f;
  if (/probe/i.test(base) || /debug/i.test(base) || base.endsWith('.map')) {
    problems.push(`产物里混进了调试文件：${f}`);
  }
}

if (problems.length) {
  for (const p of problems) console.error(`[pack-itch] ❌ ${p}`);
  die(`产物自洽校验失败（${problems.length} 项）`);
}
console.log('[pack-itch] ✅ 产物自洽（相对路径 / 无外链 / PWA 三件套齐全 / 无调试文件）');

/* --------------------------------------------------- 3. 暂存 + 写 zip */

rmSync(STAGE, { recursive: true, force: true });
mkdirSync(STAGE, { recursive: true });
const staged = listFiles(DIST).sort();
for (const f of staged) {
  if (f.startsWith('/')) die(`产物里有绝对路径：${f}`);
  const to = join(STAGE, f);
  mkdirSync(join(to, '..'), { recursive: true });
  writeFileSync(to, readFileSync(join(DIST, f)));
}

const zipFiles = staged.map((f) => ({ name: f, data: readFileSync(join(STAGE, f)) }));
writeZip(zipFiles, ZIP_PATH);

const zipBytes = statSync(ZIP_PATH).size;
const manifest = {
  name: '切得刚刚好',
  target: 'itch.io',
  builtFrom: 'dist/',
  version: (html.match(/var raw = '([^']*)'/) ?? [])[1] ?? null,
  zip: relative(ROOT, ZIP_PATH),
  zipBytes,
  files: staged.map((f) => ({
    path: f,
    bytes: statSync(join(STAGE, f)).size,
  })),
};
writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

console.log(`[pack-itch] zip → ${relative(ROOT, ZIP_PATH)}（${(zipBytes / 1024).toFixed(1)} KB，${staged.length} 个文件）`);
console.log(`[pack-itch] 清单 → ${relative(ROOT, MANIFEST_PATH)}`);
for (const f of manifest.files) {
  console.log(`  ${String(f.bytes).padStart(8)}  ${f.path}`);
}

/* --------------------------------------------------- 4. 解包冒烟 */

async function smoke() {
  /* --- 解到临时目录（用我们自己写的读器，证明 zip 本身是好的） --- */
  const tmp = resolve(ROOT, 'dist-itch-smoke');
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  const entries = readZip(readFileSync(ZIP_PATH));
  if (entries.size !== staged.length) {
    die(`解包条目数对不上：zip 里 ${entries.size} 个，期望 ${staged.length} 个`);
  }
  for (const [name, data] of entries) {
    if (name.startsWith('/')) die(`zip 里有绝对路径条目：${name}`);
    const to = join(tmp, name);
    mkdirSync(join(to, '..'), { recursive: true });
    writeFileSync(to, data);
  }
  console.log(`[pack-itch] 解包 → ${relative(ROOT, tmp)}（${entries.size} 个条目）`);

  /* --- 起静态服务（解包后的目录） --- */
  const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.webmanifest': 'application/manifest+json; charset=utf-8',
    '.wav': 'audio/wav',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
  };
  const server = createServer((req, res) => {
    let path = decodeURIComponent((req.url ?? '/').split('?')[0]);
    if (path === '/') path = '/index.html';
    const file = normalize(join(tmp, path));
    if (!file.startsWith(tmp) || !existsSync(file) || statSync(file).isDirectory()) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/`;

  /* --- 无头 Chrome：打开 → 点「开始游戏」→ 断言进了游戏 --- */
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const userDir = mkdtempSync(join(tmpdir(), 'cut-half-itch-smoke-'));
  const port = 9800 + Math.floor(Math.random() * 150);
  const chrome = spawn(
    CHROME,
    [
      '--headless=new',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDir}`,
      '--window-size=390,844',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'ignore'] },
  );
  let wsUrl = null;
  for (let i = 0; i < 60 && !wsUrl; i += 1) {
    await sleep(250);
    try {
      wsUrl = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl;
    } catch {
      /* 还没起来 */
    }
  }
  if (!wsUrl) {
    chrome.kill();
    server.close();
    die('Chrome 没起来（冒烟用不了 CDP）');
  }
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const msgId = ++id;
      pending.set(msgId, { resolve, reject });
      ws.send(JSON.stringify({ id: msgId, method, params, ...(sessionId ? { sessionId } : {}) }));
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
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Page.enable', {}, sessionId);
  await send('Runtime.enable', {}, sessionId);
  const evalJs = async (expression) => {
    const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
    if (res.exceptionDetails) throw new Error(JSON.stringify(res.exceptionDetails).slice(0, 300));
    return res.result?.value;
  };

  await send('Page.navigate', { url }, sessionId);
  let booted = false;
  for (let i = 0; i < 80 && !booted; i += 1) {
    await sleep(250);
    try {
      booted = (await evalJs('typeof cutHalf === "object" && !!cutHalf.renderer')) === true;
    } catch {
      /* 等 */
    }
  }
  if (!booted) {
    ws.close();
    chrome.kill();
    server.close();
    die('解包后的产物起不来（cutHalf 未就绪）');
  }
  const scene = await evalJs('cutHalf.renderer.currentScene');
  // 真实指针点「开始游戏」
  const pt = JSON.parse(
    await evalJs(`(() => {
      const p = cutHalf.renderer.designToCanvas(360, 812);
      const r = document.getElementById('game-canvas').getBoundingClientRect();
      return JSON.stringify({ x: p.x + r.left, y: p.y + r.top });
    })()`),
  );
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y, button: 'none' }, sessionId);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1, buttons: 1 }, sessionId);
  await sleep(80);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 }, sessionId);
  await sleep(800);
  const after = JSON.parse(
    await evalJs('JSON.stringify({ scene: cutHalf.renderer.currentScene, status: cutHalf.session.status })'),
  );

  ws.close();
  chrome.kill();
  server.close();
  rmSync(tmp, { recursive: true, force: true });

  if (scene !== 'menu' || after.scene !== 'game' || after.status !== 'playing') {
    die(`冒烟失败：首屏 scene=${scene}，点「开始游戏」后 scene=${after.scene} status=${after.status}`);
  }
  console.log(`[pack-itch] ✅ 冒烟通过：解包产物首屏=menu，点「开始游戏」→ scene=game status=playing`);
}

if (!NO_SMOKE) await smoke();
console.log('[pack-itch] ✅ 完成');
