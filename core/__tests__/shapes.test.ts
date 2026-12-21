import { describe, expect, it } from 'vitest';
import { polygonAbsArea2, rectCorners, segmentsIntersect, type Pt } from '../geometry';
import {
  CIRCLE_SIDES,
  motionTransformAt,
  shapePolygon,
  transformPolygon,
} from '../shapes';
import type { ShapeConfig } from '../types';

/** 所有生成器的公共验收：整数顶点、简单多边形、面积 > 0、无重复顶点 */
function assertWellFormed(poly: Pt[]): void {
  expect(poly.length).toBeGreaterThanOrEqual(3);
  for (const p of poly) {
    expect(Number.isInteger(p.x)).toBe(true);
    expect(Number.isInteger(p.y)).toBe(true);
  }
  const keys = new Set(poly.map((p) => `${p.x},${p.y}`));
  expect(keys.size).toBe(poly.length);
  expect(isSimple(poly)).toBe(true);
  expect(polygonAbsArea2(poly)).toBeGreaterThan(0);
}

/** 简单多边形：非相邻边不相交 */
function isSimple(poly: Pt[]): boolean {
  const n = poly.length;
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 2; j < n; j += 1) {
      if (i === 0 && j === n - 1) continue; // 首尾环接的相邻边
      const a1 = poly[i];
      const a2 = poly[(i + 1) % n];
      const b1 = poly[j];
      const b2 = poly[(j + 1) % n];
      if (segmentsIntersect(a1, a2, b1, b2)) return false;
    }
  }
  return true;
}

/** 顶点集关于竖直线 x = cx 镜像对称 */
function mirrorX(poly: Pt[], cx: number): boolean {
  const set = new Set(poly.map((p) => `${p.x},${p.y}`));
  return poly.every((p) => set.has(`${2 * cx - p.x},${p.y}`));
}

/** 顶点集关于水平线 y = cy 镜像对称 */
function mirrorY(poly: Pt[], cy: number): boolean {
  const set = new Set(poly.map((p) => `${p.x},${2 * cy - p.y}`));
  return poly.every((p) => set.has(`${p.x},${2 * cy - p.y}`));
}

/** 是否凹多边形（转角符号混合） */
function isConcave(poly: Pt[]): boolean {
  const n = poly.length;
  const signs = poly.map((_, i) => {
    const a = poly[(i + n - 1) % n];
    const b = poly[i];
    const c = poly[(i + 1) % n];
    return Math.sign((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x));
  });
  return signs.some((s) => s > 0) && signs.some((s) => s < 0);
}

const BOX = { x: 200, y: 340, width: 320, height: 320 };

describe('形状库 —— 基础形状（凸）', () => {
  it('rect：与 rectCorners 完全一致（行为基准，逐顶点相等）', () => {
    const rect: ShapeConfig = { type: 'rect', ...BOX, color: 0xff7f50 };
    expect(shapePolygon(rect)).toEqual(rectCorners({ ...BOX }));
  });

  it('square：与 rectCorners 一致', () => {
    const square: ShapeConfig = { type: 'square', ...BOX, color: 0xf4a460 };
    expect(shapePolygon(square)).toEqual(rectCorners({ ...BOX }));
  });

  it('circle：默认 64 边形、整数顶点、简单、面积 ≈ πr²', () => {
    const circle: ShapeConfig = { type: 'circle', ...BOX, color: 0xff6347 };
    const poly = shapePolygon(circle);
    expect(poly).toHaveLength(CIRCLE_SIDES);
    assertWellFormed(poly);
    const r = 160;
    const exact2 = 2 * Math.PI * r * r;
    // 顶点取整的面积误差界：周长 × 0.5 × 2 的量级，远小于 1%
    expect(Math.abs(polygonAbsArea2(poly) - exact2)).toBeLessThan(exact2 * 0.01);
  });

  it('circle：sides 可降采样（8 边形）', () => {
    const circle: ShapeConfig = { type: 'circle', ...BOX, color: 1, sides: 8 };
    expect(shapePolygon(circle)).toHaveLength(8);
  });

  it('circle：顶点集关于竖直/水平中轴镜像对称（中轴整数）', () => {
    const poly = shapePolygon({ type: 'circle', ...BOX, color: 1 });
    expect(mirrorX(poly, 360)).toBe(true);
    expect(mirrorY(poly, 500)).toBe(true);
  });

  it('triangle：3 顶点、2×面积 = w·h、竖直轴对称', () => {
    const tri: ShapeConfig = { type: 'triangle', x: 190, y: 360, width: 340, height: 300, color: 1 };
    const poly = shapePolygon(tri);
    expect(poly).toHaveLength(3);
    assertWellFormed(poly);
    expect(polygonAbsArea2(poly)).toBe(340 * 300);
    expect(mirrorX(poly, 360)).toBe(true);
  });

  it('triangle inverted：倒三角同样成立', () => {
    const tri: ShapeConfig = { type: 'triangle', ...BOX, color: 1, inverted: true };
    const poly = shapePolygon(tri);
    assertWellFormed(poly);
    expect(polygonAbsArea2(poly)).toBe(320 * 320);
    expect(mirrorX(poly, 360)).toBe(true);
  });

  it('trapezoid：2×面积 = (上底+下底)×h、竖直轴对称', () => {
    const tz: ShapeConfig = { type: 'trapezoid', x: 190, y: 360, width: 340, height: 300, color: 1, topInset: 80 };
    const poly = shapePolygon(tz);
    assertWellFormed(poly);
    expect(poly).toHaveLength(4);
    expect(polygonAbsArea2(poly)).toBe((340 + (340 - 160)) * 300);
    expect(mirrorX(poly, 360)).toBe(true);
  });

  it('pentagon：5 顶点、简单、竖直轴对称（顶点朝上）', () => {
    const pent: ShapeConfig = { type: 'pentagon', ...BOX, color: 1 };
    const poly = shapePolygon(pent);
    expect(poly).toHaveLength(5);
    assertWellFormed(poly);
    expect(mirrorX(poly, 360)).toBe(true);
  });

  it('hexagon：6 顶点、简单、双轴对称（平顶）', () => {
    const hex: ShapeConfig = { type: 'hexagon', ...BOX, color: 1 };
    const poly = shapePolygon(hex);
    expect(poly).toHaveLength(6);
    assertWellFormed(poly);
    expect(mirrorX(poly, 360)).toBe(true);
    expect(mirrorY(poly, 500)).toBe(true);
  });
});

describe('形状库 —— 凹多边形', () => {
  it('heart：简单、凹、竖直轴对称', () => {
    const heart: ShapeConfig = { type: 'heart', ...BOX, color: 0xff4d6d };
    const poly = shapePolygon(heart);
    assertWellFormed(poly);
    expect(isConcave(poly)).toBe(true);
    expect(mirrorX(poly, 360)).toBe(true);
  });

  it('crescent：简单、凹、水平轴对称（开口朝左）', () => {
    const cres: ShapeConfig = { type: 'crescent', x: 180, y: 340, width: 360, height: 320, thickness: 0.45, color: 1 };
    const poly = shapePolygon(cres);
    assertWellFormed(poly);
    expect(isConcave(poly)).toBe(true);
    expect(mirrorY(poly, 500)).toBe(true);
    // 最左点（月牙开口侧）比最右点更靠左且尖
    const xs = poly.map((p) => p.x);
    expect(Math.min(...xs)).toBeLessThan(360);
    expect(Math.max(...xs)).toBeGreaterThan(500);
  });

  it('crescent：thickness 两个极端档都在参数域内合法', () => {
    for (const thickness of [0.25, 0.75]) {
      const poly = shapePolygon({ type: 'crescent', ...BOX, thickness, color: 1 });
      assertWellFormed(poly);
    }
  });

  it('dumbbell：简单、凹、水平轴对称', () => {
    const db: ShapeConfig = { type: 'dumbbell', x: 160, y: 340, width: 400, height: 240, color: 1 };
    const poly = shapePolygon(db);
    assertWellFormed(poly);
    expect(isConcave(poly)).toBe(true);
    expect(mirrorY(poly, 460)).toBe(true);
  });

  it('dumbbell：barRatio 两端档都合法', () => {
    for (const barRatio of [0.3, 0.7]) {
      const poly = shapePolygon({ type: 'dumbbell', x: 160, y: 340, width: 400, height: 240, barRatio, color: 1 });
      assertWellFormed(poly);
    }
  });

  it('gourd：简单、凹、竖直轴对称', () => {
    const gourd: ShapeConfig = { type: 'gourd', x: 200, y: 300, width: 320, height: 420, color: 1 };
    const poly = shapePolygon(gourd);
    assertWellFormed(poly);
    expect(isConcave(poly)).toBe(true);
    expect(mirrorX(poly, 360)).toBe(true);
  });

  it('notch：简单、凹、竖直轴对称、面积 = 矩形 − V 槽', () => {
    const notch: ShapeConfig = { type: 'notch', x: 200, y: 340, width: 320, height: 320, depth: 96, halfWidth: 64, color: 1 };
    const poly = shapePolygon(notch);
    assertWellFormed(poly);
    expect(isConcave(poly)).toBe(true);
    expect(mirrorX(poly, 360)).toBe(true);
    expect(polygonAbsArea2(poly)).toBe(2 * (320 * 320 - 96 * 64));
  });

  it('polygon：显式顶点直通（取整）', () => {
    const poly: ShapeConfig = {
      type: 'polygon',
      ...BOX,
      color: 1,
      vertices: [
        { x: 360.4, y: 340 },
        { x: 520, y: 660 },
        { x: 200, y: 660 },
      ],
    };
    expect(shapePolygon(poly)).toEqual([
      { x: 360, y: 340 },
      { x: 520, y: 660 },
      { x: 200, y: 660 },
    ]);
  });
});

describe('变换（浮动 / 旋转机制的纯函数）', () => {
  const base = shapePolygon({ type: 'circle', ...BOX, color: 1 });

  it('无变换 → 原样拷贝（不相等引用）', () => {
    const out = transformPolygon(base, BOX);
    expect(out).toEqual(base);
    expect(out).not.toBe(base);
  });

  it('整数平移：顶点保持整数', () => {
    const out = transformPolygon(base, BOX, { dx: 10, dy: -24 });
    for (const p of out) {
      expect(Number.isInteger(p.x)).toBe(true);
      expect(Number.isInteger(p.y)).toBe(true);
    }
    expect(out[0]).toEqual({ x: base[0].x + 10, y: base[0].y - 24 });
  });

  it('旋转 90°：绕包围盒中心、整数、形状等面积', () => {
    const out = transformPolygon(base, BOX, { angleDeg: 90 });
    for (const p of out) {
      expect(Number.isInteger(p.x)).toBe(true);
      expect(Number.isInteger(p.y)).toBe(true);
    }
    expect(polygonAbsArea2(out)).toBe(polygonAbsArea2(base));
  });

  it('旋转 180° + 平移可叠加', () => {
    const out = transformPolygon(base, BOX, { angleDeg: 180, dy: 40 });
    expect(polygonAbsArea2(out)).toBe(polygonAbsArea2(base));
    // 中心 (360,500) → 旋转 180° 后平移 (0,40) → (360,540)
    const xs = out.map((p) => p.x);
    const ys = out.map((p) => p.y);
    expect(Math.max(...xs) + Math.min(...xs)).toBe(720);
    expect(Math.max(...ys) + Math.min(...ys)).toBe(1080);
  });

  it('motionTransformAt · float：t=0 在平衡位、t=T/4 在最低点、t=T/2 回平衡', () => {
    const motion = { type: 'float' as const, amplitude: 36, periodMs: 2200 };
    expect(motionTransformAt(motion, 0).dy).toBe(0);
    expect(motionTransformAt(motion, 550).dy).toBeCloseTo(36, 10);
    expect(motionTransformAt(motion, 1100).dy).toBeCloseTo(0, 10);
    expect(motionTransformAt(motion, 0).angleDeg).toBe(0);
  });

  it('motionTransformAt · float：phaseMs 生效', () => {
    const motion = { type: 'float' as const, amplitude: 10, periodMs: 1000, phaseMs: 250 };
    expect(motionTransformAt(motion, 0).dy).toBeCloseTo(10, 10); // 相当于无相位时的 T/4
    expect(motionTransformAt(motion, 250).dy).toBeCloseTo(0, 10);
  });

  it('motionTransformAt · rotate：匀速累加并归一到 [0,360)', () => {
    const motion = { type: 'rotate' as const, speedDegPerSec: 8 };
    expect(motionTransformAt(motion, 0).angleDeg).toBe(0);
    expect(motionTransformAt(motion, 1000).angleDeg).toBe(8);
    expect(motionTransformAt(motion, 45000).angleDeg).toBeCloseTo(0, 9); // 一整圈
    const wrapped = motionTransformAt(motion, 100_000).angleDeg;
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(360);
  });

  it('motionTransformAt · rotate：负速度（逆时针）也归一', () => {
    const motion = { type: 'rotate' as const, speedDegPerSec: -90 };
    expect(motionTransformAt(motion, 1000).angleDeg).toBe(270);
  });
});
