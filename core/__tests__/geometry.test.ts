import { describe, expect, it } from 'vitest';
import {
  clipHalfPlane,
  lineThrough,
  polygonAbsArea2,
  polygonArea2,
  polylineIntersectsRect,
  rectCorners,
  segmentsIntersect,
  sideOf,
} from '../geometry';

const RECT = { x: 100, y: 400, width: 400, height: 200 };

describe('geometry —— 整数几何原语', () => {
  it('lineThrough：水平线', () => {
    const l = lineThrough({ x: 0, y: 500 }, { x: 400, y: 500 })!;
    expect(l).not.toBeNull();
    // 方向 (400, 0) → 法向 (0, -400)
    expect(l.a).toBe(0);
    expect(l.b).toBe(-400);
    expect(sideOf(l, { x: 100, y: 400 })).toBeGreaterThan(0);
    expect(sideOf(l, { x: 100, y: 600 })).toBeLessThan(0);
    expect(sideOf(l, { x: 100, y: 500 })).toBe(0);
  });

  it('lineThrough：重合两点返回 null', () => {
    expect(lineThrough({ x: 5, y: 5 }, { x: 5, y: 5 })).toBeNull();
  });

  it('polygonArea2：矩形 = 2×W×H', () => {
    expect(polygonArea2(rectCorners(RECT))).toBe(2 * 400 * 200);
    expect(polygonAbsArea2(rectCorners(RECT))).toBe(160000);
  });

  it('polygonArea2：三角形 = 2×底×高/2', () => {
    const tri = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 0, y: 10 },
    ];
    expect(polygonAbsArea2(tri)).toBe(100); // 2 × 50
  });

  it('clipHalfPlane：水平中线把矩形切成两半', () => {
    const line = lineThrough({ x: 0, y: 500 }, { x: 400, y: 500 })!;
    const top = clipHalfPlane(rectCorners(RECT), line);
    const bottom = clipHalfPlane(rectCorners(RECT), { a: -line.a, b: -line.b, c: -line.c });
    expect(polygonAbsArea2(top)).toBe(80000);
    expect(polygonAbsArea2(bottom)).toBe(80000);
    expect(top.every((p) => p.y <= 500)).toBe(true);
    expect(bottom.every((p) => p.y >= 500)).toBe(true);
  });

  it('clipHalfPlane：对角线把矩形切成两个全等三角形', () => {
    const line = lineThrough({ x: 100, y: 400 }, { x: 500, y: 600 })!;
    const a = clipHalfPlane(rectCorners(RECT), line);
    const b = clipHalfPlane(rectCorners(RECT), { a: -line.a, b: -line.b, c: -line.c });
    expect(polygonAbsArea2(a)).toBe(80000);
    expect(polygonAbsArea2(b)).toBe(80000);
  });

  it('clipHalfPlane：不相交的直线 → 一侧为空，另一侧是整个矩形', () => {
    const line = lineThrough({ x: 0, y: 900 }, { x: 400, y: 900 })!;
    // 该直线的 f>=0 一侧是 y<=900（含整个矩形）；反向是空
    const withRect = clipHalfPlane(rectCorners(RECT), line);
    const empty = clipHalfPlane(rectCorners(RECT), { a: -line.a, b: -line.b, c: -line.c });
    expect(polygonAbsArea2(withRect)).toBe(160000);
    expect(empty).toEqual([]);
  });

  it('segmentsIntersect', () => {
    expect(segmentsIntersect({ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 10, y: 0 })).toBe(true);
    expect(segmentsIntersect({ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 5, y: 5 }, { x: 6, y: 6 })).toBe(false);
  });

  it('polylineIntersectsRect', () => {
    expect(polylineIntersectsRect([{ x: 0, y: 0 }, { x: 600, y: 700 }], RECT)).toBe(true);
    expect(polylineIntersectsRect([{ x: 0, y: 0 }, { x: 50, y: 50 }], RECT)).toBe(false);
    expect(polylineIntersectsRect([{ x: 200, y: 500 }], RECT)).toBe(true);
    expect(polylineIntersectsRect([], RECT)).toBe(false);
  });
});
