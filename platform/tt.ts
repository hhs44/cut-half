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
  ScreenSize,
  TouchHandler,
} from './types';
import type { TTTouchEvent } from './tt-api';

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

export class TtPlatform implements Platform {
  readonly kind = 'tt' as const;
  readonly fitMode: FitMode = 'width';

  private _screen: ScreenSize;
  private _canvas: PlatformCanvas | null = null;
  private readonly touchHandlers: {
    start: TouchHandler[];
    move: TouchHandler[];
    end: TouchHandler[];
  } = { start: [], move: [], end: [] };

  constructor() {
    const info = ttApi().getSystemInfoSync();
    this._screen = {
      width: info.windowWidth,
      height: info.windowHeight,
      pixelRatio: info.pixelRatio || 1,
    };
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
        this._screen = {
          width: res.windowWidth,
          height: res.windowHeight,
          pixelRatio: ttApi().getSystemInfoSync().pixelRatio || this._screen.pixelRatio,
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
    const raf = globalThis.requestAnimationFrame;
    if (typeof raf === 'function') return raf(cb);
    // 兜底：容器里没有 rAF 时用 16ms 定时器模拟（帧率会掉，但不至于黑屏）
    return this.setTimeout(() => cb(this.now()), 16) as unknown as number;
  }

  cancelAnimationFrame(id: number): void {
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
