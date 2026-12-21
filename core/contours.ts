/**
 * 多轮廓几何（ADR-0004 C2 §一：镂空形状 = 外轮廓 + 若干内轮廓「洞」）
 *
 * ## 为什么需要单独一个模块
 *
 * Sutherland–Hodgman（geometry.clipHalfPlane）**只能表达单环**：
 * 它的输入是一个顶点环、输出还是一个顶点环。C1 的 12 种形状全是单环，
 * 所以裁剪「外环 → 两个半环」就够了。C2 的镂空形状（圆环 / 方框）
 * 需要「外环 + 若干内环」一起被一条直线切开，口径是：
 *
 * ```
 *   形状净面积   = 外环面积 − Σ 内环面积
 *   某一侧净面积 = 该侧外环面积 − Σ 该侧内环面积
 *   比例         = round(较小一侧净面积 × 100 ÷ 形状净面积)，严格 === 50 命中
 * ```
 *
 * 也就是 ADR-0004 §二「内外环面积相减」：**先算外环两半、再减内环对应部分**。
 * 全部整数域（2×面积），不引入任何浮点面积。
 *
 * ## 「洞被切线切开」怎么办（零面积桥 / 重复顶点）
 *
 * 一个洞被切割线穿过时，SH 会输出一个**带零面积桥的单环**（两瓣由一条
 * 重合的桥连着）。桥的 signed 面积贡献严格为 0，所以
 * `polygonAbsArea2` 仍然是这一侧洞的**精确**面积（和 C1 凹多边形的
 * 处理方式完全一致，见 geometry.polygonComponents 的注释）。
 * 渲染层要拆块时用 `polygonComponents` 拆 —— 本模块不碰它，不破坏它的单测。
 *
 * ## 洞的约束（core/levels.ts 解析时校验）
 *
 *   - 洞必须是简单多边形、整体落在外环**内部**；
 *   - 多个洞之间**互不相交**。
 *
 * 这两条保证「外环 − 内环」的面积口径**唯一**：如果两个洞重叠，
 * 直接相减会把重叠区减两次 —— 宁可在解析期拒绝这种脏数据，
 * 也不在判定期给出一个说不清的口径。
 *
 * 本文件纯函数、零平台依赖。
 */

import {
  clipHalfPlane,
  orientRing,
  polygonAbsArea2,
  pointInPolygon,
  segmentsIntersect,
  type Line,
  type Pt,
  type Rect,
} from './geometry';
import { shapePolygon, transformPolygon } from './shapes';
import type { HoleConfig, ShapeConfig, ShapeTransform } from './types';

/** 一个形状的轮廓集合：外环 + 内环（洞） */
export interface ShapeContours {
  /** 外轮廓（整数顶点环） */
  outer: Pt[];
  /** 内轮廓（洞）；**绕向与外环相反**（渲染层 nonzero 填充下即挖空） */
  holes: Pt[][];
}

/** 被一条直线切开后的「一侧」 */
export interface ContourHalf {
  /** 该侧的外环（被切线裁剪后的环） */
  outer: Pt[];
  /** 该侧的内环（洞被切线裁剪后的环；绕向仍与外环相反） */
  holes: Pt[][];
  /** 该侧的**净** 2×面积（外环 − 内环；整数） */
  area2: number;
}

/** 空轮廓集 */
export function emptyContours(): ShapeContours {
  return { outer: [], holes: [] };
}

/**
 * 洞配置 → 整数顶点环。
 *
 * 复用 core/shapes.ts 的形状生成器（circle / rect / square / polygon），
 * **不另写一套** —— 保证洞与外环的取整口径完全一致。
 * 返回的环绕向为正（与外环一致）；`shapeContours` 会把它翻成反向。
 */
export function holePolygon(hole: HoleConfig): Pt[] {
  switch (hole.type) {
    case 'rect':
    case 'square':
      return shapePolygon({
        type: 'rect',
        x: hole.x,
        y: hole.y,
        width: hole.width,
        height: hole.height,
        color: 0,
      });
    case 'circle':
      return shapePolygon({
        type: 'circle',
        x: hole.x,
        y: hole.y,
        width: hole.width,
        height: hole.height,
        color: 0,
        ...(hole.sides === undefined ? {} : { sides: hole.sides }),
      });
    case 'polygon':
      return shapePolygon({
        type: 'polygon',
        x: hole.x,
        y: hole.y,
        width: hole.width,
        height: hole.height,
        color: 0,
        vertices: (hole.vertices ?? []).map((p) => ({ x: p.x, y: p.y })),
      });
    default: {
      const never: never = hole.type;
      return never;
    }
  }
}

/**
 * 形状 → 轮廓集合（外环 + 洞）。
 *
 * `shapeContours(shape).outer` 与 `shapePolygon(shape)` **逐顶点相同**
 * （同一个生成器），所以单轮廓形状走这条路径与 C1 逐字节一致。
 */
export function shapeContours(shape: ShapeConfig): ShapeContours {
  const outer = shapePolygon(shape);
  // 洞统一成「负绕向」（与外环相反）—— 渲染层 nonzero 填充下即挖空。
  // 用 orientRing 而不是 reverseRing：自定义 polygon 洞的顶点绕向由数据决定。
  const holes = (shape.holes ?? []).map((h) => orientRing(holePolygon(h), false));
  return { outer, holes };
}

/** 轮廓集合的净 2×面积（外环 − 内环；整数） */
export function contoursArea2(contours: ShapeContours): number {
  const outer = polygonAbsArea2(contours.outer);
  const holes = contours.holes.reduce((s, h) => s + polygonAbsArea2(h), 0);
  return outer - holes;
}

/**
 * 按形状变换整体变换轮廓集合（外环 + 每个洞）。
 *
 * **同相位纪律**：这里调用的就是 `shapes.transformPolygon` ——
 * 与渲染层显示用的变换是**同一个函数**（同一个整数取整口径）。
 * 洞与外环用同一份变换 → 洞不会在动画中「掉队」。
 */
export function transformContours(
  contours: ShapeContours,
  baseBox: Rect,
  transform?: ShapeTransform,
): ShapeContours {
  if (!transform) {
    return { outer: contours.outer.map((p) => ({ ...p })), holes: contours.holes.map((h) => h.map((p) => ({ ...p }))) };
  }
  return {
    outer: transformPolygon(contours.outer, baseBox, transform),
    holes: contours.holes.map((h) => transformPolygon(h, baseBox, transform)),
  };
}

/**
 * 用一条直线切开轮廓集合 → 两侧。
 *
 * 每一侧：外环保留该侧的环，洞保留该侧的环（洞完全在另一侧时为空），
 * 净面积 = 外环面积 − 该侧洞面积之和。
 */
export function clipContours(
  contours: ShapeContours,
  line: Line,
): { a: ContourHalf; b: ContourHalf } {
  const flipped: Line = { a: -line.a, b: -line.b, c: -line.c };
  const outerA = clipHalfPlane(contours.outer, line);
  const outerB = clipHalfPlane(contours.outer, flipped);

  const holesA: Pt[][] = [];
  const holesB: Pt[][] = [];
  let holesAreaA = 0;
  let holesAreaB = 0;

  for (const hole of contours.holes) {
    const ha = clipHalfPlane(hole, line);
    const hb = clipHalfPlane(hole, flipped);
    if (ha.length >= 3 && polygonAbsArea2(ha) > 0) {
      holesA.push(ha);
      holesAreaA += polygonAbsArea2(ha);
    }
    if (hb.length >= 3 && polygonAbsArea2(hb) > 0) {
      holesB.push(hb);
      holesAreaB += polygonAbsArea2(hb);
    }
  }

  return {
    a: {
      outer: outerA,
      holes: holesA,
      area2: polygonAbsArea2(outerA) - holesAreaA,
    },
    b: {
      outer: outerB,
      holes: holesB,
      area2: polygonAbsArea2(outerB) - holesAreaB,
    },
  };
}

/** 环是否整体落在另一个环内部（含边界判定：所有顶点都在里面） */
export function ringInside(outer: readonly Pt[], inner: readonly Pt[]): boolean {
  if (inner.length === 0) return false;
  for (const p of inner) {
    if (!pointInPolygon(p, outer)) return false;
  }
  return true;
}

/** 两个环是否相交（边相交，或互相包含 —— 洞与洞不允许后者） */
export function ringsOverlap(a: readonly Pt[], b: readonly Pt[]): boolean {
  if (ringsEdgesIntersect(a, b)) return true;
  // 边不相交但互相包含（洞套洞）
  if (ringInside(a, b) || ringInside(b, a)) return true;
  return false;
}

/** 两个环的**边**是否相交（不含包含关系） */
export function ringsEdgesIntersect(a: readonly Pt[], b: readonly Pt[]): boolean {
  for (let i = 0; i < a.length; i += 1) {
    for (let j = 0; j < b.length; j += 1) {
      if (segmentsIntersect(a[i], a[(i + 1) % a.length], b[j], b[(j + 1) % b.length])) {
        return true;
      }
    }
  }
  return false;
}

/** 轮廓集合的外环（渲染层画整体的 path 用） */
export function contoursOuter(contours: ShapeContours): Pt[] {
  return contours.outer;
}

/** 轮廓集合统一绕向：外环正绕向、洞负绕向（渲染层 nonzero 填充用） */
export function normalizeContourOrientation(contours: ShapeContours): ShapeContours {
  return {
    outer: orientRing(contours.outer, true),
    holes: contours.holes.map((h) => orientRing(h, false)),
  };
}
