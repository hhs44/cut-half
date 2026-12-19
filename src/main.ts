/**
 * 浏览器入口 —— **手感原型就是这里**。
 *
 * `npm run dev` 之后用浏览器打开（手机浏览器也能开）即可玩。
 *
 * URL 参数：
 *   ?fit=width   —— 用真机的宽度对齐策略（默认 contain，方便在电脑上试）
 *   ?level=<id>  —— 指定关卡（见 data/levels.json）
 */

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

/** 未捕获异常显示在页面上（别让报错静默消失） */
function installErrorReporter(): void {
  globalThis.addEventListener('error', (e) => {
    const pre = document.createElement('pre');
    pre.id = 'runtime-error';
    pre.style.cssText =
      'position:fixed;left:0;bottom:0;z-index:99999;font:11px monospace;color:#c00;background:#fff;max-height:40vh;overflow:auto;white-space:pre-wrap';
    pre.textContent = String((e as ErrorEvent).error?.stack ?? (e as ErrorEvent).message);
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

  const renderer = await GameRenderer.create(platform, session);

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
  pre.textContent = `启动失败：\n${err?.stack ?? String(err)}`;
  document.body.appendChild(pre);
});
