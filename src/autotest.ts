/**
 * 端到端自检脚本（`?autotest=1`）。
 *
 * 在真实浏览器里跑，走**和玩家完全一样**的输入路径：
 *   模拟拖动切割线 → 模拟点「切」按钮 → 观察 core 的状态变化。
 *
 * 结果写进 `#autotest` 元素，headless Chrome 用 `--dump-dom` 就能读到。
 * 目的是在没有真机的情况下，也能证明「渲染层 + core」这条链路是通的。
 */

import type { GameSession } from '../core';
import type { GameRenderer } from '../render/GameRenderer';

const CUT_BUTTON_CENTER = { x: 360, y: 1186 };

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 等某个条件成立（最多等 timeoutMs） */
async function waitFor(predicate: () => boolean, timeoutMs = 8000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await sleep(50);
  }
  return predicate();
}

export interface AutotestResult {
  passed: boolean;
  lines: string[];
}

export async function runAutotest(session: GameSession, renderer: GameRenderer): Promise<AutotestResult> {
  const lines: string[] = [];
  const shape = session.levelConfig.shape;
  const midX = shape.x + shape.width / 2;
  const middleY = shape.y + shape.height / 2;

  const check = (name: string, ok: boolean, detail: string) => {
    lines.push(`${ok ? 'PASS' : 'FAIL'} | ${name} | ${detail}`);
    return ok;
  };

  let passed = true;

  // 1) 初始状态
  passed = check('初始刀数 = 3', session.knives.remaining === 3, `remaining=${session.knives.remaining}`) && passed;
  passed =
    check('切割线初始在物体底部', session.cutY === shape.y + shape.height, `cutY=${session.cutY}`) && passed;

  // 2) 拖动切割线到正中间 → 比例应为 50
  renderer.simulatePointer('down', midX, session.cutY);
  renderer.simulatePointer('move', midX, middleY);
  renderer.simulatePointer('up', midX, middleY);
  passed = check('拖到中间 → 比例 50', session.ratio === 50, `ratio=${session.ratio}`) && passed;

  // 3) 拖出边界 → 被钳制
  renderer.simulatePointer('down', midX, middleY);
  renderer.simulatePointer('move', midX, shape.y - 500);
  renderer.simulatePointer('up', midX, shape.y - 500);
  passed =
    check('拖出上边界 → 钳制到顶部', session.cutY === shape.y, `cutY=${session.cutY}`) && passed;
  passed = check('钳制后比例 = 0', session.ratio === 0, `ratio=${session.ratio}`) && passed;

  // 4) 点「切」按钮 → 切错 → 失败、扣 1 刀、进入倒计时
  renderer.simulatePointer('down', CUT_BUTTON_CENTER.x, CUT_BUTTON_CENTER.y);
  renderer.simulatePointer('up', CUT_BUTTON_CENTER.x, CUT_BUTTON_CENTER.y);
  await waitFor(() => session.status === 'failed'); // 等刀光 + 掉落动画
  passed = check('切错 → status = failed', session.status === 'failed', `status=${session.status}`) && passed;
  passed = check('切错扣 1 刀', session.knives.remaining === 2, `remaining=${session.knives.remaining}`) && passed;
  passed =
    check('倒计时已启动', session.countdown.running, `countdown=${JSON.stringify(session.countdown)}`) && passed;

  // 5) 用撤销剑 → 刀数恢复、切割线回退
  const used = session.useItem('undo');
  passed = check('撤销剑可用并生效', used, `used=${used}`) && passed;
  passed = check('撤销后刀数恢复为 3', session.knives.remaining === 3, `remaining=${session.knives.remaining}`) && passed;
  passed = check('撤销后回到 playing', session.status === 'playing', `status=${session.status}`) && passed;

  // 6) 拖到中间再切 → 通关
  renderer.simulatePointer('down', midX, session.cutY);
  renderer.simulatePointer('move', midX, middleY);
  renderer.simulatePointer('up', midX, middleY);
  renderer.simulatePointer('down', CUT_BUTTON_CENTER.x, CUT_BUTTON_CENTER.y);
  renderer.simulatePointer('up', CUT_BUTTON_CENTER.x, CUT_BUTTON_CENTER.y);
  await waitFor(() => session.status === 'cleared');
  passed = check('切到 50% → 通关', session.status === 'cleared', `status=${session.status}`) && passed;
  passed = check('通关不消耗刀数', session.knives.remaining === 3, `remaining=${session.knives.remaining}`) && passed;

  lines.push(`RESULT | ${passed ? 'ALL PASS' : 'HAS FAILURE'}`);
  return { passed, lines };
}

/**
 * 摆一个指定场景（给截图用）：`?scene=fail|clear|gameover|play`
 */
export async function showScene(
  session: GameSession,
  renderer: GameRenderer,
  scene: string,
): Promise<void> {
  const shape = session.levelConfig.shape;
  const midX = shape.x + shape.width / 2;

  if (scene === 'play') {
    renderer.simulatePointer('down', midX, session.cutY);
    renderer.simulatePointer('move', midX, shape.y + shape.height * 0.45);
    renderer.simulatePointer('up', midX, shape.y + shape.height * 0.45);
    return;
  }

  if (scene === 'fail') {
    renderer.simulatePointer('down', midX, session.cutY);
    renderer.simulatePointer('move', midX, shape.y + shape.height * 0.3);
    renderer.simulatePointer('up', midX, shape.y + shape.height * 0.3);
    renderer.simulatePointer('down', CUT_BUTTON_CENTER.x, CUT_BUTTON_CENTER.y);
    renderer.simulatePointer('up', CUT_BUTTON_CENTER.x, CUT_BUTTON_CENTER.y);
    await waitFor(() => session.status === 'failed');
    return;
  }

  if (scene === 'clear') {
    renderer.simulatePointer('down', midX, session.cutY);
    renderer.simulatePointer('move', midX, shape.y + shape.height / 2);
    renderer.simulatePointer('up', midX, shape.y + shape.height / 2);
    renderer.simulatePointer('down', CUT_BUTTON_CENTER.x, CUT_BUTTON_CENTER.y);
    renderer.simulatePointer('up', CUT_BUTTON_CENTER.x, CUT_BUTTON_CENTER.y);
    await waitFor(() => session.status === 'cleared');
    return;
  }

  if (scene === 'gameover') {
    for (let i = 0; i < 3; i += 1) {
      renderer.simulatePointer('down', midX, session.cutY);
      renderer.simulatePointer('move', midX, shape.y + shape.height * 0.3);
      renderer.simulatePointer('up', midX, shape.y + shape.height * 0.3);
      renderer.simulatePointer('down', CUT_BUTTON_CENTER.x, CUT_BUTTON_CENTER.y);
      renderer.simulatePointer('up', CUT_BUTTON_CENTER.x, CUT_BUTTON_CENTER.y);
      await waitFor(() => session.status === 'failed');
      if (i < 2) session.continuePlaying();
    }
    // 用完 recut 再切一刀 → 游戏失败
    session.useItem('recut');
    renderer.simulatePointer('down', midX, session.cutY);
    renderer.simulatePointer('move', midX, shape.y + shape.height * 0.3);
    renderer.simulatePointer('up', midX, shape.y + shape.height * 0.3);
    renderer.simulatePointer('down', CUT_BUTTON_CENTER.x, CUT_BUTTON_CENTER.y);
    renderer.simulatePointer('up', CUT_BUTTON_CENTER.x, CUT_BUTTON_CENTER.y);
    await waitFor(() => session.status === 'game-over');
  }
}

/** 把结果写进 DOM（headless Chrome --dump-dom 可读） */
export function writeAutotestResult(result: AutotestResult): void {
  const pre = document.createElement('pre');
  pre.id = 'autotest';
  pre.textContent = result.lines.join('\n');
  pre.style.cssText = 'position:fixed;left:0;top:0;z-index:99999;font:11px monospace;color:#000;background:#fff';
  document.body.appendChild(pre);
}
