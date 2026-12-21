/**
 * 切一半 —— 核心数据类型
 *
 * 本文件（以及整个 `core/` 目录）是**纯 TypeScript**：
 * 不 import 任何渲染库、平台 API、DOM API。
 * 渲染层与平台层只能「读取」这里的数据，不能反过来污染这里。
 */

/** 设计稿尺寸（竖屏，宽度对齐策略 —— legacy D007） */
export const DESIGN_WIDTH = 720;
export const DESIGN_HEIGHT = 1280;

/** 目标比例：严格 50%（legacy D001） */
export const TARGET_RATIO = 50;

// --------------------------------------------------------------------------
// ADR-0004：形状库 / 机制 / 关卡进程 的数据类型
//
// 统一表示：**一切形状都是「包围盒 + 类型参数」描述、由 core/shapes.ts
// 展开成整数顶点多边形**。渲染层画包围盒布局，判定层用多边形，同一坐标系。
// 圆 = 内接 64 边形（整数顶点）；凹形（月牙/哑铃/葫芦/凹槽）= 单环简单多边形。
// --------------------------------------------------------------------------

/** 形状变换：浮动/旋转/变形机制在「切刀时刻」的状态。
 *  core 只认切那一刻的形状状态（纯函数）；连续动画归渲染层。 */
export interface ShapeTransform {
  /** 平移 x（设计稿像素） */
  dx?: number;
  /** 平移 y（设计稿像素） */
  dy?: number;
  /** 绕形状包围盒中心的旋转角（度；屏幕坐标系下顺时针为正） */
  angleDeg?: number;
  /** 绕包围盒中心的横向缩放（缺省 1；变形机制用） */
  scaleX?: number;
  /** 绕包围盒中心的纵向缩放（缺省 1；变形机制用） */
  scaleY?: number;
}

/** 恒等变换（无位移 / 无旋转 / 无缩放） */
export const IDENTITY_TRANSFORM: Required<ShapeTransform> = {
  dx: 0,
  dy: 0,
  angleDeg: 0,
  scaleX: 1,
  scaleY: 1,
};

/** 机制配置（ADR-0004 第三章）。缺省 = static（不带该字段）。
 *  参数全部数据驱动（levels.json），core 不写死任何数值。
 *
 *  deform（变形，C2 新增）：横纵**同相**呼吸 —— 缩放 = 1 + 振幅 × sin(相位)，
 *  缩放与旋转都绕包围盒中心，所以对称轴不破（中轴那一刀仍然成立）。 */
export type MotionConfig =
  | {
      type: 'float';
      /** 浮动幅度（设计稿像素，正弦振幅） */
      amplitude: number;
      /** 浮动周期（毫秒） */
      periodMs: number;
      /** 相位偏移（毫秒，缺省 0） */
      phaseMs?: number;
    }
  | {
      type: 'rotate';
      /** 旋转角速度（度/秒，正 = 顺时针） */
      speedDegPerSec: number;
      /** 初始角（度，缺省 0） */
      phaseDeg?: number;
    }
  | {
      type: 'deform';
      /** 横向缩放振幅（比例；0.2 = ±20%），绕包围盒中心 */
      scaleX: number;
      /** 纵向缩放振幅（比例；0 = 只横向变形） */
      scaleY: number;
      /** 变形周期（毫秒） */
      periodMs: number;
      /** 相位偏移（毫秒，缺省 0） */
      phaseMs?: number;
    };
/**
 * 内轮廓（洞）—— 镂空形状（ADR-0004 §二 大关 4：圆环 / 方框）。
 *
 * 约束（core/levels.ts 解析时校验，脏数据挡在外面）：
 *   - 必须是简单多边形（顶点整数）；
 *   - 整体落在外环**内部**（不与外环相交）；
 *   - 多个洞之间**互不相交**（否则「外环 − 内环」的面积口径不唯一）。
 */
export interface HoleConfig {
  /** 洞的形状类型（圆环用 circle，方框用 rect/square） */
  type: 'rect' | 'square' | 'circle' | 'polygon';
  /** 包围盒左上角 x */
  x: number;
  /** 包围盒左上角 y */
  y: number;
  /** 包围盒宽（> 0） */
  width: number;
  /** 包围盒高（> 0） */
  height: number;
  /** circle：内接多边形边数（缺省 64） */
  sides?: number;
  /** polygon：顶点列表（设计稿坐标，整数；要求简单多边形） */
  vertices?: Array<{ x: number; y: number }>;
}

/** 形状公共字段：所有形状共用「包围盒 + 纯色 + emoji」，
 *  渲染层与判定层共用同一坐标系（延续 D005 纯色扁平 + emoji 主题）。 */
export interface ShapeBBoxBase {
  /** 包围盒左上角 x（720×1280 设计稿坐标） */
  x: number;
  /** 包围盒左上角 y */
  y: number;
  /** 包围盒宽（> 0） */
  width: number;
  /** 包围盒高（> 0） */
  height: number;
  /** 纯色扁平填充色（0xRRGGBB） */
  color: number;
  /** 可选 emoji（画在形状中心） */
  emoji?: string;
  /** 圆角半径（**仅 rect 生效**；其余形状忽略。
   *  字段保持在公共基类里，渲染层对联合类型的字段访问不用收窄。） */
  cornerRadius?: number;
  /** 内轮廓（洞）：镂空形状；缺省 = 实心（单轮廓，行为与 C1 逐字节一致）。 */
  holes?: HoleConfig[];
  /** 本物体**自己**的机制（覆盖关卡级 motion）；
   *  缺省 = 跟随关卡级 motion。多物体关卡里每个物体可各动各的。 */
  motion?: MotionConfig;
}

/** 矩形（MVP 既有形状，结构不变 —— 行为基准） */
export interface RectShapeConfig extends ShapeBBoxBase {
  type: 'rect';
}

/** 正方形（= 宽高相等的矩形；单列类型便于关卡表意） */
export interface SquareShapeConfig extends ShapeBBoxBase {
  type: 'square';
}

/** 圆 —— 内接正 64 边形（整数顶点，ADR-0004 §二） */
export interface CircleShapeConfig extends ShapeBBoxBase {
  type: 'circle';
  /** 内接多边形边数（默认 64；测试/调试可降采样） */
  sides?: number;
}

/** 等腰三角形（默认顶点朝上；inverted = 倒三角） */
export interface TriangleShapeConfig extends ShapeBBoxBase {
  type: 'triangle';
  inverted?: boolean;
}

/** 等腰梯形（上底两侧内缩 topInset；inverted = 下底内缩） */
export interface TrapezoidShapeConfig extends ShapeBBoxBase {
  type: 'trapezoid';
  /** 上底每侧内缩量（设计稿像素，< width/2） */
  topInset?: number;
  inverted?: boolean;
}

/** 正五边形（顶点朝上，按包围盒拉伸填充） */
export interface PentagonShapeConfig extends ShapeBBoxBase {
  type: 'pentagon';
}

/** 正六边形（平顶，按包围盒拉伸填充） */
export interface HexagonShapeConfig extends ShapeBBoxBase {
  type: 'hexagon';
}

/** 心形（凹多边形；垂直轴对称） */
export interface HeartShapeConfig extends ShapeBBoxBase {
  type: 'heart';
}

/** 月牙（凹多边形；水平轴对称，开口默认朝左） */
export interface CrescentShapeConfig extends ShapeBBoxBase {
  type: 'crescent';
  /** 月牙厚度比例（0.25~0.75，缺省 0.5；越大月牙越「胖」） */
  thickness?: number;
}

/** 哑铃（两个圆 + 连杆；水平摆放） */
export interface DumbbellShapeConfig extends ShapeBBoxBase {
  type: 'dumbbell';
  /** 连杆半高 / 圆半径（0.3~0.7，缺省 0.45） */
  barRatio?: number;
}

/** 葫芦（上小下大两圆 + 腰；垂直摆放，垂直轴对称） */
export interface GourdShapeConfig extends ShapeBBoxBase {
  type: 'gourd';
  /** 腰半宽 / 上圆半径（0.3~0.8，缺省 0.55） */
  neckRatio?: number;
}

/** 凹槽形（矩形顶边挖一个 V 形凹槽；凹多边形，垂直轴对称） */
export interface NotchShapeConfig extends ShapeBBoxBase {
  type: 'notch';
  /** 凹槽深度（设计稿像素，< height） */
  depth?: number;
  /** 凹槽半宽（设计稿像素，< width/2） */
  halfWidth?: number;
}

/** 任意整数顶点多边形（数据驱动的自定义形状；要求简单多边形） */
export interface PolyShapeConfig extends ShapeBBoxBase {
  type: 'polygon';
  /** 顶点列表（设计稿坐标，整数；core/levels.ts 校验简单性） */
  vertices: Array<{ x: number; y: number }>;
}

/** 关卡形状配置（判定的唯一事实来源：data/levels.json） */
export type ShapeConfig =
  | RectShapeConfig
  | SquareShapeConfig
  | CircleShapeConfig
  | TriangleShapeConfig
  | TrapezoidShapeConfig
  | PentagonShapeConfig
  | HexagonShapeConfig
  | HeartShapeConfig
  | CrescentShapeConfig
  | DumbbellShapeConfig
  | GourdShapeConfig
  | NotchShapeConfig
  | PolyShapeConfig;

/** 大关（章）元数据 */
export interface ChapterConfig {
  /** 大关序号（从 1 起、连续；解锁链按序） */
  chapter: number;
  name: string;
  emoji?: string;
  /** 大关主题背景色（缺省米白 #FFF8F0） */
  background?: number;
}

export interface LevelConfig {
  id: string;
  name: string;
  /** 所属大关序号（1 起；缺省 1 —— 解锁链与关卡地图用） */
  chapter?: number;
  /** 进入关卡时的刀数（PRD 2.4：固定 3 刀） */
  initialKnives: number;
  /** 失败后的倒计时秒数（PRD 3.2：3 秒） */
  countdownSeconds: number;
  /** 目标比例（默认 50） */
  targetRatio: number;
  /** 背景色（0xRRGGBB） */
  background: number;
  /** 第 1 个物体（形状配置） */
  shape: ShapeConfig;
  /** 机制（ADR-0004；缺省 = static） */
  motion?: MotionConfig;
  /**
   * 多物体关卡：第 2..N 个物体（ADR-0004 大关 5「一刀双切」）。
   * 物体总数 = 1 + extraShapes.length = objectCount。
   * 判定口径：一刀同时作用于所有物体，**每个**物体都要恰好 50% 才算命中。
   */
  extraShapes?: ShapeConfig[];
  /** 物体个数（缺省 1；给出时必须 = 1 + extraShapes.length） */
  objectCount?: number;
  /**
   * 每刀限时（秒；ADR-0004 大关 4）。
   * 缺省 = 不限时。每刀独立计时：从手指按下 / 第一笔采样起算，
   * 到点 = 该刀判失败（走现有失败流程：失败面板 + 3 秒倒计时 + 撤销剑 / 再切一刀）。
   */
  timeLimitSeconds?: number;
}

/** 关卡配置文件（JSON） */
export interface LevelsFile {
  /** 数据版本（本期 v2：chapters + 多形状 + 机制） */
  version?: number;
  /** 大关元数据（序号从 1 起连续） */
  chapters?: ChapterConfig[];
  levels: LevelConfig[];
}

/** 形状 → 判定用矩形（MVP 只有矩形；M3+ 复杂形状再扩展） */
export function rectOf(shape: RectShapeConfig): { x: number; y: number; width: number; height: number } {
  return { x: shape.x, y: shape.y, width: shape.width, height: shape.height };
}

/** 任意形状 → 包围盒（渲染布局 / 旋转变换的基准框） */
export function shapeBBoxOf(shape: ShapeConfig): { x: number; y: number; width: number; height: number } {
  if (shape.type === 'polygon') {
    // 自定义多边形：以实际顶点为准（配置里的 x/y/w/h 仅作布局提示）
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of shape.vertices) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  }
  return { x: shape.x, y: shape.y, width: shape.width, height: shape.height };
}
