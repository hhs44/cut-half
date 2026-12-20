/**
 * 端到端自检脚本（`?autotest=1`）。
 *
 * 在真实浏览器里跑，走**和玩家完全一样**的输入路径（模拟挥刀手势）：
 *   模拟按下 → 一串 move 采样 → 抬起 → 观察 core 的状态变化。
 *
 * 结果写进 `#autotest` 元素，headless Chrome 用 `--dump-dom` 就能读到。
 */

import type { GameSession } from '../core';
import type { GameRenderer } from '../render/GameRenderer';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 等某个条件成立（最多等 timeoutMs） */
async function waitFor(predicate: () => boolean, timeoutMs = 10000): Promise<boolean> {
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

/** 用真实指针事件模拟一次挥刀（设计稿坐标，直线） */
async function swipe(
  renderer: GameRenderer,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  steps = 14,
): Promise<void> {
  renderer.simulatePointer('down', x1, y1);
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    renderer.simulatePointer('move', x1 + (x2 - x1) * t, y1 + (y2 - y1) * t);
    await sleep(16);
  }
  renderer.simulatePointer('up', x2, y2);
}

export async function runAutotest(session: GameSession, renderer: GameRenderer): Promise<AutotestResult> {
  const lines: string[] = [];
  const shape = session.levelConfig.shape;
  const cx = shape.x + shape.width / 2;
  const cy = shape.y + shape.height / 2;

  const check = (name: string, ok: boolean, detail: string) => {
    lines.push(`${ok ? 'PASS' : 'FAIL'} | ${name} | ${detail}`);
    return ok;
  };

  let passed = true;

  // 直接进游戏（主菜单由专门用例覆盖）
  renderer.simulateStartForTest();
  passed = check('进入游戏场景', session.status === 'playing', `status=${session.status}`) && passed;

  // 1) 初始状态
  passed = check('初始刀数 = 3', session.knives.remaining === 3, `remaining=${session.knives.remaining}`) && passed;

  // 2) 挥一刀切在正中（水平）→ 通关
  await swipe(renderer, 20, cy, 700, cy);
  await waitFor(() => session.status === 'cutting');
  passed = check('水平挥刀 → 进入切割动画', session.status === 'cutting', `status=${session.status}`) && passed;
  await waitFor(() => session.status === 'cleared');
  passed = check('切到 50% → 通关', session.status === 'cleared', `status=${session.status}`) && passed;
  passed = check('通关不消耗刀数', session.knives.remaining === 3, `remaining=${session.knives.remaining}`) && passed;

  // 3) 再来一局，测失败分支
  session.restart();
  await sleep(300);

  // 没划到物体 → 不出刀
  await swipe(renderer, 0, 120, 720, 120);
  passed = check('没划到物体 → 不出刀不耗刀', session.knives.remaining === 3 && session.status === 'playing',
    `status=${session.status} knives=${session.knives.remaining}`) && passed;

  // 误触（位移太短）
  renderer.simulatePointer('down', cx, cy);
  for (let i = 1; i <= 6; i += 1) renderer.simulatePointer('move', cx + i * 2, cy + (i % 2));
  renderer.simulatePointer('up', cx + 12, cy);
  passed = check('轨迹过短 → 误触不出刀', session.status === 'playing' && session.knives.remaining === 3,
    `status=${session.status}`) && passed;

  // 斜着切偏 → 失败、扣刀、倒计时
  await swipe(renderer, shape.x, shape.y, shape.x + shape.width * 0.4, shape.y + shape.height);
  await waitFor(() => session.status === 'failed');
  passed = check('切偏 → 失败并扣 1 刀', session.status === 'failed' && session.knives.remaining === 2,
    `status=${session.status} knives=${session.knives.remaining}`) && passed;
  passed = check('失败后启动 3 秒倒计时', session.countdown.running,
    `countdown=${JSON.stringify(session.countdown)}`) && passed;

  // 撤销剑 → 刀数恢复 + 回到 playing
  const used = session.useItem('undo');
  passed = check('撤销剑生效', used && session.status === 'playing' && session.knives.remaining === 3,
    `used=${used} knives=${session.knives.remaining}`) && passed;

  // 4) 斜着从角到角 → 也能通关
  await swipe(renderer, shape.x, shape.y, shape.x + shape.width, shape.y + shape.height);
  await waitFor(() => session.status === 'cleared');
  passed = check('对角挥刀 → 通关', session.status === 'cleared', `status=${session.status}`) && passed;

  // 5) 主菜单回归
  session.restart();
  renderer.simulatePointer('down', 360, 812); // 菜单里的「开始游戏」
  renderer.simulatePointer('up', 360, 812);
  await sleep(300);

  lines.push(`RESULT | ${passed ? 'ALL PASS' : 'HAS FAILURE'}`);
  return { passed, lines };
}

/**
 * 摆一个指定场景（给截图 / 演示用）：`?scene=fail|clear|gameover|play`
 */
export async function showScene(
  session: GameSession,
  renderer: GameRenderer,
  scene: string,
): Promise<void> {
  const shape = session.levelConfig.shape;
  renderer.simulateStartForTest();
  await sleep(200);

  if (scene === 'play') return;

  if (scene === 'fail' || scene === 'gameover') {
    if (scene === 'gameover') {
      // 先把道具和刀都耗光
      for (let i = 0; i < 2; i += 1) {
        await swipe(renderer, 20, shape.y + shape.height * 0.25, 700, shape.y + shape.height * 0.25);
        await waitFor(() => session.status === 'failed');
        session.continuePlaying();
      }
      await swipe(renderer, 20, shape.y + shape.height * 0.25, 700, shape.y + shape.height * 0.25);
      await waitFor(() => session.status === 'failed');
      session.useItem('recut');
    }
    await swipe(renderer, 20, shape.y + shape.height * 0.25, 700, shape.y + shape.height * 0.25);
    await waitFor(() => session.status === 'failed');
    return;
  }

  if (scene === 'clear') {
    await swipe(renderer, 20, shape.y + shape.height / 2, 700, shape.y + shape.height / 2);
    await waitFor(() => session.status === 'cleared');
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
