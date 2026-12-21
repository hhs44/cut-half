/**
 * 无尽模式（ADR-0004 C2 §五）
 *
 * ## 口径
 *
 *   - **随机生成关卡**：从「已解锁形状集」里抽形状 + 随机机制参数
 *     （洞 / 浮动 / 旋转 / 变形 / 限时 / 物体个数）；
 *   - **可重放**：随机种子可注入 → 同一个种子生成同一关（测试与「再来一局同款」）；
 *   - **不计星数、不解锁**：无尽只记「最佳差多少 %」（见 core/progress.ts 的
 *     `recordEndlessRun`），不进关卡进度、不影响解锁链。
 *
 * 生成出来的关卡**必须可解**：形状全部来自形状库里的对称形状，
 * 布局保持对称（多物体时同形同高、同 y），所以对称轴那一刀永远成立 ——
 * 难度来自「对称轴好不好找」（与 C1 的难度哲学一致：不放宽误差）。
 *
 * 本文件纯函数、零平台依赖。
 */

import { createRng, type Rng } from './random';
import { clipContours, contoursArea2, shapeContours, type ShapeContours } from './contours';
import { lineThrough, polygonBBox } from './geometry';
import { isLevelUnlocked, type ProgressStore } from './progress';
import type { Rect } from './geometry';
import type { HoleConfig, LevelConfig, MotionConfig, ShapeConfig } from './types';

/** 无尽模式的默认摆放区（设计稿 720×1280 的中部） */
export const ENDLESS_AREA: Rect = { x: 120, y: 320, width: 480, height: 480 };

export interface EndlessOptions {
  /** 随机种子（同种子 → 同一关） */
  seed: number;
  /** 已解锁形状池（形状配置；至少一个） */
  shapePool: readonly ShapeConfig[];
  /** 物体个数（1~3；缺省 1） */
  objectCount?: number;
  /** 是否允许镂空（洞） */
  allowHoles?: boolean;
  /** 是否允许机制（浮动 / 旋转 / 变形） */
  allowMotion?: boolean;
  /** 是否允许每刀限时 */
  allowTimeLimit?: boolean;
  /** 摆放区（缺省 ENDLESS_AREA） */
  area?: Rect;
  /** 初始刀数（缺省 3） */
  initialKnives?: number;
  /** 失败倒计时秒数（缺省 3） */
  countdownSeconds?: number;
  /** 背景色（缺省 #FFF8F0） */
  background?: number;
  /** 第几局（进关卡 id 与名字，便于「同款重玩」） */
  round?: number;
}

/** 无尽关卡的 id 前缀 */
export const ENDLESS_ID_PREFIX = 'endless-';

/** 无尽关卡 id（种子 + 局数；不同种子 / 不同局数互不相同） */
export function endlessLevelId(seed: number, round = 0): string {
  return `${ENDLESS_ID_PREFIX}${seed}-${round}`;
}

/** 从关卡目录 + 进度里收集「已解锁形状集」（无尽模式的取材池） */
export function unlockedShapePool(
  levels: readonly LevelConfig[],
  store: ProgressStore,
): ShapeConfig[] {
  const pool: ShapeConfig[] = [];
  for (const level of levels) {
    if (!isLevelUnlocked(store, levels, level.id)) continue;
    pool.push(level.shape, ...(level.extraShapes ?? []));
  }
  return pool;
}

/** 偶数化（洞的尺寸取偶 → 中心落在整数上，对称轴切割才能精确命中） */
function even(value: number): number {
  const n = Math.round(value);
  return n % 2 === 0 ? n : n - 1;
}

/** 随机一个「同心」的洞的尺寸（外轮廓是圆 / 方时可用）；不支持则 undefined */
function randomHoleSize(rng: Rng, shape: ShapeConfig, width: number, height: number): { width: number; height: number } | undefined {
  const ratio = rng.float(0.32, 0.55);
  const w = even(width * ratio);
  const h = even(height * ratio);
  if (w < 8 || h < 8) return undefined;
  if (shape.type === 'circle' || shape.type === 'rect' || shape.type === 'square') {
    return { width: w, height: h };
  }
  return undefined;
}

/** 随机机制参数 */
function randomMotion(rng: Rng): MotionConfig {
  const kind = rng.int(0, 2);
  if (kind === 0) {
    return { type: 'float', amplitude: rng.int(16, 56), periodMs: rng.int(1600, 3000) };
  }
  if (kind === 1) {
    return { type: 'rotate', speedDegPerSec: rng.int(6, 30) };
  }
  return {
    type: 'deform',
    scaleX: rng.float(0.08, 0.22),
    scaleY: rng.float(0, 0.12),
    periodMs: rng.int(1600, 2800),
  };
}

/**
 * 生成一局无尽关卡。
 *
 * 同一组 options（尤其是 seed + shapePool）→ **完全相同**的关卡。
 *
 * ## 可解性保证（生成时就验，不靠运气）
 *
 * 一刀双切要求**同一条直线**把每个物体都切到 50% —— 这要求所有物体
 * 共享同一个对称轴方向。所以生成器：
 *   1. 抽一个形状，用**真实判定代码**算它「竖直中轴 / 水平中轴」的比例；
 *   2. 竖直中轴能到 50% → 布局选「上下叠」（同 x 同宽 → 共用一条竖直线）；
 *      水平中轴能到 50% → 布局选「左右排」（同 y 同高 → 共用一条水平线）；
 *      都不行 → 换一个形状重抽（最多 8 次）；
 *   3. 加洞之后再验一次 —— 洞会改变净面积口径，验不过就**不要这个洞**。
 *
 * 于是「生成出来的关卡一定有一刀能中」是**构造保证**，不是概率。
 */
export function generateEndlessLevel(options: EndlessOptions): LevelConfig {
  const pool = options.shapePool;
  if (!pool || pool.length === 0) throw new Error('无尽模式：形状池为空');
  const rng = createRng(options.seed);
  const area = options.area ?? ENDLESS_AREA;
  const count = Math.max(1, Math.min(3, Math.floor(options.objectCount ?? 1)));
  const round = Math.max(0, Math.floor(options.round ?? 0));

  let built: BuiltObjects | undefined;
  for (let attempt = 0; attempt < 8 && !built; attempt += 1) {
    built = buildObjects(rng, rng.pick(pool), count, area, options.allowHoles === true);
  }
  if (!built) {
    // 兜底：正方形一定两侧对称（横竖都是）
    built = buildObjects(rng, FALLBACK_SHAPE, count, area, false) as BuiltObjects;
  }

  const motion = options.allowMotion && rng.chance(0.6) ? randomMotion(rng) : undefined;
  const timeLimitSeconds =
    options.allowTimeLimit && rng.chance(0.4) ? rng.int(4, 8) : undefined;

  const level: LevelConfig = {
    id: endlessLevelId(options.seed, round),
    name: `无尽 ${round + 1}`,
    initialKnives: options.initialKnives ?? 3,
    countdownSeconds: options.countdownSeconds ?? 3,
    targetRatio: 50,
    background: options.background ?? 0xfff8f0,
    shape: built.shapes[0],
    ...(count > 1 ? { extraShapes: built.shapes.slice(1), objectCount: count } : {}),
    ...(motion ? { motion } : {}),
    ...(timeLimitSeconds ? { timeLimitSeconds } : {}),
  };
  return level;
}

/** 兜底形状（正方形：横竖双向对称，永远有解） */
const FALLBACK_SHAPE: ShapeConfig = {
  type: 'square',
  x: 0,
  y: 0,
  width: 240,
  height: 240,
  color: 0xf4a460,
};

/** 多物体的摆放布局 */
type Layout = 'row' | 'stack';

interface BuiltObjects {
  shapes: ShapeConfig[];
  layout: Layout;
}

/**
 * 用一个形状造出 count 个可解的物体。
 * 失败（这个形状没有能切到 50% 的中轴 / 尺寸放不下）→ 返回 undefined（换形状重抽）。
 */
function buildObjects(
  rng: Rng,
  base: ShapeConfig,
  count: number,
  area: Rect,
  allowHoles: boolean,
): BuiltObjects | undefined {
  const gap = count > 1 ? 24 : 0;

  // 先按「未缩放」的形状判断它有哪条可用的对称轴
  const probe = shapeContours({ ...base, x: 0, y: 0 } as ShapeConfig);
  const vRatio = halfRatio(probe, 'vertical');
  const hRatio = halfRatio(probe, 'horizontal');
  let layout: Layout;
  if (vRatio === 50 && hRatio !== 50) layout = 'stack';
  else if (hRatio === 50) layout = 'row';
  else if (vRatio === 50) layout = 'row';
  else return undefined;

  // 尺寸：按布局塞进摆放区（宽高都取偶 → 包围盒中心落在整数上）
  const roomW = layout === 'row' ? (area.width - gap * (count - 1)) / count : area.width;
  const roomH = layout === 'row' ? area.height : (area.height - gap * (count - 1)) / count;
  const scale = Math.min(1, rng.float(0.72, 1), roomW / base.width, roomH / base.height);
  const width = even(base.width * scale);
  const height = even(base.height * scale);
  if (width < 40 || height < 40) return undefined;

  const shapes: ShapeConfig[] = [];
  if (layout === 'row') {
    const totalWidth = count * width + (count - 1) * gap;
    const startX = even(area.x + (area.width - totalWidth) / 2);
    const y = even(area.y + (area.height - height) / 2);
    for (let i = 0; i < count; i += 1) {
      shapes.push({
        ...base,
        x: startX + i * (width + gap),
        y,
        width,
        height,
      } as ShapeConfig);
    }
  } else {
    const totalHeight = count * height + (count - 1) * gap;
    const startY = even(area.y + (area.height - totalHeight) / 2);
    const x = even(area.x + (area.width - width) / 2);
    for (let i = 0; i < count; i += 1) {
      shapes.push({
        ...base,
        x,
        y: startY + i * (height + gap),
        width,
        height,
      } as ShapeConfig);
    }
  }

  // 洞：与外轮廓同心；加完再验一次比例（验不过就不要这个洞）
  if (allowHoles && rng.chance(0.5)) {
    const holeSize = randomHoleSize(rng, base, width, height);
    if (holeSize) {
      const withHole = shapes.map((s) => {
        const h: HoleConfig = {
          type: base.type === 'circle' ? 'circle' : 'rect',
          x: s.x + (width - holeSize.width) / 2,
          y: s.y + (height - holeSize.height) / 2,
          width: holeSize.width,
          height: holeSize.height,
        };
        return { ...s, holes: [h] } as ShapeConfig;
      });
      const probeHole = shapeContours(withHole[0]);
      const axis = layout === 'row' ? 'horizontal' : 'vertical';
      if (halfRatio(probeHole, axis) === 50) {
        return { shapes: withHole, layout };
      }
    }
  }

  // 验一次（缩放 / 摆放可能改变了取整结果）
  const axis = layout === 'row' ? 'horizontal' : 'vertical';
  if (halfRatio(shapeContours(shapes[0]), axis) !== 50) return undefined;
  return { shapes, layout };
}

/**
 * 沿轮廓自身包围盒的竖直 / 水平中轴切一刀，返回「较小侧的比例」（整数百分比）。
 * 用来判断「这个形状有没有一刀能切到 50%」—— 用的是**真实判定代码**。
 */
export function halfRatio(contours: ShapeContours, axis: 'vertical' | 'horizontal'): number {
  const box = polygonBBox(contours.outer);
  const cx = Math.round(box.x + box.width / 2);
  const cy = Math.round(box.y + box.height / 2);
  const line =
    axis === 'vertical'
      ? lineThrough({ x: cx, y: box.y - 200 }, { x: cx, y: box.y + box.height + 200 })!
      : lineThrough({ x: box.x - 200, y: cy }, { x: box.x + box.width + 200, y: cy })!;
  const { a, b } = clipContours(contours, line);
  if (a.area2 <= 0 || b.area2 <= 0) return -1;
  const total = contoursArea2(contours);
  if (total <= 0) return -1;
  return Math.round((Math.min(a.area2, b.area2) * 100) / total);
}
