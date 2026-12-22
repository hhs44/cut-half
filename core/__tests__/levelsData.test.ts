import { describe, expect, it } from 'vitest';
import { parseLevels, parseLevelsFile } from '../levels';
import { polygonAbsArea2, segmentsIntersect, type Pt } from '../geometry';
import { evaluateStrokeOnPolygon, type StrokeSample } from '../CutValidator';
import { motionTransformAt, shapePolygon, transformPolygon } from '../shapes';
import { shapeBBoxOf } from '../types';
import levelsJson from '../../data/levels.json';

const file = parseLevelsFile(levelsJson);
const allLevels = parseLevels(levelsJson);

/**
 * C1 期的 20 关（ADR-0004 C1：大关 1-3）。
 *
 * C2 把关卡扩到 40 关后，本文件里 C1 的断言**一条不改地**继续跑在这 20 关上 ——
 * 「C1 的 20 关仍然照旧」是 C2 不得破坏的前提（进度数据不能断）。
 * 40 关的整体结构断言在 levelsData.c2.test.ts。
 */
const C1_IDS = new Set([
  'mvp-rect-01', 'mvp-rect-02', 'mvp-rect-03',
  'ch1-04-square', 'ch1-05-circle', 'ch1-06-triangle', 'ch1-07-trapezoid', 'ch1-08-triangle-down',
  'ch2-01-pentagon', 'ch2-02-hexagon', 'ch2-03-heart', 'ch2-04-crescent',
  'ch2-05-float-square', 'ch2-06-float-circle', 'ch2-07-float-heart', 'ch2-08-float-crescent',
  'ch3-01-rotate-square', 'ch3-02-rotate-pentagon', 'ch3-03-rotate-hexagon', 'ch3-04-rotate-crescent',
]);

const levels = allLevels.filter((l) => C1_IDS.has(l.id));

function swipe(x1: number, y1: number, x2: number, y2: number, steps = 24): StrokeSample[] {
  const out: StrokeSample[] = [];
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

function isSimple(poly: Pt[]): boolean {
  const n = poly.length;
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 2; j < n; j += 1) {
      if (i === 0 && j === n - 1) continue;
      if (segmentsIntersect(poly[i], poly[(i + 1) % n], poly[j], poly[(j + 1) % n])) return false;
    }
  }
  return true;
}

describe('levels.json v2 —— C1 的 20 关结构（ADR-0004 C1：大关 1-3；C2 扩到 40 关后仍照旧）', () => {
  it('C1 的 20 关仍然在（ids 不变）；整份文件扩到 5 大关', () => {
    expect(levels).toHaveLength(20);
    expect(file.chapters?.map((c) => c.chapter)).toEqual([1, 2, 3, 4, 5]);
    expect(file.version).toBe(2);
  });

  it('大关分布：8 + 8 + 4', () => {
    expect(levels.filter((l) => l.chapter === 1)).toHaveLength(8);
    expect(levels.filter((l) => l.chapter === 2)).toHaveLength(8);
    expect(levels.filter((l) => l.chapter === 3)).toHaveLength(4);
  });

  it('机制分布：静态 12 + 浮动 4 + 旋转 4（ADR 原文口径）', () => {
    const float = levels.filter((l) => l.motion?.type === 'float');
    const rotate = levels.filter((l) => l.motion?.type === 'rotate');
    const statik = levels.filter((l) => l.motion === undefined);
    expect(float).toHaveLength(4);
    expect(rotate).toHaveLength(4);
    expect(statik).toHaveLength(12);
    // 浮动在大关 2 后半，旋转在大关 3（编排意图见 PRD 四章）
    expect(float.every((l) => l.chapter === 2)).toBe(true);
    expect(rotate.every((l) => l.chapter === 3)).toBe(true);
  });

  it('静态形状递进：矩形→方→圆→三角→梯形→五边→六边→心→月牙', () => {
    const staticShapes = levels
      .filter((l) => l.motion === undefined)
      .map((l) => l.shape.type);
    expect(staticShapes).toEqual([
      'rect', 'rect', 'rect', 'square', 'circle', 'triangle', 'trapezoid', 'triangle',
      'pentagon', 'hexagon', 'heart', 'crescent',
    ]);
  });

  it('全部 id 唯一且旧调试 id 保留（mvp-rect-01..03）', () => {
    const ids = new Set(levels.map((l) => l.id));
    expect(ids.size).toBe(20);
    expect(ids.has('mvp-rect-01')).toBe(true);
    expect(ids.has('mvp-rect-02')).toBe(true);
    expect(ids.has('mvp-rect-03')).toBe(true);
  });

  it('每关：刀数 3、倒计时 3 秒、目标 50、主题（emoji + 纯色）齐备', () => {
    for (const l of allLevels) {
      expect(l.initialKnives).toBe(3);
      expect(l.countdownSeconds).toBe(3);
      expect(l.targetRatio).toBe(50);
      expect(l.background).toBeGreaterThan(0);
      expect(l.shape.color).toBeGreaterThan(0);
      expect(l.shape.emoji).toBeTruthy();
    }
  });
});

describe('levels.json v2 —— C1 每关可解（对称轴整数精确 50）', () => {
  /** 关卡在某时刻的形状，沿其（竖直或水平）对称中轴切必须严格命中 50 */
  function solvable(level: (typeof levels)[number], timeMs: number): boolean {
    const base = shapePolygon(level.shape);
    const bbox = shapeBBoxOf(level.shape);
    const transform = level.motion ? motionTransformAt(level.motion, timeMs) : undefined;
    const polygon = transform ? transformPolygon(base, bbox, transform) : base;
    const cx = Math.round(bbox.x + bbox.width / 2);
    const cy = Math.round(bbox.y + bbox.height / 2 + (transform?.dy ?? 0));
    const top = Math.round(bbox.y - 300);
    const bottom = Math.round(bbox.y + bbox.height + 300);
    const left = Math.round(bbox.x - 300);
    const right = Math.round(bbox.x + bbox.width + 300);
    const vertical = evaluateStrokeOnPolygon(swipe(cx, top, cx, bottom), polygon);
    const horizontal = evaluateStrokeOnPolygon(swipe(left, cy, right, cy), polygon);
    const vHit = vertical.kind === 'cut' && vertical.hit;
    const hHit = horizontal.kind === 'cut' && horizontal.hit;
    return vHit || hHit;
  }

  it('静态 12 关：基础形状的对称中轴都严格命中', () => {
    for (const level of levels.filter((l) => l.motion === undefined)) {
      expect(solvable(level, 0), `${level.id} (${level.shape.type}) 应可用对称轴一刀命中`).toBe(true);
    }
  });

  it('浮动 4 关：t=T/4（最低点）时沿移动后的对称轴仍严格命中', () => {
    for (const level of levels.filter((l) => l.motion?.type === 'float')) {
      const t = (level.motion as { periodMs: number }).periodMs / 4;
      expect(solvable(level, t), `${level.id} 浮动到最低点应可用对称轴命中`).toBe(true);
    }
  });

  it('旋转 4 关：完整周期回到初始形状时严格命中', () => {
    for (const level of levels.filter((l) => l.motion?.type === 'rotate')) {
      const speed = (level.motion as { speedDegPerSec: number }).speedDegPerSec;
      const t = (360 / speed) * 1000;
      expect(solvable(level, t), `${level.id} 转满一圈应回到可命中姿态`).toBe(true);
    }
  });

  it('每关形状展开：整数顶点、简单多边形、面积 > 0、在 720×1280 画布内', () => {
    for (const level of allLevels) {
      const poly = shapePolygon(level.shape);
      expect(poly.length).toBeGreaterThanOrEqual(3);
      for (const p of poly) {
        expect(Number.isInteger(p.x)).toBe(true);
        expect(Number.isInteger(p.y)).toBe(true);
        expect(p.x).toBeGreaterThanOrEqual(0);
        expect(p.x).toBeLessThanOrEqual(720);
        expect(p.y).toBeGreaterThanOrEqual(0);
        expect(p.y).toBeLessThanOrEqual(1280);
      }
      expect(isSimple(poly), `${level.id} 形状应简单`).toBe(true);
      expect(polygonAbsArea2(poly)).toBeGreaterThan(0);
    }
  });
});

describe('levels.ts v2 —— 解析器对新 schema 的校验', () => {
  const baseLevel = {
    id: 'x',
    name: 'x',
    initialKnives: 3,
    countdownSeconds: 3,
    targetRatio: 50,
    background: 0,
    shape: { type: 'circle', x: 0, y: 0, width: 100, height: 100, color: 1 },
  };

  function withLevel(mutate: (l: Record<string, unknown>) => void): unknown {
    const l = JSON.parse(JSON.stringify(baseLevel)) as Record<string, unknown>;
    mutate(l);
    return { levels: [l] };
  }

  it('接受 12 种形状类型 + 自定义多边形', () => {
    const shapes = [
      'rect', 'square', 'circle', 'triangle', 'trapezoid', 'pentagon', 'hexagon',
      'heart', 'crescent', 'dumbbell', 'gourd', 'notch',
    ];
    const levelsIn = shapes.map((type, i) => ({
      ...baseLevel,
      id: `s${i}`,
      shape: { type, x: 100, y: 100, width: 300, height: 300, color: 1 },
    }));
    expect(parseLevels({ levels: levelsIn })).toHaveLength(shapes.length);
    expect(() =>
      parseLevels({
        levels: [
          {
            ...baseLevel,
            shape: { type: 'polygon', x: 0, y: 0, width: 10, height: 10, color: 1, vertices: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 8 }] },
          },
        ],
      }),
    ).not.toThrow();
  });

  it('拒绝未知形状类型', () => {
    expect(() => parseLevels(withLevel((l) => { (l.shape as Record<string, unknown>).type = 'blob'; }))).toThrow();
  });

  it('拒绝 thickness / barRatio / neckRatio 超范围', () => {
    expect(() => parseLevels(withLevel((l) => { (l.shape as Record<string, unknown>).type = 'crescent'; (l.shape as Record<string, unknown>).thickness = 0.9; }))).toThrow();
    expect(() => parseLevels(withLevel((l) => { (l.shape as Record<string, unknown>).type = 'dumbbell'; (l.shape as Record<string, unknown>).barRatio = 2; }))).toThrow();
    expect(() => parseLevels(withLevel((l) => { (l.shape as Record<string, unknown>).type = 'gourd'; (l.shape as Record<string, unknown>).neckRatio = 0; }))).toThrow();
  });

  it('拒绝非法机制参数', () => {
    expect(() => parseLevels(withLevel((l) => { l.motion = { type: 'float', amplitude: 0, periodMs: 2000 }; }))).toThrow();
    expect(() => parseLevels(withLevel((l) => { l.motion = { type: 'float', amplitude: 10, periodMs: 100 }; }))).toThrow();
    expect(() => parseLevels(withLevel((l) => { l.motion = { type: 'rotate', speedDegPerSec: 0 }; }))).toThrow();
    expect(() => parseLevels(withLevel((l) => { l.motion = { type: 'wobble' }; }))).toThrow();
  });

  it('拒绝未声明的大关 / 大关不连续', () => {
    const l2 = { ...baseLevel, id: 'l2', chapter: 2 };
    expect(() => parseLevelsFile({ levels: [l2] })).not.toThrow(); // 没有 chapters 元数据时不强校验
    expect(() =>
      parseLevelsFile({ chapters: [{ chapter: 1, name: '一' }], levels: [l2] }),
    ).toThrow(); // 引用了未声明的第 2 大关
    expect(() =>
      parseLevelsFile({ chapters: [{ chapter: 2, name: '二' }], levels: [{ ...baseLevel }] }),
    ).toThrow(); // 缺第 1 大关（不连续）
  });

  it('拒绝 chapter 越界（>5）', () => {
    expect(() => parseLevels(withLevel((l) => { l.chapter = 6; }))).toThrow();
    expect(() => parseLevels(withLevel((l) => { l.chapter = 1.5; }))).toThrow();
  });

  it('自定义多边形：拒绝自交 / 非整数顶点 / 少于 3 点', () => {
    const poly = (vertices: Array<{ x: number; y: number }>) => ({
      type: 'polygon', x: 0, y: 0, width: 10, height: 10, color: 1, vertices,
    });
    // 蝴蝶结（自交）
    expect(() => parseLevels({ levels: [{ ...baseLevel, shape: poly([{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 10, y: 0 }, { x: 0, y: 10 }]) }] })).toThrow();
    // 非整数顶点
    expect(() => parseLevels({ levels: [{ ...baseLevel, shape: poly([{ x: 0.5, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 8 }]) }] })).toThrow();
    // 少于 3 点
    expect(() => parseLevels({ levels: [{ ...baseLevel, shape: poly([{ x: 0, y: 0 }, { x: 10, y: 0 }]) }] })).toThrow();
  });
});
