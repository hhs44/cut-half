/**
 * 浏览器平台适配层（手感原型用）。
 *
 * 浏览器与 tt 容器的差异：
 *   - 画布：DOM `<canvas>` vs `tt.createCanvas()`
 *   - 触摸：pointer 事件 vs `tt.onTouchStart/Move/End`
 *   - 尺寸：window.innerWidth vs `tt.getSystemInfoSync().windowWidth`
 */

import type {
  AudioHandle,
  FitMode,
  Platform,
  PlatformCanvas,
  ScreenSize,
  TouchHandler,
} from './types';

function readSize(): ScreenSize {
  const width = globalThis.innerWidth || 720;
  const height = globalThis.innerHeight || 1280;
  const pixelRatio = globalThis.devicePixelRatio || 1;
  return { width, height, pixelRatio };
}

export class BrowserPlatform implements Platform {
  readonly kind = 'browser' as const;
  readonly fitMode: FitMode;

  private _screen: ScreenSize = readSize();
  private _canvas: PlatformCanvas | null = null;
  private readonly startHandlers: TouchHandler[] = [];
  private readonly moveHandlers: TouchHandler[] = [];
  private readonly endHandlers: TouchHandler[] = [];
  private readonly resizeHandlers: Array<(size: ScreenSize) => void> = [];
  private readonly cleanups: Array<() => void> = [];

  constructor(fitMode: FitMode = 'contain') {
    this.fitMode = fitMode;
  }

  get screen(): ScreenSize {
    return this._screen;
  }

  createCanvas(): PlatformCanvas {
    if (this._canvas) return this._canvas;
    const dom = document.createElement('canvas');
    dom.id = 'game-canvas';
    dom.style.width = `${this._screen.width}px`;
    dom.style.height = `${this._screen.height}px`;
    document.body.appendChild(dom);
    this._canvas = dom as unknown as PlatformCanvas;

    const toLocal = (clientX: number, clientY: number) => {
      const rect = dom.getBoundingClientRect();
      return { x: clientX - rect.left, y: clientY - rect.top };
    };

    const onDown = (e: PointerEvent) => {
      const p = toLocal(e.clientX, e.clientY);
      for (const h of this.startHandlers) h(p.x, p.y);
    };
    const onMove = (e: PointerEvent) => {
      const p = toLocal(e.clientX, e.clientY);
      for (const h of this.moveHandlers) h(p.x, p.y);
    };
    const onUp = (e: PointerEvent) => {
      const p = toLocal(e.clientX, e.clientY);
      for (const h of this.endHandlers) h(p.x, p.y);
    };

    dom.addEventListener('pointerdown', onDown);
    globalThis.addEventListener('pointermove', onMove);
    globalThis.addEventListener('pointerup', onUp);
    globalThis.addEventListener('pointercancel', onUp);
    this.cleanups.push(() => {
      dom.removeEventListener('pointerdown', onDown);
      globalThis.removeEventListener('pointermove', onMove);
      globalThis.removeEventListener('pointerup', onUp);
      globalThis.removeEventListener('pointercancel', onUp);
    });

    const onResize = () => {
      this._screen = readSize();
      dom.style.width = `${this._screen.width}px`;
      dom.style.height = `${this._screen.height}px`;
      for (const cb of this.resizeHandlers) cb(this._screen);
    };
    globalThis.addEventListener('resize', onResize);
    this.cleanups.push(() => globalThis.removeEventListener('resize', onResize));

    return this._canvas;
  }

  onTouchStart(handler: TouchHandler): void {
    this.startHandlers.push(handler);
  }

  onTouchMove(handler: TouchHandler): void {
    this.moveHandlers.push(handler);
  }

  onTouchEnd(handler: TouchHandler): void {
    this.endHandlers.push(handler);
  }

  onResize(handler: (size: ScreenSize) => void): void {
    this.resizeHandlers.push(handler);
  }

  now(): number {
    return performance.now();
  }

  requestAnimationFrame(cb: (timestamp: number) => void): number {
    return globalThis.requestAnimationFrame(cb);
  }

  cancelAnimationFrame(id: number): void {
    globalThis.cancelAnimationFrame(id);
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
        return globalThis.localStorage?.getItem(key) ?? null;
      } catch {
        return null;
      }
    },
    write(key: string, value: string): void {
      try {
        globalThis.localStorage?.setItem(key, value);
      } catch {
        /* 隐私模式等场景静默降级 */
      }
    },
  };

  createAudio(src: string, options: { loop?: boolean; volume?: number } = {}): AudioHandle | null {
    try {
      const el = new Audio(src);
      el.loop = options.loop ?? false;
      el.volume = options.volume ?? 1;
      el.preload = 'auto';
      return {
        play: () => {
          void el.play().catch(() => undefined);
        },
        stop: () => {
          el.pause();
          el.currentTime = 0;
        },
        setVolume: (v: number) => {
          el.volume = Math.max(0, Math.min(1, v));
        },
        destroy: () => {
          el.pause();
        },
      };
    } catch {
      return null;
    }
  }

  destroy(): void {
    for (const fn of this.cleanups) fn();
    this.cleanups.length = 0;
  }
}
