/**
 * tt 容器里的全局对象补丁 —— **必须在 pixi.js 之前被 import 并求值**。
 *
 * 为什么需要它（都是 pixi.js v8 的真实坑，见 docs/spike/tt-container-report.md）：
 *
 * 1. `pixi.js` 的 barrel 会 import `utils/browser/isMobile.mjs`，它在**模块顶层**执行
 *    `isMobileJs(globalThis.navigator)` —— 容器里没有 `navigator` 就直接抛错。
 * 2. `isMobileJs` 如果判定为「手机」，`AccessibilitySystem` 的构造函数会调用
 *    `document.createElement('button')` —— 容器里没有 `document`，同样直接抛错。
 *    所以这里把 UA 伪装成桌面 UA，绕开无障碍层的触摸钩子。
 * 3. `document` / `addEventListener` 兜底：Pixi 的 `ResizePlugin`、
 *    `EventSystem` 会无条件调用 `globalThis.removeEventListener`。
 *
 * 注意：本文件**不能 import pixi.js**，否则补丁会晚于 Pixi 的模块求值。
 */

/** 桌面 UA —— 让 ismobilejs 判定为非手机，绕开 AccessibilitySystem 的 document 依赖 */
const DESKTOP_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) tt-mini-game/1.0';

function patchNavigator(): void {
  const g = globalThis as unknown as Record<string, unknown>;
  const existing = g.navigator as { userAgent?: string } | undefined;

  if (existing && typeof existing === 'object') {
    try {
      Object.defineProperty(existing, 'userAgent', {
        value: DESKTOP_UA,
        configurable: true,
        writable: true,
      });
      return;
    } catch {
      // 定义失败就退到整体替换
    }
  }
  try {
    g.navigator = { userAgent: DESKTOP_UA, gpu: null, maxTouchPoints: 0 };
  } catch {
    // 容器里 navigator 可能是只读的 —— 只能接受 isMobile 判定不准的风险
  }
}

function patchDocument(): void {
  const g = globalThis as Record<string, unknown>;
  if (g.document) return;

  const fakeElement = () => ({
    style: {},
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    appendChild: () => undefined,
    removeChild: () => undefined,
    setAttribute: () => undefined,
  });

  const body = {
    ...fakeElement(),
    children: [] as unknown[],
  };

  g.document = {
    body,
    documentElement: fakeElement(),
    createElement: fakeElement,
    createElementNS: (_ns: string, _name: string) => fakeElement(),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    querySelector: () => null,
    getElementById: () => null,
  };
}

function patchEventTarget(): void {
  const g = globalThis as Record<string, unknown>;
  if (typeof g.addEventListener !== 'function') g.addEventListener = () => undefined;
  if (typeof g.removeEventListener !== 'function') g.removeEventListener = () => undefined;
}

/**
 * `requestAnimationFrame` 兜底。
 *
 * **实测发现（重要）**：PixiJS v8 的 `Ticker`（渲染器级别的扩展）在 `renderer.init()`
 * 阶段就会调用**全局** `requestAnimationFrame`，容器里没有就直接
 * `ReferenceError: requestAnimationFrame is not defined` —— 整个游戏起不来。
 *
 * tt 容器到底有没有全局 rAF —— **未验证**（需要开发者工具 / 真机）。
 * 这里无条件兜底：有原生 rAF 就用，没有就用 16ms 的定时器模拟。
 */
function patchRaf(): void {
  const g = globalThis as Record<string, unknown>;
  if (typeof g.requestAnimationFrame !== 'function') {
    g.requestAnimationFrame = (cb: (t: number) => void): number =>
      globalThis.setTimeout(() => cb(Date.now()), 16) as unknown as number;
  }
  if (typeof g.cancelAnimationFrame !== 'function') {
    g.cancelAnimationFrame = (id: number): void => {
      globalThis.clearTimeout(id);
    };
  }
}

function patchPerformance(): void {
  const g = globalThis as Record<string, unknown>;
  if (g.performance && typeof (g.performance as { now?: unknown }).now === 'function') return;
  const ttPerf = globalThis.tt?.getPerformance?.();
  if (ttPerf) {
    g.performance = ttPerf;
    return;
  }
  const start = Date.now();
  g.performance = { now: () => Date.now() - start };
}

patchNavigator();
patchDocument();
patchEventTarget();
patchPerformance();
patchRaf();

export const TT_GLOBALS_PATCHED = true;
