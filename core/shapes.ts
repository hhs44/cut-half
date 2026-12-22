/**
 * 形状库（ADR-0004 §二）：统一多边形表示 + 机制变换
 *
 * 一切形状展开成**整数顶点多边形**（设计稿坐标）：
 *   - 矩形/正方形/三角/梯形/五边/六边/心形/月牙（凹）/哑铃/葫芦/凹槽形（凹）
 *   - 圆 = 内接正 64 边形（整数顶点；sides 可调，测试可降采样）
 *   - polygon = 数据里直接给顶点（要求简单多边形，core/levels.ts 校验）
 *
 * 角度约定（屏幕坐标系，y 向下）：点 = (cx + r·cosθ, cy + r·sinθ)，
 * θ 递增 = 屏幕顺时针。弧采样一律「从 a0 插值到 a1」，由调用方保证走
 * 想要的那段弧（跨 0 或跨 π 时用等价角度，如 −3π/4 而不是 5π/4）。
 *
 * 凹多边形说明：Sutherland–Hodgman 裁剪凹多边形会输出带「零面积桥」的单环，
 * 桥的 signed 面积贡献严格为 0，所以 polygonAbsArea2 仍是精确面积
 * （geometry.polygonComponents 可把它拆成连通块给渲染层用）。
 *
 * 本文件纯函数、零平台依赖；浮动/旋转机制在这里只是「时刻 t → 变换」的
 * 纯函数，动画插值归渲染层（core 只认切刀那一刻的形状状态）。
 */

import { rectCorners, type Pt, type Rect } from './geometry';
import type { MotionConfig, ShapeConfig, ShapeTransform } from './types';

/** 圆的默认内接多边形边数（ADR-0004：「圆用内接 64 边形」） */
export const CIRCLE_SIDES = 64;

const round = Math.round;

interface ShapeBBoxLike {
  x: number;
  y: number;
  width: number;
  height: number;
}

// ---------------------------------------------------------------- 基础形状

function bboxPoly(shape: ShapeBBoxLike): Pt[] {
  return rectCorners({ x: shape.x, y: shape.y, width: shape.width, height: shape.height });
}

/** 正 n 边形骨架：按包围盒**逐轴缩放**填充（保持对称轴；
 *  angles 为数学角弧度，点 = (cx + cosθ·rx, cy + sinθ·ry)）。 */
function regularPoly(cx: number, cy: number, rx: number, ry: number, angles: number[]): Pt[] {
  return angles.map((t) => ({
    x: round(cx + Math.cos(t) * rx),
    y: round(cy + Math.sin(t) * ry),
  }));
}

function circlePoly(shape: ShapeBBoxLike & { sides?: number }): Pt[] {
  const sides = Math.max(8, Math.floor(shape.sides ?? CIRCLE_SIDES));
  const cx = shape.x + shape.width / 2;
  const cy = shape.y + shape.height / 2;
  const r = Math.min(shape.width, shape.height) / 2;
  const angles: number[] = [];
  for (let k = 0; k < sides; k += 1) angles.push((2 * Math.PI * k) / sides);
  return regularPoly(cx, cy, r, r, angles);
}

function trianglePoly(shape: ShapeBBoxLike & { inverted?: boolean }): Pt[] {
  const { x, y, width: w, height: h } = shape;
  const cx = x + w / 2;
  if (shape.inverted) {
    return [
      { x: round(x), y: round(y) },
      { x: round(x + w), y: round(y) },
      { x: round(cx), y: round(y + h) },
    ];
  }
  return [
    { x: round(cx), y: round(y) },
    { x: round(x + w), y: round(y + h) },
    { x: round(x), y: round(y + h) },
  ];
}

function trapezoidPoly(shape: ShapeBBoxLike & { topInset?: number; inverted?: boolean }): Pt[] {
  const { x, y, width: w, height: h } = shape;
  const inset = Math.min(shape.topInset ?? Math.round(w * 0.2), w / 2 - 1);
  // 两条平行边：inverted = 窄边在下，否则窄边在上
  const yWide = shape.inverted ? y : y + h;
  const yNarrow = shape.inverted ? y + h : y;
  return [
    { x: round(x + inset), y: round(yNarrow) },
    { x: round(x + w - inset), y: round(yNarrow) },
    { x: round(x + w), y: round(yWide) },
    { x: round(x), y: round(yWide) },
  ];
}

/** 心形：经典参数曲线采样（垂直轴对称；顶点整数化）。
 *  x = 16sin³t，y = 13cost − 5cos2t − 2cos3t − cos4t（数学坐标，y 向上）。 */
function heartPoly(shape: ShapeBBoxLike): Pt[] {
  const { x, y, width: w, height: h } = shape;
  const N = 128;
  const raw: Array<{ x: number; y: number }> = [];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let k = 0; k < N; k += 1) {
    const t = (2 * Math.PI * k) / N;
    const hx = 16 * Math.sin(t) ** 3;
    const hy = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
    raw.push({ x: hx, y: hy });
    if (hx < minX) minX = hx;
    if (hx > maxX) maxX = hx;
    if (hy < minY) minY = hy;
    if (hy > maxY) maxY = hy;
  }
  const sx = w / (maxX - minX);
  const sy = h / (maxY - minY);
  // 屏幕坐标 y 向下：数学 y 大（两瓣顶部）→ 屏幕靠上
  const out: Pt[] = [];
  for (const p of raw) {
    const px = round(x + (p.x - minX) * sx);
    const py = round(y + (maxY - p.y) * sy);
    pushIfNew(out, px, py);
  }
  // 凹口两侧的采样在取整后可能撞成同一点（亚像素尖角），全局去重保持环简单
  dedupeAll(out);
  closeRing(out);
  return out;
}

/** 月牙：外圆挖去偏心内圆（水平轴对称，开口朝左；凹多边形）。
 *  thickness ∈ [0.25, 0.75]：月牙最厚处（x 轴上）占直径的比例。 */
function crescentPoly(shape: ShapeBBoxLike & { thickness?: number }): Pt[] {
  const { x, y, width: w, height: h } = shape;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const R = Math.min(w, h) / 2;
  const tau = clamp(shape.thickness ?? 0.5, 0.25, 0.75);
  const r = 0.8 * R; // 内圆半径
  const d = (2 * tau - 0.2) * R; // 内圆心在外圆心左侧 d 处
  const a = (R * R + d * d - r * r) / (2 * d); // 交点到外圆心的 x 偏移（朝左）
  const hh = Math.sqrt(Math.max(R * R - a * a, 0)); // 交点到 x 轴的 y 偏移
  const xj = round(cx - a);
  const top = { x: xj, y: round(cy - hh) };
  const bottom = { x: xj, y: round(cy + hh) };

  // 环（屏幕顺时针）：上交点 → 外圆右弧 → 下交点 → 内圆右弧（凹侧）→ 闭合
  const out0: Pt[] = [top];
  pushArc(out0, cx, cy, R, Math.atan2(top.y - cy, top.x - cx), Math.atan2(bottom.y - cy, bottom.x - cx));
  pushIfNew(out0, bottom.x, bottom.y);
  // 内圆右弧（凹侧）：下交点 →（向右鼓）→ 上交点（θ 从 atan2(hh, d−a) 递减到 atan2(−hh, d−a)）
  const ci = cx - d;
  pushArc(out0, ci, cy, r, Math.atan2(bottom.y - cy, bottom.x - ci), Math.atan2(top.y - cy, top.x - ci));
  closeRing(out0);
  return out0;
}

/** 哑铃：两圆 + 直杆（水平；凹多边形）。
 *  杆半高 hb 由 barRatio 决定，但保证杆两端交界点之间留出净长（不自交）。 */
function dumbbellPoly(shape: ShapeBBoxLike & { barRatio?: number }): Pt[] {
  const { x, y, width: w, height: h } = shape;
  const cy = y + h / 2;
  const r = h / 2;
  const gap = Math.max(w - 2 * r, 4); // 两圆心间距
  const rho = clamp(shape.barRatio ?? 0.45, 0.3, 0.7);
  let hb = rho * r;
  const maxS = Math.max(gap / 2 - 4, 1); // 交界点 x 偏移上限（给杆留净长）
  if (Math.sqrt(Math.max(r * r - hb * hb, 0)) > maxS) {
    hb = Math.sqrt(Math.max(r * r - maxS * maxS, 1));
  }
  const s = Math.sqrt(Math.max(r * r - hb * hb, 0)); // 交界点到圆心的 x 偏移
  const alpha = Math.atan2(hb, s);
  const cxL = x + r;
  const cxR = x + w - r;

  const out: Pt[] = [];
  // 环（屏幕顺时针）：左上交界 → 左圆外弧 → 左下交界 → 杆下沿 → 右下交界
  //   → 右圆外弧 → 右上交界 →（闭合 = 杆上沿）
  out.push({ x: round(cxL + s), y: round(cy - hb) });
  pushArc(out, cxL, cy, r, -alpha, alpha - 2 * Math.PI); // 过左极点
  pushIfNew(out, round(cxR - s), round(cy + hb));
  pushArc(out, cxR, cy, r, Math.PI - alpha, alpha - Math.PI); // 过右极点
  closeRing(out);
  return out;
}

/** 葫芦：上小下大两圆 + 腰（垂直；垂直轴对称；凹多边形）。
 *  半径与腰宽都从包围盒推导，保证两圆不交叠、腰有净长（不自交）。 */
function gourdPoly(shape: ShapeBBoxLike & { neckRatio?: number }): Pt[] {
  const { x, y, width: w, height: h } = shape;
  const cx = x + w / 2;
  const rT = Math.min(w * 0.34, h * 0.2); // 上圆半径
  const rB = Math.min(w * 0.44, h * 0.25); // 下圆半径
  const cyT = y + rT;
  const cyB = y + h - rB;
  const gap = cyB - cyT; // 圆心距 > rT + rB（参数域保证不交叠）
  // 腰半宽下限：保证交界点之间留出净腰长（比例分摊，留 10% 余量）
  const sTcap = Math.min(0.9 * rT, (0.9 * gap * rT) / (rT + rB));
  const sBcap = Math.min(0.9 * rB, (0.9 * gap * rB) / (rT + rB));
  const neckLo = Math.max(Math.sqrt(rT * rT - sTcap * sTcap), Math.sqrt(rB * rB - sBcap * sBcap));
  const neck = Math.min(
    Math.max(clamp(shape.neckRatio ?? 0.55, 0.3, 0.8) * rT, neckLo),
    0.8 * rT,
  );
  const sT = Math.sqrt(Math.max(rT * rT - neck * neck, 1)); // 上圆交界到圆心的 y 偏移
  const sB = Math.sqrt(Math.max(rB * rB - neck * neck, 1)); // 下圆交界到圆心的 y 偏移
  const bT = Math.atan2(sT, neck);
  const bB = Math.atan2(sB, neck);

  const out: Pt[] = [];
  // 环（屏幕顺时针）：右腰下行 → 下圆外弧（过底）→ 左腰上行 → 上圆外弧（过顶）→ 闭合
  out.push({ x: round(cx + neck), y: round(cyT + sT) });
  out.push({ x: round(cx + neck), y: round(cyB - sB) });
  pushArc(out, cx, cyB, rB, -bB, Math.PI + bB); // 从右上交界过右/底/左到左上交界
  pushIfNew(out, round(cx - neck), round(cyT + sT));
  pushArc(out, cx, cyT, rT, Math.PI - bT, 2 * Math.PI + bT); // 从左下交界过左/顶/右到右下交界
  closeRing(out);
  return out;
}

/** 凹槽形：矩形顶边挖 V 形凹槽（垂直轴对称；凹多边形） */
function notchPoly(shape: ShapeBBoxLike & { depth?: number; halfWidth?: number }): Pt[] {
  const { x, y, width: w, height: h } = shape;
  const cx = x + w / 2;
  const depth = clamp(shape.depth ?? h * 0.3, 1, h - 1);
  const hw = clamp(shape.halfWidth ?? w * 0.2, 1, w / 2 - 1);
  return [
    { x: round(x), y: round(y) },
    { x: round(cx - hw), y: round(y) },
    { x: round(cx), y: round(y + depth) },
    { x: round(cx + hw), y: round(y) },
    { x: round(x + w), y: round(y) },
    { x: round(x + w), y: round(y + h) },
    { x: round(x), y: round(y + h) },
  ];
}

// ---------------------------------------------------------------- 弧与环工具

/** 沿圆弧采样整数顶点：θ 从 a0 **插值到 a1**（调用方用等价角度控制方向与跨越） */
function pushArc(out: Pt[], cx: number, cy: number, r: number, a0: number, a1: number): void {
  const sweep = Math.abs(a1 - a0);
  const steps = Math.max(8, Math.ceil((sweep / (2 * Math.PI)) * 48));
  for (let k = 1; k <= steps; k += 1) {
    const t = a0 + ((a1 - a0) * k) / steps;
    pushIfNew(out, round(cx + Math.cos(t) * r), round(cy + Math.sin(t) * r));
  }
}

function pushIfNew(out: Pt[], x: number, y: number): void {
  const last = out[out.length - 1];
  if (!last || last.x !== x || last.y !== y) out.push({ x, y });
}

/** 全局去重（保序保留首次出现；亚像素尖角取整撞点用） */
function dedupeAll(out: Pt[]): void {
  const seen = new Set<string>();
  for (let i = 0; i < out.length; ) {
    const key = `${out[i].x},${out[i].y}`;
    if (seen.has(key)) {
      out.splice(i, 1);
      continue;
    }
    seen.add(key);
    i += 1;
  }
}

/** 环首尾若因取整重合则去尾 */
function closeRing(out: Pt[]): void {
  if (out.length > 1) {
    const first = out[0];
    const last = out[out.length - 1];
    if (first.x === last.x && first.y === last.y) out.pop();
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi);
}

// ---------------------------------------------------------------- 统一入口

/**
 * 形状 → 判定用整数顶点多边形（设计稿坐标）。
 * 任意形状统一走这里；矩形与旧实现 rectCorners 完全一致（行为基准）。
 */
export function shapePolygon(shape: ShapeConfig): Pt[] {
  switch (shape.type) {
    case 'rect':
      return bboxPoly(shape);
    case 'square':
      return bboxPoly(shape);
    case 'circle':
      return circlePoly(shape);
    case 'triangle':
      return trianglePoly(shape);
    case 'trapezoid':
      return trapezoidPoly(shape);
    case 'pentagon': {
      // 顶点朝上的正五边形（垂直轴对称）：θ = −90° + k·72°
      const cx = shape.x + shape.width / 2;
      const cy = shape.y + shape.height / 2;
      const angles = [0, 1, 2, 3, 4].map((k) => -Math.PI / 2 + (k * 2 * Math.PI) / 5);
      return regularPoly(cx, cy, shape.width / 1.902, shape.height / 1.809, angles);
    }
    case 'hexagon': {
      // 平顶正六边形（垂直/水平双轴对称）：θ = k·60°
      const cx = shape.x + shape.width / 2;
      const cy = shape.y + shape.height / 2;
      const angles = [0, 1, 2, 3, 4, 5].map((k) => (k * Math.PI) / 3);
      return regularPoly(cx, cy, shape.width / 2, shape.height / 1.732, angles);
    }
    case 'heart':
      return heartPoly(shape);
    case 'crescent':
      return crescentPoly(shape);
    case 'dumbbell':
      return dumbbellPoly(shape);
    case 'gourd':
      return gourdPoly(shape);
    case 'notch':
      return notchPoly(shape);
    case 'polygon':
      return shape.vertices.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) }));
    default: {
      const never: never = shape;
      return never;
    }
  }
}

// ---------------------------------------------------------------- 变换

/**
 * 应用形状变换：先绕包围盒中心缩放 → 再旋转 → 最后平移；顶点结果取整。
 * 纯函数 —— 浮动/旋转/变形关卡「切刀那一刻」的形状状态由渲染层喂进来。
 * （angleDeg 按「屏幕顺时针为正」；scaleX/scaleY 绕包围盒中心缩放；
 *   与渲染层的动画必须共用本函数或同约定。）
 *
 * 恒等变换（无位移 / 无旋转 / 无缩放）走独立的早返回分支 ——
 * 与 C1 的算式**逐字节一致**（老路径的输出不变）。
 */
export function transformPolygon(
  polygon: readonly Pt[],
  baseBox: Rect,
  transform?: ShapeTransform,
): Pt[] {
  if (!transform) return polygon.map((p) => ({ ...p }));
  const dx = transform.dx ?? 0;
  const dy = transform.dy ?? 0;
  const angleDeg = transform.angleDeg ?? 0;
  const scaleX = transform.scaleX ?? 1;
  const scaleY = transform.scaleY ?? 1;
  const cx = baseBox.x + baseBox.width / 2;
  const cy = baseBox.y + baseBox.height / 2;
  if (angleDeg === 0 && scaleX === 1 && scaleY === 1) {
    return polygon.map((p) => ({ x: round(p.x + dx), y: round(p.y + dy) }));
  }
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return polygon.map((p) => {
    const ox = (p.x - cx) * scaleX;
    const oy = (p.y - cy) * scaleY;
    return {
      x: round(cx + ox * cos - oy * sin + dx),
      y: round(cy + ox * sin + oy * cos + dy),
    };
  });
}

/** 机制在时刻 t（毫秒）的变换（纯函数；渲染层动画与判定共用，保证同相位）。
 *  float：竖直正弦浮动；rotate：匀速旋转（屏幕顺时针为正，结果归一到 [0,360)）；
 *  deform：绕包围盒中心的正弦缩放（横 / 纵独立振幅）。 */
export function motionTransformAt(motion: MotionConfig, timeMs: number): Required<ShapeTransform> {
  if (motion.type === 'float') {
    const phase = (timeMs + (motion.phaseMs ?? 0)) / motion.periodMs;
    return {
      dx: 0,
      dy: motion.amplitude * Math.sin(2 * Math.PI * phase),
      angleDeg: 0,
      scaleX: 1,
      scaleY: 1,
    };
  }
  if (motion.type === 'deform') {
    const phase = (timeMs + (motion.phaseMs ?? 0)) / motion.periodMs;
    const s = Math.sin(2 * Math.PI * phase);
    return {
      dx: 0,
      dy: 0,
      angleDeg: 0,
      scaleX: 1 + motion.scaleX * s,
      scaleY: 1 + motion.scaleY * s,
    };
  }
  const angle = (motion.phaseDeg ?? 0) + (motion.speedDegPerSec * timeMs) / 1000;
  return {
    dx: 0,
    dy: 0,
    angleDeg: ((angle % 360) + 360) % 360,
    scaleX: 1,
    scaleY: 1,
  };
}

/** 关卡形状在时刻 t 的判定多边形（静态关卡 = 基础多边形；测试与渲染层共用） */
export function shapePolygonAt(
  shape: ShapeConfig,
  baseBox: Rect,
  motion: MotionConfig | undefined,
  timeMs: number,
): Pt[] {
  if (!motion) return shapePolygon(shape);
  return transformPolygon(shapePolygon(shape), baseBox, motionTransformAt(motion, timeMs));
}
