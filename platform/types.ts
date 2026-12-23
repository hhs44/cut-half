/**
 * 平台适配层的公共接口。
 *
 * 平台层只做「把浏览器 / 抖音小游戏容器的差异抹平」，不含任何玩法逻辑。
 * 注意：这一层**不 import pixi.js** —— 保持 core 与平台互相独立。
 */

/** 屏幕尺寸（逻辑像素） */
export interface ScreenSize {
  /** 逻辑宽 */
  width: number;
  /** 逻辑高 */
  height: number;
  /** 物理像素 / 逻辑像素 */
  pixelRatio: number;
  /**
   * 安全区内边距（逻辑像素，距屏幕四边的留白；竖屏口径）—— 阶段 2 真机适配新增。
   * tt 侧来自 `getSystemInfoSync().safeArea`（刘海 / 圆角 / 手势条的避让区）；
   * 浏览器没有等价物，恒为 `undefined`。
   * 渲染层消费契约（B 线）：设计稿 720×1280 宽度对齐 + 上下留黑边的布局下，
   * 只要黑边高度 ≥ safeArea.top 就天然避开刘海；内容区被压缩到安全区里时
   * （近方屏 / 横竖屏切换），HUD 与按钮的 y 要往下挪 top、往上收 bottom。
   */
  safeArea?: SafeInsets;
}

/** 安全区内边距（逻辑像素，各方向距屏幕边缘的距离） */
export interface SafeInsets {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/**
 * 适配策略（legacy D007：宽度对齐）
 * - `width`：固定宽度 720，scale = 屏宽 / 720，长屏上下留黑边（真机策略）
 * - `contain`：整屏等比缩放，两边留黑边（浏览器原型用，方便在电脑上试）
 */
export type FitMode = 'width' | 'contain';

/** 触摸回调：坐标是逻辑像素 */
export type TouchHandler = (x: number, y: number) => void;

/** 最小可用的 canvas 接口（浏览器与 tt 容器都能满足） */
export interface PlatformCanvas {
  width: number;
  height: number;
  getContext(contextId: string, options?: unknown): unknown;
  style?: { width: string; height: string };
  addEventListener?: (type: string, listener: (event: unknown) => void, options?: unknown) => void;
  removeEventListener?: (type: string, listener: (event: unknown) => void, options?: unknown) => void;
}

/** 音频句柄（浏览器 Audio / tt.createInnerAudioContext 的公共面） */
export interface AudioHandle {
  play(): void;
  stop(): void;
  setVolume(v: number): void;
  destroy(): void;
}

export interface Platform {
  /** 平台标识 */
  readonly kind: 'browser' | 'tt' | 'tap';
  /** 当前屏幕尺寸 */
  readonly screen: ScreenSize;
  /** 适配策略 */
  readonly fitMode: FitMode;
  /** 创建（并返回）主画布 */
  createCanvas(): PlatformCanvas;
  /** 触摸开始 */
  onTouchStart(handler: TouchHandler): void;
  /** 触摸移动 */
  onTouchMove(handler: TouchHandler): void;
  /** 触摸结束 / 取消 */
  onTouchEnd(handler: TouchHandler): void;
  /**
   * 这一笔被**取消**（不是正常收笔）—— 可选能力。
   *
   * 浏览器侧：手势被判成滚动 / 系统打断时，浏览器会发 `pointercancel`
   * 把指针流收走；此时这一笔要**作废**（不出刀、不耗刀、不卡在「按着」），
   * 不能当成正常抬手去判定。tt / tap 容器没有这个概念，不实现即可。
   *
   * 没有实现这一项的平台层：取消会退化成「正常收笔」（旧行为）。
   */
  onTouchCancel?(handler: () => void): void;
  /** 屏幕尺寸变化 */
  onResize(handler: (size: ScreenSize) => void): void;
  /** 当前时间戳（毫秒） */
  now(): number;
  /** 帧回调 */
  requestAnimationFrame(cb: (timestamp: number) => void): number;
  /** 取消帧回调 */
  cancelAnimationFrame(id: number): void;
  /** 定时器 */
  setTimeout(cb: () => void, ms: number): number;
  /** 取消定时器 */
  clearTimeout(id: number): void;
  /** 键值存储（localStorage / tt.setStorageSync） */
  readonly storage: {
    read(key: string): string | null;
    write(key: string, value: string): void;
  };
  /** 创建音频（src 为绝对或相对地址；容器不支持时返回 null） */
  createAudio(src: string, options: { loop?: boolean; volume?: number }): AudioHandle | null;
}
