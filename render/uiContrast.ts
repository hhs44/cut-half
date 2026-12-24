/**
 * 对比度计算（阶段 2 · UI 改造线）
 *
 * 官方驳回点名：「结算界面部分次要按钮对比度过低难辨认」——
 * 这条不能靠肉眼保证，得**写进测试**。本文件是 WCAG 2.1 的相对亮度 /
 * 对比度公式，`render/__tests__/uiTheme.test.ts` 用它给每一对
 * 「文字色 × 底色」断言阈值。
 *
 * 纯函数，无副作用，不 import pixi（单测在 node 环境跑）。
 */

/** sRGB 通道 → 线性亮度 */
function channel(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

/** 相对亮度（WCAG 2.1） */
export function relativeLuminance(color: number): number {
  const r = channel((color >> 16) & 0xff);
  const g = channel((color >> 8) & 0xff);
  const b = channel(color & 0xff);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** 对比度（1:1 ~ 21:1） */
export function contrastRatio(a: number, b: number): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * 把「带透明度的文字」与底色的实际对比度算出来。
 *
 * 界面里有一层文字压在半透明面板上（面板 alpha 0.98），
 * 真实观感是「文字色与底色混合后再比」—— 这个函数按混合后的实色算。
 */
export function effectiveColor(fg: number, bg: number, fgAlpha: number): number {
  const t = Math.max(0, Math.min(1, fgAlpha));
  const fr = (fg >> 16) & 0xff;
  const fg2 = (fg >> 8) & 0xff;
  const fb = fg & 0xff;
  const br = (bg >> 16) & 0xff;
  const bg2 = (bg >> 8) & 0xff;
  const bb = bg & 0xff;
  const r = Math.round(fr * t + br * (1 - t));
  const g = Math.round(fg2 * t + bg2 * (1 - t));
  const b = Math.round(fb * t + bb * (1 - t));
  return (r << 16) | (g << 8) | b;
}
