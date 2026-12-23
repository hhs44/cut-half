/**
 * 形状绘制（两种模式共用一套几何口径）
 *
 * - **纯色模式**（默认，出厂行为）：多边形填充 + 洞 + 描边 —— `drawContours`；
 * - **贴图模式**（美术方向变更后的实物感）：贴图精灵按形状几何摆放，
 *   用**判定多边形**做遮罩 —— `createTexturedNode` / `updateTexturedNode`。
 *
 * 两种模式的**洞怎么挖**是同一套口径（Pixi 的 `cut()`，不是 nonzero 缠绕），
 * 机制变换**一律走 core 的 `transformPolygon`**（与判定同相位）。
 *
 * ⚠️ 本文件的几何口径与 `render/GameRenderer.ts` 里的既有实现**逐字节一致**
 *    （纯色模式的代码整段搬过来，没改一个数）。
 */

import { Container, Graphics, Sprite, type Texture } from 'pixi.js';
import { pointInPolygon, polygonComponents, transformPolygon, type Pt, type Rect, type ShapeTransform } from '../core';
import type { TextureSpec } from './textures';

/** 多边形顶点 → Pixi 的 flat 数组 */
export function flatPoints(poly: readonly Pt[]): number[] {
  const out: number[] = [];
  for (const p of poly) out.push(p.x, p.y);
  return out;
}

/**
 * 洞是否**严格**落在轮廓内部（顶点都在里面，且不落在外环的任一条边上）。
 *
 * 为什么要判：Pixi 的 `cut()`（真挖空）要求洞完全在形状内部；
 * 而「被切线劈开的洞」有一瓣正好压在切割线（= 外环的边界）上，
 * 那种洞用 `cut()` 会三角化失败 —— 那种情况改用「背景色填洞」（视觉等价）。
 */
export function holeFitsInside(outer: readonly Pt[], hole: readonly Pt[]): boolean {
  if (hole.length < 3) return false;
  for (const p of hole) {
    if (!pointInPolygon(p, outer)) return false;
    for (let i = 0; i < outer.length; i += 1) {
      const a = outer[i];
      const b = outer[(i + 1) % outer.length];
      const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
      if (cross !== 0) continue;
      if (p.x < Math.min(a.x, b.x) || p.x > Math.max(a.x, b.x)) continue;
      if (p.y < Math.min(a.y, b.y) || p.y > Math.max(a.y, b.y)) continue;
      return false;
    }
  }
  return true;
}

/**
 * 画「外环 + 若干洞」（ADR-0004 C2：镂空形状）。
 *
 * ## 洞怎么挖（**不是** nonzero 缠绕）
 *
 * PixiJS v8 的 `Graphics.poly()` **不做 nonzero 缠绕**：
 * 同一个 `fill()` 里的多个 poly 是**各自独立**的图元，会被填成同色 ——
 * 想挖空必须用 Pixi 自己的 `cut()`（官方挖洞 API）：
 *
 * ```
 * g.poly(外环) → g.fill(颜色) → g.poly(洞) → g.cut()
 * ```
 *
 * `cut()` 要求洞**完全在形状内部**：
 *   - 未切开的形状：core 保证洞严格在内部（`core/levels.ts` 解析期校验：
 *     洞不与外环相交）→ 直接真挖空；
 *   - 被切线劈开的洞：有一瓣压在切割线上（= 外环边界）→ `cut()` 会三角化失败，
 *     改用「用背景色填洞」—— 背景是纯色，视觉与挖空等价。
 *
 * 洞的**绕向**由 core 保证（与外环相反）；渲染层**不自己 reverse**。
 */
export function drawContours(
  g: Graphics,
  outer: readonly Pt[],
  holes: readonly (readonly Pt[])[],
  color: number,
  bgColor: number,
): void {
  const outerParts = polygonComponents(outer);
  const outerRings: Pt[][] = outerParts.length > 0 ? outerParts : [outer.slice()];
  const holeRings: Pt[][] = [];
  for (const hole of holes) {
    const parts = polygonComponents(hole);
    const list: Pt[][] = parts.length > 0 ? parts : [hole.slice()];
    for (const ring of list) holeRings.push(ring);
  }

  // 1) 主体填充
  for (const ring of outerRings) {
    if (ring.length < 3) continue;
    g.poly(flatPoints(ring), true);
  }
  g.fill({ color });

  // 2) 洞：能真挖空的用 cut()，挖不动的用背景色填
  //    （外环被拆成多块时 cut() 只会作用在最后一块 —— 那就不 cut）
  const canCut = outerRings.length === 1;
  const cutHoles: Pt[][] = [];
  const fillHoles: Pt[][] = [];
  for (const ring of holeRings) {
    if (ring.length < 3) continue;
    if (canCut && holeFitsInside(outerRings[0], ring)) cutHoles.push(ring);
    else fillHoles.push(ring);
  }
  for (const ring of cutHoles) {
    g.poly(flatPoints(ring), true);
    g.cut();
  }
  for (const ring of fillHoles) {
    g.poly(flatPoints(ring), true);
    g.fill({ color: bgColor });
  }

  // 3) 描边（外环 + 每个洞都描一圈 —— 洞的内边缘有线才看得出「这是个环」）
  for (const ring of outerRings) {
    if (ring.length < 3) continue;
    g.poly(flatPoints(ring), true);
    g.stroke({ width: 2, color: 0x000000, alpha: 0.12 });
  }
  for (const ring of holeRings) {
    if (ring.length < 3) continue;
    g.poly(flatPoints(ring), true);
    g.stroke({ width: 2, color: 0x000000, alpha: 0.12 });
  }
}

/**
 * 只描边（贴图模式用）：填充由贴图承担，轮廓线保留 —— 「所见即所判」要看得见边。
 *
 * 与 `drawContours` 的第 3 步**完全同款**（同样的线宽 / 颜色 / 透明度）。
 */
export function drawContourOutline(
  g: Graphics,
  outer: readonly Pt[],
  holes: readonly (readonly Pt[])[],
): void {
  const outerParts = polygonComponents(outer);
  const outerRings: Pt[][] = outerParts.length > 0 ? outerParts : [outer.slice()];
  for (const ring of outerRings) {
    if (ring.length < 3) continue;
    g.poly(flatPoints(ring), true);
    g.stroke({ width: 2, color: 0x000000, alpha: 0.12 });
  }
  for (const hole of holes) {
    const parts = polygonComponents(hole);
    const list: Pt[][] = parts.length > 0 ? parts : [hole.slice()];
    for (const ring of list) {
      if (ring.length < 3) continue;
      g.poly(flatPoints(ring), true);
      g.stroke({ width: 2, color: 0x000000, alpha: 0.12 });
    }
  }
}

/**
 * 遮罩图形（贴图模式用）：**只有填充**，没有描边。
 *
 * 遮罩是给 Pixi 的模板缓冲（stencil）用的 —— 填到哪儿，贴图就显示到哪儿；
 * 描边会把 stencil 撑出一圈，所以这里只填不描。
 *
 * 洞的处理与纯色模式同口径：能 `cut()` 的真挖空；挖不动的（洞被切线劈开、
 * 一瓣压在外环边界上）**跳过** —— 那一小块会被贴图盖住，
 * 只在「镂空形状被切开」的那一瞬间出现，视觉上可接受。
 */
export function drawMaskShape(
  g: Graphics,
  outer: readonly Pt[],
  holes: readonly (readonly Pt[])[],
): void {
  const outerParts = polygonComponents(outer);
  const outerRings: Pt[][] = outerParts.length > 0 ? outerParts : [outer.slice()];
  for (const ring of outerRings) {
    if (ring.length < 3) continue;
    g.poly(flatPoints(ring), true);
  }
  g.fill({ color: 0xffffff });

  if (outerRings.length !== 1) return;
  for (const hole of holes) {
    const parts = polygonComponents(hole);
    const list: Pt[][] = parts.length > 0 ? parts : [hole.slice()];
    for (const ring of list) {
      if (ring.length < 3) continue;
      if (!holeFitsInside(outerRings[0], ring)) continue;
      g.poly(flatPoints(ring), true);
      g.cut();
    }
  }
}

/* ------------------------------------------------------------------ 贴图模式 */

/** 一个贴图物体（精灵 + 遮罩） */
export interface TexturedNode {
  /** 容器（精灵与遮罩都是它的子节点） */
  container: Container;
  /** 贴图精灵 */
  sprite: Sprite;
  /** 遮罩（判定轮廓） */
  mask: Graphics;
  /** 贴图铺满形状包围盒的缩放系数 */
  baseScale: number;
}

/** 贴图铺满形状包围盒的缩放系数（cover = 铺满 / contain = 完整放入） */
export function fitScale(
  texture: Texture,
  box: Rect,
  fit: 'cover' | 'contain',
  extra: number,
): number {
  const tw = texture.width > 0 ? texture.width : 1;
  const th = texture.height > 0 ? texture.height : 1;
  const sx = box.width / tw;
  const sy = box.height / th;
  const base = fit === 'contain' ? Math.min(sx, sy) : Math.max(sx, sy);
  return base * (extra > 0 ? extra : 1);
}

/**
 * 摆放贴图精灵：**位置 / 旋转 / 缩放全部来自形状几何与机制变换**。
 *
 * 机制变换走 core 的 `transformPolygon`（缩放 → 旋转 → 平移，绕包围盒中心），
 * 与判定侧**同一个函数、同一份 tr** —— 同相位纪律不变。
 */
export function placeSprite(
  sprite: Sprite,
  box: Rect,
  transform: Required<ShapeTransform> | null,
  baseScale: number,
): void {
  const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const p = transform ? transformPolygon([center], box, transform)[0] : center;
  sprite.x = p.x;
  sprite.y = p.y;
  sprite.rotation = ((transform?.angleDeg ?? 0) * Math.PI) / 180;
  sprite.scale.set(baseScale * (transform?.scaleX ?? 1), baseScale * (transform?.scaleY ?? 1));
}

/** 建贴图节点所需的参数 */
export interface TexturedNodeParams {
  /** 贴图 */
  texture: Texture;
  /** 贴图规格（缩放 / 贴合方式） */
  spec: TextureSpec;
  /** 形状包围盒（设计稿坐标） */
  box: Rect;
  /** 机制变换（与判定同相位；null = 静态） */
  transform: Required<ShapeTransform> | null;
  /** 判定轮廓外环 */
  outer: readonly Pt[];
  /** 判定轮廓的洞 */
  holes: readonly (readonly Pt[])[];
}

/**
 * 建一个贴图物体：精灵按形状几何摆放 + 判定多边形做遮罩。
 *
 * - 精灵与遮罩都是**绝对设计稿坐标**（容器本身不做偏移）——
 *   与纯色模式「多边形直接画在绝对坐标上」的口径一致；
 * - 遮罩必须挂在精灵上（`sprite.mask`）且是容器的子节点（模板遮罩要进显示树）。
 */
export function createTexturedNode(params: TexturedNodeParams): TexturedNode {
  const container = new Container();
  const mask = new Graphics();
  drawMaskShape(mask, params.outer, params.holes);

  const sprite = new Sprite(params.texture);
  sprite.anchor.set(0.5);
  const baseScale = fitScale(
    params.texture,
    params.box,
    params.spec.fit ?? 'cover',
    params.spec.scale ?? 1,
  );
  placeSprite(sprite, params.box, params.transform, baseScale);

  container.addChild(mask, sprite);
  sprite.mask = mask;
  return { container, sprite, mask, baseScale };
}

/**
 * 更新贴图物体（机制动画每帧调用）：重画遮罩 + 重新摆放精灵。
 *
 * 轮廓用 `session.cutContours[i]` —— 与判定用的是**同一份**轮廓。
 */
export function updateTexturedNode(
  node: TexturedNode,
  params: {
    box: Rect;
    transform: Required<ShapeTransform> | null;
    outer: readonly Pt[];
    holes: readonly (readonly Pt[])[];
  },
): void {
  node.mask.clear();
  drawMaskShape(node.mask, params.outer, params.holes);
  placeSprite(node.sprite, params.box, params.transform, node.baseScale);
}
