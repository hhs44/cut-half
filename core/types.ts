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

/** MVP 阶段只有矩形（PRD 4.1） */
export interface RectShapeConfig {
  type: 'rect';
  /** 设计稿坐标（左上角） */
  x: number;
  y: number;
  width: number;
  height: number;
  /** 纯色扁平风填充色（0xRRGGBB） */
  color: number;
  /** 可选的 emoji 图标（画在形状中心） */
  emoji?: string;
  /** 圆角半径 */
  cornerRadius?: number;
}

export interface LevelConfig {
  id: string;
  name: string;
  /** 进入关卡时的刀数（PRD 2.4：固定 3 刀） */
  initialKnives: number;
  /** 失败后的倒计时秒数（PRD 3.2：3 秒） */
  countdownSeconds: number;
  /** 目标比例（默认 50） */
  targetRatio: number;
  /** 背景色（0xRRGGBB） */
  background: number;
  shape: RectShapeConfig;
}

/** 关卡配置文件（JSON） */
export interface LevelsFile {
  levels: LevelConfig[];
}

/** 形状 → 判定用矩形（MVP 只有矩形；M3+ 复杂形状再扩展） */
export function rectOf(shape: RectShapeConfig): { x: number; y: number; width: number; height: number } {
  return { x: shape.x, y: shape.y, width: shape.width, height: shape.height };
}
