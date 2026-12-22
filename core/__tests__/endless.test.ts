/**
 * ADR-0004 C2 §五：无尽模式
 *   - 随机生成关卡（种子可注入 → 可重放 / 可测）；
 *   - 最佳「差多少 %」纪录的记录与读取（复用 progress 的存储适配器）；
 *   - 不计星数、不解锁。
 */

import { describe, expect, it } from 'vitest';
import { createRng } from '../random';
import {
  ENDLESS_ID_PREFIX,
  ENDLESS_AREA,
  endlessLevelId,
  generateEndlessLevel,
  unlockedShapePool,
} from '../endless';
import {
  emptyEndlessProgress,
  loadEndlessProgress,
  recordEndlessRun,
  saveEndlessProgress,
} from '../progress';
import { createMemoryStorage } from '../settings';
import { parseLevelsFile } from '../levels';
import { evaluateStrokeOnObjects } from '../CutValidator';
import { shapeContours, transformContours } from '../contours';
import { polygonBBox } from '../geometry';
import { motionTransformAt } from '../shapes';
import type { LevelConfig, ShapeConfig } from '../types';

const POOL: ShapeConfig[] = [
  { type: 'square', x: 240, y: 340, width: 240, height: 240, color: 0xf4a460 },
  { type: 'circle', x: 200, y: 320, width: 320, height: 320, color: 0xff6347 },
  { type: 'triangle', x: 190, y: 360, width: 340, height: 300, color: 0xffa500 },
  { type: 'rect', x: 130, y: 380, width: 460, height: 300, color: 0xff7f50 },
];

function swipe(x1: number, y1: number, x2: number, y2: number, steps = 24) {
  const out: Array<{ x: number; y: number; t: number }> = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    out.push({
      x: Math.round(x1 + (x2 - x1) * t),
      y: Math.round(y1 + (y2 - y1) * t),
      t: i * 16,
    });
  }
  return out;
}

/** 关卡在时刻 t 是否可解（对称轴那一刀严格 50%） */
function solvableAt(level: LevelConfig, timeMs: number): boolean {
  const contours = [level.shape, ...(level.extraShapes ?? [])].map((cfg) => {
    const base = shapeContours(cfg);
    const motion = cfg.motion ?? level.motion;
    if (!motion) return base;
    return transformContours(base, polygonBBox(base.outer), motionTransformAt(motion, timeMs));
  });
  const box = contours.map((c) => polygonBBox(c.outer));
  const minX = Math.min(...box.map((b) => b.x));
  const maxX = Math.max(...box.map((b) => b.x + b.width));
  const minY = Math.min(...box.map((b) => b.y));
  const maxY = Math.max(...box.map((b) => b.y + b.height));
  const cx = Math.round((minX + maxX) / 2);
  const cy = Math.round((minY + maxY) / 2);
  const v = evaluateStrokeOnObjects(swipe(cx, minY - 300, cx, maxY + 300), contours);
  const h = evaluateStrokeOnObjects(swipe(minX - 300, cy, maxX + 300, cy), contours);
  const hit = (r: ReturnType<typeof evaluateStrokeOnObjects>) =>
    r.kind === 'cut' && r.hit && r.objects!.every((o) => o.hit);
  return hit(v) || hit(h);
}

describe('createRng —— 种子化随机', () => {
  it('同种子 → 同序列', () => {
    const a = createRng(42);
    const b = createRng(42);
    const seqA = [a.next(), a.next(), a.next()];
    const seqB = [b.next(), b.next(), b.next()];
    expect(seqA).toEqual(seqB);
  });

  it('不同种子 → 不同序列', () => {
    const a = createRng(1);
    const b = createRng(2);
    expect(a.next()).not.toBe(b.next());
  });

  it('取值落在 [0,1)', () => {
    const r = createRng(7);
    for (let i = 0; i < 50; i += 1) {
      const v = r.next();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('int 是闭区间整数', () => {
    const r = createRng(3);
    for (let i = 0; i < 50; i += 1) {
      const v = r.int(2, 5);
      expect(Number.isInteger(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(2);
      expect(v).toBeLessThanOrEqual(5);
    }
  });

  it('pick 从候选里取；候选为空抛错', () => {
    const r = createRng(9);
    expect([1, 2, 3]).toContain(r.pick([1, 2, 3]));
    expect(() => r.pick([])).toThrow();
  });
});

describe('generateEndlessLevel —— 随机关卡（可重放）', () => {
  it('同种子 → 完全相同的关卡', () => {
    const a = generateEndlessLevel({ seed: 1234, shapePool: POOL });
    const b = generateEndlessLevel({ seed: 1234, shapePool: POOL });
    expect(a).toEqual(b);
  });

  it('不同种子 → 不同的关卡（大多数情况下）', () => {
    const a = generateEndlessLevel({ seed: 1, shapePool: POOL });
    const b = generateEndlessLevel({ seed: 2, shapePool: POOL });
    expect(JSON.stringify(a)).not.toBe(JSON.stringify(b));
  });

  it('关卡 id 带无尽前缀与局数', () => {
    const level = generateEndlessLevel({ seed: 5, shapePool: POOL, round: 2 });
    expect(level.id).toBe(endlessLevelId(5, 2));
    expect(level.id.startsWith(ENDLESS_ID_PREFIX)).toBe(true);
    expect(level.name).toContain('3');
  });

  it('形状池为空 → 抛错', () => {
    expect(() => generateEndlessLevel({ seed: 1, shapePool: [] })).toThrow();
  });

  it('生成结果能过 parseLevelsFile 的校验', () => {
    for (let seed = 1; seed <= 12; seed += 1) {
      const level = generateEndlessLevel({
        seed,
        shapePool: POOL,
        allowHoles: true,
        allowMotion: true,
        allowTimeLimit: true,
      });
      expect(() => parseLevelsFile({ levels: [level] })).not.toThrow();
    }
  });

  it('多物体：objectCount 与 extraShapes 一致，且每个物体同形同大', () => {
    for (let seed = 1; seed <= 10; seed += 1) {
      const level = generateEndlessLevel({ seed, shapePool: POOL, objectCount: 2 });
      expect(level.objectCount).toBe(2);
      expect(level.extraShapes).toHaveLength(1);
      expect(level.extraShapes![0].width).toBe(level.shape.width);
      expect(level.extraShapes![0].height).toBe(level.shape.height);
      // 摆放只有两种可能：左右排（同 y）或上下叠（同 x）——
      // 两种都能让「同一条直线」同时切中两个物体
      const sameY = level.extraShapes![0].y === level.shape.y;
      const sameX = level.extraShapes![0].x === level.shape.x;
      expect(sameY || sameX).toBe(true);
    }
  });

  it('生成出来的关卡都可解（对称轴那一刀严格 50%）', () => {
    for (let seed = 1; seed <= 20; seed += 1) {
      const level = generateEndlessLevel({
        seed,
        shapePool: POOL,
        objectCount: seed % 3 === 0 ? 2 : 1,
        allowHoles: true,
        allowMotion: true,
        allowTimeLimit: true,
      });
      expect(solvableAt(level, 0), `seed=${seed} 的无尽关卡应可解`).toBe(true);
    }
  });

  it('镂空：洞与外轮廓同心（净面积口径成立）', () => {
    let checked = 0;
    for (let seed = 1; seed <= 40 && checked < 3; seed += 1) {
      const level = generateEndlessLevel({ seed, shapePool: POOL, allowHoles: true });
      const holes = level.shape.holes;
      if (!holes || holes.length === 0) continue;
      checked += 1;
      const hole = holes[0];
      const cx = level.shape.x + level.shape.width / 2;
      const cy = level.shape.y + level.shape.height / 2;
      expect(hole.x + hole.width / 2).toBeCloseTo(cx, 6);
      expect(hole.y + hole.height / 2).toBeCloseTo(cy, 6);
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('摆放区不越界（默认 ENDLESS_AREA 内）', () => {
    for (let seed = 1; seed <= 15; seed += 1) {
      const level = generateEndlessLevel({ seed, shapePool: POOL, objectCount: 2 });
      for (const cfg of [level.shape, ...(level.extraShapes ?? [])]) {
        expect(cfg.x).toBeGreaterThanOrEqual(ENDLESS_AREA.x - 1);
        expect(cfg.x + cfg.width).toBeLessThanOrEqual(ENDLESS_AREA.x + ENDLESS_AREA.width + 1);
        expect(cfg.y).toBeGreaterThanOrEqual(0);
        expect(cfg.y + cfg.height).toBeLessThanOrEqual(1280);
      }
    }
  });
});

describe('unlockedShapePool —— 只取已解锁关卡的形状', () => {
  const levels: LevelConfig[] = [
    {
      id: 'a', name: 'a', chapter: 1, initialKnives: 3, countdownSeconds: 3, targetRatio: 50,
      background: 0, shape: { type: 'square', x: 0, y: 0, width: 10, height: 10, color: 1 },
    },
    {
      id: 'b', name: 'b', chapter: 2, initialKnives: 3, countdownSeconds: 3, targetRatio: 50,
      background: 0, shape: { type: 'circle', x: 0, y: 0, width: 10, height: 10, color: 1 },
    },
  ];

  it('第 1 大关常开 → 只拿到第 1 大关的形状', () => {
    const store = { levels: {} };
    const pool = unlockedShapePool(levels, store);
    expect(pool).toHaveLength(1);
    expect(pool[0].type).toBe('square');
  });

  it('通关第 1 大关后解锁第 2 大关 → 形状池变大', () => {
    const store = { levels: { a: { cleared: true, stars: 3 as const, bestDiffPct: 0, bestRatio: 50, cuts: 1 } } };
    const pool = unlockedShapePool(levels, store);
    expect(pool).toHaveLength(2);
    expect(pool.map((s) => s.type)).toEqual(['square', 'circle']);
  });
});

describe('无尽纪录 —— 只记最佳「差多少 %」，不计星数不解锁', () => {
  it('空纪录', () => {
    const e = emptyEndlessProgress();
    expect(e.bestDiffPct).toBeNull();
    expect(e.bestRatio).toBeNull();
    expect(e.cuts).toBe(0);
  });

  it('只保留更好的成绩', () => {
    let e = emptyEndlessProgress();
    e = recordEndlessRun(e, 7, 43);
    expect(e.bestDiffPct).toBe(7);
    expect(e.bestRatio).toBe(43);
    e = recordEndlessRun(e, 3, 47);
    expect(e.bestDiffPct).toBe(3);
    expect(e.bestRatio).toBe(47);
    e = recordEndlessRun(e, 9, 59);
    expect(e.bestDiffPct).toBe(3);
    expect(e.bestRatio).toBe(47);
    expect(e.cuts).toBe(3);
  });

  it('存取往返（复用 progress 的存储适配器）', () => {
    const storage = createMemoryStorage();
    let e = emptyEndlessProgress();
    e = recordEndlessRun(e, 2, 48);
    saveEndlessProgress(storage, e);
    const loaded = loadEndlessProgress(storage);
    expect(loaded.bestDiffPct).toBe(2);
    expect(loaded.bestRatio).toBe(48);
    expect(loaded.cuts).toBe(1);
  });

  it('存档损坏 → 回退空纪录', () => {
    const storage = createMemoryStorage();
    storage.write('cut-half.endless.v1', '{ 坏掉的 json');
    expect(loadEndlessProgress(storage)).toEqual(emptyEndlessProgress());
  });

  it('存档缺失 → 空纪录', () => {
    expect(loadEndlessProgress(createMemoryStorage())).toEqual(emptyEndlessProgress());
  });
});
