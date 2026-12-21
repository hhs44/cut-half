/**
 * ADR-0004 C2：GameSession 的三处泛化
 *   1. 镂空形状（外环 + 洞）的判定与两侧轮廓；
 *   2. 一刀双切（多物体）：一刀同时作用于所有物体，每个都要 50%；
 *   3. 每刀限时：到点 = 该刀判失败（走现有失败流程，不冻结动画）。
 *
 * 另附「C1 行为照旧」的回归断言（单形状单轮廓关卡的判定结果不含新字段）。
 */

import { describe, expect, it } from 'vitest';
import { GameSession } from '../GameSession';
import type { CoreEventMap } from '../events';
import type { LevelConfig } from '../types';

/** 圆环：外圆 r=160 + 内圆 r=80（同心，中心 (360,480)） */
const RING_LEVEL: LevelConfig = {
  id: 'test-ring',
  name: '测试圆环',
  initialKnives: 3,
  countdownSeconds: 3,
  targetRatio: 50,
  background: 0xfff0f5,
  shape: {
    type: 'circle',
    x: 200,
    y: 320,
    width: 320,
    height: 320,
    color: 0xffb6c1,
    holes: [{ type: 'circle', x: 280, y: 400, width: 160, height: 160 }],
  },
};

/** 双切：两个方块并排（同高同 y → 水平中轴一刀同时切中两个） */
const DUAL_LEVEL: LevelConfig = {
  id: 'test-dual',
  name: '测试双切',
  initialKnives: 3,
  countdownSeconds: 3,
  targetRatio: 50,
  background: 0xf0fff4,
  objectCount: 2,
  shape: { type: 'square', x: 120, y: 380, width: 200, height: 200, color: 0xf4a460 },
  extraShapes: [
    { type: 'square', x: 400, y: 380, width: 200, height: 200, color: 0xf4a460 },
  ],
};

/** 双切但两个物体不同心：水平中轴只能切中一个 → 整刀失败 */
const DUAL_UNEVEN_LEVEL: LevelConfig = {
  id: 'test-dual-uneven',
  name: '测试双切不齐',
  initialKnives: 3,
  countdownSeconds: 3,
  targetRatio: 50,
  background: 0xf0fff4,
  objectCount: 2,
  shape: { type: 'square', x: 120, y: 380, width: 200, height: 200, color: 0xf4a460 },
  extraShapes: [
    { type: 'square', x: 400, y: 400, width: 120, height: 120, color: 0xf4a460 },
  ],
};

/** 限时关卡：每刀 5 秒 */
const TIMED_LEVEL: LevelConfig = {
  id: 'test-timed',
  name: '测试限时',
  initialKnives: 3,
  countdownSeconds: 3,
  targetRatio: 50,
  background: 0xfff0f5,
  timeLimitSeconds: 5,
  shape: { type: 'circle', x: 200, y: 320, width: 320, height: 320, color: 0xff6347 },
};

const RECT_LEVEL: LevelConfig = {
  id: 'test-rect',
  name: '测试矩形',
  initialKnives: 3,
  countdownSeconds: 3,
  targetRatio: 50,
  background: 0xfff8f0,
  shape: { type: 'rect', x: 130, y: 380, width: 460, height: 300, color: 0xff7f50 },
};

function collector(session: GameSession) {
  const seen: Record<string, unknown[]> = {};
  for (const key of Object.keys({} as CoreEventMap)) void key;
  const names: Array<keyof CoreEventMap> = [
    'game:stroke-started',
    'game:stroke-ended',
    'game:cut-result',
    'game:cut-timeout',
    'game:failed',
    'game:level-cleared',
    'game:undo',
  ];
  for (const name of names) {
    seen[name] = [];
    session.events.on(name, (payload) => {
      seen[name].push(payload);
    });
  }
  return seen;
}

describe('GameSession —— 镂空形状', () => {
  it('镂空关卡：对称中轴一刀通关', () => {
    const session = new GameSession(RING_LEVEL);
    session.beginStroke(360, 100);
    for (let y = 100; y <= 900; y += 20) session.addStrokePoint(360, y);
    const result = session.endStroke();
    expect(result?.kind).toBe('cut');
    expect(session.status).toBe('cutting');
    session.commitCut();
    expect(session.status).toBe('cleared');
  });

  it('镂空关卡：判定结果带两侧的外环 + 洞', () => {
    const session = new GameSession(RING_LEVEL);
    session.beginStroke(360, 100);
    for (let y = 100; y <= 900; y += 20) session.addStrokePoint(360, y);
    const result = session.endStroke();
    expect(result?.kind).toBe('cut');
    if (result?.kind !== 'cut') return;
    expect(result.contoursA?.holes).toHaveLength(1);
    expect(result.contoursB?.holes).toHaveLength(1);
    expect(result.contoursA!.area2).toBe(result.contoursB!.area2);
  });

  it('镂空关卡：偏心的一刀不通关', () => {
    const session = new GameSession(RING_LEVEL);
    session.beginStroke(300, 100);
    for (let y = 100; y <= 900; y += 20) session.addStrokePoint(300, y);
    const result = session.endStroke();
    expect(result?.kind).toBe('cut');
    if (result?.kind !== 'cut') return;
    expect(result.hit).toBe(false);
    session.commitCut();
    expect(session.status).toBe('failed');
  });
});

describe('GameSession —— 一刀双切（多物体）', () => {
  it('物体列表有两个，各有基础多边形与包围盒', () => {
    const session = new GameSession(DUAL_LEVEL);
    expect(session.objectCount).toBe(2);
    expect(session.objects).toHaveLength(2);
    expect(session.objects[0].basePolygon.length).toBeGreaterThanOrEqual(3);
    expect(session.objects[1].basePolygon.length).toBeGreaterThanOrEqual(3);
    expect(session.basePolygons).toHaveLength(2);
    expect(session.rects).toHaveLength(2);
  });

  it('同一条水平中轴同时切中两个物体 → 通关', () => {
    const session = new GameSession(DUAL_LEVEL);
    session.beginStroke(100, 480);
    for (let x = 100; x <= 620; x += 20) session.addStrokePoint(x, 480);
    const result = session.endStroke();
    expect(result?.kind).toBe('cut');
    if (result?.kind !== 'cut') return;
    expect(result.objects).toHaveLength(2);
    expect(result.objects!.every((o) => o.ratio === 50)).toBe(true);
    expect(result.hit).toBe(true);
    session.commitCut();
    expect(session.status).toBe('cleared');
  });

  it('只划到其中一个物体 → 算「没划到」（不出刀不耗刀）', () => {
    const session = new GameSession(DUAL_LEVEL);
    const before = session.knives.remaining;
    session.beginStroke(220, 480);
    for (let x = 120; x <= 320; x += 20) session.addStrokePoint(x, 480);
    const result = session.endStroke();
    expect(result?.kind).toBe('miss');
    expect(session.status).toBe('playing');
    expect(session.knives.remaining).toBe(before);
  });

  it('一个物体 50%、另一个不是 → 整刀失败（消耗一刀）', () => {
    const session = new GameSession(DUAL_UNEVEN_LEVEL);
    const before = session.knives.remaining;
    session.beginStroke(100, 480);
    for (let x = 100; x <= 620; x += 20) session.addStrokePoint(x, 480);
    const result = session.endStroke();
    expect(result?.kind).toBe('cut');
    if (result?.kind !== 'cut') return;
    expect(result.hit).toBe(false);
    expect(result.objects![0].ratio).toBe(50);
    expect(result.objects![1].ratio).not.toBe(50);
    session.commitCut();
    expect(session.status).toBe('failed');
    expect(session.knives.remaining).toBe(before - 1);
  });

  it('整刀比例 = 偏差最大（最差）的那个物体', () => {
    const session = new GameSession(DUAL_UNEVEN_LEVEL);
    session.beginStroke(100, 480);
    for (let x = 100; x <= 620; x += 20) session.addStrokePoint(x, 480);
    const result = session.endStroke();
    if (result?.kind !== 'cut') throw new Error('应当切到');
    const worst = result.objects!.reduce((a, b) => (Math.abs(b.ratio - 50) > Math.abs(a.ratio - 50) ? b : a));
    expect(result.ratio).toBe(worst.ratio);
  });

  it('每个物体可以有自己的变换（多物体各动各的）', () => {
    const session = new GameSession(DUAL_LEVEL);
    session.setShapeTransform({ dx: 10 }, 0);
    session.setShapeTransform({ dx: -10 }, 1);
    expect(session.objects[0].transform).toEqual({ dx: 10 });
    expect(session.objects[1].transform).toEqual({ dx: -10 });
    expect(session.cutPolygons).toHaveLength(2);
    session.setShapeTransforms([null, null]);
    expect(session.objects[0].transform).toBeNull();
    expect(session.objects[1].transform).toBeNull();
  });
});

describe('GameSession —— 每刀限时', () => {
  it('限时关卡：beginStroke 开始计时', () => {
    const session = new GameSession(TIMED_LEVEL);
    expect(session.cutTimer.limitMs).toBe(5000);
    expect(session.cutTimer.running).toBe(false);
    session.beginStroke(360, 480);
    expect(session.cutTimer.running).toBe(true);
    expect(session.cutTimerRemainingMs).toBe(5000);
  });

  it('到点：该刀判失败（−1 刀 + 失败流程 + 3 秒倒计时）', () => {
    const session = new GameSession(TIMED_LEVEL);
    const seen = collector(session);
    session.beginStroke(360, 480);
    session.advanceCutTimer(5000);
    expect(session.status).toBe('failed');
    expect(session.knives.remaining).toBe(2);
    expect(seen['game:cut-timeout']).toHaveLength(1);
    expect(seen['game:failed']).toHaveLength(1);
    expect((seen['game:failed'][0] as { reason?: string }).reason).toBe('timeout');
    expect(session.countdown.running).toBe(true);
    expect(session.countdown.total).toBe(3);
  });

  it('到点后抬手不再判定（这一刀已经判过了）', () => {
    const session = new GameSession(TIMED_LEVEL);
    session.beginStroke(360, 480);
    session.advanceCutTimer(5000);
    expect(session.endStroke()).toBeNull();
    expect(session.status).toBe('failed');
  });

  it('超时**不冻结形状动画**（变换状态原样保留）', () => {
    const session = new GameSession(TIMED_LEVEL);
    session.setShapeTransform({ dy: 30 });
    session.beginStroke(360, 480);
    session.advanceCutTimer(5000);
    expect(session.objects[0].transform).toEqual({ dy: 30 });
  });

  it('未到点：正常判定（不算失败）', () => {
    const session = new GameSession(TIMED_LEVEL);
    session.beginStroke(360, 100);
    for (let y = 100; y <= 900; y += 20) session.addStrokePoint(360, y);
    session.advanceCutTimer(1000);
    const result = session.endStroke();
    expect(result?.kind).toBe('cut');
    expect(session.status).toBe('cutting');
  });

  it('误触（抬手未成型）：不耗刀、计时作废、下一刀重新计时', () => {
    const session = new GameSession(TIMED_LEVEL);
    const seen = collector(session);
    session.beginStroke(100, 100);
    session.addStrokePoint(102, 102);
    session.advanceCutTimer(2000);
    const result = session.endStroke();
    expect(result?.kind).toBe('misfire');
    expect(session.status).toBe('playing');
    expect(session.knives.remaining).toBe(3);
    expect(session.cutTimer.running).toBe(false);
    expect(seen['game:cut-timeout']).toHaveLength(0);
    // 下一刀：满时限重新开始
    session.beginStroke(360, 480);
    expect(session.cutTimer.elapsedMs).toBe(0);
    expect(session.cutTimerRemainingMs).toBe(5000);
  });

  it('超时后可以用撤销剑把刀还回来', () => {
    const session = new GameSession(TIMED_LEVEL);
    session.beginStroke(360, 480);
    session.advanceCutTimer(5000);
    expect(session.knives.remaining).toBe(2);
    expect(session.useItem('undo')).toBe(true);
    expect(session.knives.remaining).toBe(3);
    expect(session.status).toBe('playing');
  });

  it('重启一局：计时复位', () => {
    const session = new GameSession(TIMED_LEVEL);
    session.beginStroke(360, 480);
    session.advanceCutTimer(3000);
    session.restart();
    expect(session.cutTimer.elapsedMs).toBe(0);
    expect(session.cutTimer.running).toBe(false);
    expect(session.knives.remaining).toBe(3);
  });

  it('不限时关卡：推进计时没有任何影响', () => {
    const session = new GameSession(RECT_LEVEL);
    session.beginStroke(360, 480);
    session.advanceCutTimer(60_000);
    expect(session.status).toBe('stroking');
    expect(session.cutTimer.running).toBe(false);
  });
});

describe('GameSession —— C1 行为照旧（单形状单轮廓）', () => {
  it('矩形关卡：判定结果不含 C2 新字段', () => {
    const session = new GameSession(RECT_LEVEL);
    session.beginStroke(360, 100);
    for (let y = 100; y <= 900; y += 20) session.addStrokePoint(360, y);
    const result = session.endStroke();
    expect(result?.kind).toBe('cut');
    if (result?.kind !== 'cut') return;
    expect(result.objects).toBeUndefined();
    expect(result.contoursA).toBeUndefined();
    expect(result.hit).toBe(true);
    session.commitCut();
    expect(session.status).toBe('cleared');
  });

  it('单形状关卡：objectCount = 1，旧的访问器仍指向第 0 个物体', () => {
    const session = new GameSession(RECT_LEVEL);
    expect(session.objectCount).toBe(1);
    expect(session.basePolygon).toEqual(session.objects[0].basePolygon);
    expect(session.rect).toEqual(session.objects[0].box);
    expect(session.cutPolygon).toEqual(session.objects[0].basePolygon);
  });

  it('setShapeTransform(null / 恒等) 回到基础多边形', () => {
    const session = new GameSession(RECT_LEVEL);
    session.setShapeTransform({ dy: 40 });
    expect(session.cutPolygon).not.toEqual(session.basePolygon);
    session.setShapeTransform(null);
    expect(session.cutPolygon).toEqual(session.basePolygon);
    session.setShapeTransform({ dx: 0, dy: 0, angleDeg: 0 });
    expect(session.cutPolygon).toEqual(session.basePolygon);
  });
});
