/**
 * tt 适配层与探针的单测（用假的 `tt` 全局）。
 *
 * 覆盖的是「代码侧」：适配层到底调了哪些 tt API、参数怎么算、探针怎么判定。
 * 真机上 API 是否真的能用，只能靠 tt 容器实测（见 docs/spike/tt-container-report.md）。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TtPlatform } from '../tt';
import { probeTtApis } from '../probe';
import type { TTAPI, TTTouchEvent } from '../tt-api';

interface FakeCanvas {
  width: number;
  height: number;
  getContext(id: string, opts?: unknown): unknown;
  addEventListener?: (t: string, l: (e: unknown) => void, o?: unknown) => void;
  removeEventListener?: (t: string, l: (e: unknown) => void, o?: unknown) => void;
}

function makeFakeTt(overrides: Partial<TTAPI> = {}) {
  const calls: string[] = [];
  const canvases: FakeCanvas[] = [];

  const api = {
    createCanvas(): FakeCanvas {
      calls.push('createCanvas');
      const canvas: FakeCanvas = {
        width: 375,
        height: 812,
        getContext(id: string) {
          calls.push(`getContext:${id}`);
          return null;
        },
      };
      canvases.push(canvas);
      return canvas;
    },
    getSystemInfoSync() {
      calls.push('getSystemInfoSync');
      return {
        windowWidth: 375,
        windowHeight: 812,
        pixelRatio: 3,
        platform: 'ios',
        safeArea: { top: 44, bottom: 34, left: 0, right: 0, width: 375, height: 734 },
      };
    },
    onTouchStart() {
      calls.push('onTouchStart');
    },
    onTouchMove() {
      calls.push('onTouchMove');
    },
    onTouchEnd() {
      calls.push('onTouchEnd');
    },
    setStorageSync() {
      calls.push('setStorageSync');
    },
    getStorageSync() {
      calls.push('getStorageSync');
      return { v: 1 };
    },
    removeStorageSync() {
      calls.push('removeStorageSync');
    },
    createInnerAudioContext() {
      calls.push('createInnerAudioContext');
      return {
        src: '',
        loop: false,
        volume: 1,
        autoplay: false,
        play() {
          calls.push('audio.play');
        },
        stop() {},
        pause() {},
        onPlay() {
          calls.push('audio.onPlay');
          // 假实现：只报错，不回调 onPlay
        },
        onPause() {},
        onStop() {},
        onEnded() {},
        onError(cb: (e: unknown) => void) {
          calls.push('audio.onError');
          cb(new Error('network error'));
        },
        destroy() {},
      };
    },
    createRewardedVideoAd() {
      calls.push('createRewardedVideoAd');
      return {
        load: async () => undefined,
        show: async () => undefined,
        onClose() {},
        onError() {},
      };
    },
    showShareMenu() {
      calls.push('showShareMenu');
    },
    getAccountOpenId() {
      calls.push('getAccountOpenId');
    },
    ...overrides,
  } as unknown as TTAPI;

  return { api, calls, canvases };
}

describe('TtPlatform —— tt 适配层', () => {
  beforeEach(() => {
    delete (globalThis as Record<string, unknown>).tt;
  });

  it('屏幕尺寸来自 getSystemInfoSync', () => {
    const { api } = makeFakeTt();
    (globalThis as Record<string, unknown>).tt = api;
    const platform = new TtPlatform();
    expect(platform.kind).toBe('tt');
    expect(platform.screen).toEqual({ width: 375, height: 812, pixelRatio: 3 });
    // 真机策略：宽度对齐（legacy D007）
    expect(platform.fitMode).toBe('width');
  });

  it('createCanvas 用物理像素设置宽高（windowWidth × pixelRatio）', () => {
    const { api, canvases, calls } = makeFakeTt();
    (globalThis as Record<string, unknown>).tt = api;
    const platform = new TtPlatform();
    const canvas = platform.createCanvas();
    expect(canvas.width).toBe(375 * 3);
    expect(canvas.height).toBe(812 * 3);
    expect(calls).toContain('createCanvas');
    expect(canvases).toHaveLength(1);
  });

  it('重复 createCanvas 返回同一个（不占用 tt 的上屏 canvas）', () => {
    const { api, canvases } = makeFakeTt();
    (globalThis as Record<string, unknown>).tt = api;
    const platform = new TtPlatform();
    const a = platform.createCanvas();
    const b = platform.createCanvas();
    expect(a).toBe(b);
    expect(canvases).toHaveLength(1);
  });

  it('触摸回调被注册', () => {
    const { api, calls } = makeFakeTt();
    (globalThis as Record<string, unknown>).tt = api;
    const platform = new TtPlatform();
    platform.createCanvas();
    expect(calls).toContain('onTouchStart');
    expect(calls).toContain('onTouchMove');
    expect(calls).toContain('onTouchEnd');
  });

  it('触摸坐标用 changedTouches[0] 的 clientX/clientY', () => {
    let handler: ((e: TTTouchEvent) => void) | null = null;
    const { api } = makeFakeTt({
      onTouchStart(cb: (e: TTTouchEvent) => void) {
        handler = cb;
      },
    });
    (globalThis as Record<string, unknown>).tt = api;
    const platform = new TtPlatform();
    platform.createCanvas();

    const got: Array<[number, number]> = [];
    platform.onTouchStart((x, y) => got.push([x, y]));
    handler!({ changedTouches: [{ clientX: 120, clientY: 240 }] });
    expect(got).toEqual([[120, 240]]);
  });

  it('没有 tt 时构造会报错（别在浏览器里误用）', () => {
    expect(() => new TtPlatform()).toThrow();
  });
});

describe('probeTtApis —— tt API 可用性探针', () => {
  beforeEach(() => {
    delete (globalThis as Record<string, unknown>).tt;
  });

  it('不在 tt 容器里时如实报告', async () => {
    const results = await probeTtApis();
    expect(results).toHaveLength(1);
    expect(results[0].status).toBe('error');
    expect(results[0].api).toBe('tt.createCanvas');
  });

  it('逐条判定可用 / 不可用 / 需 AppID', async () => {
    const { api, calls } = makeFakeTt();
    (globalThis as Record<string, unknown>).tt = api;

    const results = await probeTtApis();
    const byApi = new Map(results.map((r) => [r.api, r]));

    expect(byApi.get('tt.createCanvas')?.status).toBe('ok');
    expect(byApi.get('tt.getSystemInfoSync')?.status).toBe('ok');
    expect(byApi.get('tt.onTouchStart/Move/End')?.status).toBe('ok');
    expect(byApi.get('tt.setStorageSync/getStorageSync')?.status).toBe('ok');
    expect(byApi.get('tt.showShareMenu')?.status).toBe('ok');
    expect(byApi.get('tt.onWindowResize')?.status).toBe('missing');
    expect(byApi.get('tt.getPerformance')?.status).toBe('missing');

    // 需要 AppID / 广告位 ID 的两条
    expect(byApi.get('tt.createRewardedVideoAd')?.status).toBe('needs-appid');
    expect(byApi.get('tt.getAccountOpenId')?.status).toBe('needs-appid');

    // 音频：假的实现会立刻 onError
    expect(byApi.get('tt.createInnerAudioContext')?.status).toBe('error');

    expect(calls).toContain('setStorageSync');
    expect(calls).toContain('createInnerAudioContext');
  });

  it('API 缺失时标 missing 而不是抛错', async () => {
    const partial = {
      getSystemInfoSync: () => ({ windowWidth: 375, windowHeight: 812, pixelRatio: 2 }),
    } as unknown as TTAPI;
    (globalThis as Record<string, unknown>).tt = partial;

    const results = await probeTtApis();
    const byApi = new Map(results.map((r) => [r.api, r]));
    expect(byApi.get('tt.createCanvas')?.status).toBe('missing');
    expect(byApi.get('tt.onTouchStart/Move/End')?.status).toBe('missing');
    expect(byApi.get('tt.setStorageSync/getStorageSync')?.status).toBe('missing');
    expect(byApi.get('tt.createInnerAudioContext')?.status).toBe('missing');
  });

  it('探针不会因为某个 API 抛错而整体失败', async () => {
    const { api } = makeFakeTt({
      showShareMenu() {
        throw new Error('需要 AppID');
      },
    });
    (globalThis as Record<string, unknown>).tt = api;

    const results = await probeTtApis();
    const byApi = new Map(results.map((r) => [r.api, r]));
    expect(byApi.get('tt.showShareMenu')?.status).toBe('error');
    expect(byApi.get('tt.createCanvas')?.status).toBe('ok');
  });

  it('超时兜底：既不 onPlay 也不 onError 时判为 error', async () => {
    vi.useFakeTimers();
    const { api } = makeFakeTt({
      createInnerAudioContext() {
        return {
          src: '',
          loop: false,
          volume: 1,
          autoplay: false,
          play() {},
          stop() {},
          pause() {},
          onPlay() {},
          onPause() {},
          onStop() {},
          onEnded() {},
          onError() {},
          destroy() {},
        } as never;
      },
    });
    (globalThis as Record<string, unknown>).tt = api;

    const promise = probeTtApis({ audioTimeoutMs: 4000 });
    await vi.advanceTimersByTimeAsync(5000);
    const results = await promise;
    const audio = results.find((r) => r.api === 'tt.createInnerAudioContext');
    expect(audio?.status).toBe('error');
    expect(audio?.detail).toContain('没 onPlay');
    vi.useRealTimers();
  });
});
