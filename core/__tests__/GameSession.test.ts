import { beforeEach, describe, expect, it } from 'vitest';
import { GameSession } from '../GameSession';
import { ITEM_IDS } from '../items';
import type { LevelConfig } from '../types';
import type { CoreEventMap } from '../events';

const LEVEL: LevelConfig = {
  id: 'test-rect',
  name: '测试矩形',
  initialKnives: 3,
  countdownSeconds: 3,
  targetRatio: 50,
  background: 0xfff8f0,
  shape: {
    type: 'rect',
    x: 130,
    y: 380,
    width: 460,
    height: 300,
    color: 0xff7f50,
    cornerRadius: 24,
  },
};

const RECT = { x: 130, y: 380, width: 460, height: 300 };
const CX = RECT.x + RECT.width / 2; // 360
const CY = RECT.y + RECT.height / 2; // 530

function makeSession(): GameSession {
  return new GameSession(LEVEL);
}

/** 模拟一次横切（穿过矩形） */
function swipe(session: GameSession, x1: number, y1: number, x2: number, y2: number, steps = 20): void {
  session.beginStroke(x1, y1, 0);
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    session.addStrokePoint(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, i * 16);
  }
  session.endStroke();
}

/** 记录所有事件 */
function record(session: GameSession) {
  const seen: Array<{ type: keyof CoreEventMap; payload: unknown }> = [];
  const types: Array<keyof CoreEventMap> = [
    'game:stroke-started',
    'game:stroke-moved',
    'game:stroke-ended',
    'game:undo',
    'game:cut-result',
    'game:level-cleared',
    'game:failed',
    'game:game-over',
    'game:restarted',
    'item:availability',
    'item:countdown-tick',
    'item:countdown-expired',
    'item:used',
    'item:recut-offer',
  ];
  for (const type of types) {
    session.events.on(type, (payload) => seen.push({ type, payload }));
  }
  return {
    seen,
    of: <T extends keyof CoreEventMap>(type: T) =>
      seen.filter((s) => s.type === type).map((s) => s.payload as CoreEventMap[T]),
  };
}

describe('GameSession —— 开局状态', () => {
  let session: GameSession;
  beforeEach(() => {
    session = makeSession();
  });

  it('初始 3 刀', () => {
    expect(session.knives.remaining).toBe(3);
  });

  it('status 初始是 playing', () => {
    expect(session.status).toBe('playing');
  });

  it('rect 来自关卡配置', () => {
    expect(session.rect).toEqual(RECT);
  });
});

describe('GameSession —— 挥刀交互（ADR-0003）', () => {
  it('正中水平一刀 → 通关，不消耗刀数', () => {
    const session = makeSession();
    const seen = record(session);
    swipe(session, 20, CY, 700, CY);

    expect(session.status).toBe('cutting');
    const ended = seen.of('game:stroke-ended')[0];
    expect(ended?.result.kind).toBe('cut');
    if (ended?.result.kind !== 'cut') return;
    expect(ended.result.ratio).toBe(50);

    session.commitCut();
    expect(session.status).toBe('cleared');
    expect(session.knives.remaining).toBe(3);
    expect(seen.of('game:level-cleared')).toHaveLength(1);
    expect(seen.of('game:cut-result')[0]).toMatchObject({ ratio: 50, success: true });
  });

  it('偏一刀 → 失败 −1 刀 + 启动倒计时', () => {
    const session = makeSession();
    const seen = record(session);
    swipe(session, 20, 450, 700, 450); // 顶部 70/300 → 23%

    session.commitCut();
    expect(session.status).toBe('failed');
    expect(session.knives.remaining).toBe(2);
    expect(seen.of('game:failed')[0]).toMatchObject({ ratio: 23, knivesRemaining: 2 });
    expect(seen.of('item:countdown-tick')[0]).toEqual({ remaining: 3, total: 3 });
    expect(session.countdown.running).toBe(true);
  });

  it('没划到物体 → 不出刀、不耗刀、回到 playing', () => {
    const session = makeSession();
    const seen = record(session);
    swipe(session, 0, 100, 720, 100);

    expect(session.status).toBe('playing');
    expect(session.knives.remaining).toBe(3);
    const ended = seen.of('game:stroke-ended')[0];
    expect(ended?.result.kind).toBe('miss');
    // 没走到判定，所以也不该有 cut-result
    expect(seen.of('game:cut-result')).toHaveLength(0);
  });

  it('轨迹太短（误触）→ 不出刀', () => {
    const session = makeSession();
    session.beginStroke(CX, CY, 0);
    for (let i = 1; i <= 8; i += 1) session.addStrokePoint(CX + i, CY + (i % 2), i * 16);
    const result = session.endStroke();

    expect(result?.kind).toBe('misfire');
    expect(session.status).toBe('playing');
    expect(session.knives.remaining).toBe(3);
  });

  it('采样点太少（误触）→ 不出刀', () => {
    const session = makeSession();
    session.beginStroke(CX, CY, 0);
    session.addStrokePoint(CX + 200, CY, 16);
    const result = session.endStroke();

    expect(result?.kind).toBe('misfire');
    expect(session.status).toBe('playing');
  });

  it('斜着一刀从角到角 → 也能通关', () => {
    const session = makeSession();
    swipe(session, RECT.x, RECT.y, RECT.x + RECT.width, RECT.y + RECT.height);
    session.commitCut();
    expect(session.status).toBe('cleared');
  });

  it('非 playing 状态不能开始挥刀', () => {
    const session = makeSession();
    swipe(session, 20, CY, 700, CY);
    session.commitCut();
    expect(session.beginStroke(0, 0)).toBe(false);
  });

  it('cutting 状态下 endStroke 无效', () => {
    const session = makeSession();
    swipe(session, 20, CY, 700, CY);
    expect(session.endStroke()).toBeNull();
  });
});

describe('GameSession —— 倒计时与道具', () => {
  it('倒计时 tick 3 → 2 → 1 → 0', () => {
    const session = makeSession();
    const seen = record(session);
    swipe(session, 20, 450, 700, 450);
    session.commitCut();

    session.tickCountdown();
    session.tickCountdown();
    session.tickCountdown();

    const ticks = seen.of('item:countdown-tick').map((p) => p.remaining);
    expect(ticks).toEqual([3, 2, 1, 0]);
    expect(session.countdown.expired).toBe(true);
  });

  it('倒计时归零且有 undo → 自动撤销（刀数恢复、物体恢复）', () => {
    const session = makeSession();
    const seen = record(session);
    swipe(session, 20, 450, 700, 450);
    session.commitCut();
    expect(session.knives.remaining).toBe(2);

    session.tickCountdown();
    session.tickCountdown();
    session.tickCountdown();

    expect(seen.of('item:countdown-expired')[0]).toEqual({ outcome: 'auto-undo' });
    expect(seen.of('item:used')[0]).toMatchObject({ item: 'undo', knivesRemaining: 3 });
    expect(session.knives.remaining).toBe(3);
    expect(session.status).toBe('playing');
    expect(seen.of('game:undo')).toHaveLength(1);
    expect(session.lastCut).toBeNull();
  });

  it('手动用撤销剑：刀数恢复 + 广播物体恢复', () => {
    const session = makeSession();
    const seen = record(session);
    swipe(session, 20, 450, 700, 450);
    session.commitCut();

    expect(session.useItem(ITEM_IDS.UNDO)).toBe(true);
    expect(session.knives.remaining).toBe(3);
    expect(session.status).toBe('playing');
    expect(session.inventory.undo).toBe(0);
    expect(seen.of('game:undo')).toHaveLength(1);
  });

  it('没刀时不能撤销，只能 recut', () => {
    const session = makeSession();
    for (let i = 0; i < 2; i += 1) {
      swipe(session, 20, 450, 700, 450);
      session.commitCut();
      session.continuePlaying();
    }
    swipe(session, 20, 450, 700, 450);
    session.commitCut();
    expect(session.knives.remaining).toBe(0);
    expect(session.availability).toEqual({ undo: false, recut: true });
    expect(session.useItem(ITEM_IDS.UNDO)).toBe(false);
    expect(session.useItem(ITEM_IDS.RECUT)).toBe(true);
    expect(session.knives.remaining).toBe(1);
    expect(session.inventory.recut).toBe(0);
  });

  it('recut 后刀数上限 +1', () => {
    const session = makeSession();
    for (let i = 0; i < 2; i += 1) {
      swipe(session, 20, 450, 700, 450);
      session.commitCut();
      session.continuePlaying();
    }
    swipe(session, 20, 450, 700, 450);
    session.commitCut();
    session.useItem(ITEM_IDS.RECUT);
    expect(session.knives.cap).toBe(4);
  });

  it('道具不跨局：restart 后库存恢复', () => {
    const session = makeSession();
    swipe(session, 20, 450, 700, 450);
    session.commitCut();
    session.useItem(ITEM_IDS.UNDO);
    expect(session.inventory.undo).toBe(0);

    session.restart();
    expect(session.inventory).toEqual({ undo: 1, recut: 1 });
    expect(session.knives.remaining).toBe(3);
    expect(session.status).toBe('playing');
  });
});

describe('GameSession —— 游戏失败', () => {
  it('刀用完 + 无道具 → game-over', () => {
    const session = makeSession();
    const seen = record(session);

    // 第 1、2 刀失败后选择继续
    for (let i = 0; i < 2; i += 1) {
      swipe(session, 20, 450, 700, 450);
      session.commitCut();
      session.continuePlaying();
    }
    // 第 3 刀失败 → 剩 0 刀 → recut 可用
    swipe(session, 20, 450, 700, 450);
    session.commitCut();
    expect(session.knives.remaining).toBe(0);
    expect(session.availability).toEqual({ undo: false, recut: true });

    session.tickCountdown();
    session.tickCountdown();
    session.tickCountdown();
    expect(seen.of('item:countdown-expired')[0]).toEqual({ outcome: 'offer-recut' });
    expect(session.status).toBe('failed');
    expect(seen.of('game:game-over')).toHaveLength(0);

    session.useItem(ITEM_IDS.RECUT);
    expect(session.knives.remaining).toBe(1);
    expect(session.status).toBe('playing');
  });

  it('道具全部耗尽 + 刀用完 → game-over', () => {
    const session = makeSession();
    const seen = record(session);

    // 用掉撤销剑
    swipe(session, 20, 450, 700, 450);
    session.commitCut();
    session.useItem(ITEM_IDS.UNDO);
    expect(session.inventory.undo).toBe(0);

    // 用掉 recut（先把刀耗到 0）
    for (let i = 0; i < 2; i += 1) {
      swipe(session, 20, 450, 700, 450);
      session.commitCut();
      session.continuePlaying();
    }
    swipe(session, 20, 450, 700, 450);
    session.commitCut();
    expect(session.knives.remaining).toBe(0);
    session.useItem(ITEM_IDS.RECUT);
    expect(session.inventory.recut).toBe(0);

    // 再切一刀 → 0 刀且无道具
    swipe(session, 20, 450, 700, 450);
    session.commitCut();
    expect(session.knives.remaining).toBe(0);
    session.tickCountdown();
    session.tickCountdown();
    session.tickCountdown();

    expect(seen.of('item:countdown-expired')[0]).toEqual({ outcome: 'game-over' });
    expect(session.status).toBe('game-over');
    expect(seen.of('game:game-over')).toHaveLength(1);
  });

  it('还有刀但道具用尽 → 倒计时归零后是 continue，不是 game-over', () => {
    const session = makeSession();
    const seen = record(session);
    swipe(session, 20, 450, 700, 450);
    session.commitCut();
    session.useItem(ITEM_IDS.UNDO); // 撤销剑用完
    swipe(session, 20, 450, 700, 450);
    session.commitCut(); // 剩 1 刀

    session.tickCountdown();
    session.tickCountdown();
    session.tickCountdown();

    expect(seen.of('item:countdown-expired')[0]).toEqual({ outcome: 'continue' });
    expect(session.status).toBe('failed');
    expect(seen.of('game:game-over')).toHaveLength(0);
  });
});
