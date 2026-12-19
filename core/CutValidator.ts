/**
 * 判定逻辑（legacy D001）
 *
 * 规则：
 *   y = Math.round(cutY)
 *   h = Math.round(shapeHeight)
 *   ratio = Math.round(y * 100 / h)
 *   命中 ⟺ ratio === 50
 *
 * 所有比较都在整数域完成 —— 消灭浮点误差。
 * 本文件是纯函数，零依赖。
 */

import { TARGET_RATIO } from './types';

/** 量化切割线 Y 到整数像素 */
export function quantizeCutY(cutY: number): number {
  if (!Number.isFinite(cutY)) return Number.NaN;
  return Math.round(cutY);
}

/** 量化物体高度到整数像素 */
export function quantizeHeight(height: number): number {
  if (!Number.isFinite(height)) return Number.NaN;
  return Math.round(height);
}

/**
 * 计算切割比例（百分比，整数）。
 *
 * @param cutY       切割线在物体坐标系里的 Y（从物体顶边算起，0 ~ height）
 * @param shapeHeight 物体总高度
 * @returns 0 ~ 100 的整数比例；高度非法时返回 NaN
 */
export function computeRatio(cutY: number, shapeHeight: number): number {
  const h = quantizeHeight(shapeHeight);
  if (!Number.isFinite(h) || h <= 0) return Number.NaN;
  const y = quantizeCutY(cutY);
  if (!Number.isFinite(y)) return Number.NaN;
  return Math.round((y * 100) / h);
}

/**
 * 是否严格命中 50%。
 *
 * 高度非法（0 / 负数 / NaN）时一律判负 —— NaN === 50 天然为 false。
 */
export function isPerfectCut(cutY: number, shapeHeight: number): boolean {
  return computeRatio(cutY, shapeHeight) === TARGET_RATIO;
}

/** 距离目标还差多少个百分点（0 表示正中） */
export function differenceFromTarget(ratio: number): number {
  if (!Number.isFinite(ratio)) return Number.NaN;
  return Math.abs(ratio - TARGET_RATIO);
}

/**
 * 把切割线钳制在物体上下边界内，并吸附到整数像素。
 *
 * @param cutY        当前切割线 Y（物体坐标系）
 * @param shapeHeight 物体高度
 */
export function clampCutY(cutY: number, shapeHeight: number): number {
  const h = quantizeHeight(shapeHeight);
  const y = quantizeCutY(cutY);
  if (!Number.isFinite(h) || h <= 0) return 0;
  if (!Number.isFinite(y)) return 0;
  if (y < 0) return 0;
  if (y > h) return h;
  return y;
}
