/**
 * 抖音小游戏（`tt`）平台适配层。
 *
 * 只做环境差异抹平，不含玩法逻辑。
 *
 * ⚠️ 本文件里的每一条 `tt.*` 调用都可能是「未验证」的 ——
 *    见 docs/spike/tt-container-report.md 的逐条实测表。
 */

import type {
  AudioHandle,
  FitMode,
  Platform,
  PlatformCanvas,
  SafeInsets,
  ScreenSize,
  TouchHandler,
} from './types';
import type { TTSystemInfo, TTTouchEvent } from './tt-api';
import { resolvePerfProfile, TT_PERF_SWITCH, type PerfLevel, type PerfProfile } from './tt-perf';

function ttApi(): NonNullable<typeof globalThis.tt> {
  const api = globalThis.tt;
  if (!api) {
    throw new Error('当前环境没有 tt API —— 这不是抖音小游戏容器');
  }
  return api;
}

/** 取触摸坐标（tt 的事件里 clientX/clientY 是逻辑像素） */
function firstTouch(e: TTTouchEvent): { x: number; y: number } | null {
  const t = e.changedTouches?.[0] ?? e.touches?.[0];
  if (!t) return null;
  return { x: t.clientX, y: t.clientY };
}

/**
 * tt 的 `safeArea` 是**矩形边缘**（{top,left,right,bottom} 为安全区四条边的坐标，
 * 逻辑像素），不是内边距 —— ScreenSize.safeArea 要的是「距屏幕四边该留多少」，
 * 这里做换算：inset = 屏幕边 − 矩形边（越靠里的边，留白越大）。
 * 缺省 / 非法 / 算出负值（容器给了全屏矩形就是 0）一律返回安全的 0 内边距以外的
 * undefined，由消费方按「无安全区信息」处理。
 */
function safeInsetsOf(info: TTSystemInfo): SafeInsets | undefined {
  const sa = info.safeArea;
  if (!sa) return undefined;
  const [top, bottom, left, right] = [sa.top, sa.bottom, sa.left, sa.right];
  if (![top, bottom, left, right].every((v) => typeof v === 'number' && Number.isFinite(v))) {
    return undefined;
  }
  const w = info.windowWidth;
  const h = info.windowHeight;
  const insets = {
    top: Math.max(0, top),
    bottom: Math.max(0, h - bottom),
    left: Math.max(0, left),
    right: Math.max(0, w - right),
  };
  // 全屏矩形（无刘海容器）给全 0，正常返回
  return insets;
}

export interface TtPlatformOptions {
  /** 性能降级档位（默认取全局开关 `TT_PERF_SWITCH`；测试用参数覆盖） */
  perf?: PerfLevel;
}

export class TtPlatform implements Platform {
  readonly kind = 'tt' as const;
  readonly fitMode: FitMode = 'width';

  /** 降级档位（构造时定死；换档要重建平台） */
  readonly perfLevel: PerfLevel;
  /** 解析后的降级参数（dprCap / fpsCap；进调试钩子与日志） */
  readonly perf: PerfProfile;

  private _screen: ScreenSize;
  private _canvas: PlatformCanvas | null = null;
  private readonly touchHandlers: {
    start: TouchHandler[];
    move: TouchHandler[];
    end: TouchHandler[];
  } = { start: [], move: [], end: [] };

  /** fpsCap 生效时 rAF 走定时器路径，这里记下哪些 id 是定时器（cancel 才能找对门） */
  private readonly _timerFrameIds = new Set<number>();

  constructor(options: TtPlatformOptions = {}) {
    const info = ttApi().getSystemInfoSync();
    this.perfLevel = options.perf ?? TT_PERF_SWITCH;
    this.perf = resolvePerfProfile(this.perfLevel, {
      platform: info.platform,
      benchmarkLevel: info.benchmarkLevel,
    });
    // dprCap：上屏 canvas 的 DPR 封顶。screen.pixelRatio 同步取封顶值，
    // 渲染层（canvas 尺寸 / 触摸坐标换算都用同一个值）不需要任何改动。
    const dpr = info.pixelRatio || 1;
    const effectiveDpr =
      this.perf.dprCap > 0 ? Math.max(1, Math.min(dpr, this.perf.dprCap)) : dpr;
    this._screen = {
      width: info.windowWidth,
      height: info.windowHeight,
      pixelRatio: effectiveDpr,
      safeArea: safeInsetsOf(info),
    };
    if (this.perf.dprCap > 0 || this.perf.fpsCap > 0) {
      console.warn(`[cut-half] 性能降级已启用（${this.perfLevel}）：${this.perf.reason}`);
    }
  }

  get screen(): ScreenSize {
    return this._screen;
  }

  /**
   * `tt.createCanvas()` 的**第一次**调用返回上屏 canvas（会被显示在屏幕上），
   * 之后的调用返回离屏 canvas。
   * 所以主 canvas 必须在任何其它 canvas 创建之前拿到 —— 见 createCanvas 的调用顺序。
   */
  createCanvas(): PlatformCanvas {
    if (this._canvas) return this._canvas;
    const canvas = ttApi().createCanvas() as unknown as PlatformCanvas;
    // 容器里 canvas 的宽高是物理像素
    canvas.width = Math.round(this._screen.width * this._screen.pixelRatio);
    canvas.height = Math.round(this._screen.height * this._screen.pixelRatio);
    // tt 的 canvas 没有 style 对象 —— Pixi 的 EventSystem 会往上面写 cursor 而崩
    if (!canvas.style) {
      (canvas as { style?: unknown }).style = {};
    }
    this._canvas = canvas;
    this._bindTouch();
    return canvas;
  }

  private _bindTouch(): void {
    const api = ttApi();
    api.onTouchStart((e) => {
      const p = firstTouch(e);
      if (!p) return;
      for (const h of this.touchHandlers.start) h(p.x, p.y);
    });
    api.onTouchMove((e) => {
      const p = firstTouch(e);
      if (!p) return;
      for (const h of this.touchHandlers.move) h(p.x, p.y);
    });
    api.onTouchEnd((e) => {
      const p = firstTouch(e);
      for (const h of this.touchHandlers.end) h(p ? p.x : 0, p ? p.y : 0);
    });
    if (typeof api.onTouchCancel === 'function') {
      api.onTouchCancel((e) => {
        const p = firstTouch(e);
        for (const h of this.touchHandlers.end) h(p ? p.x : 0, p ? p.y : 0);
      });
    }
    if (typeof api.onWindowResize === 'function') {
      api.onWindowResize((res) => {
        // pixelRatio / safeArea 以 resize 后的最新系统信息为准（同一处也套 dprCap）
        const info = ttApi().getSystemInfoSync();
        const dpr = info.pixelRatio || this._screen.pixelRatio;
        this._screen = {
          width: res.windowWidth,
          height: res.windowHeight,
          pixelRatio:
            this.perf.dprCap > 0 ? Math.max(1, Math.min(dpr, this.perf.dprCap)) : dpr,
          safeArea: safeInsetsOf(info) ?? this._screen.safeArea,
        };
        for (const cb of this.resizeHandlers) cb(this._screen);
      });
    }
  }

  private readonly resizeHandlers: Array<(size: ScreenSize) => void> = [];

  onTouchStart(handler: TouchHandler): void {
    this.touchHandlers.start.push(handler);
  }

  onTouchMove(handler: TouchHandler): void {
    this.touchHandlers.move.push(handler);
  }

  onTouchEnd(handler: TouchHandler): void {
    this.touchHandlers.end.push(handler);
  }

  onResize(handler: (size: ScreenSize) => void): void {
    this.resizeHandlers.push(handler);
  }

  now(): number {
    const perf = globalThis.tt?.getPerformance?.();
    if (perf) return perf.now();
    return Date.now();
  }

  requestAnimationFrame(cb: (timestamp: number) => void): number {
    // fpsCap 生效（低端降级档）：rAF 改走定时器，按 1000/fpsCap 的间隔出帧。
    // 定时器路径的 id 记进 _timerFrameIds，cancel 才能路由到 clearTimeout。
    const capMs = this.perf.fpsCap > 0 ? Math.round(1000 / this.perf.fpsCap) : 0;
    if (capMs > 0) {
      const id = this.setTimeout(() => {
        this._timerFrameIds.delete(id);
        cb(this.now());
      }, Math.max(1, capMs)) as unknown as number;
      this._timerFrameIds.add(id);
      return id;
    }
    const raf = globalThis.requestAnimationFrame;
    if (typeof raf === 'function') return raf(cb);
    // 兜底：容器里没有 rAF 时用 16ms 定时器模拟（帧率会掉，但不至于黑屏）
    return this.setTimeout(() => cb(this.now()), 16) as unknown as number;
  }

  cancelAnimationFrame(id: number): void {
    if (this._timerFrameIds.has(id)) {
      this._timerFrameIds.delete(id);
      this.clearTimeout(id);
      return;
    }
    const caf = globalThis.cancelAnimationFrame;
    if (typeof caf === 'function') {
      caf(id);
      return;
    }
    this.clearTimeout(id);
  }

  setTimeout(cb: () => void, ms: number): number {
    return globalThis.setTimeout(cb, ms) as unknown as number;
  }

  clearTimeout(id: number): void {
    globalThis.clearTimeout(id);
  }

  readonly storage = {
    read(key: string): string | null {
      try {
        const v = ttApi().getStorageSync(key);
        return v === undefined || v === null || v === '' ? null : String(v);
      } catch {
        return null;
      }
    },
    write(key: string, value: string): void {
      try {
        ttApi().setStorageSync(key, value);
      } catch {
        /* 存储不可用时静默降级 */
      }
    },
  };

  createAudio(src: string, options: { loop?: boolean; volume?: number } = {}): AudioHandle | null {
    const api = globalThis.tt;
    if (!api || typeof api.createInnerAudioContext !== 'function') return null;
    try {
      const ctx = api.createInnerAudioContext();
      ctx.src = src;
      ctx.loop = options.loop ?? false;
      ctx.volume = options.volume ?? 1;
      return {
        play: () => ctx.play(),
        stop: () => ctx.stop(),
        setVolume: (v: number) => {
          ctx.volume = Math.max(0, Math.min(1, v));
        },
        destroy: () => ctx.destroy?.(),
      };
    } catch {
      return null;
    }
  }
}
