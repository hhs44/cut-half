/**
 * 抖音小游戏（`tt`）容器的最小类型声明。
 *
 * 只声明本项目实际用到的 API —— 目的是让 `platform/tt.ts` 有类型，
 * 同时把「哪些 tt API 存在」这件事集中在一个地方，方便 spike 逐条实测。
 */

export interface TTTouch {
  clientX: number;
  clientY: number;
  identifier?: number;
}

export interface TTTouchEvent {
  touches?: TTTouch[];
  changedTouches?: TTTouch[];
}

export interface TTSystemInfo {
  windowWidth: number;
  windowHeight: number;
  screenWidth?: number;
  screenHeight?: number;
  pixelRatio: number;
  platform?: string;
  safeArea?: {
    top: number;
    bottom: number;
    left: number;
    right: number;
    width: number;
    height: number;
  };
  brand?: string;
  model?: string;
  /**
   * 设备性能等级（安卓有、iOS 通常没有；-1 = 未取到）。
   * 口径参考微信同名字段：<=10 低端机。阶段 2 只用于「自动降级」判定，
   * 阈值在 platform/tt-perf.ts 的 LOW_END_BENCHMARK_LEVEL 一处可调。
   */
  benchmarkLevel?: number;
}

export interface TTInnerAudioContext {
  src: string;
  loop: boolean;
  volume: number;
  autoplay: boolean;
  play(): void;
  stop(): void;
  pause(): void;
  seek?(position: number): void;
  onPlay(callback: () => void): void;
  onPause(callback: () => void): void;
  onStop(callback: () => void): void;
  onEnded(callback: () => void): void;
  onError(callback: (err: unknown) => void): void;
  destroy?(): void;
}

export interface TTRewardedVideoAd {
  load(): Promise<void>;
  show(): Promise<void>;
  onClose(callback: (res?: { isEnded?: boolean; count?: number }) => void): void;
  onError(callback: (err: unknown) => void): void;
  offClose?(callback: (res?: { isEnded?: boolean; count?: number }) => void): void;
}

export interface TTAPI {
  createCanvas(): PlatformCanvasLike;
  getSystemInfoSync(): TTSystemInfo;
  onTouchStart(cb: (e: TTTouchEvent) => void): void;
  onTouchMove(cb: (e: TTTouchEvent) => void): void;
  onTouchEnd(cb: (e: TTTouchEvent) => void): void;
  onTouchCancel(cb: (e: TTTouchEvent) => void): void;
  setStorageSync(key: string, data: unknown): void;
  getStorageSync(key: string): unknown;
  removeStorageSync(key: string): void;
  createInnerAudioContext(): TTInnerAudioContext;
  createRewardedVideoAd(opts: { adUnitId: string }): TTRewardedVideoAd;
  showShareMenu(opts?: { menus?: string[]; withShareTicket?: boolean }): void;
  /** 主动触发分享（右上角菜单之外；阶段 2 不用，声明备用） */
  shareAppMessage?(opts: { title: string; imageUrl?: string }): void;
  /** 注册「右上角菜单 → 分享」的内容回调：返回值即分享卡标题 */
  onShareAppMessage?(cb: (options?: unknown) => { title: string; imageUrl?: string }): void;
  getAccountOpenId(opts: { code: string; success?: (res: { openId: string }) => void; fail?: (err: unknown) => void }): void;
  login(opts: { success?: (res: { code: string }) => void; fail?: (err: unknown) => void }): void;
  onWindowResize?(cb: (res: { windowWidth: number; windowHeight: number }) => void): void;
  offWindowResize?(cb: (res: { windowWidth: number; windowHeight: number }) => void): void;
  vibrate?(opts?: { type?: 'heavy' | 'medium' | 'light' }): void;
  getPerformance?(): { now(): number };
}

/** tt 容器里的 canvas（结构上与浏览器 canvas 兼容，但缺 DOM 能力） */
export interface PlatformCanvasLike {
  width: number;
  height: number;
  getContext(contextId: string, options?: unknown): unknown;
  addEventListener?: (type: string, listener: (event: unknown) => void, options?: unknown) => void;
  removeEventListener?: (type: string, listener: (event: unknown) => void, options?: unknown) => void;
}

declare global {
  // eslint-disable-next-line no-var
  var tt: TTAPI | undefined;
}

export {};
