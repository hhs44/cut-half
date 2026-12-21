import { describe, expect, it } from 'vitest';
import { GameSession } from '../GameSession';
import { motionTransformAt } from '../shapes';
import type { CoreEventMap } from '../events';
import type { LevelConfig } from '../types';

/** 圆：200..520 × 320..640，圆心 (360, 480) */
const CIRCLE_LEVEL: LevelConfig = {
  id: 'test-circle',
  name: '测试圆',
  initialKnives: 3,
  countdownSeconds: 3,
  targetRatio: 50,
  background: 0xfff8f0,
  shape: { type: 'circle', x: 200, y: 320, width: 320, height: 320, color: 0xff6347 },
};

/** 浮动心形：200..520 × 340..660，中心 (360, 500)，幅度 40 / 周期 2000ms */
const FLOAT_HEART_LEVEL: LevelConfig = {
  id: 'test-float-heart',
  name: '测试浮动心',
  initialKnives: 3,
  countdownSeconds: 3,
  targetRatio: 50,
  background: 0xfff8f0,
  motion: { type: 'float', amplitude: 40, periodMs: 2000 },
  shape: { type: 'heart', x: 200, y: 340, width: 320, height: 320, color: 0xff4d6d },
};

function swipe(session: GameSession, x1: number, y1: number, x2: number, y2: number, steps = 20): void {
  session.beginStroke(x1, y1, 0);
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    session.addStrokePoint(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, i * 16);
  }
  session.endStroke();
}

function record(session: GameSession) {
  const seen: Array<{ type: keyof CoreEventMap; payload: unknown }> = [];
  const types: Array<keyof CoreEventMap> = [
    'game:stroke-ended',
    'game:cut-result',
    'game:level-cleared',
    'game:failed',
    'game:restarted',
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

describe('GameSession —— 多边形关卡（ADR-0004）', () => {
  it('cutPolygon / basePolygon：静态关卡两者一致、rect getter 是包围盒', () => {
    const session = new GameSession(CIRCLE_LEVEL);
    expect(session.cutPolygon).toEqual(session.basePolygon);
    expect(session.rect).toEqual({ x: 200, y: 320, width: 320, height: 320 });
    expect(session.basePolygon.length).toBe(64);
  });

  it('圆关卡中切一刀 → 通关，刀数不消耗', () => {
    const session = new GameSession(CIRCLE_LEVEL);
    const seen = record(session);
    swipe(session, 20, 480, 700, 480);

    expect(session.status).toBe('cutting');
    const ended = seen.of('game:stroke-ended')[0];
    expect(ended?.result.kind).toBe('cut');
    if (ended?.result.kind !== 'cut') return;
    expect(ended.result.ratio).toBe(50);

    session.commitCut();
    expect(session.status).toBe('cleared');
    expect(session.knives.remaining).toBe(3);
    expect(seen.of('game:level-cleared')).toHaveLength(1);
  });

  it('圆关卡切偏 → 失败 −1 刀 + 倒计时（既有局内状态机原样复用）', () => {
    const session = new GameSession(CIRCLE_LEVEL);
    const seen = record(session);
    swipe(session, 20, 420, 700, 420);

    session.commitCut();
    expect(session.status).toBe('failed');
    expect(session.knives.remaining).toBe(2);
    expect(seen.of('game:failed')[0]).toMatchObject({ knivesRemaining: 2 });
    expect(session.countdown.running).toBe(true);
  });

  it('没划到多边形 → miss，不出刀不耗刀', () => {
    const session = new GameSession(CIRCLE_LEVEL);
    const seen = record(session);
    swipe(session, 0, 100, 720, 100);
    expect(session.status).toBe('playing');
    expect(session.knives.remaining).toBe(3);
    expect(seen.of('game:cut-result')).toHaveLength(0);
  });

  it('motion getter 透出关卡机制；静态关卡为 undefined', () => {
    expect(new GameSession(FLOAT_HEART_LEVEL).motion).toEqual({
      type: 'float',
      amplitude: 40,
      periodMs: 2000,
    });
    expect(new GameSession(CIRCLE_LEVEL).motion).toBeUndefined();
  });

  it('浮动关卡：渲染层同步变换后按「那一刻」的形状判定 → 通关', () => {
    const session = new GameSession(FLOAT_HEART_LEVEL);
    const seen = record(session);
    // t = T/4 = 500ms → dy = +40（最低点），心的竖直中轴随之下移到 x=360（不变）
    session.setShapeTransform(motionTransformAt(FLOAT_HEART_LEVEL.motion!, 500));
    swipe(session, 360, 200, 360, 800); // 竖直中轴（浮动是竖直位移，轴仍是 x=360）

    expect(session.status).toBe('cutting');
    session.commitCut();
    expect(session.status).toBe('cleared');
    expect(seen.of('game:level-cleared')).toHaveLength(1);
  });

  it('浮动关卡：不同步变换（按基础形状切）也自洽 —— 判定认 cutPolygon', () => {
    const session = new GameSession(FLOAT_HEART_LEVEL);
    swipe(session, 360, 200, 360, 800); // 基础形状的中轴
    session.commitCut();
    expect(session.status).toBe('cleared');
  });

  it('setShapeTransform(null / 恒等) 回到基础多边形；restart 也复位', () => {
    const session = new GameSession(FLOAT_HEART_LEVEL);
    session.setShapeTransform({ dy: 40 });
    expect(session.cutPolygon).not.toEqual(session.basePolygon);
    session.setShapeTransform({ dx: 0, dy: 0, angleDeg: 0 });
    expect(session.cutPolygon).toEqual(session.basePolygon);
    session.setShapeTransform({ dy: 40 });
    session.restart();
    expect(session.cutPolygon).toEqual(session.basePolygon);
    expect(session.status).toBe('playing');
  });

  it('矩形关卡仍走旧路径（rect 类型不经过多边形引擎）', () => {
    const rectLevel: LevelConfig = {
      ...CIRCLE_LEVEL,
      id: 'test-rect',
      shape: { type: 'rect', x: 100, y: 400, width: 400, height: 200, color: 1 },
    };
    const session = new GameSession(rectLevel);
    // setShapeTransform 对矩形关卡无效（旧路径按 rect 判定）
    session.setShapeTransform({ dy: 60 });
    swipe(session, 20, 500, 700, 500);
    session.commitCut();
    expect(session.status).toBe('cleared');
  });
});
