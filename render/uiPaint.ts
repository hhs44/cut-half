/**
 * 界面绘制原语（阶段 2 · UI 改造线）
 *
 * 颜色混色、渐变、投影、面板 —— 全都从 `render/uiTheme.ts` 的令牌出发，
 * **调用方不写颜色字面量**。
 *
 * 为什么单独一个文件：`uiTheme.ts` 是**纯数据**（好读、好对齐、好测），
 * 这里才是「怎么把它画出来」。
 */

import { FillGradient, Graphics } from 'pixi.js';
import { UiTheme } from './uiTheme';

/* ------------------------------------------------------------------ 颜色 */

/** 0xRRGGBB → [r, g, b]（0~255） */
export function rgbOf(color: number): [number, number, number] {
  return [(color >> 16) & 0xff, (color >> 8) & 0xff, color & 0xff];
}

/** [r, g, b] → 0xRRGGBB */
export function packRgb(r: number, g: number, b: number): number {
  const cl = (v: number): number => Math.max(0, Math.min(255, Math.round(v)));
  return (cl(r) << 16) | (cl(g) << 8) | cl(b);
}

/** 两个颜色按比例混合（t=0 取 a，t=1 取 b） */
export function mixColor(a: number, b: number, t: number): number {
  const k = Math.max(0, Math.min(1, t));
  const [ar, ag, ab] = rgbOf(a);
  const [br, bg, bb] = rgbOf(b);
  return packRgb(ar + (br - ar) * k, ag + (bg - ag) * k, ab + (bb - ab) * k);
}

/** 提亮（朝白色混） */
export function lighten(color: number, t: number): number {
  return mixColor(color, 0xffffff, t);
}

/** 压暗（朝可可棕混 —— 不用纯黑，免得像「科技风黑卡」） */
export function darken(color: number, t: number): number {
  return mixColor(color, UiTheme.color.cocoa, t);
}

/* ------------------------------------------------------------------ 渐变 */

/** 渐变缓存（同一组上下色只建一次；`textureSpace: 'local'` 与形状尺寸无关） */
const gradientCache = new Map<string, FillGradient>();

/**
 * 竖直渐变（上 → 下）。
 *
 * `textureSpace: 'local'` = 渐变坐标按**形状自身的包围盒**归一化（0~1），
 * 所以同一个渐变实例可以贴到任意大小的圆角矩形上，不用按尺寸重建。
 */


/**
 * 「果冻按钮」渐变：顶部一道高光带 → 主色 → 底部主色。
 *
 * 用三档渐变做出体积感，**不用额外的图形**（多一层半透明白矩形会在
 * 小按钮的圆角上溢出，看起来像脏边）。
 */
export function glossyGradient(
  fillTop: number,
  fillBottom: number,
  glossAlpha: number,
): FillGradient {
  const top = glossAlpha > 0 ? mixColor(fillTop, UiTheme.color.white, glossAlpha) : fillTop;
  const key = `gloss-${fillTop}-${fillBottom}-${glossAlpha}`;
  const cached = gradientCache.get(key);
  if (cached) return cached;
  const g = new FillGradient({
    type: 'linear',
    start: { x: 0, y: 0 },
    end: { x: 0, y: 1 },
    colorStops: [
      { offset: 0, color: top },
      { offset: 0.42, color: fillTop },
      { offset: 1, color: fillBottom },
    ],
    textureSpace: 'local',
  });
  gradientCache.set(key, g);
  return g;
}

/**
 * 三档竖直渐变（上 / 中 / 下）—— 场景背景用。
 *
 * 同样走缓存：同一组三色只建一次 FillGradient，换关换底色时才新建。
 */
const threeStopCache = new Map<string, FillGradient>();

export function threeStopGradient(stops: number[]): FillGradient {
  const key = stops.join('-');
  const cached = threeStopCache.get(key);
  if (cached) return cached;
  const g = new FillGradient({
    type: 'linear',
    start: { x: 0, y: 0 },
    end: { x: 0, y: 1 },
    colorStops: [
      { offset: 0, color: stops[0] },
      { offset: 0.55, color: stops[1] },
      { offset: 1, color: stops[2] },
    ],
    textureSpace: 'local',
  });
  threeStopCache.set(key, g);
  return g;
}

/* ------------------------------------------------------------------ 投影 */

/**
 * 画一层投影（圆角矩形 + 向下偏移）。
 *
 * Pixi 的 Graphics 没有模糊，这里用**几层递减 alpha 的圆角矩形**叠出柔边 ——
 * 低端机上也只是一次 draw call 级别的开销。
 */
export function drawShadow(
  g: Graphics,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  color: number,
  alpha: number,
  offsetY: number,
  blur: number,
): void {
  if (alpha <= 0) return;
  const layers = blur > 0 ? 3 : 1;
  for (let i = layers; i >= 1; i -= 1) {
    const spread = (blur * i) / layers;
    g.roundRect(x - spread, y + offsetY - spread * 0.35, w + spread * 2, h + spread * 2, radius + spread);
    g.fill({ color, alpha: alpha / (layers * 1.6) });
  }
}

/* ------------------------------------------------------------------ 面板 */

/**
 * 画一张「游戏化」面板（结算 / 设置 / 卡片）。
 *
 * 层次：投影 → 渐变底 → 顶部高光带 → 描边。
 */

