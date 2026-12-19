import { describe, expect, it } from 'vitest';
import {
  clampCutY,
  computeRatio,
  differenceFromTarget,
  isPerfectCut,
  quantizeCutY,
  quantizeHeight,
} from '../CutValidator';
import { TARGET_RATIO } from '../types';

describe('CutValidator —— 判定整数化（legacy D001）', () => {
  it('正中间命中：y=120, h=240 → 50', () => {
    expect(computeRatio(120, 240)).toBe(50);
    expect(isPerfectCut(120, 240)).toBe(true);
  });

  it('半像素误差被整数化吸收：y=119.6, h=240 → 50', () => {
    expect(quantizeCutY(119.6)).toBe(120);
    expect(computeRatio(119.6, 240)).toBe(50);
    expect(isPerfectCut(119.6, 240)).toBe(true);
  });

  it('差一个像素就不中：y=119, h=240 → 50 (round(119*100/240)=50)', () => {
    // 119*100/240 = 49.583… → round → 50 —— 整数化后依然算命中
    expect(computeRatio(119, 240)).toBe(50);
  });

  it('差两个像素不中：y=118, h=240 → 49', () => {
    expect(computeRatio(118, 240)).toBe(49);
    expect(isPerfectCut(118, 240)).toBe(false);
  });

  it('边界：y=0 → 0%', () => {
    expect(computeRatio(0, 240)).toBe(0);
    expect(isPerfectCut(0, 240)).toBe(false);
  });

  it('边界：y=h（切在底边）→ 100%', () => {
    expect(computeRatio(240, 240)).toBe(100);
    expect(isPerfectCut(240, 240)).toBe(false);
  });

  it('负数：y=-30 → -12%（Math.round(-12.5) = -12，JS 往 +∞ 取整）', () => {
    expect(computeRatio(-30, 240)).toBe(-12);
    expect(isPerfectCut(-30, 240)).toBe(false);
  });

  it('超界：y=300, h=240 → 125%', () => {
    expect(computeRatio(300, 240)).toBe(125);
    expect(isPerfectCut(300, 240)).toBe(false);
  });

  it('奇数高度：h=241, y=120 → round(120*100/241)=50（命中）', () => {
    expect(computeRatio(120, 241)).toBe(50);
    expect(isPerfectCut(120, 241)).toBe(true);
  });

  it('奇数高度：h=241, y=119 → 49（不中）', () => {
    expect(computeRatio(119, 241)).toBe(49);
    expect(isPerfectCut(119, 241)).toBe(false);
  });

  it('奇数高度：h=241, y=121 → 50（命中）', () => {
    expect(computeRatio(121, 241)).toBe(50);
  });

  it('非法高度一律判负', () => {
    expect(computeRatio(120, 0)).toBeNaN();
    expect(computeRatio(120, -10)).toBeNaN();
    expect(computeRatio(120, Number.NaN)).toBeNaN();
    expect(isPerfectCut(120, 0)).toBe(false);
    expect(isPerfectCut(120, -10)).toBe(false);
  });

  it('非法坐标不命中', () => {
    expect(computeRatio(Number.NaN, 240)).toBeNaN();
    expect(isPerfectCut(Number.NaN, 240)).toBe(false);
    expect(isPerfectCut(Number.POSITIVE_INFINITY, 240)).toBe(false);
  });

  it('量化函数本身', () => {
    expect(quantizeCutY(119.5)).toBe(120);
    expect(quantizeCutY(-0.4)).toBe(-0);
    expect(quantizeHeight(240.4)).toBe(240);
    expect(quantizeHeight(240.6)).toBe(241);
  });

  it('differenceFromTarget', () => {
    expect(differenceFromTarget(50)).toBe(0);
    expect(differenceFromTarget(47)).toBe(3);
    expect(differenceFromTarget(63)).toBe(13);
    expect(differenceFromTarget(Number.NaN)).toBeNaN();
  });

  it('目标值常量就是 50', () => {
    expect(TARGET_RATIO).toBe(50);
  });
});

describe('clampCutY —— 钳制在物体上下边界内 + 吸附整数像素', () => {
  it('低于上边界 → 0', () => {
    expect(clampCutY(-50, 240)).toBe(0);
  });

  it('高于下边界 → h', () => {
    expect(clampCutY(999, 240)).toBe(240);
  });

  it('吸附整数像素', () => {
    expect(clampCutY(119.7, 240)).toBe(120);
    expect(clampCutY(119.2, 240)).toBe(119);
  });

  it('非法高度 → 0', () => {
    expect(clampCutY(100, 0)).toBe(0);
  });
});
