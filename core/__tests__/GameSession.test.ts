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

const TOP = LEVEL.shape.y;
const BOTTOM = LEVEL.shape.y + LEVEL.shape.height;
const MIDDLE = TOP + LEVEL.shape.height / 2; // 530

function makeSession(): GameSession {
  return new GameSession(LEVEL);
}

/** 记录所有事件 */
function record(session: GameSession) {
  const seen: Array<{ type: keyof CoreEventMap; payload: unknown }> = [];
  const types: Array<keyof CoreEventMap> = [
    'game:cutline-changed',
    'game:cut-started',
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

  it('切割线初始在物体底部（PRD 6.5，默认会失败的极端位置）', () => {
    expect(session.cutY).toBe(BOTTOM);
    expect(session.ratio).toBe(100);
  });

  it('status 初始是 playing', () => {
    expect(session.status).toBe('playing');
  });
});

describe('GameSession —— 拖动切割线', () => {
  it('1:1 跟手、吸附整数像素', () => {
    const session = makeSession();
    const seen = record(session);
    session.setCutY(MIDDLE + 0.4);
    expect(session.cutY).toBe(MIDDLE);
    expect(session.ratio).toBe(50);
    expect(seen.of('game:cutline-changed')).toHaveLength(1);
  });

  it('钳制在物体上下边界内', () => {
    const session = makeSession();
    session.setCutY(-9999);
    expect(session.cutY).toBe(TOP);
    session.setCutY(99999);
    expect(session.cutY).toBe(BOTTOM);
  });

  it('非 playing 状态不能拖动', () => {
    const session = makeSession();
    session.requestCut();
    session.commitCut();
    const before = session.cutY;
    session.setCutY(TOP);
    expect(session.cutY).toBe(before);
  });
});

describe('GameSession —— 切中 50% → 通关', () => {
  it('不消耗刀数，直接通关', () => {
    const session = makeSession();
    const seen = record(session);
    session.setCutY(MIDDLE);
    const ratio = session.requestCut();
    expect(ratio).toBe(50);
    expect(session.status).toBe('cutting');

    session.commitCut();
    expect(session.status).toBe('cleared');
    expect(session.knives.remaining).toBe(3);
    expect(seen.of('game:level-cleared')).toHaveLength(1);
    expect(seen.of('game:cut-result')[0]).toMatchObject({ ratio: 50, success: true });
  });

  it('通关后不能再切', () => {
    const session = makeSession();
    session.setCutY(MIDDLE);
    session.requestCut();
    session.commitCut();
    expect(session.requestCut()).toBeNull();
  });
});

describe('GameSession —— 切错 → 失败 → 3 秒倒计时', () => {
  it('−1 刀、失败事件、启动倒计时', () => {
    const session = makeSession();
    const seen = record(session);
    session.setCutY(TOP + 100); // 33%
    session.requestCut();
    session.commitCut();

    expect(session.status).toBe('failed');
    expect(session.knives.remaining).toBe(2);
    expect(seen.of('game:failed')).toHaveLength(1);
    expect(seen.of('game:failed')[0]).toMatchObject({ ratio: 33, knivesRemaining: 2 });
    expect(seen.of('item:availability')[0]).toEqual({ undo: true, recut: false });
    expect(seen.of('item:countdown-tick')[0]).toEqual({ remaining: 3, total: 3 });
    expect(session.countdown.running).toBe(true);
  });

  it('倒计时 tick 3 → 2 → 1 → 0', () => {
    const session = makeSession();
    const seen = record(session);
    session.setCutY(TOP + 100);
    session.requestCut();
    session.commitCut();

    session.tickCountdown();
    session.tickCountdown();
    session.tickCountdown();

    const ticks = seen.of('item:countdown-tick').map((p) => p.remaining);
    expect(ticks).toEqual([3, 2, 1, 0]);
    expect(session.countdown.expired).toBe(true);
  });

  it('倒计时归零且有 undo → 自动撤销（刀数与切割线都恢复）', () => {
    const session = makeSession();
    const seen = record(session);
    session.setCutY(TOP + 100);
    session.requestCut();
    session.commitCut();
    expect(session.knives.remaining).toBe(2);

    session.tickCountdown();
    session.tickCountdown();
    session.tickCountdown();

    expect(seen.of('item:countdown-expired')[0]).toEqual({ outcome: 'auto-undo' });
    expect(seen.of('item:used')[0]).toMatchObject({ item: 'undo', knivesRemaining: 3 });
    expect(session.knives.remaining).toBe(3);
    expect(session.cutY).toBe(TOP + 100); // 切割线回到失败前的位置
    expect(session.status).toBe('playing');
  });
});

describe('GameSession —— 道具', () => {
  it('手动用撤销剑：刀数恢复 + 切割线回退', () => {
    const session = makeSession();
    const seen = record(session);
    session.setCutY(TOP + 100);
    session.requestCut();
    session.commitCut();

    expect(session.useItem(ITEM_IDS.UNDO)).toBe(true);
    expect(session.knives.remaining).toBe(3);
    expect(session.cutY).toBe(TOP + 100);
    expect(session.status).toBe('playing');
    expect(session.inventory.undo).toBe(0);
    expect(seen.of('item:used')[0]).toMatchObject({ item: 'undo' });
  });

  it('没刀时不能撤销，只能 recut', () => {
    const session = makeSession();
    // 连切三次，耗光 3 刀（第 1、2 次失败后选择「再切一刀」继续）
    for (let i = 0; i < 2; i += 1) {
      session.setCutY(TOP + 100);
      session.requestCut();
      session.commitCut();
      session.continuePlaying();
    }
    session.setCutY(TOP + 100);
    session.requestCut();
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
      session.setCutY(TOP + 100);
      session.requestCut();
      session.commitCut();
      session.continuePlaying();
    }
    session.setCutY(TOP + 100);
    session.requestCut();
    session.commitCut();
    session.useItem(ITEM_IDS.RECUT);
    expect(session.knives.cap).toBe(4);
  });

  it('道具不跨局：restart 后库存恢复', () => {
    const session = makeSession();
    session.setCutY(TOP + 100);
    session.requestCut();
    session.commitCut();
    session.useItem(ITEM_IDS.UNDO);
    expect(session.inventory.undo).toBe(0);

    session.restart();
    expect(session.inventory).toEqual({ undo: 1, recut: 1 });
    expect(session.knives.remaining).toBe(3);
    expect(session.cutY).toBe(BOTTOM);
    expect(session.status).toBe('playing');
  });
});

describe('GameSession —— 游戏失败', () => {
  it('刀用完 + 无道具 → game-over', () => {
    const session = makeSession();
    const seen = record(session);

    // 第 1 刀：失败 → 撤销剑可用（但这局我们不用，改为 continuePlaying）
    session.setCutY(TOP + 100);
    session.requestCut();
    session.commitCut();
    session.continuePlaying(); // 剩 2 刀，撤销剑还在

    // 第 2 刀：失败 → 剩 1 刀
    session.setCutY(TOP + 100);
    session.requestCut();
    session.commitCut();
    session.continuePlaying(); // 剩 1 刀

    // 第 3 刀：失败 → 剩 0 刀 → recut 可用
    session.setCutY(TOP + 100);
    session.requestCut();
    session.commitCut();
    expect(session.knives.remaining).toBe(0);
    expect(session.availability).toEqual({ undo: false, recut: true });

    // 倒计时归零 → 弹广告而不是直接失败
    session.tickCountdown();
    session.tickCountdown();
    session.tickCountdown();
    expect(seen.of('item:countdown-expired')[0]).toEqual({ outcome: 'offer-recut' });
    expect(session.status).toBe('failed');
    expect(seen.of('game:game-over')).toHaveLength(0);

    // 看完广告 → +1 刀，回到游戏
    session.useItem(ITEM_IDS.RECUT);
    expect(session.knives.remaining).toBe(1);
    expect(session.status).toBe('playing');
  });

  it('道具全部耗尽 + 刀用完 → game-over', () => {
    const session = makeSession();
    const seen = record(session);

    // 用掉撤销剑
    session.setCutY(TOP + 100);
    session.requestCut();
    session.commitCut();
    session.useItem(ITEM_IDS.UNDO);
    expect(session.inventory.undo).toBe(0);

    // 用掉 recut（需要先把刀耗到 0）
    for (let i = 0; i < 2; i += 1) {
      session.setCutY(TOP + 100);
      session.requestCut();
      session.commitCut();
      session.continuePlaying();
    }
    session.setCutY(TOP + 100);
    session.requestCut();
    session.commitCut();
    expect(session.knives.remaining).toBe(0);
    session.useItem(ITEM_IDS.RECUT);
    expect(session.inventory.recut).toBe(0);
    expect(session.knives.remaining).toBe(1);

    // 再切一刀 → 0 刀，且没有任何道具 → 倒计时归零后 game-over
    session.setCutY(TOP + 100);
    session.requestCut();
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
    session.setCutY(TOP + 100);
    session.requestCut();
    session.commitCut();
    session.useItem(ITEM_IDS.UNDO); // 撤销剑用完
    session.setCutY(TOP + 100);
    session.requestCut();
    session.commitCut(); // 剩 1 刀

    session.tickCountdown();
    session.tickCountdown();
    session.tickCountdown();

    expect(seen.of('item:countdown-expired')[0]).toEqual({ outcome: 'continue' });
    expect(session.status).toBe('failed');
    expect(seen.of('game:game-over')).toHaveLength(0);
  });
});
