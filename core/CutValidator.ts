/**
 * 判定逻辑（ADR-0003：自由挥刀 + 自动取直）
 *
 * 规则：
 *   1. 轨迹去噪 → 少于 minPoints 个点或总长 < minLength → **误触**，不出刀不耗刀
 *   2. 轨迹（折线）必须与物体相交，否则 → **没划到**，不出刀不耗刀（新防误触）
 *   3. 轨迹最小二乘拟合成一条直线（退化用首尾连线）
 *   4. 直线把矩形切成两块（Sutherland–Hodgman，交点取整，整数域）
 *   5. 切割比例 = round(较小一侧 2×面积 × 100 / 矩形 2×面积)
 *   6. 命中 ⟺ 比例严格 === 50（延续 legacy D001 的整数比较传统）
 *
 * 本文件是纯函数，零依赖（除 geometry/stroke）。
 */

import {
  clipHalfPlane,
  lineThrough,
  polygonAbsArea2,
  polylineIntersectsRect,
  rectCorners,
  sideOf,
  type Line,
  type Pt,
  type Rect,
} from './geometry';
import {
  denoiseStroke,
  fitLine,
  strokeLength,
  STROKE_DEFAULTS,
  type StrokeOptions,
  type StrokeSample,
} from './stroke';
import { TARGET_RATIO } from './types';

export { STROKE_DEFAULTS };
export type { StrokeOptions, StrokeSample };

/** 一刀的结果 */
export type StrokeEvaluation =
  | { kind: 'misfire'; reason: 'too-few-points' | 'too-short'; points: number; length: number }
  | { kind: 'miss'; reason: 'no-hit'; points: number }
  | {
      kind: 'cut';
      /** 整数比例（较小一侧 / 总面积，百分比） */
      ratio: number;
      /** 是否严格 === 50 */
      hit: boolean;
      /** 切成的两块（整数顶点多边形） */
      polygonA: Pt[];
      polygonB: Pt[];
      /** 2×面积，用于测试与展示 */
      areaA2: number;
      areaB2: number;
      /** 拟合出的直线（整数系数） */
      line: Line;
      /** 拟合线段端点（整数） */
      from: Pt;
      to: Pt;
      /** 参与判定的去噪后采样点 */
      points: StrokeSample[];
    };

/**
 * 评估一次挥刀。
 *
 * @param samples 原始触摸采样（设计稿坐标）
 * @param rect    物体矩形
 */
export function evaluateStroke(
  samples: readonly StrokeSample[],
  rect: Rect,
  options: StrokeOptions = {},
): StrokeEvaluation {
  const opts = { ...STROKE_DEFAULTS, ...options };
  const points = denoiseStroke(samples, options);

  if (points.length < opts.minPoints) {
    return {
      kind: 'misfire',
      reason: 'too-few-points',
      points: points.length,
      length: strokeLength(points),
    };
  }

  const length = strokeLength(points);
  if (length < opts.minLength) {
    return { kind: 'misfire', reason: 'too-short', points: points.length, length };
  }

  // 防误触：刀路必须真的划到物体
  if (!polylineIntersectsRect(points, rect)) {
    return { kind: 'miss', reason: 'no-hit', points: points.length };
  }

  const fitted = fitLine(points);
  if (!fitted) {
    return { kind: 'misfire', reason: 'too-few-points', points: points.length, length };
  }
  const line = lineThrough(fitted.from, fitted.to);
  if (!line) {
    return { kind: 'misfire', reason: 'too-short', points: points.length, length };
  }

  const corners = rectCorners(rect);
  const polygonA = clipHalfPlane(corners, line);
  const polygonB = clipHalfPlane(corners, { a: -line.a, b: -line.b, c: -line.c });

  const areaA2 = polygonAbsArea2(polygonA);
  const areaB2 = polygonAbsArea2(polygonB);
  // 直线只擦到边/角：其中一侧面积退化 → 视为没切到
  if (areaA2 <= 0 || areaB2 <= 0) {
    return { kind: 'miss', reason: 'no-hit', points: points.length };
  }

  const total2 = 2 * rect.width * rect.height;
  const smaller2 = Math.min(areaA2, areaB2);
  const ratio = Math.round((smaller2 * 100) / total2);

  return {
    kind: 'cut',
    ratio,
    hit: ratio === TARGET_RATIO,
    polygonA,
    polygonB,
    areaA2,
    areaB2,
    line,
    from: fitted.from,
    to: fitted.to,
    points,
  };
}

/** 距离目标还差多少个百分点（情绪色/文案用） */
export function differenceFromTarget(ratio: number): number {
  if (!Number.isFinite(ratio)) return Number.NaN;
  return Math.abs(ratio - TARGET_RATIO);
}

/** 较小一侧是哪块（掉落的是远离重心的一块，渲染层用） */
export function smallerPolygon(evalResult: Extract<StrokeEvaluation, { kind: 'cut' }>): Pt[] {
  return evalResult.areaA2 <= evalResult.areaB2 ? evalResult.polygonA : evalResult.polygonB;
}

/** 矩形重心（决定哪一侧掉落） */
export function rectCenter(rect: Rect): Pt {
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

/** 多边形重心（顶点平均，够用） */
export function polygonCenter(poly: readonly Pt[]): Pt {
  if (poly.length === 0) return { x: 0, y: 0 };
  const sx = poly.reduce((s, p) => s + p.x, 0);
  const sy = poly.reduce((s, p) => s + p.y, 0);
  return { x: sx / poly.length, y: sy / poly.length };
}

/** 两个多边形里离给定点更远的那块（= 掉落的那块） */
export function fartherPolygon(
  a: Pt[],
  b: Pt[],
  from: Pt,
): { falling: Pt[]; staying: Pt[] } {
  const da = Math.hypot(polygonCenter(a).x - from.x, polygonCenter(a).y - from.y);
  const db = Math.hypot(polygonCenter(b).x - from.x, polygonCenter(b).y - from.y);
  return da >= db ? { falling: a, staying: b } : { falling: b, staying: a };
}

export { sideOf };
