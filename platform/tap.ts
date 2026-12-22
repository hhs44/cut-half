/**
 * TapTap 平台适配层（H5 / WebView 宿主路线）。
 *
 * ## 为什么是「薄适配层」
 *
 * 探针实测（docs/taptap/probe/browser-baseline.json + 人工在 TapTap 宿主跑的报告）
 * 表明：TapTap 的 **H5 宿主是类 WebView** —— DOM / canvas / WebGL / WebAudio /
 * localStorage 都照常给。所以我们**不重写渲染与交互**，只把「和抖音容器不同」的那
 * 几处差异收敛到这一层：
 *
 *   - 存储：localStorage 在部分宿主策略下被禁 → 降级为内存存档（并置降级标记）；
 *   - 广告：TapTap 官方接口是 `tap.createRewardedVideoAd`（不是 tt.*）→
 *     这里给出**唯一**的注入点，E 线那个 mock 广告位将来在这里接真 SDK；
 *   - 分享 / 震动 / 返回键：`tap.*` 有就优先用，没有就降级（复制到剪贴板等）。
 *
 * ## 边界
 *
 * - 本文件**不 import pixi.js**（与其它平台层一致）；
 * - 本文件**不含玩法逻辑**；
 * - 抖音线（`platform/tt.ts`）不受影响，两条线并存。
 *
 * 详细结论与实测数据见 docs/taptap/适配结论.md。
 */

import { BrowserPlatform } from './browser';
import type {
  AudioHandle,
  FitMode,
  Platform,
  PlatformCanvas,
  SafeInsets,
  ScreenSize,
  TouchHandler,
} from './types';

/* ------------------------------------------------------------------ 类型 */

/** TapTap 宿主注入的全局对象（官方口径：`window.tap`）里我们用到的部分 */
export interface TapRewardedVideoAdInstance {
  show?(): Promise<void> | void;
  load?(): Promise<void> | void;
  onClose?(cb: (res?: { isEnded?: boolean }) => void): void;
  onError?(cb: (err: unknown) => void): void;
  onLoad?(cb: () => void): void;
  destroy?(): void;
}

export interface TapGlobal {
  createRewardedVideoAd?(opts?: { adUnitId?: string }): TapRewardedVideoAdInstance;
  getSystemInfoSync?(): {
    windowWidth?: number;
    windowHeight?: number;
    pixelRatio?: number;
    platform?: string;
    safeArea?: { top: number; bottom: number; left: number; right: number };
  };
  shareAppMessage?(opts: { title: string; imageUrl?: string }): void;
  vibrateShort?(opts?: { type?: 'light' | 'medium' | 'heavy' }): void;
  vibrateLong?(opts?: {}): void;
  onWindowResize?(cb: (res: { windowWidth: number; windowHeight: number }) => void): void;
  getPerformance?(): { now(): number };
  [k: string]: unknown;
}

/* --------------------------------------------------------- 宿主识别 */

/** 当前是否跑在 TapTap 宿主里（`window.tap` 存在即认为是） */
export function isTapRuntime(): boolean {
  const t = (globalThis as { tap?: TapGlobal }).tap;
  return !!t && typeof t === 'object';
}

function tapApi(): TapGlobal | null {
  const t = (globalThis as { tap?: TapGlobal }).tap;
  return t && typeof t === 'object' ? t : null;
}

/* ------------------------------------------------------- 存储降级 */

/**
 * 内存存储 —— localStorage 不可用时的降级档。
 * 注意：**刷新即丢**（宿主策略所致），UI 层需要提示玩家。
 */
export class MemoryStorage {
  private readonly map = new Map<string, string>();

  read(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null;
  }

  write(key: string, value: string): void {
    this.map.set(key, value);
  }

  remove(key: string): void {
    this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }
}

/** localStorage 真能用吗？（写 → 读 → 删往返） */
export function probeLocalStorage(): { usable: boolean; reason: string } {
  try {
    const ls = globalThis.localStorage;
    if (!ls) return { usable: false, reason: '没有 localStorage 对象' };
    const k = '__cut_half_tap_probe__';
    ls.setItem(k, '1');
    const v = ls.getItem(k);
    ls.removeItem(k);
    return v === '1'
      ? { usable: true, reason: 'localStorage 读写正常' }
      : { usable: false, reason: 'localStorage 读回不一致（宿主隐私策略可能吞掉写入）' };
  } catch (err) {
    return { usable: false, reason: `访问 localStorage 抛错：${String(err)}` };
  }
}

/* ----------------------------------------------------------- 广告 */

/** 激励视频的结果（E 线 mock 广告位与真 SDK 用同一套口径） */
export type TapAdStatus = 'completed' | 'skipped' | 'error' | 'unavailable';

export interface TapAdResult {
  status: TapAdStatus;
  /** 错误码（TapTap 的 errCode：iOS 是字符串，别的端是数字） */
  code?: string | number;
  message?: string;
}

/**
 * 激励视频适配器（统一口径）。
 * 真 SDK（tap.createRewardedVideoAd）与 E 线 mock 都实现这一套，
 * render 层只认这个接口 → 换实现不改玩法。
 */
export interface TapRewardedAd {
  /** 展示广告；返回是否完整看完（只有 completed 才发奖励） */
  show(): Promise<TapAdResult>;
}

/**
 * 广告提供者（注入点）。
 * 默认走 TapTap 官方 `tap.createRewardedVideoAd`；
 * E 线将来把 mock 广告位注册进来即可覆盖（宿主没广告能力时用 mock 兜底）。
 */
export interface TapAdProvider {
  createRewardedAd(): TapRewardedAd | null;
}

let adProvider: TapAdProvider | null = null;

/** 注册/替换激励视频提供者（E 线 mock 广告位的接入点） */
export function setTapAdProvider(provider: TapAdProvider | null): void {
  adProvider = provider;
}

/** 取当前广告提供者（没注册就是 null） */
export function getTapAdProvider(): TapAdProvider | null {
  return adProvider;
}

/** TapTap 官方错误码取法：iOS 是字符串，其它端是数字 → 统一转 number */
export function normalizeAdErrorCode(err: unknown): string | number | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const e = err as { errCode?: unknown; errno?: unknown };
  const raw = e.errCode !== undefined ? e.errCode : e.errno;
  if (raw === undefined || raw === null) return undefined;
  const n = Number(raw);
  return Number.isNaN(n) ? (raw as string) : n;
}

/** 用 TapTap 官方 API 造一个激励视频适配器；宿主没有该 API 时返回 null */
export function createTapRewardedAd(): TapRewardedAd | null {
  const tap = tapApi();
  if (!tap || typeof tap.createRewardedVideoAd !== 'function') return null;
  try {
    // H5 路线官方允许不传广告位 ID（引擎路线才必须传）
    const inst = tap.createRewardedVideoAd({});
    if (!inst) return null;
    return {
      show(): Promise<TapAdResult> {
        return new Promise<TapAdResult>((resolve) => {
          let settled = false;
          const done = (r: TapAdResult): void => {
            if (settled) return;
            settled = true;
            resolve(r);
          };
          try {
            inst.onClose?.((res) => {
              const ended = !!(res && res.isEnded);
              done(
                ended
                  ? { status: 'completed' }
                  : { status: 'skipped', message: '用户中途关闭' },
              );
            });
            inst.onError?.((err) => {
              done({
                status: 'error',
                code: normalizeAdErrorCode(err),
                message: String((err as { errMsg?: string })?.errMsg ?? err),
              });
            });
            const p = inst.show?.();
            if (p && typeof (p as Promise<void>).catch === 'function') {
              (p as Promise<void>).catch((err: unknown) => {
                done({
                  status: 'error',
                  code: normalizeAdErrorCode(err),
                  message: String(err),
                });
              });
            }
            // 兜底：10 秒没有任何回调 → 当作失败（绝不能把玩家卡死在广告流程里）
            setTimeout(() => {
              done({ status: 'error', message: '10 秒内没有 onClose/onError 回调' });
            }, 10000);
          } catch (err) {
            done({ status: 'error', message: String(err) });
          }
        });
      },
    };
  } catch {
    return null;
  }
}

/** 兜底提供者：宿主没有 tap 广告 API 时返回 null（调用方降级到 mock） */
const defaultAdProvider: TapAdProvider = {
  createRewardedAd(): TapRewardedAd | null {
    return createTapRewardedAd();
  },
};

/* ------------------------------------------------------- 能力矩阵 */

/** 平台层探测到的能力（供 UI 决定是否提示玩家 / 是否走降级） */
export interface TapCapabilities {
  /** 宿主是不是 TapTap（window.tap 存在） */
  inTapHost: boolean;
  /** localStorage 可用（false → 内存存档） */
  localStorage: boolean;
  /** localStorage 不可用的原因 */
  localStorageReason: string;
  /** 激励视频真 SDK 可用 */
  rewardedAd: boolean;
  /** 分享 API 可用 */
  share: boolean;
  /** 震动 API 可用 */
  vibrate: boolean;
  /** 屏幕安全区（TapTap getSystemInfoSync 未必给） */
  safeArea: boolean;
}

export function probeTapCapabilities(): TapCapabilities {
  const tap = tapApi();
  const ls = probeLocalStorage();
  return {
    inTapHost: isTapRuntime(),
    localStorage: ls.usable,
    localStorageReason: ls.reason,
    rewardedAd: !!(tap && typeof tap.createRewardedVideoAd === 'function'),
    share: !!(
      tap &&
      (typeof tap.shareAppMessage === 'function' || typeof tap.showShareMenu === 'function')
    ),
    vibrate: !!(
      tap && (typeof tap.vibrateShort === 'function' || typeof tap.vibrateLong === 'function')
    ),
    safeArea: !!(tap && typeof tap.getSystemInfoSync === 'function'),
  };
}

/* ------------------------------------------------------- 平台适配层 */

/**
 * TapTap 平台适配层。
 *
 * 以「浏览器适配层」为底（H5 宿主是类 WebView，DOM / Pointer Events 都有），
 * 只覆盖三处：存储（可能降级）、屏幕尺寸（用 tap.getSystemInfoSync 校准）、
 * 以及额外暴露的广告 / 分享 / 震动能力。
 *
 * 之所以不用继承：`BrowserPlatform.kind` 是字面量类型 'browser'，
 * 继承改不了 —— 这里用组合（内部持有一个 BrowserPlatform）实现 Platform。
 */
export class TapPlatform implements Platform {
  readonly kind = 'tap' as const;
  readonly fitMode: FitMode = 'width';

  /** 探测到的能力（构造时定死；换宿主状态要重建） */
  readonly capabilities: TapCapabilities;

  private readonly inner: import('./browser').BrowserPlatform;
  private readonly _screen: ScreenSize;

  constructor(options: { fitMode?: FitMode } = {}) {
    this.inner = new BrowserPlatform(options.fitMode ?? 'width');
    this.capabilities = probeTapCapabilities();

    /* 屏幕尺寸：优先用宿主的 getSystemInfoSync（与抖音口径一致），退回 window */
    const tap = tapApi();
    const info = tap && typeof tap.getSystemInfoSync === 'function' ? safeInfo(tap) : null;
    const width = info?.windowWidth ?? globalThis.innerWidth ?? 720;
    const height = info?.windowHeight ?? globalThis.innerHeight ?? 1280;
    const dpr = info?.pixelRatio ?? globalThis.devicePixelRatio ?? 1;
    this._screen = {
      width,
      height,
      pixelRatio: dpr,
      safeArea: info?.safeArea ? safeInsetsOf(info) : undefined,
    };
  }

  get screen(): ScreenSize {
    return this._screen;
  }

  createCanvas(): PlatformCanvas {
    return this.inner.createCanvas();
  }

  onTouchStart(handler: TouchHandler): void {
    this.inner.onTouchStart(handler);
  }

  onTouchMove(handler: TouchHandler): void {
    this.inner.onTouchMove(handler);
  }

  onTouchEnd(handler: TouchHandler): void {
    this.inner.onTouchEnd(handler);
  }

  onResize(handler: (size: ScreenSize) => void): void {
    this.inner.onResize(handler);
  }

  now(): number {
    const tap = tapApi();
    const perf = tap && typeof tap.getPerformance === 'function' ? tap.getPerformance() : null;
    return perf ? perf.now() : performance.now();
  }

  requestAnimationFrame(cb: (timestamp: number) => void): number {
    return this.inner.requestAnimationFrame(cb);
  }

  cancelAnimationFrame(id: number): void {
    this.inner.cancelAnimationFrame(id);
  }

  setTimeout(cb: () => void, ms: number): number {
    return this.inner.setTimeout(cb, ms);
  }

  clearTimeout(id: number): void {
    this.inner.clearTimeout(id);
  }

  /**
   * 存储：localStorage 可用就用它；不可用 → **内存存档**（刷新即丢）。
   * `capabilities.localStorage === false` 时 UI 需要提示玩家「进度不会保存」。
   */
  readonly storage = (() => {
    const ls = probeLocalStorage();
    const fallback = ls.usable ? null : new MemoryStorage();
    return {
      read(key: string): string | null {
        if (fallback) return fallback.read(key);
        try {
          return globalThis.localStorage?.getItem(key) ?? null;
        } catch {
          return null;
        }
      },
      write(key: string, value: string): void {
        if (fallback) {
          fallback.write(key, value);
          return;
        }
        try {
          globalThis.localStorage?.setItem(key, value);
        } catch {
          /* 宿主策略变化时的静默降级 */
        }
      },
    };
  })();

  createAudio(src: string, options: { loop?: boolean; volume?: number } = {}): AudioHandle | null {
    return this.inner.createAudio(src, options);
  }

  /* -------------------------------------------------- TapTap 专属能力 */

  /**
   * 激励视频适配器：优先用注入的提供者（E 线 mock 广告位），
   * 没有注入就用 TapTap 官方 `tap.createRewardedVideoAd`；都没有 → null（调用方走 mock）。
   */
  createRewardedAd(): TapRewardedAd | null {
    const provider = adProvider ?? defaultAdProvider;
    return provider.createRewardedAd();
  }

  /** 分享（有 tap.shareAppMessage 就用；没有 → false，调用方降级到复制战绩） */
  share(title: string, imageUrl?: string): boolean {
    const tap = tapApi();
    if (!tap || typeof tap.shareAppMessage !== 'function') return false;
    try {
      tap.shareAppMessage(imageUrl ? { title, imageUrl } : { title });
      return true;
    } catch {
      return false;
    }
  }

  /** 震动（有 tap.vibrateShort / vibrateLong 就用；没有 → false） */
  vibrate(kind: 'short' | 'long' = 'short'): boolean {
    const tap = tapApi();
    if (!tap) return false;
    try {
      if (kind === 'long' && typeof tap.vibrateLong === 'function') {
        tap.vibrateLong();
        return true;
      }
      if (typeof tap.vibrateShort === 'function') {
        tap.vibrateShort({ type: 'light' });
        return true;
      }
    } catch {
      /* ignore */
    }
    return false;
  }
}

/* ------------------------------------------------------------ 内部工具 */

/** 安全地取宿主系统信息（宿主 API 可能抛错） */
function safeInfo(tap: TapGlobal): {
  windowWidth?: number;
  windowHeight?: number;
  pixelRatio?: number;
  platform?: string;
  safeArea?: { top: number; bottom: number; left: number; right: number };
} | null {
  try {
    return tap.getSystemInfoSync?.() ?? null;
  } catch {
    return null;
  }
}

/**
 * 把宿主的 safeArea（矩形边缘坐标）换算成「距四边的留白」。
 * 与 platform/tt.ts 的 safeInsetsOf 同一口径。
 */
function safeInsetsOf(info: {
  windowWidth?: number;
  windowHeight?: number;
  safeArea?: { top: number; bottom: number; left: number; right: number };
}): SafeInsets | undefined {
  const sa = info.safeArea;
  const w = info.windowWidth;
  const h = info.windowHeight;
  if (!sa || typeof w !== 'number' || typeof h !== 'number') return undefined;
  const nums = [sa.top, sa.bottom, sa.left, sa.right];
  if (!nums.every((v) => typeof v === 'number' && Number.isFinite(v))) return undefined;
  return {
    top: Math.max(0, sa.top),
    bottom: Math.max(0, h - sa.bottom),
    left: Math.max(0, sa.left),
    right: Math.max(0, w - sa.right),
  };
}
