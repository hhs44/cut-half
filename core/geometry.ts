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
 * 反向环（ADR-0004 C2：镂空形状的内轮廓）。
 *
 * 渲染层用 nonzero 填充规则画「外环 + 洞」时，**洞必须与外环绕向相反**，
 * 洞的区域绕数为 0 → 挖空。本函数是 core 提供的唯一反向实现，
 * 渲染层不要自己 reverse（避免各处口径不一致）。
 */
export function reverseRing(poly: readonly Pt[]): Pt[] {
  return poly.slice().reverse();
}

/**
 * 统一环的绕向：signed area 为正（`positive = true`）或为负。
 * 正绕向 = 屏幕顺时针（core 的形状生成器一律产出正绕向）。
 */
export function orientRing(poly: readonly Pt[], positive = true): Pt[] {
  const area2 = polygonArea2(poly);
  const wantPositive = positive ? area2 >= 0 : area2 <= 0;
  if (wantPositive) return poly.slice();
  return reverseRing(poly);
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

// --------------------------------------------------------------------------
// 多边形原语（ADR-0004：形状库统一为整数顶点多边形）
// 以下全部保持整数域安全：顶点是整数，交点判定只用整数叉积。
// --------------------------------------------------------------------------

/** 点是否在（简单）多边形内，**含边界** —— 与 pointInRect 的口径一致 */
export function pointInPolygon(p: Pt, poly: readonly Pt[]): boolean {
  const n = poly.length;
  if (n < 3) return false;
  // 边界上的点直接算在内（避免射线法在边界上的奇偶歧义）
  for (let i = 0; i < n; i += 1) {
    if (onSegment(poly[i], poly[(i + 1) % n], p)) return true;
  }
  // 射线法（向 +x 方向发射），交点计数奇偶
  let inside = false;
  for (let i = 0; i < n; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    if (a.y === b.y) continue; // 水平边：跨不中严格按 y 分侧判定
    const aAbove = a.y > p.y;
    const bAbove = b.y > p.y;
    if (aAbove === bAbove) continue;
    const xAtY = a.x + ((p.y - a.y) * (b.x - a.x)) / (b.y - a.y);
    if (xAtY > p.x) inside = !inside;
  }
  return inside;
}

/** 线段是否与多边形相交（含端点在多边形内/边上） */
export function segmentIntersectsPolygon(p1: Pt, p2: Pt, poly: readonly Pt[]): boolean {
  if (pointInPolygon(p1, poly) || pointInPolygon(p2, poly)) return true;
  for (let i = 0; i < poly.length; i += 1) {
    if (segmentsIntersect(p1, p2, poly[i], poly[(i + 1) % poly.length])) return true;
  }
  return false;
}

/** 折线（去噪后的采样点）是否与多边形相交 —— 多边形版的「刀路划到物体」防误触 */
export function polylineIntersectsPolygon(points: readonly Pt[], poly: readonly Pt[]): boolean {
  if (points.length === 0) return false;
  if (pointInPolygon(points[0], poly)) return true;
  for (let i = 1; i < points.length; i += 1) {
    if (segmentIntersectsPolygon(points[i - 1], points[i], poly)) return true;
  }
  return false;
}

/** 多边形的整数包围盒 */
export function polygonBBox(poly: readonly Pt[]): Rect {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of poly) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/**
 * 把「在某个顶点上自我夹合（同一顶点出现两次）」的多边形环拆成若干简单环。
 *
 * Sutherland–Hodgman 裁剪凹多边形时，若裁剪线恰好穿过顶点，会产生这种
 * 「重复顶点夹合」的环（见单测）。注意：一般的凹多边形裁剪输出是带
 * 「重叠桥」的单环 —— 桥段反向重叠、signed 面积抵消，polygonAbsArea2
 * 仍是精确面积，且在 nonzero/even-odd 填充规则下都能正确绘制（重叠带
 * 缠绕数为 0）；那种环不需要也不应该在本函数里拆。
 */
export function polygonComponents(poly: readonly Pt[]): Pt[][] {
  const rings: Pt[][] = [];
  const cycle = [...poly];
  let foundRepeat = true;
  while (foundRepeat) {
    foundRepeat = false;
    const idx = new Map<string, number>();
    for (let i = 0; i < cycle.length; i += 1) {
      const key = `${cycle[i].x},${cycle[i].y}`;
      const at = idx.get(key);
      if (at !== undefined) {
        // cycle[at..i-1] + 重复点 cycle[i]（= cycle[at]）构成闭合子环
        const ring = cycle.splice(at, i - at);
        if (ring.length >= 3 && polygonAbsArea2(ring) > 0) rings.push(ring);
        foundRepeat = true;
        break;
      }
      idx.set(key, i);
    }
  }
  if (cycle.length >= 3 && polygonAbsArea2(cycle) > 0) rings.push(cycle);
  return rings;
}
