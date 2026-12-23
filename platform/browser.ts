/**
 * 浏览器平台适配层（手感原型用）。
 *
 * 浏览器与 tt 容器的差异：
 *   - 画布：DOM `<canvas>` vs `tt.createCanvas()`
 *   - 触摸：pointer 事件 vs `tt.onTouchStart/Move/End`
 *   - 尺寸：window.innerWidth vs `tt.getSystemInfoSync().windowWidth`
 *
 * —— 移动端触摸的三处关键处理（阶段 2 P0：手机上「划不动」）——
 *
 *   1. **别让浏览器把手势判成滚动**：`touch-action: none` 打在**画布元素自身**
 *      （内联样式，最稳：不依赖样式表是否被缓存 / 被宿主 UA 样式表覆盖），
 *      并且用**非 passive** 的 touchstart / touchmove 监听器 `preventDefault()`。
 *      只要浏览器开始滚动，它就会发 `pointercancel` 把指针流收走 —— 这一笔
 *      只剩 1~2 个采样点 → core 判「误触」→ **划了没反应（像卡死）**。
 *   2. **合并事件要展开**：手机浏览器把一串 pointermove 合并成一个事件，
 *      中间的点只在 `event.getCoalescedEvents()` 里；不展开的话快速划的
 *      采样点会异常稀疏（点数 / 长度不够 → 同样被判误触）。
 *   3. **pointercancel ≠ pointerup**：被取消的那一笔要**作废**（不出刀、不耗刀），
 *      但也不能把残留点算成一笔，更不能卡在「按着」状态。
 *      手指还在屏幕上（浏览器只是把「指针」收走了）时，改由**触摸流**接着
 *      采点，等 touchend 正常收笔 —— 这样「浏览器收走指针」也不会让玩家划不出刀。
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

/** 恢复等待：指针流被取消后，等触摸流收尾的兜底超时（毫秒） */
const RECOVER_TIMEOUT_MS = 1000;

export class BrowserPlatform implements Platform {
  readonly kind = 'browser' as const;
  readonly fitMode: FitMode;

  private _screen: ScreenSize = readSize();
  private _canvas: PlatformCanvas | null = null;
  private readonly startHandlers: TouchHandler[] = [];
  private readonly moveHandlers: TouchHandler[] = [];
  private readonly endHandlers: TouchHandler[] = [];
  private readonly cancelHandlers: Array<() => void> = [];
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
    // 触摸手势必须留在画布里：touch-action 打在**画布元素自身**（内联样式）
    dom.style.touchAction = 'none';
    dom.style.overscrollBehavior = 'none';
    document.body.appendChild(dom);
    this._canvas = dom as unknown as PlatformCanvas;

    const toLocal = (clientX: number, clientY: number) => {
      const rect = dom.getBoundingClientRect();
      return { x: clientX - rect.left, y: clientY - rect.top };
    };

    /* ---- 手势状态：指针流（pointer 事件）与触摸流（touch 事件）分开跟踪 ---- */
    /** 这一笔由指针流驱动着 */
    let pointerOpen = false;
    /** 指针流被浏览器收走（pointercancel）—— 后续 pointer 事件一律忽略 */
    let pointerDead = false;
    /** 触摸流还活着（touchstart 之后、touchend / touchcancel 之前） */
    let touchOpen = false;
    /** 平台层认为「有一笔在走」 */
    let strokeOpen = false;
    /** 最后一个已知坐标（取消时兜底用） */
    let lastX = 0;
    let lastY = 0;
    /** 最近一次触摸事件的时间戳（用来识别「兼容鼠标事件」） */
    let lastTouchAt = 0;
    /** 恢复等待的兜底定时器 */
    let recoverTimer: number | null = null;

    const emitStart = (x: number, y: number): void => {
      for (const h of this.startHandlers) h(x, y);
    };
    const emitMove = (x: number, y: number): void => {
      for (const h of this.moveHandlers) h(x, y);
    };
    const emitEnd = (x: number, y: number): void => {
      for (const h of this.endHandlers) h(x, y);
    };
    /** 这一笔作废：走取消通道；没有取消通道的平台层退化成正常收笔（旧行为） */
    const emitCancel = (): void => {
      if (this.cancelHandlers.length > 0) {
        for (const h of this.cancelHandlers) h();
        return;
      }
      emitEnd(lastX, lastY);
    };

    const clearRecoverTimer = (): void => {
      if (recoverTimer !== null) {
        this.clearTimeout(recoverTimer);
        recoverTimer = null;
      }
    };

    const beginStroke = (x: number, y: number): void => {
      strokeOpen = true;
      lastX = x;
      lastY = y;
      emitStart(x, y);
    };
    /** 正常收笔：结束这一笔并送去判定 */
    const finishStroke = (x: number, y: number): void => {
      if (!strokeOpen) return;
      strokeOpen = false;
      clearRecoverTimer();
      emitEnd(x, y);
    };
    /** 取消这一笔：作废（不出刀、不耗刀），状态回到「没按着」 */
    const cancelStroke = (): void => {
      if (!strokeOpen) return;
      strokeOpen = false;
      clearRecoverTimer();
      emitCancel();
    };

    /**
     * 展开合并事件：一次 pointermove 里可能塞了多个物理采样点
     * （手机浏览器把一串 move 合并成一个事件）。不展开 → 采样点稀疏 → 误触。
     */
    const coalescedLocalPoints = (e: PointerEvent): Array<{ x: number; y: number }> => {
      const out: Array<{ x: number; y: number }> = [];
      let list: readonly PointerEvent[] = [];
      try {
        const fn = (
          e as PointerEvent & { getCoalescedEvents?: () => readonly PointerEvent[] }
        ).getCoalescedEvents;
        if (typeof fn === 'function') list = fn.call(e) ?? [];
      } catch {
        list = [];
      }
      const push = (clientX: number, clientY: number): void => {
        const p = toLocal(clientX, clientY);
        const last = out[out.length - 1];
        // 去重：同一个物理点不重复入采样（合并列表末尾常与当前事件重复）
        if (last && last.x === p.x && last.y === p.y) return;
        out.push(p);
      };
      for (const c of list) push(c.clientX, c.clientY);
      // 合并列表的末尾通常就是当前事件本身；不在列表里时补上当前点
      const cur = toLocal(e.clientX, e.clientY);
      const last = out[out.length - 1];
      if (!last || last.x !== cur.x || last.y !== cur.y) push(e.clientX, e.clientY);
      return out;
    };

    const onDown = (e: PointerEvent) => {
      // 触摸之后的「兼容鼠标事件」（浏览器在 touchend 之后补发 mousedown/mouseup）
      //   → 当成同一次触摸的一部分，忽略（否则会把刚结束的那一笔打断）
      if (e.pointerType === 'mouse' && lastTouchAt > 0 && this.now() - lastTouchAt < 800) return;
      // 上一笔卡在「进行中」（浏览器把指针流整个吃掉了：既没 pointerup 也没
      //   pointercancel）→ 先作废它再开新的一笔。否则玩家会「划一次之后就卡住」：
      //   后续每一笔的采样都追加到那一笔里，永远凑不成一次有效判定。
      if (strokeOpen) cancelStroke();
      pointerOpen = true;
      pointerDead = false;
      const p = toLocal(e.clientX, e.clientY);
      beginStroke(p.x, p.y);
    };
    const onMove = (e: PointerEvent) => {
      if (!pointerOpen || pointerDead) return;
      for (const p of coalescedLocalPoints(e)) {
        emitMove(p.x, p.y);
        lastX = p.x;
        lastY = p.y;
      }
    };
    const onUp = (e: PointerEvent) => {
      if (!pointerOpen || pointerDead) return;
      pointerOpen = false;
      const p = toLocal(e.clientX, e.clientY);
      lastX = p.x;
      lastY = p.y;
      finishStroke(p.x, p.y);
    };
    /**
     * 浏览器把指针流收走了（手势被判成滚动 / 系统打断）。
     *   - 手指还在屏幕上（触摸流还活着）→ 这一笔**不取消**：改由触摸流接着
     *     采点，等 touchend 正常收笔（浏览器只是收走了「指针」，不是收走了手势）；
     *   - 手指也不在了 → 这一笔作废（不出刀、不耗刀、不卡在「按着」）。
     */
    const onCancel = (e: PointerEvent) => {
      if (!pointerOpen) return;
      pointerOpen = false;
      pointerDead = true;
      const p = toLocal(e.clientX, e.clientY);
      lastX = p.x;
      lastY = p.y;
      if (touchOpen) {
        // 恢复模式：等触摸流收尾；兜底超时后作废（保证不卡在「按着」）
        clearRecoverTimer();
        recoverTimer = this.setTimeout(() => {
          recoverTimer = null;
          if (pointerDead && strokeOpen) {
            pointerDead = false;
            cancelStroke();
          }
        }, RECOVER_TIMEOUT_MS);
        return;
      }
      pointerDead = false;
      cancelStroke();
    };

    /* ---- 触摸流：阻止浏览器把手势判成滚动（关键！） ---- */
    const onTouchStart = (e: TouchEvent) => {
      // 非 passive + preventDefault：浏览器不会开始滚动 → 不会发 pointercancel
      e.preventDefault();
      lastTouchAt = this.now();
      touchOpen = true;
    };
    const onTouchMove = (e: TouchEvent) => {
      e.preventDefault();
      lastTouchAt = this.now();
      // 只在「指针流已被收走」时接管（正常情况由 pointermove 驱动，避免重复采样）
      if (!pointerDead || !strokeOpen) return;
      const t = e.changedTouches[0] ?? e.touches[0];
      if (!t) return;
      const p = toLocal(t.clientX, t.clientY);
      emitMove(p.x, p.y);
      lastX = p.x;
      lastY = p.y;
    };
    const onTouchEnd = (e: TouchEvent) => {
      e.preventDefault();
      lastTouchAt = this.now();
      touchOpen = false;
      if (!pointerDead || !strokeOpen) return;
      pointerDead = false;
      const t = e.changedTouches[0] ?? e.touches[0];
      const p = t ? toLocal(t.clientX, t.clientY) : { x: lastX, y: lastY };
      lastX = p.x;
      lastY = p.y;
      finishStroke(p.x, p.y);
    };
    const onTouchCancel = (e: TouchEvent) => {
      e.preventDefault();
      lastTouchAt = this.now();
      touchOpen = false;
      if (!pointerDead || !strokeOpen) return;
      pointerDead = false;
      cancelStroke();
    };

    dom.addEventListener('pointerdown', onDown);
    globalThis.addEventListener('pointermove', onMove);
    globalThis.addEventListener('pointerup', onUp);
    globalThis.addEventListener('pointercancel', onCancel);
    // 触摸事件必须**非 passive**，否则 preventDefault 无效（浏览器照样滚动 → 照样取消指针）
    dom.addEventListener('touchstart', onTouchStart as EventListener, { passive: false });
    dom.addEventListener('touchmove', onTouchMove as EventListener, { passive: false });
    dom.addEventListener('touchend', onTouchEnd as EventListener, { passive: false });
    dom.addEventListener('touchcancel', onTouchCancel as EventListener, { passive: false });
    this.cleanups.push(() => {
      dom.removeEventListener('pointerdown', onDown);
      globalThis.removeEventListener('pointermove', onMove);
      globalThis.removeEventListener('pointerup', onUp);
      globalThis.removeEventListener('pointercancel', onCancel);
      dom.removeEventListener('touchstart', onTouchStart as EventListener);
      dom.removeEventListener('touchmove', onTouchMove as EventListener);
      dom.removeEventListener('touchend', onTouchEnd as EventListener);
      dom.removeEventListener('touchcancel', onTouchCancel as EventListener);
      clearRecoverTimer();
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

  /**
   * 这一笔被取消（浏览器把手势判成滚动 / 系统打断 → `pointercancel`）。
   *
   * 与「正常收笔」严格区分：被取消的那一笔**作废**（不出刀、不耗刀），
   * 也不留下残留采样，更不会卡在「按着」状态。
   */
  onTouchCancel(handler: () => void): void {
    this.cancelHandlers.push(handler);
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
