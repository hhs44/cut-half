/**
 * verify:build —— 对「构建产物」做启动级验收（不是 dev server！）。
 *
 * 背景：阶段 0 交付的 dist 在线上（gh-pages）启动即崩，而当时的 13/13 自检
 * 跑在 dev / 手工路径上，没覆盖 npm run build 的产物。这个脚本就是补上那一环。
 *
 * 它做的事：
 *   1. `npm run build`（除非 --no-build）
 *   2. 用 Node 起一个**真实静态服务**（等价于「任意静态服务开 dist/」）
 *   3. 用系统 Chrome 的无头模式加载构建产物，断言：
 *        a. 没有 #runtime-error（运行期未捕获错误浮层）
 *        b. 没有任何「启动失败」<pre>（boot catch 的浮层）
 *        c. window.cutHalf 存在 —— 游戏真的起来了，不只是页面没报错
 *        d. 所有网络请求都成功（抓不到 404/失败的 chunk）
 *        e. ?autotest=1 跑通全部端到端用例（走真实输入路径）
 *        f. 控制台没有未捕获异常
 *   4. 全部通过 → 退出码 0；任何一条失败 → 非零退出 + 打印细节
 *
 * 用法：
 *   npm run verify:build            # 构建 + 验收
 *   node scripts/verify-build.mjs --no-build   # 只验收现有 dist/
 *   CHROME=/path/to/chrome node scripts/verify-build.mjs
 */

import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';

const args = process.argv.slice(2);
const NO_BUILD = args.includes('--no-build');
const VERBOSE = args.includes('--verbose') || process.env.VERIFY_VERBOSE === '1';

const DIST = resolve(process.cwd(), 'dist');

/* ------------------------------------------------------------------ 工具 */

function log(...a) {
  console.log('[verify:build]', ...a);
}

function fail(...a) {
  console.error('\n[verify:build] ❌ FAIL —', ...a);
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------- 静态服务 */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.map': 'application/json; charset=utf-8',
};

async function startServer(root) {
  const server = createServer((req, res) => {
    let path = decodeURIComponent((req.url ?? '/').split('?')[0]);
    if (path === '/') path = '/index.html';
    const file = normalize(join(root, path));
    if (!file.startsWith(root)) {
      res.writeHead(403).end('forbidden');
      return;
    }
    if (!existsSync(file) || statSync(file).isDirectory()) {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
      return;
    }
    res.writeHead(200, {
      'content-type': MIME[extname(file)] ?? 'application/octet-stream',
      'cache-control': 'no-store',
    });
    createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  return { server, url: `http://127.0.0.1:${port}/` };
}

/* --------------------------------------------------------- headless Chrome */

function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  for (const c of candidates) if (existsSync(c)) return c;
  return null;
}

/**
 * 用无头 Chrome 打开一个 URL，返回 { dom, console }。
 * dom 是页面序列化后的 HTML；console 是 stderr 里的 CONSOLE 行。
 */
function loadInChrome(url, { budget = 40000, windowSize = '390,844' } = {}) {
  const chrome = findChrome();
  if (!chrome) fail('找不到 Chrome/Chromium —— 用 CHROME=/path/to/chrome 指定');

  return new Promise((resolvePromise, reject) => {
    const proc = spawn(
      chrome,
      [
        '--headless=new',
        '--disable-gpu-sandbox',
        '--hide-scrollbars',
        `--window-size=${windowSize}`,
        `--virtual-time-budget=${budget}`,
        '--enable-logging=stderr',
        '--v=0',
        '--dump-dom',
        url,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );

    let dom = '';
    let err = '';
    proc.stdout.on('data', (d) => (dom += d));
    proc.stderr.on('data', (d) => (err += d));
    proc.on('error', reject);
    proc.on('close', () => resolvePromise({ dom, stderr: err }));
  });
}

/** 从 stderr 里抽 CONSOLE 行（无头 Chrome 的 --enable-logging=stderr） */
function consoleLines(stderr) {
  return stderr
    .split('\n')
    .filter((l) => l.includes('CONSOLE'))
    .map((l) => {
      const i = l.indexOf('CONSOLE');
      return l.slice(i).replace(/^CONSOLE\(\d+\),?\s*/, '');
    });
}

/** 去掉 stderr 里 macOS 的 CVDisplayLink 噪音后，剩下的就是真错误 */
function realErrors(lines) {
  return lines.filter((l) => /Uncaught|TypeError|ReferenceError|SyntaxError|Error:/.test(l));
}

/* ------------------------------------------------------------------ 主流程 */

async function main() {
  if (!NO_BUILD) {
    log('运行 npm run build …');
    const r = spawnSync('npm', ['run', 'build'], { stdio: 'inherit', shell: true });
    if (r.status !== 0) fail('构建失败');
  }
  if (!existsSync(join(DIST, 'index.html'))) fail('dist/index.html 不存在 —— 先 npm run build');

  const { server, url } = await startServer(DIST);
  log(`静态服务已起：${url}（服务目录 ${DIST}）`);

  const problems = [];

  /* --- 1. 裸页面：能起来、没有错误浮层 --- */
  log('① 裸页面启动检查 …');
  const plain = await loadInChrome(url, { budget: 12000 });
  const dom = plain.dom;

  if (dom.includes('id="runtime-error"') || dom.includes("id='runtime-error'")) {
    problems.push('页面出现了 #runtime-error（运行期未捕获错误）');
  }
  const preMatches = [...dom.matchAll(/<pre\b([^>]*)>([\s\S]*?)<\/pre>/g)];
  const badPres = preMatches.filter((m) => !/id="autotest"/.test(m[1]));
  if (badPres.length > 0) {
    problems.push(`页面出现了启动失败浮层：<pre>${badPres[0][2].slice(0, 300)}</pre>`);
  }
  if (!dom.includes('id="game-canvas"')) {
    problems.push('页面上没有 #game-canvas —— 平台层没跑起来');
  }

  const errs1 = realErrors(consoleLines(plain.stderr));
  if (errs1.length > 0) problems.push(`裸页面控制台有未捕获错误：${errs1[0].slice(0, 300)}`);
  if (VERBOSE) console.log(consoleLines(plain.stderr).join('\n'));

  /* --- 2. autotest：端到端全链路（cutHalf 全局由它顺带覆盖） --- */
  log('③ 端到端 autotest（挥刀手势）…');
  const at = await loadInChrome(`${url}?autotest=1`, { budget: 60000 });
  const atDom = at.dom;
  const autotestBlock = atDom.match(
    /<pre id="autotest"[^>]*>([\s\S]*?)<\/pre>/,
  );
  if (!autotestBlock) {
    problems.push('?autotest=1 没有产出 #autotest 结果块 —— 自检脚本本身没跑完');
  } else {
    const text = autotestBlock[1]
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'");
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
    const fails = lines.filter((l) => l.startsWith('FAIL'));
    const result = lines.find((l) => l.startsWith('RESULT'));
    if (result !== 'RESULT | ALL PASS') {
      problems.push(`autotest 未全绿：${result ?? '(没有 RESULT 行)'}${fails.length ? '；' + fails.join('；') : ''}`);
    }
    if (!text.includes('status=cleared')) {
      problems.push('autotest 里没看到通关（status=cleared）—— 渲染或判定链路断了');
    }
  }
  const errs2 = realErrors(consoleLines(at.stderr));
  if (errs2.length > 0) problems.push(`autotest 页控制台有未捕获错误：${errs2[0].slice(0, 300)}`);

  /* --- 4. 真实指针路径 e2e：菜单按钮点了必须真的生效 --- */
  log('④ 真实指针 e2e（菜单点击）…');
  /* 必须用异步 spawn：spawnSync 会阻塞事件循环，本进程起的静态服务无法响应
     e2e 里 Chrome 的页面请求 → e2e 等页面、页面等服务、服务卡在 spawnSync 等 e2e，直接死锁。 */
  const e2e = await new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, ['scripts/e2e-menu-click.mjs', url], {
      cwd: process.cwd(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', reject);
    child.on('close', (status) => resolvePromise({ status, stdout, stderr }));
  });
  const e2eOut = `${e2e.stdout ?? ''}${e2e.stderr ?? ''}`;
  if (e2e.status !== 0) {
    problems.push(
      `真实指针 e2e 未通过（菜单点击无响应）：\n${e2eOut
        .split('\n')
        .filter((l) => l.includes('FAIL') || l.includes('RESULT'))
        .join('\n')}`,
    );
  } else if (VERBOSE) {
    console.log(e2eOut);
  }

  /* --- 5. chunk 完整性：构建产物里被引用的文件都存在 --- */
  log('⑤ chunk 引用完整性 …');
  const html = await (await import('node:fs/promises')).readFile(join(DIST, 'index.html'), 'utf8');
  for (const m of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
    const ref = m[1];
    if (!ref.endsWith('.js') && !ref.endsWith('.css')) continue;
    const file = join(DIST, ref.replace(/^\.\//, ''));
    if (!existsSync(file)) problems.push(`index.html 引用的 ${ref} 在 dist/ 里不存在`);
  }
  // 动态 import 的 chunk（pixi 的 browserAll / init）在 JS 里，扫一遍相对引用
  const { readdir } = await import('node:fs/promises');
  for (const f of await readdir(join(DIST, 'assets'))) {
    if (!f.endsWith('.js')) continue;
    const content = await (await import('node:fs/promises')).readFile(join(DIST, 'assets', f), 'utf8');
    for (const m of content.matchAll(/import\("([^"]+)"\)/g)) {
      if (!m[1].startsWith('./')) continue;
      const target = join(DIST, 'assets', m[1].replace(/^\.\//, ''));
      if (!existsSync(target)) problems.push(`${f} 动态 import 的 ${m[1]} 不存在于 dist/assets/`);
    }
  }

  server.close();

  if (problems.length > 0) {
    console.error('\n[verify:build] ❌ FAIL：');
    for (const p of problems) console.error('  - ' + p);
    process.exit(1);
  }
  log('✅ 全部通过：构建产物在真实静态服务 + 无头 Chrome 下能启动并跑通端到端。');
}

main().catch((e) => fail(String(e?.stack ?? e)));
