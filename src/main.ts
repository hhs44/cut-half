/**
 * 浏览器入口 —— **手感原型就是这里**。
 *
 * `npm run dev` 之后用浏览器打开（手机浏览器也能开）即可玩。
 *
 * URL 参数：
 *   ?fit=width   —— 用真机的宽度对齐策略（默认 contain，方便在电脑上试）
 *   ?level=<id>  —— 指定关卡（见 data/levels.json）
 */

// ⚠️ 必须是第一个 pixi 相关 import（P0 修复）：
// pixi.js 默认在「渲染器 init 时」动态 import 环境扩展包（browserAll），
// 这是 dev 与 build 唯一的结构性差异，也是「本地好好的、构建产物起不来」的温床。
// 这里静态 import 浏览器环境包，把注册提前到模块求值阶段，
// 并配合 GameRenderer.create({ manageImports: false }) 关掉运行期环境探测。
import 'pixi.js/browser';

import { GameSession, GameTitle, parseLevels } from '../core';
import levelsJson from '../data/levels.json';
import { GameRenderer } from '../render/GameRenderer';
import { createPlatform } from '../platform';

function readParams(): URLSearchParams {
  try {
    return new URLSearchParams(globalThis.location?.search ?? '');
  } catch {
    return new URLSearchParams();
  }
}

/** 环境快照 —— 出错时跟着一起打出来，远程排障不用再来回问 */
function environmentSnapshot(): string {
  const lines: string[] = [];
  try {
    lines.push(`UA: ${globalThis.navigator?.userAgent ?? '(no navigator)'}`);
    lines.push(`viewport: ${globalThis.innerWidth}x${globalThis.innerHeight} @${globalThis.devicePixelRatio}x`);
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') ?? c.getContext('webgl');
    lines.push(
      gl
        ? `WebGL: ${(gl as WebGLRenderingContext).getParameter((gl as WebGLRenderingContext).VERSION)}`
        : 'WebGL: 不可用',
    );
  } catch (err) {
    lines.push(`环境信息收集失败: ${String(err)}`);
  }
  return lines.join('\n');
}

/** 未捕获异常显示在页面上（别让报错静默消失） */
function installErrorReporter(): void {
  globalThis.addEventListener('error', (e) => {
    const pre = document.createElement('pre');
    pre.id = 'runtime-error';
    pre.style.cssText =
      'position:fixed;left:0;bottom:0;z-index:99999;font:11px monospace;color:#c00;background:#fff;max-height:40vh;overflow:auto;white-space:pre-wrap';
    const stack = String((e as ErrorEvent).error?.stack ?? (e as ErrorEvent).message);
    pre.textContent = `${stack}\n\n—— 环境 ——\n${environmentSnapshot()}`;
    document.body.appendChild(pre);
  });
}

async function boot(): Promise<void> {
  installErrorReporter();
  const params = readParams();
  const fit = params.get('fit') === 'width' ? 'width' : 'contain';

  const levels = parseLevels(levelsJson);
  const levelId = params.get('level');
  const level = levelId ? levels.find((l) => l.id === levelId) ?? levels[0] : levels[0];

  document.title = GameTitle;

  const session = new GameSession(level);
  const platform = createPlatform(fit);

  // manageImports:false —— 环境包已在文件顶部静态 import，跳过 pixi 的运行期环境探测
  const renderer = await GameRenderer.create(platform, session, { manageImports: false });

  // 方便在控制台里手动驱动 core（调试用）
  (globalThis as unknown as { cutHalf: unknown }).cutHalf = { session, platform, renderer };

  // 摆场景（`?scene=fail|clear|gameover|play`）—— 给截图 / 演示用
  const scene = params.get('scene');
  if (scene) {
    const { showScene } = await import('./autotest');
    await showScene(session, renderer, scene);
  }

  // 端到端自检（`?autotest=1`）：用真实输入路径跑一遍，验证「渲染层 + core」链路
  if (params.get('autotest') === '1') {
    const { runAutotest, writeAutotestResult } = await import('./autotest');
    const result = await runAutotest(session, renderer);
    writeAutotestResult(result);
    console.log('[autotest]', result.lines.join('\n'));
  }
}

boot().catch((err) => {
  console.error(`[${GameTitle}] 启动失败:`, err);
  const pre = document.createElement('pre');
  pre.style.cssText =
    'position:fixed;inset:0;padding:16px;background:#fff;color:#c00;font:12px/1.5 monospace;white-space:pre-wrap;overflow:auto;z-index:9999';
  pre.textContent = `启动失败：\n${err?.stack ?? String(err)}\n\n—— 环境 ——\n${environmentSnapshot()}`;
  document.body.appendChild(pre);
});
