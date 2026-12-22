/**
 * TapTap 容器探针 —— 构建 / 本地起服 / 浏览器基线跑一遍。
 *
 * 产出（默认 dist-taptap-probe/）：
 *   index.html   探针页（来自 scripts/taptap-probe.html，零依赖）
 *   pixi.mjs     PixiJS v8（从 node_modules 拷来，供探针做真实渲染实测）
 *   audio/*.wav  我们自己的 13 个音频（从 public/audio 拷来，供探针做解码实测）
 *
 * 用法：
 *   node scripts/taptap-probe.mjs              # 只构建，打印用法
 *   node scripts/taptap-probe.mjs --serve      # 构建 + 起本地服务（浏览器里看基线）
 *   node scripts/taptap-probe.mjs --baseline   # 构建 + 无头 Chrome 跑一遍，写基线报告
 *   node scripts/taptap-probe.mjs --serve --port 5173
 *
 * 探针页也可以直接拷进 TapTap 的 H5 测试包里，在 TapTap 宿主里打开
 * （宿主注入 window.tap）—— 见 docs/taptap/上架清单.md 的「人工跑探针」步骤。
 */

import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launchChrome, connectPage, sleep } from './taptap-cdp.mjs';
import { startStaticServer } from './taptap-static.mjs';

const OUT_DIR = resolve(process.cwd(), 'dist-taptap-probe');
const PROBE_SRC = resolve(process.cwd(), 'scripts/taptap-probe.html');
const PIXI_SRC = resolve(process.cwd(), 'node_modules/pixi.js/dist/pixi.min.mjs');
const AUDIO_SRC = resolve(process.cwd(), 'public/audio');

const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const argValue = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};

/* ------------------------------------------------------------- 1. 构建 */

function build() {
  if (!existsSync(PROBE_SRC)) {
    console.error('[taptap-probe] ❌ 找不到 scripts/taptap-probe.html');
    process.exit(1);
  }
  rmSync(OUT_DIR, { recursive: true, force: true });
  mkdirSync(OUT_DIR, { recursive: true });

  cpSync(PROBE_SRC, join(OUT_DIR, 'index.html'));

  let pixiCopied = false;
  if (existsSync(PIXI_SRC)) {
    cpSync(PIXI_SRC, join(OUT_DIR, 'pixi.mjs'));
    pixiCopied = true;
  } else {
    console.warn('[taptap-probe] ⚠️ 找不到 node_modules/pixi.js/dist/pixi.min.mjs —— 探针会跳过 Pixi 实测');
  }

  let wavs = [];
  if (existsSync(AUDIO_SRC)) {
    mkdirSync(join(OUT_DIR, 'audio'), { recursive: true });
    wavs = readdirSync(AUDIO_SRC).filter((f) => /\.wav$/i.test(f));
    for (const f of wavs) cpSync(join(AUDIO_SRC, f), join(OUT_DIR, 'audio', f));
  } else {
    console.warn('[taptap-probe] ⚠️ 找不到 public/audio —— 先跑 npm run gen-audio（探针的音频解码项会缺）');
  }

  const bytes = dirBytes(OUT_DIR);
  console.log(
    `[taptap-probe] 探针包已构建：${OUT_DIR}（${wavs.length} 个 wav，Pixi ${pixiCopied ? '已带' : '未带'}，共 ${(bytes / 1024).toFixed(1)} KB）`,
  );
  return { wavs, pixiCopied };
}

function dirBytes(dir) {
  let total = 0;
  for (const e of readdirSync(dir)) {
    const full = join(dir, e);
    const st = statSync(full);
    total += st.isDirectory() ? dirBytes(full) : st.size;
  }
  return total;
}

/* ------------------------------------------------- 2. 浏览器基线（无头 Chrome） */

async function runBaseline() {
  const { server, url } = await startStaticServer(OUT_DIR);
  console.log(`[taptap-probe] 本地服务：${url}`);
  const chrome = await launchChrome({
    args: [
      '--window-size=390,844',
      // 无头环境的 WebGL：让内核走软件光栅，探针才测得到 WebGL/WebGL2
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--autoplay-policy=no-user-gesture-required',
    ],
  });
  const client = await connectPage(chrome.port);
  try {
    await client.send('Page.enable');
    await client.send('Runtime.enable');
    await client.send('Page.navigate', { url });
    // 等页面把报告写完（探针跑完会置 window.__taptapProbeDone）
    let report = null;
    for (let i = 0; i < 120; i++) {
      await sleep(250);
      const done = await client.evaluate('!!window.__taptapProbeDone').catch(() => false);
      if (done) {
        report = await client.evaluate('window.__taptapProbeReport');
        break;
      }
    }
    if (!report) {
      console.error('[taptap-probe] ❌ 探针页 30 秒内没出报告 —— 看看 Chrome stderr');
      console.error(chrome.stderr().slice(-1500));
      process.exitCode = 2;
      return;
    }
    const outFile = resolve(process.cwd(), 'docs/taptap/probe/browser-baseline.json');
    mkdirSync(join(outFile, '..'), { recursive: true });
    writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`);
    printSummary(report, '浏览器基线');
    console.log(`[taptap-probe] 基线报告已写：${outFile}`);
  } finally {
    client.close();
    chrome.close();
    server.close();
  }
}

function printSummary(report, label) {
  const s = report.summary ?? {};
  console.log(`\n[taptap-probe] ===== ${label} =====`);
  console.log(`  路线：${report.route}`);
  console.log(`  可用 (${(s.usable ?? []).length})：${(s.usable ?? []).join(', ')}`);
  console.log(`  缺失 (${(s.missing ?? []).length})：${(s.missing ?? []).join(', ')}`);
  console.log(`  降级 (${(s.degraded ?? []).length})：${(s.degraded ?? []).join(', ')}`);
  const pixi = report.capabilities?.pixi;
  if (pixi) console.log(`  Pixi：${pixi.status} —— ${pixi.detail}`);
  const audio = report.capabilities?.audio ?? {};
  if (audio.wavDecode) console.log(`  音频：${audio.wavDecode.status} —— ${audio.wavDecode.detail}`);
  const ads = report.capabilities?.ads ?? {};
  console.log(`  广告：${ads.api ?? '(无)'} —— ${ads.available?.detail ?? ''}`);
  console.log('');
}

/* ------------------------------------------------------------- 3. 起服务 */

async function serve(port) {
  const { url } = await startStaticServer(OUT_DIR);
  console.log(`[taptap-probe] 探针页已就绪：${url}`);
  console.log('[taptap-probe] 浏览器里打开即可看基线；Ctrl+C 结束。');
  if (port) console.log(`[taptap-probe] （--port ${port} 只作提示，实际端口由内核分配：${new URL(url).port}）`);
  // 常驻
  await new Promise(() => {});
}

/* --------------------------------------------------------------- main */

const t0 = Date.now();
const info = build();
if (has('--baseline')) {
  await runBaseline();
} else if (has('--serve')) {
  await serve(argValue('--port'));
} else {
  console.log('\n[taptap-probe] 用法：');
  console.log('  node scripts/taptap-probe.mjs --serve      # 本地起服务，浏览器里看基线');
  console.log('  node scripts/taptap-probe.mjs --baseline   # 无头 Chrome 跑一遍并写基线报告');
  console.log('');
  console.log('[taptap-probe] 在 TapTap 宿主里跑：');
  console.log('  1) 把 dist-taptap-probe/ 整个目录作为 H5 包上传（入口 index.html），');
  console.log('     或把它塞进正式包的另一个目录，用 TapTap 开发者工具 / 手机扫码打开；');
  console.log('  2) 打开后点「重新探测」→ 报告在屏幕上，');
  console.log('     点「下载报告」拿 taptap-probe-report.json，或从控制台复制 TAPTAP_PROBE_RESULT 那行；');
  console.log('  3) 详见 docs/taptap/上架清单.md。');
}
console.log(`[taptap-probe] 用时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
