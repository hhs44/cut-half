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
  pointInPolygon,
  polygonAbsArea2,
  polylineIntersectsPolygon,
  polylineIntersectsRect,
  rectCorners,
  sideOf,
  type Line,
  type Pt,
  type Rect,
} from './geometry';
import { clipContours, contoursArea2, type ContourHalf, type ShapeContours } from './contours';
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

/**
 * 多物体关卡（一刀双切）里**单个物体**的判定结果。
 *
 * 每个物体各有自己的比例与两侧多边形；整刀是否命中 = 所有物体都命中。
 */
export interface ObjectCutResult {
  /** 物体序号（0 起） */
  index: number;
  /** 该物体的比例（较小一侧净面积 / 该物体净面积，百分比） */
  ratio: number;
  /** 该物体是否严格 === 50 */
  hit: boolean;
  /** 该物体这一侧的外环 */
  polygonA: Pt[];
  /** 该物体另一侧的外环 */
  polygonB: Pt[];
  /** 该物体这一侧的净 2×面积 */
  areaA2: number;
  /** 该物体另一侧的净 2×面积 */
  areaB2: number;
  /** 该物体这一侧的外环 + 洞（镂空形状用；实心形状 = 单环） */
  contoursA: ContourHalf;
  /** 该物体另一侧的外环 + 洞 */
  contoursB: ContourHalf;
}

/** 一刀的结果 */
export type StrokeEvaluation =
  | { kind: 'misfire'; reason: 'too-few-points' | 'too-short'; points: number; length: number }
  | { kind: 'miss'; reason: 'no-hit'; points: number }
  | {
      kind: 'cut';
      /** 整数比例（较小一侧 / 总面积，百分比）。
       *  单物体 = 该物体的比例；多物体 = **偏差最大**（最差）的那个物体的比例。 */
      ratio: number;
      /** 是否严格 === 50（多物体 = 所有物体都严格 === 50） */
      hit: boolean;
      /** 切成的两块（整数顶点多边形）。多物体时取**第 0 个物体**的两块。 */
      polygonA: Pt[];
      polygonB: Pt[];
      /** 2×面积，用于测试与展示。多物体时取第 0 个物体。 */
      areaA2: number;
      areaB2: number;
      /** 拟合出的直线（整数系数） */
      line: Line;
      /** 拟合线段端点（整数） */
      from: Pt;
      to: Pt;
      /** 参与判定的去噪后采样点 */
      points: StrokeSample[];
      /** 镂空形状：这一侧的外环 + 洞（实心形状也有，但 holes 为空） */
      contoursA?: ContourHalf;
      /** 镂空形状：另一侧的外环 + 洞 */
      contoursB?: ContourHalf;
      /** 多物体（一刀双切）：每个物体的判定结果 */
      objects?: ObjectCutResult[];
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

// --------------------------------------------------------------------------
// ADR-0004：多边形判定引擎（形状库统一表示）
//
// 判定口径与矩形完全一致（ADR-0003 一个字不动）：
//   比例 = round(较小一侧 2×面积 × 100 ÷ 多边形总 2×面积)，严格 === 50 命中。
// 去噪 / 最小二乘取直 / 误触阈值与 evaluateStroke 共用同一套 stroke.ts 逻辑；
// 「刀路必须划到物体」换成多边形版命中测试；直线只擦到边/角（任一侧
// 2×面积为 0）同样按「没划到」处理。
//
// 凹多边形：clipHalfPlane 会输出带零面积桥的单环，桥的 signed 面积为 0，
// polygonAbsArea2 仍是精确面积；渲染层可用 geometry.polygonComponents 拆块。
// --------------------------------------------------------------------------

/**
 * 评估一次挥刀（多边形物体版，ADR-0004）。
 *
 * @param samples  原始触摸采样（设计稿坐标）
 * @param polygon  物体的整数顶点多边形（**切刀那一刻**的状态：
 *                 浮动/旋转关卡先由渲染层用 shapes.transformPolygon /
 *                 motionTransformAt 变换好再传入 —— core 只认切那一刻）
 */
export function evaluateStrokeOnPolygon(
  samples: readonly StrokeSample[],
  polygon: readonly Pt[],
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

  // 防误触：刀路必须真的划到物体（多边形版）
  if (!polylineIntersectsPolygon(points, polygon)) {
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

  const polygonA = clipHalfPlane(polygon, line);
  const polygonB = clipHalfPlane(polygon, { a: -line.a, b: -line.b, c: -line.c });

  const areaA2 = polygonAbsArea2(polygonA);
  const areaB2 = polygonAbsArea2(polygonB);
  // 直线只擦到边/角：其中一侧面积退化 → 视为没切到（沿用矩形口径）
  if (areaA2 <= 0 || areaB2 <= 0) {
    return { kind: 'miss', reason: 'no-hit', points: points.length };
  }

  const total2 = polygonAbsArea2(polygon);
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

/** 多边形物体上「点是否在物体内」（引导 / 命中提示等渲染辅助） */
export function pointOnShape(p: Pt, polygon: readonly Pt[]): boolean {
  return pointInPolygon(p, polygon);
}

/**
 * 评估一次挥刀 —— **多轮廓 / 多物体**版（ADR-0004 C2）。
 *
 * 与单物体版（evaluateStrokeOnPolygon）的口径**完全一致**，只是：
 *   - 形状可以是「外环 + 洞」（镂空）：比例按**净面积**算；
 *   - 可以同时判定多个物体（一刀双切）：**同一次采样、同一条拟合直线**
 *     作用于所有物体，每个物体都要恰好 50% 才算命中。
 *
 * 口径细则：
 *   1. 去噪 / 误触阈值 —— 与 evaluateStroke 完全同一套（stroke.ts）；
 *   2. 防误触 —— 刀路必须划到**每一个**物体，否则算「没划到」（不出刀不耗刀）；
 *   3. 拟合 —— **只拟合一次**，所有物体共用这同一条直线（这是「一刀双切」的定义）；
 *   4. 面积 —— 每侧净面积 = 该侧外环面积 − 该侧洞面积之和；
 *   5. 比例 —— round(较小一侧净面积 × 100 ÷ 该物体净面积)，严格 === 50 命中；
 *   6. 整刀 —— 所有物体都命中才算命中；整刀比例取**偏差最大**的那个物体
 *      （失败面板显示「差 X%」= 最差的那个物体差多少）。
 *
 * 「直线只擦到边/角」（某物体的一侧净面积 ≤ 0）→ 整刀算「没划到」
 * （沿用矩形口径：不出一刀、不耗刀）。
 */
export function evaluateStrokeOnObjects(
  samples: readonly StrokeSample[],
  contours: readonly ShapeContours[],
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

  // 防误触：刀路必须划到**每一个**物体
  for (const c of contours) {
    if (!polylineIntersectsPolygon(points, c.outer)) {
      return { kind: 'miss', reason: 'no-hit', points: points.length };
    }
  }

  const fitted = fitLine(points);
  if (!fitted) {
    return { kind: 'misfire', reason: 'too-few-points', points: points.length, length };
  }
  const line = lineThrough(fitted.from, fitted.to);
  if (!line) {
    return { kind: 'misfire', reason: 'too-short', points: points.length, length };
  }

  const objects: ObjectCutResult[] = [];
  for (let i = 0; i < contours.length; i += 1) {
    const c = contours[i];
    const { a, b } = clipContours(c, line);
    // 直线只擦到边/角：某一侧净面积退化 → 视为没切到（沿用矩形口径）
    if (a.area2 <= 0 || b.area2 <= 0) {
      return { kind: 'miss', reason: 'no-hit', points: points.length };
    }
    const total2 = contoursArea2(c);
    if (total2 <= 0) {
      return { kind: 'miss', reason: 'no-hit', points: points.length };
    }
    const smaller2 = Math.min(a.area2, b.area2);
    const ratio = Math.round((smaller2 * 100) / total2);
    objects.push({
      index: i,
      ratio,
      hit: ratio === TARGET_RATIO,
      polygonA: a.outer,
      polygonB: b.outer,
      areaA2: a.area2,
      areaB2: b.area2,
      contoursA: a,
      contoursB: b,
    });
  }

  if (objects.length === 0) {
    return { kind: 'miss', reason: 'no-hit', points: points.length };
  }

  // 整刀比例 = 偏差最大（最差）的那个物体
  let worst = objects[0];
  for (const o of objects) {
    if (Math.abs(o.ratio - TARGET_RATIO) > Math.abs(worst.ratio - TARGET_RATIO)) worst = o;
  }

  return {
    kind: 'cut',
    ratio: worst.ratio,
    hit: objects.every((o) => o.hit),
    polygonA: objects[0].polygonA,
    polygonB: objects[0].polygonB,
    areaA2: objects[0].areaA2,
    areaB2: objects[0].areaB2,
    line,
    from: fitted.from,
    to: fitted.to,
    points,
    contoursA: objects[0].contoursA,
    contoursB: objects[0].contoursB,
    objects,
  };
}

export { sideOf };
