/**
 * 整数几何原语（ADR-0003：自由挥刀 + 直线取直判定）
 *
 * 一切都保持在整数域：
 *   - 坐标点为整数（交点会取整）
 *   - 直线用整数系数 `ax + by + c = 0` 表示
 *   - 多边形面积用「2×鞋带面积」（整数坐标下恒为整数），避免浮点
 *
 * 本文件零依赖、纯函数。
 */

export interface Pt {
  x: number;
  y: number;
}

/** 整数系数直线 `ax + by + c = 0`，法向量为 (a, b) */
export interface Line {
  a: number;
  b: number;
  c: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const round = (v: number): number => Math.round(v);

/** 过两点的直线（整数系数）；两点重合返回 null */
export function lineThrough(p1: Pt, p2: Pt): Line | null {
  const x1 = round(p1.x);
  const y1 = round(p1.y);
  const x2 = round(p2.x);
  const y2 = round(p2.y);
  if (x1 === x2 && y1 === y2) return null;
  // 方向 (x2-x1, y2-y1) → 法向 (y2-y1, -(x2-x1))
  const a = y2 - y1;
  const b = x1 - x2;
  const c = x2 * y1 - x1 * y2;
  return { a, b, c };
}

/** 点在直线哪一侧（>0 正侧，<0 负侧，=0 在线上） */
export function sideOf(line: Line, p: Pt): number {
  return line.a * round(p.x) + line.b * round(p.y) + line.c;
}

/**
 * 2 × 多边形面积（鞋带公式），带符号。
 * 整数坐标下结果恒为整数；顺时针为负、逆时针为正（屏幕坐标系下相反）。
 */
export function polygonArea2(poly: readonly Pt[]): number {
  if (poly.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    sum += p.x * q.y - q.x * p.y;
  }
  return sum;
}

/** 2 × 面积的绝对值 */
export function polygonAbsArea2(poly: readonly Pt[]): number {
  return Math.abs(polygonArea2(poly));
}

/**
 * Sutherland–Hodgman：用半平面 `ax + by + c >= 0` 裁剪凸多边形。
 * 交点坐标取整 —— 这是 ADR-0003 规定的量化方式（继承 legacy D001 的整数传统）。
 */
export function clipHalfPlane(poly: readonly Pt[], line: Line): Pt[] {
  if (poly.length < 3) return [];
  const f = (p: Pt): number => sideOf(line, p);
  const out: Pt[] = [];

  for (let i = 0; i < poly.length; i += 1) {
    const s = poly[i];
    const e = poly[(i + 1) % poly.length];
    const fs = f(s);
    const fe = f(e);

    if (fs >= 0) out.push(s);
    if ((fs >= 0 && fe < 0) || (fs < 0 && fe >= 0)) {
      // 交点：t = fs / (fs - fe)
      const denom = fs - fe;
      const t = fs / denom;
      out.push({
        x: round(s.x + t * (e.x - s.x)),
        y: round(s.y + t * (e.y - s.y)),
      });
    }
  }
  return out;
}

/** 矩形的四个顶点（顺时针） */
export function rectCorners(rect: Rect): Pt[] {
  const { x, y, width: w, height: h } = rect;
  return [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
}

/** 点是否在矩形内（含边界） */
export function pointInRect(p: Pt, rect: Rect): boolean {
  return p.x >= rect.x && p.x <= rect.x + rect.width && p.y >= rect.y && p.y <= rect.y + rect.height;
}

/** 线段是否与矩形相交（含端点在矩形内） */
export function segmentIntersectsRect(p1: Pt, p2: Pt, rect: Rect): boolean {
  if (pointInRect(p1, rect) || pointInRect(p2, rect)) return true;
  const corners = rectCorners(rect);
  for (let i = 0; i < 4; i += 1) {
    if (segmentsIntersect(p1, p2, corners[i], corners[(i + 1) % 4])) return true;
  }
  return false;
}

/** 线段相交判定（严格相交或共线重叠都算） */
export function segmentsIntersect(p1: Pt, p2: Pt, p3: Pt, p4: Pt): boolean {
  const d1 = cross(p3, p4, p1);
  const d2 = cross(p3, p4, p2);
  const d3 = cross(p1, p2, p3);
  const d4 = cross(p1, p2, p4);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return true;
  }
  return (
    (d1 === 0 && onSegment(p3, p4, p1)) ||
    (d2 === 0 && onSegment(p3, p4, p2)) ||
    (d3 === 0 && onSegment(p1, p2, p3)) ||
    (d4 === 0 && onSegment(p1, p2, p4))
  );
}

function cross(a: Pt, b: Pt, c: Pt): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function onSegment(a: Pt, b: Pt, p: Pt): boolean {
  return (
    p.x >= Math.min(a.x, b.x) &&
    p.x <= Math.max(a.x, b.x) &&
    p.y >= Math.min(a.y, b.y) &&
    p.y <= Math.max(a.y, b.y)
  );
}

/** 折线总长 */
export function polylineLength(points: readonly Pt[]): number {
  let sum = 0;
  for (let i = 1; i < points.length; i += 1) {
    const dx = points[i].x - points[i - 1].x;
    const dy = points[i].y - points[i - 1].y;
    sum += Math.hypot(dx, dy);
  }
  return sum;
}

/** 折线（采样点）是否与矩形相交 */
export function polylineIntersectsRect(points: readonly Pt[], rect: Rect): boolean {
  if (points.length === 0) return false;
  if (pointInRect(points[0], rect)) return true;
  for (let i = 1; i < points.length; i += 1) {
    if (segmentIntersectsRect(points[i - 1], points[i], rect)) return true;
  }
  return false;
}
