/**
 * ADR-0004 C2 §一：镂空形状（外环 + 内环）的多轮廓几何与判定。
 *
 * 口径（红线）：
 *   - 形状净面积 = 外环 − 内环（整数域，2×面积）；
 *   - 某一侧净面积 = 该侧外环 − 该侧内环；
 *   - 比例 = round(较小一侧净面积 × 100 ÷ 净面积)，严格 === 50 命中。
 */

import { describe, expect, it } from 'vitest';
import {
  clipContours,
  contoursArea2,
  holePolygon,
  ringInside,
  ringsEdgesIntersect,
  ringsOverlap,
  shapeContours,
  transformContours,
} from '../contours';
import { evaluateStrokeOnObjects } from '../CutValidator';
import { lineThrough, polygonAbsArea2, polygonArea2, type Pt } from '../geometry';
import { shapePolygon } from '../shapes';
import type { HoleConfig, ShapeConfig } from '../types';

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

/** 圆环：外圆 r=160，内圆 r=80（同心，中心 (360,480)） */
const RING: ShapeConfig = {
  type: 'circle',
  x: 200,
  y: 320,
  width: 320,
  height: 320,
  color: 0xffb6c1,
  holes: [{ type: 'circle', x: 280, y: 400, width: 160, height: 160 }],
};

/** 方框：外方 320×320，内方 160×160（同心） */
const FRAME: ShapeConfig = {
  type: 'square',
  x: 200,
  y: 320,
  width: 320,
  height: 320,
  color: 0x87ceeb,
  holes: [{ type: 'rect', x: 280, y: 400, width: 160, height: 160 }],
};

describe('holePolygon —— 洞配置 → 整数顶点环', () => {
  it('rect / square 洞 = 四个角（绕向为正）', () => {
    const hole: HoleConfig = { type: 'rect', x: 10, y: 20, width: 30, height: 40 };
    const ring = holePolygon(hole);
    expect(ring).toHaveLength(4);
    expect(polygonArea2(ring)).toBeGreaterThan(0);
    expect(polygonAbsArea2(ring)).toBe(2 * 30 * 40);
  });

  it('circle 洞 = 内接多边形（默认 64 边）', () => {
    const ring = holePolygon({ type: 'circle', x: 0, y: 0, width: 100, height: 100 });
    expect(ring).toHaveLength(64);
    expect(polygonArea2(ring)).toBeGreaterThan(0);
  });

  it('circle 洞可降采样（sides）', () => {
    const ring = holePolygon({ type: 'circle', x: 0, y: 0, width: 100, height: 100, sides: 8 });
    expect(ring).toHaveLength(8);
  });

  it('polygon 洞 = 数据里的顶点', () => {
    const ring = holePolygon({
      type: 'polygon',
      x: 0,
      y: 0,
      width: 10,
      height: 10,
      vertices: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 8 }],
    });
    expect(ring).toHaveLength(3);
  });
});

describe('shapeContours —— 外环 + 内环', () => {
  it('外环与 shapePolygon 逐顶点相同（单轮廓行为不变）', () => {
    const contours = shapeContours(RING);
    expect(contours.outer).toEqual(shapePolygon(RING));
  });

  it('实心形状（无洞）→ holes 为空', () => {
    const contours = shapeContours({ type: 'circle', x: 0, y: 0, width: 100, height: 100, color: 1 });
    expect(contours.holes).toHaveLength(0);
    expect(contoursArea2(contours)).toBe(polygonAbsArea2(contours.outer));
  });

  it('洞的绕向与外环相反（渲染层 nonzero 填充下即挖空）', () => {
    const contours = shapeContours(RING);
    expect(polygonArea2(contours.outer)).toBeGreaterThan(0);
    for (const hole of contours.holes) {
      expect(polygonArea2(hole)).toBeLessThan(0);
    }
  });

  it('净面积 = 外环面积 − 内环面积（整数域）', () => {
    const contours = shapeContours(FRAME);
    const outer2 = polygonAbsArea2(contours.outer);
    const hole2 = polygonAbsArea2(contours.holes[0]);
    expect(outer2).toBe(2 * 320 * 320);
    expect(hole2).toBe(2 * 160 * 160);
    expect(contoursArea2(contours)).toBe(outer2 - hole2);
  });
});

describe('clipContours —— 一条直线切开多轮廓', () => {
  const line = lineThrough({ x: 360, y: 100 }, { x: 360, y: 900 })!;

  it('两侧净面积之和 = 形状净面积（整数精确）', () => {
    for (const shape of [RING, FRAME]) {
      const contours = shapeContours(shape);
      const { a, b } = clipContours(contours, line);
      expect(a.area2 + b.area2).toBe(contoursArea2(contours));
    }
  });

  it('同心洞：竖直中轴把两侧切得一模一样（各占净面积的一半）', () => {
    for (const shape of [RING, FRAME]) {
      const contours = shapeContours(shape);
      const { a, b } = clipContours(contours, line);
      expect(a.area2).toBe(b.area2);
      expect(a.area2 * 2).toBe(contoursArea2(contours));
    }
  });

  it('洞完全落在一侧时，另一侧不含该洞', () => {
    // 洞偏左：竖直中轴右侧没有洞
    const shape: ShapeConfig = {
      type: 'square',
      x: 200,
      y: 320,
      width: 320,
      height: 320,
      color: 1,
      holes: [{ type: 'rect', x: 220, y: 400, width: 80, height: 80 }],
    };
    // 直线 x=360：side A = x ≥ 360（右侧），side B = x ≤ 360（左侧）
    const { a, b } = clipContours(shapeContours(shape), line);
    expect(a.holes).toHaveLength(0); // 右侧不含洞
    expect(b.holes).toHaveLength(1); // 左侧含洞
    // 右侧净面积 = 右侧外环面积（洞没扣）
    expect(a.area2).toBe(polygonAbsArea2(a.outer));
  });

  it('洞被切线劈开时，两侧各拿到自己那半（面积之和 = 洞总面积）', () => {
    const contours = shapeContours(RING);
    const { a, b } = clipContours(contours, line);
    const holeA = polygonAbsArea2(a.holes[0]);
    const holeB = polygonAbsArea2(b.holes[0]);
    expect(holeA).toBe(holeB);
    expect(holeA + holeB).toBe(polygonAbsArea2(contours.holes[0]));
  });

  it('洞被劈开的一侧仍是「外环 + 洞」的组合（绕向相反）', () => {
    const { a } = clipContours(shapeContours(RING), line);
    expect(a.holes).toHaveLength(1);
    expect(polygonArea2(a.holes[0])).toBeLessThan(0);
    expect(polygonArea2(a.outer)).toBeGreaterThan(0);
  });
});

describe('镂空形状的判定（比例口径不变）', () => {
  it('同心圆环：竖直中轴一刀严格 50%', () => {
    const contours = shapeContours(RING);
    const r = evaluateStrokeOnObjects(swipe(360, 100, 360, 900), [contours]);
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    expect(r.ratio).toBe(50);
    expect(r.hit).toBe(true);
  });

  it('同心方框：竖直中轴一刀严格 50%', () => {
    const contours = shapeContours(FRAME);
    const r = evaluateStrokeOnObjects(swipe(360, 100, 360, 900), [contours]);
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    expect(r.ratio).toBe(50);
    expect(r.hit).toBe(true);
  });

  it('偏心洞：中轴不再是 50%（对称轴被破坏 → 那一半真的难找）', () => {
    const shape: ShapeConfig = {
      type: 'square',
      x: 200,
      y: 320,
      width: 320,
      height: 320,
      color: 1,
      holes: [{ type: 'rect', x: 220, y: 400, width: 80, height: 80 }],
    };
    const r = evaluateStrokeOnObjects(swipe(360, 100, 360, 900), [shapeContours(shape)]);
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    expect(r.ratio).not.toBe(50);
    expect(r.hit).toBe(false);
  });

  it('实心形状走多轮廓路径 = 走旧路径（逐值一致）', () => {
    const shape: ShapeConfig = { type: 'square', x: 200, y: 320, width: 320, height: 320, color: 1 };
    const viaContours = evaluateStrokeOnObjects(swipe(360, 100, 360, 900), [shapeContours(shape)]);
    expect(viaContours.kind).toBe('cut');
    if (viaContours.kind !== 'cut') return;
    // 与矩形时代的口径一致：round(较小侧 × 100 ÷ 总面积)
    expect(viaContours.ratio).toBe(50);
    expect(viaContours.areaA2).toBe(viaContours.areaB2);
  });

  it('切线只擦到环的边 → 视为没切到（miss，不出刀不耗刀）', () => {
    const contours = shapeContours(RING);
    const r = evaluateStrokeOnObjects(swipe(200, 100, 200, 900), [contours]);
    expect(r.kind).toBe('miss');
  });
});

describe('洞的几何校验工具', () => {
  const outer: Pt[] = [
    { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 },
  ];

  it('ringInside：内环在外环里 → true', () => {
    const inner: Pt[] = [{ x: 10, y: 10 }, { x: 20, y: 10 }, { x: 20, y: 20 }, { x: 10, y: 20 }];
    expect(ringInside(outer, inner)).toBe(true);
  });

  it('ringInside：跨出外环 → false', () => {
    const inner: Pt[] = [{ x: 90, y: 10 }, { x: 120, y: 10 }, { x: 120, y: 20 }, { x: 90, y: 20 }];
    expect(ringInside(outer, inner)).toBe(false);
  });

  it('ringsEdgesIntersect：边相交 → true；分离 → false', () => {
    const a: Pt[] = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
    const b: Pt[] = [{ x: 5, y: 5 }, { x: 15, y: 5 }, { x: 15, y: 15 }, { x: 5, y: 15 }];
    const c: Pt[] = [{ x: 20, y: 20 }, { x: 30, y: 20 }, { x: 30, y: 30 }, { x: 20, y: 30 }];
    expect(ringsEdgesIntersect(a, b)).toBe(true);
    expect(ringsEdgesIntersect(a, c)).toBe(false);
  });

  it('ringsOverlap：洞套洞（边不相交但互相包含）也算相交', () => {
    const a: Pt[] = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
    const b: Pt[] = [{ x: 10, y: 10 }, { x: 90, y: 10 }, { x: 90, y: 90 }, { x: 10, y: 90 }];
    expect(ringsEdgesIntersect(a, b)).toBe(false);
    expect(ringsOverlap(a, b)).toBe(true);
  });
});

describe('transformContours —— 外环与洞共用同一份变换（同相位）', () => {
  it('平移：外环与洞一起平移，相对位置不变', () => {
    const contours = shapeContours(RING);
    const moved = transformContours(contours, { x: 200, y: 320, width: 320, height: 320 }, { dx: 10, dy: -20 });
    expect(moved.outer).toEqual(contours.outer.map((p) => ({ x: p.x + 10, y: p.y - 20 })));
    expect(moved.holes[0]).toEqual(contours.holes[0].map((p) => ({ x: p.x + 10, y: p.y - 20 })));
  });

  it('绕包围盒中心旋转：洞跟着转（洞不会掉队）', () => {
    const contours = shapeContours(RING);
    const box = { x: 200, y: 320, width: 320, height: 320 };
    const rotated = transformContours(contours, box, { angleDeg: 90 });
    // 洞的中心仍在外环中心（同心 → 旋转后仍同心）
    const center = (ring: Pt[]) => {
      const sx = ring.reduce((s, p) => s + p.x, 0) / ring.length;
      const sy = ring.reduce((s, p) => s + p.y, 0) / ring.length;
      return { x: sx, y: sy };
    };
    const oc = center(rotated.outer);
    const hc = center(rotated.holes[0]);
    expect(Math.round(oc.x)).toBe(Math.round(hc.x));
    expect(Math.round(oc.y)).toBe(Math.round(hc.y));
  });

  it('缩放：洞与外环同步缩放（净面积同比变化）', () => {
    const contours = shapeContours(FRAME);
    const box = { x: 200, y: 320, width: 320, height: 320 };
    const scaled = transformContours(contours, box, { scaleX: 0.5, scaleY: 0.5 });
    const ratio = contoursArea2(scaled) / contoursArea2(contours);
    expect(ratio).toBeCloseTo(0.25, 2);
  });
});
