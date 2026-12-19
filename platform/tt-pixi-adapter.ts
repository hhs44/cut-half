/**
 * PixiJS 的 DOMAdapter 适配 —— 让 pixi.js 在没有 DOM 的 tt 容器里能跑。
 *
 * 必须在 **pixi.js 被 import 之后、任何 canvas / Text 创建之前** 调用。
 *
 * 为什么需要它（pixi.js v8 的真实依赖）：
 *   - `CanvasTextMetrics` 用 `DOMAdapter.get().createCanvas()` + `getContext('2d')` 做文字测量；
 *   - `getCanvasRenderingContext2D().prototype` 被用来探测 `letterSpacing` 支持；
 *   - `isWebGLSupported` / `getSupportedGlCompressedTextureFormats` 用 `createCanvas()` 拿 WebGL context；
 *   - `utils/path` 用 `getBaseUrl()` 解析资源地址。
 *
 * 注意：`globalThis.navigator` 的补丁在 `tt-globals.ts` 里（必须在 import pixi 之前求值），
 * 因为 pixi 的 barrel 在模块顶层就会读 `navigator`。
 */

import { DOMAdapter } from 'pixi.js';
import type { Adapter } from 'pixi.js';

const DESKTOP_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) tt-mini-game/1.0';

let context2dProto: object | null = null;

function getContext2dPrototype(): object {
  if (context2dProto) return context2dProto;
  try {
    const canvas = globalThis.tt?.createCanvas();
    const ctx = canvas?.getContext('2d') as object | null;
    context2dProto = ctx ? (Object.getPrototypeOf(ctx) as object) : {};
  } catch {
    context2dProto = {};
  }
  return context2dProto;
}

/** 安装 tt 版的 DOMAdapter。幂等。 */
export function installTtDomAdapter(): void {
  DOMAdapter.set({
    createCanvas: (width?: number, height?: number) => {
      const canvas = globalThis.tt!.createCanvas();
      if (typeof width === 'number') canvas.width = width;
      if (typeof height === 'number') canvas.height = height;
      return canvas as unknown as ReturnType<Adapter['createCanvas']>;
    },
    createImage: () => {
      throw new Error(
        'tt 容器 spike 未使用位图资源 —— MVP 阶段所有图形都是代码绘制 + emoji 文字',
      );
    },
    getCanvasRenderingContext2D: () => ({ prototype: getContext2dPrototype() }),
    getWebGLRenderingContext: () =>
      (globalThis as unknown as { WebGLRenderingContext?: unknown }).WebGLRenderingContext ??
      (function WebGLRenderingContextStub() {
        /* 占位：tt 里没有这个全局对象，但 Pixi 只用它做类型/存在性判断 */
      }),
    getNavigator: () => ({ userAgent: DESKTOP_UA, gpu: null }),
    getBaseUrl: () => '',
    getFontFaceSet: () => null,
    fetch: (url: RequestInfo, options?: RequestInit) => fetch(url, options),
    parseXML: () => {
      throw new Error('tt 容器 spike 不使用 XML 字体');
    },
  } as unknown as Adapter);
}
