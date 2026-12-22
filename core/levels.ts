/**
 * 关卡 / 形状数据：JSON 配置驱动（PRD 5.3 / 8.2；ADR-0004 扩展 v2）
 *
 * 逻辑层不写死任何关卡数值 —— 全部来自 JSON。
 * 这里只做「解析 + 校验」，把脏数据挡在外面。
 *
 * v2（ADR-0004）：多形状（矩形/方/圆/三角/梯形/五边/六边/心/月牙/哑铃/
 * 葫芦/凹槽/自定义多边形）+ 机制（float/rotate）+ 大关（chapter）元数据。
 */

import { polygonAbsArea2, segmentsIntersect, type Pt } from './geometry';
import { holePolygon, ringInside, ringsEdgesIntersect, ringsOverlap } from './contours';
import { shapePolygon } from './shapes';
import type {
  ChapterConfig,
  HoleConfig,
  LevelConfig,
  LevelsFile,
  MotionConfig,
  ShapeConfig,
} from './types';

function fail(message: string): never {
  throw new Error(`关卡配置非法: ${message}`);
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/** 正整数（JSON 里坐标/尺寸一律整数，设计稿像素） */
function isFiniteInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && Math.floor(v) === v;
}

/**
 * 颜色支持两种写法：数字（0xRRGGBB）或字符串（"#RRGGBB"）。
 * JSON 里用十六进制字符串更不容易写错。
 */
export function parseColor(value: unknown, field: string): number {
  if (isFiniteNumber(value)) {
    if (value < 0 || value > 0xffffff) fail(`${field} 颜色值超出 0x000000~0xFFFFFF`);
    return Math.floor(value);
  }
  if (typeof value === 'string') {
    const hex = value.trim().replace(/^#/, '');
    if (/^[0-9a-fA-F]{6}$/.test(hex)) return Number.parseInt(hex, 16);
    if (/^[0-9a-fA-F]{3}$/.test(hex)) {
      const [r, g, b] = hex.split('');
      return Number.parseInt(`${r}${r}${g}${g}${b}${b}`, 16);
    }
  }
  fail(`${field} 不是合法颜色值（用 0xRRGGBB 或 "#RRGGBB"）`);
}

/** 支持的形状类型（错误信息里列全，便于配置排错） */
const SHAPE_TYPES = [
  'rect', 'square', 'circle', 'triangle', 'trapezoid', 'pentagon', 'hexagon',
  'heart', 'crescent', 'dumbbell', 'gourd', 'notch', 'polygon',
] as const;

type ShapeType = (typeof SHAPE_TYPES)[number];

function isShapeType(v: unknown): v is ShapeType {
  return typeof v === 'string' && (SHAPE_TYPES as readonly string[]).includes(v);
}

/** 包围盒公共字段校验（所有形状共用） */
function parseBBox(s: Record<string, unknown>, index: number) {
  const x = s.x;
  const y = s.y;
  const width = s.width;
  const height = s.height;
  if (!isFiniteNumber(x)) fail(`levels[${index}].shape.x 不是有限数字`);
  if (!isFiniteNumber(y)) fail(`levels[${index}].shape.y 不是有限数字`);
  if (!isFiniteNumber(width) || width <= 0) fail(`levels[${index}].shape.width 必须 > 0`);
  if (!isFiniteNumber(height) || height <= 0) fail(`levels[${index}].shape.height 必须 > 0`);
  return { x, y, width, height };
}

/** 可选整数参数（带默认值与范围钳制说明，超范围直接拒绝） */
function optionalInt(
  s: Record<string, unknown>,
  key: string,
  index: number,
  fallback: number,
  min: number,
  max: number,
): number {
  if (s[key] === undefined) return fallback;
  if (!isFiniteInt(s[key])) fail(`levels[${index}].shape.${key} 必须是整数`);
  const v = s[key] as number;
  if (v < min || v > max) fail(`levels[${index}].shape.${key} 必须在 [${min}, ${max}]`);
  return v;
}

function optionalBool(
  s: Record<string, unknown>,
  key: string,
  index: number,
): boolean | undefined {
  if (s[key] === undefined) return undefined;
  if (typeof s[key] !== 'boolean') fail(`levels[${index}].shape.${key} 必须是布尔值`);
  return s[key] as boolean;
}

/** 简单多边形校验：非相邻边不得相交、面积 > 0（顶点整数） */
function assertSimplePolygon(vertices: Pt[], field: string): void {
  if (vertices.length < 3) fail(`${field} 顶点至少 3 个`);
  const n = vertices.length;
  for (const p of vertices) {
    if (!isFiniteInt(p.x) || !isFiniteInt(p.y)) fail(`${field} 顶点坐标必须是整数`);
  }
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      // 相邻边（含首尾环接）共享顶点，跳过
      if (j === i + 1 || (i === 0 && j === n - 1)) continue;
      const a1 = vertices[i];
      const a2 = vertices[(i + 1) % n];
      const b1 = vertices[j];
      const b2 = vertices[(j + 1) % n];
      if (segmentsIntersect(a1, a2, b1, b2)) {
        fail(`${field} 不是简单多边形（边 ${i} 与边 ${j} 相交）`);
      }
    }
  }
  if (polygonAbsArea2(vertices) <= 0) fail(`${field} 面积为 0`);
}

/** 内轮廓（洞）的类型 */
const HOLE_TYPES = ['rect', 'square', 'circle', 'polygon'] as const;

type HoleType = (typeof HOLE_TYPES)[number];

function isHoleType(v: unknown): v is HoleType {
  return typeof v === 'string' && (HOLE_TYPES as readonly string[]).includes(v);
}

/**
 * 内轮廓（洞）解析 + 几何校验（ADR-0004 C2 镂空形状）。
 *
 * 约束（脏数据挡在解析期）：
 *   - 洞是简单多边形、顶点整数；
 *   - 洞**完全落在外轮廓内部**且不与外轮廓的边相交（不能「骑在」外边上）；
 *   - 多个洞之间互不相交、互不包含（否则「外环 − 内环」的面积口径不唯一）。
 */
function parseHoles(raw: unknown, index: number, outer: Pt[]): HoleConfig[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) fail(`levels[${index}].shape.holes 必须是数组`);
  const holes: HoleConfig[] = [];
  const rings: Pt[][] = [];
  raw.forEach((item, k) => {
    const field = `levels[${index}].shape.holes[${k}]`;
    if (typeof item !== 'object' || item === null) fail(`${field} 不是对象`);
    const h = item as Record<string, unknown>;
    if (!isHoleType(h.type)) {
      fail(`${field}.type 必须是 ${HOLE_TYPES.join(' / ')} 之一，收到 ${String(h.type)}`);
    }
    if (!isFiniteNumber(h.x) || !isFiniteNumber(h.y)) fail(`${field}.x / .y 不是有限数字`);
    if (!isFiniteNumber(h.width) || h.width <= 0) fail(`${field}.width 必须 > 0`);
    if (!isFiniteNumber(h.height) || h.height <= 0) fail(`${field}.height 必须 > 0`);

    let sides: number | undefined;
    if (h.type === 'circle') {
      const rawSides = h.sides === undefined ? 64 : h.sides;
      if (!isFiniteInt(rawSides) || rawSides < 8 || rawSides > 128) {
        fail(`${field}.sides 必须是 [8, 128] 的整数`);
      }
      sides = rawSides as number;
    }

    let vertices: Array<{ x: number; y: number }> | undefined;
    if (h.type === 'polygon') {
      if (!Array.isArray(h.vertices)) fail(`${field}.vertices 必须是数组`);
      vertices = h.vertices.map((v, m) => {
        if (
          typeof v !== 'object' ||
          v === null ||
          !isFiniteInt((v as Record<string, unknown>).x) ||
          !isFiniteInt((v as Record<string, unknown>).y)
        ) {
          fail(`${field}.vertices[${m}] 必须是 {x, y} 整数点`);
        }
        return { x: (v as { x: number }).x, y: (v as { y: number }).y };
      });
      assertSimplePolygon(vertices, field);
    }

    const hole: HoleConfig = {
      type: h.type,
      x: h.x,
      y: h.y,
      width: h.width,
      height: h.height,
      ...(sides === undefined ? {} : { sides }),
      ...(vertices === undefined ? {} : { vertices }),
    };

    const ring = holePolygon(hole);
    if (ring.length < 3) fail(`${field} 顶点不足`);
    if (!ringInside(outer, ring)) fail(`${field} 必须完全落在外轮廓内部`);
    if (ringsEdgesIntersect(outer, ring)) fail(`${field} 与外轮廓的边相交`);
    for (const other of rings) {
      if (ringsOverlap(ring, other)) fail(`${field} 与其它内轮廓相交`);
    }
    rings.push(ring);
    holes.push(hole);
  });
  return holes;
}

/**
 * 形状解析：先解出「基础形状」，再叠加 **内轮廓（洞）** 与 **物体级机制**。
 *
 * - 洞（ADR-0004 C2 镂空形状）：`shape.holes`，解析期做几何校验；
 * - 物体级机制：`shape.motion`（覆盖关卡级 `motion`）——
 *   多物体关卡里每个物体可以各动各的。
 */
function parseShape(raw: unknown, index: number): ShapeConfig {
  const base = parseShapeBase(raw, index);
  const s = raw as Record<string, unknown>;
  const holes = parseHoles(s.holes, index, shapePolygon(base));
  const motion = s.motion === undefined ? undefined : parseMotion(s.motion, index);
  return {
    ...base,
    ...(holes.length > 0 ? { holes } : {}),
    ...(motion === undefined ? {} : { motion }),
  };
}

/** 基础形状解析（不含洞 / 物体级机制） */
function parseShapeBase(raw: unknown, index: number): ShapeConfig {
  if (typeof raw !== 'object' || raw === null) fail(`levels[${index}].shape 不是对象`);
  const s = raw as Record<string, unknown>;

  if (!isShapeType(s.type)) {
    fail(
      `levels[${index}].shape.type 必须是 ${SHAPE_TYPES.join(' / ')} 之一，收到 ${String(s.type)}`,
    );
  }

  const box = parseBBox(s, index);
  const color = parseColor(s.color, `levels[${index}].shape.color`);
  const emoji = s.emoji;
  if (emoji !== undefined && typeof emoji !== 'string') {
    fail(`levels[${index}].shape.emoji 必须是字符串`);
  }
  const common = {
    ...box,
    color,
    ...(emoji === undefined ? {} : { emoji }),
  };

  switch (s.type) {
    case 'rect': {
      const cornerRadius = s.cornerRadius === undefined ? 24 : s.cornerRadius;
      if (!isFiniteNumber(cornerRadius) || cornerRadius < 0) {
        fail(`levels[${index}].shape.cornerRadius 不是合法数字`);
      }
      return { type: 'rect' as const, ...common, cornerRadius };
    }
    case 'square': {
      const cornerRadius = s.cornerRadius === undefined ? 24 : s.cornerRadius;
      if (!isFiniteNumber(cornerRadius) || cornerRadius < 0) {
        fail(`levels[${index}].shape.cornerRadius 不是合法数字`);
      }
      return { type: 'square' as const, ...common, cornerRadius };
    }
    case 'circle': {
      const sides = optionalInt(s, 'sides', index, 64, 8, 128);
      return { type: 'circle' as const, ...common, sides };
    }
    case 'triangle': {
      const inverted = optionalBool(s, 'inverted', index);
      return { type: 'triangle' as const, ...common, ...(inverted === undefined ? {} : { inverted }) };
    }
    case 'trapezoid': {
      const topInset = optionalInt(s, 'topInset', index, Math.round(box.width * 0.2), 0, Math.floor(box.width / 2) - 1);
      const inverted = optionalBool(s, 'inverted', index);
      return {
        type: 'trapezoid' as const,
        ...common,
        topInset,
        ...(inverted === undefined ? {} : { inverted }),
      };
    }
    case 'pentagon':
      return { type: 'pentagon' as const, ...common };
    case 'hexagon':
      return { type: 'hexagon' as const, ...common };
    case 'heart':
      return { type: 'heart' as const, ...common };
    case 'crescent': {
      // thickness 只收 0.05 一档的步进值（JSON 里写 0.45 / 0.5 等）
      const t = s.thickness === undefined ? 0.5 : s.thickness;
      if (!isFiniteNumber(t) || t < 0.25 || t > 0.75) {
        fail(`levels[${index}].shape.thickness 必须在 [0.25, 0.75]`);
      }
      return { type: 'crescent' as const, ...common, thickness: t };
    }
    case 'dumbbell': {
      const b = s.barRatio === undefined ? 0.45 : s.barRatio;
      if (!isFiniteNumber(b) || b < 0.3 || b > 0.7) {
        fail(`levels[${index}].shape.barRatio 必须在 [0.3, 0.7]`);
      }
      return { type: 'dumbbell' as const, ...common, barRatio: b };
    }
    case 'gourd': {
      const n = s.neckRatio === undefined ? 0.55 : s.neckRatio;
      if (!isFiniteNumber(n) || n < 0.3 || n > 0.8) {
        fail(`levels[${index}].shape.neckRatio 必须在 [0.3, 0.8]`);
      }
      return { type: 'gourd' as const, ...common, neckRatio: n };
    }
    case 'notch': {
      const depth = optionalInt(s, 'depth', index, Math.round(box.height * 0.3), 1, Math.floor(box.height) - 1);
      const halfWidth = optionalInt(s, 'halfWidth', index, Math.round(box.width * 0.2), 1, Math.floor(box.width / 2) - 1);
      return { type: 'notch' as const, ...common, depth, halfWidth };
    }
    case 'polygon': {
      if (!Array.isArray(s.vertices)) fail(`levels[${index}].shape.vertices 必须是数组`);
      const vertices: Pt[] = s.vertices.map((v, k) => {
        if (typeof v !== 'object' || v === null || !isFiniteInt((v as Record<string, unknown>).x) || !isFiniteInt((v as Record<string, unknown>).y)) {
          fail(`levels[${index}].shape.vertices[${k}] 必须是 {x, y} 整数点`);
        }
        return { x: (v as { x: number }).x, y: (v as { y: number }).y };
      });
      assertSimplePolygon(vertices, `levels[${index}].shape`);
      return { type: 'polygon' as const, ...common, vertices };
    }
    default: {
      const never: never = s.type;
      return never;
    }
  }
}

function parseMotion(raw: unknown, index: number): MotionConfig {
  if (typeof raw !== 'object' || raw === null) fail(`levels[${index}].motion 不是对象`);
  const m = raw as Record<string, unknown>;
  if (m.type === 'float') {
    if (!isFiniteNumber(m.amplitude) || m.amplitude <= 0) {
      fail(`levels[${index}].motion.amplitude 必须 > 0`);
    }
    if (!isFiniteNumber(m.periodMs) || m.periodMs < 500) {
      fail(`levels[${index}].motion.periodMs 必须 ≥ 500`);
    }
    if (m.phaseMs !== undefined && !isFiniteNumber(m.phaseMs)) {
      fail(`levels[${index}].motion.phaseMs 不是有限数字`);
    }
    return {
      type: 'float',
      amplitude: m.amplitude,
      periodMs: m.periodMs,
      ...(m.phaseMs === undefined ? {} : { phaseMs: m.phaseMs }),
    };
  }
  if (m.type === 'rotate') {
    if (!isFiniteNumber(m.speedDegPerSec) || m.speedDegPerSec === 0) {
      fail(`levels[${index}].motion.speedDegPerSec 必须是非 0 数字`);
    }
    if (m.phaseDeg !== undefined && !isFiniteNumber(m.phaseDeg)) {
      fail(`levels[${index}].motion.phaseDeg 不是有限数字`);
    }
    return {
      type: 'rotate',
      speedDegPerSec: m.speedDegPerSec,
      ...(m.phaseDeg === undefined ? {} : { phaseDeg: m.phaseDeg }),
    };
  }
  if (m.type === 'deform') {
    if (!isFiniteNumber(m.scaleX) || m.scaleX < 0 || m.scaleX > 0.5) {
      fail(`levels[${index}].motion.scaleX 必须在 [0, 0.5]`);
    }
    if (!isFiniteNumber(m.scaleY) || m.scaleY < 0 || m.scaleY > 0.5) {
      fail(`levels[${index}].motion.scaleY 必须在 [0, 0.5]`);
    }
    if (!isFiniteNumber(m.periodMs) || m.periodMs < 500) {
      fail(`levels[${index}].motion.periodMs 必须 ≥ 500`);
    }
    if (m.phaseMs !== undefined && !isFiniteNumber(m.phaseMs)) {
      fail(`levels[${index}].motion.phaseMs 不是有限数字`);
    }
    return {
      type: 'deform',
      scaleX: m.scaleX,
      scaleY: m.scaleY,
      periodMs: m.periodMs,
      ...(m.phaseMs === undefined ? {} : { phaseMs: m.phaseMs }),
    };
  }
  fail(`levels[${index}].motion.type 必须是 "float" / "rotate" / "deform"，收到 ${String(m.type)}`);
}

function parseLevel(raw: unknown, index: number): LevelConfig {
  if (typeof raw !== 'object' || raw === null) fail(`levels[${index}] 不是对象`);
  const l = raw as Record<string, unknown>;

  if (typeof l.id !== 'string' || l.id.length === 0) fail(`levels[${index}].id 缺失`);
  if (typeof l.name !== 'string' || l.name.length === 0) fail(`levels[${index}].name 缺失`);

  const chapter = l.chapter === undefined ? 1 : l.chapter;
  if (!isFiniteInt(chapter) || chapter < 1 || chapter > 5) {
    fail(`levels[${index}].chapter 必须是 1~5 的整数（大关序号）`);
  }

  const initialKnives = l.initialKnives;
  if (!isFiniteNumber(initialKnives) || initialKnives < 1) {
    fail(`levels[${index}].initialKnives 必须是 ≥1 的数字`);
  }

  const countdownSeconds = l.countdownSeconds;
  if (!isFiniteNumber(countdownSeconds) || countdownSeconds < 0) {
    fail(`levels[${index}].countdownSeconds 必须 ≥0`);
  }

  const targetRatio = l.targetRatio === undefined ? 50 : l.targetRatio;
  if (!isFiniteNumber(targetRatio) || targetRatio <= 0 || targetRatio > 100) {
    fail(`levels[${index}].targetRatio 必须在 (0,100]`);
  }

  const background = parseColor(l.background, `levels[${index}].background`);

  const motion = l.motion === undefined ? undefined : parseMotion(l.motion, index);

  // 多物体关卡（一刀双切）：extraShapes = 第 2..N 个物体
  let extraShapes: ShapeConfig[] | undefined;
  if (l.extraShapes !== undefined) {
    if (!Array.isArray(l.extraShapes)) fail(`levels[${index}].extraShapes 必须是数组`);
    extraShapes = l.extraShapes.map((s) => parseShape(s, index));
    if (extraShapes.length === 0) fail(`levels[${index}].extraShapes 不能为空数组`);
  }

  // 物体个数（机制参数）：给出时必须与实际物体数一致
  const objectCount = l.objectCount === undefined ? undefined : l.objectCount;
  if (objectCount !== undefined) {
    if (!isFiniteInt(objectCount) || objectCount < 1 || objectCount > 3) {
      fail(`levels[${index}].objectCount 必须是 1~3 的整数`);
    }
    const actual = 1 + (extraShapes?.length ?? 0);
    if (objectCount !== actual) {
      fail(`levels[${index}].objectCount = ${objectCount}，但实际物体数是 ${actual}（shape + extraShapes）`);
    }
  }

  // 每刀限时（秒）
  const timeLimitSeconds = l.timeLimitSeconds === undefined ? undefined : l.timeLimitSeconds;
  if (timeLimitSeconds !== undefined) {
    if (!isFiniteNumber(timeLimitSeconds) || timeLimitSeconds <= 0 || timeLimitSeconds > 120) {
      fail(`levels[${index}].timeLimitSeconds 必须在 (0, 120]`);
    }
  }

  return {
    id: l.id,
    name: l.name,
    chapter,
    initialKnives: Math.floor(initialKnives),
    countdownSeconds: Math.floor(countdownSeconds),
    targetRatio,
    background,
    shape: parseShape(l.shape, index),
    ...(motion === undefined ? {} : { motion }),
    ...(extraShapes === undefined ? {} : { extraShapes }),
    ...(objectCount === undefined ? {} : { objectCount }),
    ...(timeLimitSeconds === undefined ? {} : { timeLimitSeconds: Math.floor(timeLimitSeconds) }),
  };
}

function parseChapters(raw: unknown): ChapterConfig[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) fail('chapters 必须是数组');
  const chapters: ChapterConfig[] = raw.map((c, i) => {
    if (typeof c !== 'object' || c === null) fail(`chapters[${i}] 不是对象`);
    const o = c as Record<string, unknown>;
    if (!isFiniteInt(o.chapter) || o.chapter < 1) fail(`chapters[${i}].chapter 必须 ≥ 1`);
    if (typeof o.name !== 'string' || o.name.length === 0) fail(`chapters[${i}].name 缺失`);
    if (o.emoji !== undefined && typeof o.emoji !== 'string') fail(`chapters[${i}].emoji 必须是字符串`);
    const background =
      o.background === undefined ? undefined : parseColor(o.background, `chapters[${i}].background`);
    return {
      chapter: o.chapter as number,
      name: o.name,
      ...(o.emoji === undefined ? {} : { emoji: o.emoji }),
      ...(background === undefined ? {} : { background }),
    };
  });
  const seen = new Set<number>();
  for (const c of chapters) {
    if (seen.has(c.chapter)) fail(`chapters 序号重复: ${c.chapter}`);
    seen.add(c.chapter);
  }
  return chapters;
}

/** 解析并校验整份关卡文件（含大关元数据） */
export function parseLevelsFile(raw: unknown): LevelsFile {
  if (typeof raw !== 'object' || raw === null) fail('关卡文件不是对象');
  const file = raw as Partial<LevelsFile>;
  if (!Array.isArray(file.levels)) fail('levels 字段必须是数组');
  if (file.levels.length === 0) fail('levels 不能为空');
  const levels = file.levels.map(parseLevel);

  const ids = new Set<string>();
  for (const level of levels) {
    if (ids.has(level.id)) fail(`关卡 id 重复: ${level.id}`);
    ids.add(level.id);
  }

  const chapters = parseChapters(file.chapters);
  // 关卡引用的大关必须有元数据；大关序号必须从 1 连续（解锁链按序）
  const chapterNumbers = new Set(chapters.map((c) => c.chapter));
  for (const level of levels) {
    if (chapterNumbers.size > 0 && !chapterNumbers.has(level.chapter ?? 1)) {
      fail(`关卡 ${level.id} 引用了未声明的大关 ${level.chapter}（chapters 里补上）`);
    }
  }
  if (chapterNumbers.size > 0) {
    for (let i = 1; i <= chapterNumbers.size; i += 1) {
      if (!chapterNumbers.has(i)) fail(`chapters 序号必须从 1 连续，缺第 ${i} 大关`);
    }
  }

  return {
    ...(file.version === undefined ? {} : { version: file.version }),
    ...(chapters.length === 0 ? {} : { chapters }),
    levels,
  };
}

/** 解析关卡列表（兼容入口：返回平坦 levels 数组） */
export function parseLevels(raw: unknown): LevelConfig[] {
  return parseLevelsFile(raw).levels;
}

/** 按 id 找关卡；找不到抛错 */
export function findLevel(levels: LevelConfig[], id: string): LevelConfig {
  const found = levels.find((l) => l.id === id);
  if (!found) fail(`找不到关卡: ${id}`);
  return found;
}

/** 默认关卡（第一个） */
export function defaultLevel(levels: LevelConfig[]): LevelConfig {
  return levels[0];
}
