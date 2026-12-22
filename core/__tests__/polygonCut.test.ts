import { describe, expect, it } from 'vitest';
import {
  evaluateStroke,
  evaluateStrokeOnPolygon,
  type StrokeSample,
} from '../CutValidator';
import { polygonAbsArea2, polygonComponents, rectCorners, type Pt } from '../geometry';
import { motionTransformAt, shapePolygon, transformPolygon } from '../shapes';
import type { ShapeConfig } from '../types';

/** 生成直线轨迹采样（步长 ≥ 去噪阈值） */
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

/** 矩形：100..500 × 400..600，面积 80000（与 CutValidator.test 同基准） */
const RECT = { x: 100, y: 400, width: 400, height: 200 };
const CX = 300;
const CY = 500;

const box = { x: 200, y: 340, width: 320, height: 320 };
const circle: ShapeConfig = { type: 'circle', ...box, color: 0xff6347 };
const heart: ShapeConfig = { type: 'heart', ...box, color: 0xff4d6d };
const crescent: ShapeConfig = { type: 'crescent', x: 180, y: 340, width: 360, height: 320, thickness: 0.45, color: 1 };
const pentagon: ShapeConfig = { type: 'pentagon', ...box, color: 1 };
const hexagon: ShapeConfig = { type: 'hexagon', ...box, color: 1 };
const trapezoid: ShapeConfig = { type: 'trapezoid', x: 190, y: 360, width: 340, height: 300, topInset: 80, color: 1 };
const triangle: ShapeConfig = { type: 'triangle', x: 190, y: 360, width: 340, height: 300, color: 1 };
const dumbbell: ShapeConfig = { type: 'dumbbell', x: 160, y: 340, width: 400, height: 240, color: 1 };
const gourd: ShapeConfig = { type: 'gourd', x: 200, y: 300, width: 320, height: 420, color: 1 };
const notch: ShapeConfig = { type: 'notch', x: 200, y: 340, width: 320, height: 320, depth: 96, halfWidth: 64, color: 1 };

describe('多边形引擎 ⟷ 矩形引擎 等价性（行为基准）', () => {
  const strokes: Array<[number, number, number, number, string]> = [
    [20, CY, 580, CY, '水平正中'],
    [20, 450, 580, 450, '水平偏上'],
    [20, 550, 580, 550, '水平偏下'],
    [CX, 300, CX, 700, '垂直正中'],
    [200, 300, 200, 700, '垂直 1/4'],
    [100, 400, 500, 600, '主对角线'],
    [500, 400, 100, 600, '副对角线'],
    [100, 400, 300, 600, '斜切小三角'],
    [0, 510, 110, 410, '贴角内侧'],
    [0, 100, 720, 100, '没划到'],
    [0, 380, 720, 380, '擦边外沿'],
    [0, 500, 100, 400, '只擦角'],
  ];

  for (const [x1, y1, x2, y2, label] of strokes) {
    it(`${label}：evaluateStrokeOnPolygon(rectCorners) 与 evaluateStroke 逐字段一致`, () => {
      const a = evaluateStroke(swipe(x1, y1, x2, y2), RECT);
      const b = evaluateStrokeOnPolygon(swipe(x1, y1, x2, y2), rectCorners(RECT));
      expect(b).toEqual(a);
    });
  }
});

describe('多边形引擎 —— 对称轴中切（整数域精确 50）', () => {
  it('圆（64 边形）：水平中切 → 50 命中', () => {
    const r = evaluateStrokeOnPolygon(swipe(20, 500, 700, 500), shapePolygon(circle));
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    expect(r.ratio).toBe(50);
    expect(r.hit).toBe(true);
    expect(r.areaA2).toBe(r.areaB2);
  });

  it('圆：垂直中切 → 50 命中', () => {
    const r = evaluateStrokeOnPolygon(swipe(360, 100, 360, 900), shapePolygon(circle));
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    expect(r.ratio).toBe(50);
    expect(r.hit).toBe(true);
  });

  it('圆：斜向中切（过圆心的 45° 线）→ 50 命中', () => {
    // 过圆心 (360,500)，斜率 ±1：起点 (360−240, 500−240) → 终点 (360+240, 500+240)
    const r = evaluateStrokeOnPolygon(swipe(120, 260, 600, 740), shapePolygon(circle));
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    expect(r.ratio).toBe(50);
    expect(r.hit).toBe(true);
  });

  it('等腰三角形：竖直中轴 → 50 命中（顶点在线上也无碍）', () => {
    const r = evaluateStrokeOnPolygon(swipe(360, 200, 360, 800), shapePolygon(triangle));
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    expect(r.ratio).toBe(50);
    expect(r.hit).toBe(true);
  });

  it('梯形：竖直中轴 → 50 命中', () => {
    const r = evaluateStrokeOnPolygon(swipe(360, 200, 360, 800), shapePolygon(trapezoid));
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    expect(r.ratio).toBe(50);
  });

  it('五边形（顶点朝上）：竖直中轴 → 50 命中', () => {
    const r = evaluateStrokeOnPolygon(swipe(360, 200, 360, 800), shapePolygon(pentagon));
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    expect(r.ratio).toBe(50);
    expect(r.hit).toBe(true);
  });

  it('六边形（平顶）：横竖中轴都 → 50 命中', () => {
    const poly = shapePolygon(hexagon);
    const v = evaluateStrokeOnPolygon(swipe(20, 500, 700, 500), poly);
    const h = evaluateStrokeOnPolygon(swipe(360, 100, 360, 900), poly);
    expect(v.kind).toBe('cut');
    expect(h.kind).toBe('cut');
    if (v.kind === 'cut') expect(v.ratio).toBe(50);
    if (h.kind === 'cut') expect(h.ratio).toBe(50);
  });

  it('心形（凹）：竖直中轴 → 50 命中', () => {
    const r = evaluateStrokeOnPolygon(swipe(360, 200, 360, 800), shapePolygon(heart));
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    expect(r.ratio).toBe(50);
    expect(r.hit).toBe(true);
  });

  it('月牙（凹）：水平中轴 → 50 命中', () => {
    const r = evaluateStrokeOnPolygon(swipe(20, 500, 700, 500), shapePolygon(crescent));
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    expect(r.ratio).toBe(50);
    expect(r.hit).toBe(true);
  });

  it('哑铃（凹）：水平中轴 → 50 命中', () => {
    const r = evaluateStrokeOnPolygon(swipe(20, 460, 700, 460), shapePolygon(dumbbell));
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    expect(r.ratio).toBe(50);
  });

  it('葫芦（凹）：竖直中轴 → 50 命中', () => {
    const r = evaluateStrokeOnPolygon(swipe(360, 200, 360, 800), shapePolygon(gourd));
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    expect(r.ratio).toBe(50);
  });

  it('凹槽形（凹）：竖直中轴 → 50 命中', () => {
    const r = evaluateStrokeOnPolygon(swipe(360, 200, 360, 800), shapePolygon(notch));
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    expect(r.ratio).toBe(50);
  });
});

describe('多边形引擎 —— 非对称切与口径', () => {
  it('圆偏心切：比例 < 50 且不命中（值接近解析解）', () => {
    // 距圆心 80（r=160）的弓形解析比例 ≈ 19.6%
    const r = evaluateStrokeOnPolygon(swipe(20, 420, 700, 420), shapePolygon(circle));
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    expect(r.hit).toBe(false);
    expect(r.ratio).toBeGreaterThanOrEqual(15);
    expect(r.ratio).toBeLessThanOrEqual(25);
    expect(r.ratio).toBeLessThanOrEqual(50);
  });

  it('比例永不超过 50（扫一排切位）', () => {
    const poly = shapePolygon(heart);
    for (const y of [360, 380, 420, 460, 480, 500, 520, 560, 600, 640]) {
      const r = evaluateStrokeOnPolygon(swipe(20, y, 700, y), poly);
      if (r.kind !== 'cut') continue;
      expect(r.ratio).toBeLessThanOrEqual(50);
    }
  });

  it('两块多边形顶点都是整数（含交点）', () => {
    const r = evaluateStrokeOnPolygon(swipe(150, 380, 480, 620), shapePolygon(pentagon));
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    for (const p of [...r.polygonA, ...r.polygonB]) {
      expect(Number.isInteger(p.x)).toBe(true);
      expect(Number.isInteger(p.y)).toBe(true);
    }
  });

  it('没划到多边形 → miss（no-hit）', () => {
    const r = evaluateStrokeOnPolygon(swipe(0, 100, 720, 100), shapePolygon(circle));
    expect(r).toMatchObject({ kind: 'miss', reason: 'no-hit' });
  });

  it('切线恰好擦过圆顶点 → 一侧面积退化 → miss（沿用矩形口径）', () => {
    // 圆顶 y = 340：直线只接触一个顶点
    const r = evaluateStrokeOnPolygon(swipe(0, 340, 720, 340), shapePolygon(circle));
    expect(r).toMatchObject({ kind: 'miss', reason: 'no-hit' });
  });

  it('误触（点太少 / 太短）→ misfire，与形状无关', () => {
    expect(
      evaluateStrokeOnPolygon(
        [
          { x: 300, y: 450, t: 0 },
          { x: 310, y: 455, t: 16 },
        ],
        shapePolygon(circle),
      ),
    ).toMatchObject({ kind: 'misfire', reason: 'too-few-points' });
  });

  it('面积守恒：两侧 2×面积之和与总面积只差交点取整误差（<1%）', () => {
    const poly = shapePolygon(circle);
    const total2 = polygonAbsArea2(poly);
    for (const y of [400, 440, 480, 500, 540, 580]) {
      const r = evaluateStrokeOnPolygon(swipe(20, y, 700, y), poly);
      if (r.kind !== 'cut') continue;
      const slack = Math.abs(r.areaA2 + r.areaB2 - total2);
      expect(slack).toBeLessThan(total2 * 0.01);
    }
  });
});

describe('多边形引擎 —— 凹多边形的夹合环与连通块', () => {
  it('月牙竖直切：角侧是带「重叠桥」的单环，面积仍守恒（<1%）', () => {
    const poly = shapePolygon(crescent);
    const total2 = polygonAbsArea2(poly);
    const r = evaluateStrokeOnPolygon(swipe(360, 200, 360, 800), poly);
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    // 两侧都是合法的整数顶点环
    for (const p of [...r.polygonA, ...r.polygonB] as Pt[]) {
      expect(Number.isInteger(p.x)).toBe(true);
      expect(Number.isInteger(p.y)).toBe(true);
    }
    // 重叠桥反向抵消 → 两侧面积之和与总面积只差取整误差
    const slack = Math.abs(r.areaA2 + r.areaB2 - total2);
    expect(slack).toBeLessThan(total2 * 0.01);
    expect(r.ratio).toBeLessThanOrEqual(50);
  });

  it('polygonComponents：重复顶点夹合的环按重复点拆开（蝴蝶结不交叉版）', () => {
    // 两个三角形在 P(2,2) 处夹合
    const pinched: Pt[] = [
      { x: 2, y: 2 },
      { x: 0, y: 0 },
      { x: 4, y: 0 },
      { x: 2, y: 2 },
      { x: 0, y: 4 },
      { x: 4, y: 4 },
    ];
    const comps = polygonComponents(pinched);
    expect(comps).toHaveLength(2);
    expect(comps[0]).toEqual([
      { x: 2, y: 2 },
      { x: 0, y: 0 },
      { x: 4, y: 0 },
    ]);
    expect(comps[1]).toEqual([
      { x: 2, y: 2 },
      { x: 0, y: 4 },
      { x: 4, y: 4 },
    ]);
  });

  it('polygonComponents：L 形被过顶点的水平线裁出的「重复顶点环」拆回矩形', () => {
    // L 形 (0,0)(8,0)(8,2)(3,2)(3,6)(0,6) 被 y=2 裁剪下半侧的 S-H 输出
    // （(3,2) 作为边界顶点被推入两次 —— 真实会发生，见 clipHalfPlane）
    const walk: Pt[] = [
      { x: 0, y: 0 },
      { x: 8, y: 0 },
      { x: 8, y: 2 },
      { x: 3, y: 2 },
      { x: 3, y: 2 },
      { x: 0, y: 2 },
    ];
    const comps = polygonComponents(walk);
    expect(comps).toHaveLength(1);
    // 拆掉重复点后剩一个矩形；夹合点 (3,2) 作为共线顶点留在顶边上（零面积、无害）
    expect(comps[0]).toEqual([
      { x: 0, y: 0 },
      { x: 8, y: 0 },
      { x: 8, y: 2 },
      { x: 3, y: 2 },
      { x: 0, y: 2 },
    ]);
    expect(polygonAbsArea2(comps[0])).toBe(2 * (8 * 2));
  });

  it('polygonComponents：规则凸多边形原样返回 1 块', () => {
    const comps = polygonComponents(shapePolygon(hexagon));
    expect(comps).toHaveLength(1);
    expect(comps[0]).toEqual(shapePolygon(hexagon));
  });

  it('真实裁剪可产出重复顶点环：L 形过 reflex 顶点的水平切', () => {
    // 用 evaluateStrokeOnPolygon 直接验证 clipHalfPlane 的边界行为
    const lShape: ShapeConfig = {
      type: 'polygon',
      x: 0,
      y: 0,
      width: 8,
      height: 6,
      color: 1,
      vertices: [
        { x: 392, y: 400 },
        { x: 568, y: 400 },
        { x: 568, y: 460 },
        { x: 480, y: 460 },
        { x: 480, y: 580 },
        { x: 392, y: 580 },
      ],
    };
    const r = evaluateStrokeOnPolygon(swipe(300, 460, 700, 460), shapePolygon(lShape));
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    expect(r.ratio).toBeLessThanOrEqual(50);
    // 至少一侧的环包含重复顶点（S-H 对「边界顶点」的已知行为），拆分后面积守恒
    const compsA = polygonComponents(r.polygonA);
    const compsB = polygonComponents(r.polygonB);
    const sumA = compsA.reduce((s, c) => s + polygonAbsArea2(c), 0);
    const sumB = compsB.reduce((s, c) => s + polygonAbsArea2(c), 0);
    expect(sumA).toBe(r.areaA2);
    expect(sumB).toBe(r.areaB2);
  });
});

describe('多边形引擎 —— 浮动 / 旋转（切刀时刻的变换）', () => {
  const floatMotion = { type: 'float' as const, amplitude: 36, periodMs: 2200 };

  it('浮动到最低点（t=T/4）：沿移动后的中轴切 → 50 命中', () => {
    const t = motionTransformAt(floatMotion, 550); // dy = +36
    const poly = transformPolygon(shapePolygon(circle), box, t);
    const r = evaluateStrokeOnPolygon(swipe(20, 536, 700, 536), poly);
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    expect(r.ratio).toBe(50);
    expect(r.hit).toBe(true);
  });

  it('浮动后仍按旧位置切 → 不再命中（判定认的是变换后的形状）', () => {
    const t = motionTransformAt(floatMotion, 550);
    const poly = transformPolygon(shapePolygon(circle), box, t);
    const r = evaluateStrokeOnPolygon(swipe(20, 500, 700, 500), poly);
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    expect(r.hit).toBe(false);
  });

  it('旋转 90°（整数精确角）：水平中切 → 50 命中', () => {
    const poly = transformPolygon(shapePolygon(heart), box, { angleDeg: 90 });
    const r = evaluateStrokeOnPolygon(swipe(20, 500, 700, 500), poly);
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    expect(r.ratio).toBe(50);
    expect(r.hit).toBe(true);
  });

  it('旋转 90° 后的竖直切：不是对称轴 → 正常出刀但不命中（比例 ≤ 50）', () => {
    const poly = transformPolygon(shapePolygon(heart), box, { angleDeg: 90 });
    const r = evaluateStrokeOnPolygon(swipe(360, 100, 360, 900), poly);
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    expect(r.hit).toBe(false);
    expect(r.ratio).toBeLessThanOrEqual(50);
  });

  it('任意角旋转：仍能正常出刀、比例 ≤ 50（口径不变）', () => {
    const poly = transformPolygon(shapePolygon(pentagon), box, { angleDeg: 37 });
    const r = evaluateStrokeOnPolygon(swipe(20, 500, 700, 500), poly);
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    expect(r.ratio).toBeLessThanOrEqual(50);
    for (const p of [...r.polygonA, ...r.polygonB] as Pt[]) {
      expect(Number.isInteger(p.x)).toBe(true);
      expect(Number.isInteger(p.y)).toBe(true);
    }
  });

  it('旋转机制的完整周期回到初始形状（角度归一）', () => {
    const motion = { type: 'rotate' as const, speedDegPerSec: 8 };
    const t = motionTransformAt(motion, 45_000);
    const poly = transformPolygon(shapePolygon(pentagon), box, t);
    const r = evaluateStrokeOnPolygon(swipe(360, 200, 360, 800), poly);
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    expect(r.ratio).toBe(50);
    expect(r.hit).toBe(true);
  });
});
