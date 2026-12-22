/**
 * 阶段 2 QA：星级口径（ADR-0004 §一 的最终口径）+ 调试参数
 *
 * 背景：第三轮真人试玩出现「第 1 关首刀即中 · 差 0%，却只给 2 星」。
 * 根因（两条，都在这里钉死）：
 *   1. **撤销剑把刀还回去了，那一刀却仍算进星级的刀数** ——
 *      切错 →（3 秒倒计时到点自动撤销 / 手点撤销）→ 再命中：
 *      面板上「首刀即中」徽标成立（刀数复原），但刀数口径算 2 → 2 星。
 *      现在「刀数」= **有效出刀数**（撤销掉的不算），两边同源。
 *   2. **通关面板拿 `session.knives.cap` 当星级刻度** —— cap 会被
 *      「完美连击 +1 刀」和「再切一刀」撑大，于是面板能显示 3 星，
 *      而存档（用基础刀数 initialKnives）记 2 星：**面板与选关界面打架**。
 *      现在面板直接用 core 算好的权威星级。
 */

import { describe, expect, it } from 'vitest';
import { GameSession } from '../GameSession';
import { starsForClear } from '../progress';
import type { CoreEventMap } from '../events';
import type { LevelConfig } from '../types';

const RECT_LEVEL: LevelConfig = {
  id: 'qa-rect',
  name: 'QA 矩形',
  initialKnives: 3,
  countdownSeconds: 3,
  targetRatio: 50,
  background: 0xfff8f0,
  shape: { type: 'rect', x: 0, y: 0, width: 100, height: 100, color: 0xff7f50 },
};

/** 横扫一刀（y = 物体中轴 → 50% 命中；y = 1/4 处 → 切错） */
function swipe(session: GameSession, y: number): void {
  session.beginStroke(0, y);
  for (let x = 0; x <= 100; x += 10) session.addStrokePoint(x, y);
  session.endStroke();
  session.commitCut();
}

/** 收集事件 */
function collect(session: GameSession): {
  cleared: Extract<CoreEventMap['game:level-cleared'], { ratio: number }>[];
  perfect: number;
} {
  const cleared: Extract<CoreEventMap['game:level-cleared'], { ratio: number }>[] = [];
  let perfect = 0;
  session.events.on('game:level-cleared', (payload) => {
    cleared.push(payload);
  });
  session.events.on('game:perfect-cut', () => {
    perfect += 1;
  });
  return {
    get cleared() {
      return cleared;
    },
    get perfect() {
      return perfect;
    },
  };
}

describe('星级口径 —— ADR-0004 §一', () => {
  it('一刀命中 = 3 星 / 两刀 = 2 星 / 三刀 = 1 星', () => {
    expect(starsForClear(1)).toBe(3);
    expect(starsForClear(2)).toBe(2);
    expect(starsForClear(3)).toBe(1);
  });

  it('超过三刀保底 1 星', () => {
    expect(starsForClear(4)).toBe(1);
    expect(starsForClear(99)).toBe(1);
  });

  it('刻度是三档制：基础刀数 > 3 的关卡也不超过 3 星', () => {
    expect(starsForClear(1, 5)).toBe(3);
    expect(starsForClear(2, 5)).toBe(2);
    expect(starsForClear(3, 5)).toBe(1);
  });
});

describe('GameSession —— 有效出刀数（撤销剑撤销掉的那一刀不算）', () => {
  it('一刀命中：通关事件带 cuts=1 / stars=3，并触发 perfect-cut', () => {
    const session = new GameSession(RECT_LEVEL);
    const seen = collect(session);
    swipe(session, 50);
    expect(session.status).toBe('cleared');
    expect(seen.cleared).toHaveLength(1);
    expect(seen.cleared[0].cuts).toBe(1);
    expect(seen.cleared[0].stars).toBe(3);
    expect(seen.perfect).toBe(1);
  });

  it('切错一刀（不用撤销）→ 再命中 = 两刀 = 2 星', () => {
    const session = new GameSession(RECT_LEVEL);
    const seen = collect(session);
    swipe(session, 25); // 切错 → 失败
    expect(session.status).toBe('failed');
    session.continuePlaying();
    swipe(session, 50); // 命中
    expect(session.status).toBe('cleared');
    expect(seen.cleared[0].cuts).toBe(2);
    expect(seen.cleared[0].stars).toBe(2);
    expect(seen.perfect).toBe(0);
  });

  it('切错 → 撤销剑 → 再命中 = 一刀命中 = 3 星（第三轮试玩的 bug）', () => {
    const session = new GameSession(RECT_LEVEL);
    const seen = collect(session);
    swipe(session, 25); // 切错 → 失败
    expect(session.status).toBe('failed');
    expect(session.knives.remaining).toBe(2);
    expect(session.useItem('undo')).toBe(true);
    // 撤销 = 那一刀没出过（刀还回去了）
    expect(session.knives.remaining).toBe(3);
    expect(session.cutsThisRun).toBe(0);
    swipe(session, 50); // 命中
    expect(session.status).toBe('cleared');
    expect(seen.cleared[0].cuts).toBe(1);
    expect(seen.cleared[0].stars).toBe(3);
    expect(seen.perfect).toBe(1);
  });

  it('「再切一刀」道具不撤销那一刀：两刀 = 2 星', () => {
    const session = new GameSession(RECT_LEVEL);
    const seen = collect(session);
    swipe(session, 25); // 切错 → 失败（还剩 2 刀 → 撤销可用，再切一刀不可用）
    // 把刀用光才能拿到 recut：先再错一刀
    session.continuePlaying();
    swipe(session, 30);
    session.continuePlaying();
    swipe(session, 30);
    expect(session.knives.remaining).toBe(0);
    expect(session.useItem('recut')).toBe(true);
    swipe(session, 50);
    expect(session.status).toBe('cleared');
    expect(seen.cleared[0].stars).toBe(1); // 4 刀 → 保底 1 星
    expect(seen.cleared[0].cuts).toBe(4);
  });

  it('连击奖励刀不污染星级刻度：奖励刀 +1 时两刀仍是 2 星', () => {
    const session = new GameSession(RECT_LEVEL, { knifeBonus: 1 });
    const seen = collect(session);
    expect(session.knives.cap).toBe(4); // 奖励刀只在刀数域
    expect(session.levelConfig.initialKnives).toBe(3); // 刻度仍是基础值
    swipe(session, 25); // 切错
    session.continuePlaying();
    swipe(session, 50); // 命中
    expect(seen.cleared[0].cuts).toBe(2);
    expect(seen.cleared[0].stars).toBe(2); // 不是 3
  });
});
