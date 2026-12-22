/**
 * TapTap 适配层（platform/tap.ts）的单测 —— 用假的 `window.tap` 全局。
 *
 * 覆盖「代码侧」：宿主识别、存储降级、激励视频口径（completed/skipped/error）、
 * E 线 mock 广告位的注入点。
 *
 * 真机上 TapTap 到底给不给这些能力，只能靠宿主实测 ——
 * 见 docs/taptap/probe/browser-baseline.json（浏览器基线）与
 * docs/taptap/适配结论.md 里「还需人工在 TapTap 侧跑探针」一节。
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MemoryStorage,
  TapPlatform,
  createTapRewardedAd,
  isTapRuntime,
  normalizeAdErrorCode,
  probeLocalStorage,
  probeTapCapabilities,
  setTapAdProvider,
  type TapGlobal,
} from '../tap';

type MutableGlobal = Record<string, unknown>;

const g = globalThis as unknown as MutableGlobal;

afterEach(() => {
  delete g.tap;
  delete g.localStorage;
  setTapAdProvider(null);
  vi.restoreAllMocks();
});

/** 造一个假的 localStorage（Node 环境默认没有） */
function fakeLocalStorage(available = true) {
  if (!available) return;
  const map = new Map<string, string>();
  g.localStorage = {
    getItem: (k: string) => (map.has(k) ? (map.get(k) as string) : null),
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

describe('TapTap 宿主识别', () => {
  it('没有 window.tap 时 isTapRuntime 为 false', () => {
    expect(isTapRuntime()).toBe(false);
  });

  it('有 window.tap 时 isTapRuntime 为 true', () => {
    g.tap = { createRewardedVideoAd: () => ({}) };
    expect(isTapRuntime()).toBe(true);
  });
});

describe('存储降级', () => {
  it('没有 localStorage 时 probeLocalStorage 判不可用', () => {
    const r = probeLocalStorage();
    expect(r.usable).toBe(false);
    expect(r.reason.length).toBeGreaterThan(0);
  });

  it('localStorage 可用时往返正常', () => {
    fakeLocalStorage();
    expect(probeLocalStorage().usable).toBe(true);
  });

  it('localStorage 读回不一致时判不可用（宿主隐私策略吞写入）', () => {
    g.localStorage = {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    };
    expect(probeLocalStorage().usable).toBe(false);
  });

  it('localStorage 抛错时判不可用', () => {
    g.localStorage = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {},
      removeItem: () => {},
    };
    expect(probeLocalStorage().usable).toBe(false);
  });

  it('MemoryStorage 读写删清空', () => {
    const m = new MemoryStorage();
    expect(m.read('k')).toBeNull();
    m.write('k', 'v');
    expect(m.read('k')).toBe('v');
    m.remove('k');
    expect(m.read('k')).toBeNull();
    m.write('a', '1');
    m.clear();
    expect(m.read('a')).toBeNull();
  });
});

describe('TapPlatform', () => {
  it('localStorage 不可用 → 降级为内存存档（读写仍自洽）', () => {
    const p = new TapPlatform();
    expect(p.capabilities.localStorage).toBe(false);
    expect(p.kind).toBe('tap');
    p.storage.write('k', 'v');
    expect(p.storage.read('k')).toBe('v');
  });

  it('localStorage 可用 → 走 localStorage', () => {
    fakeLocalStorage();
    const p = new TapPlatform();
    expect(p.capabilities.localStorage).toBe(true);
    p.storage.write('k', 'v');
    expect((globalThis.localStorage as Storage).getItem('k')).toBe('v');
    expect(p.storage.read('k')).toBe('v');
  });

  it('宿主没给 tap.getSystemInfoSync 时屏幕尺寸退回窗口尺寸', () => {
    g.tap = {};
    const p = new TapPlatform();
    expect(p.screen.width).toBeGreaterThan(0);
    expect(p.screen.height).toBeGreaterThan(0);
  });

  it('宿主给了 getSystemInfoSync 时用它校准屏幕尺寸与安全区', () => {
    g.tap = {
      getSystemInfoSync: () => ({
        windowWidth: 390,
        windowHeight: 844,
        pixelRatio: 3,
        safeArea: { top: 47, bottom: 810, left: 0, right: 390 },
      }),
    } as TapGlobal;
    const p = new TapPlatform();
    expect(p.screen.width).toBe(390);
    expect(p.screen.height).toBe(844);
    expect(p.screen.pixelRatio).toBe(3);
    expect(p.screen.safeArea?.top).toBe(47);
    expect(p.screen.safeArea?.bottom).toBe(844 - 810);
  });

  it('分享 / 震动：宿主没有 tap.* 时返回 false（调用方降级）', () => {
    g.tap = {};
    const p = new TapPlatform();
    expect(p.share('标题')).toBe(false);
    expect(p.vibrate()).toBe(false);
  });

  it('分享 / 震动：宿主有 tap.* 时调用成功', () => {
    const share = vi.fn();
    const vibrateShort = vi.fn();
    g.tap = { shareAppMessage: share, vibrateShort } as unknown as TapGlobal;
    const p = new TapPlatform();
    expect(p.share('标题', 'a.png')).toBe(true);
    expect(share).toHaveBeenCalledWith({ title: '标题', imageUrl: 'a.png' });
    expect(p.vibrate()).toBe(true);
    expect(vibrateShort).toHaveBeenCalled();
  });
});

describe('激励视频（TapTap 官方口径）', () => {
  it('宿主没有 createRewardedVideoAd → createTapRewardedAd 返回 null', () => {
    g.tap = {};
    expect(createTapRewardedAd()).toBeNull();
  });

  it('完整看完（isEnded=true）→ completed', async () => {
    g.tap = {
      createRewardedVideoAd: () => ({
        show: () => {
          setTimeout(() => onCloseCb({ isEnded: true }), 0);
          return Promise.resolve();
        },
        onClose: (cb: (res?: { isEnded?: boolean }) => void) => {
          onCloseCb = cb;
        },
      }),
    } as unknown as TapGlobal;
    let onCloseCb: (res?: { isEnded?: boolean }) => void = () => {};
    const ad = createTapRewardedAd();
    expect(ad).not.toBeNull();
    const res = await ad!.show();
    expect(res.status).toBe('completed');
  });

  it('中途关闭（isEnded=false）→ skipped（不该发奖励）', async () => {
    let onCloseCb: (res?: { isEnded?: boolean }) => void = () => {};
    g.tap = {
      createRewardedVideoAd: () => ({
        show: () => {
          setTimeout(() => onCloseCb({ isEnded: false }), 0);
          return Promise.resolve();
        },
        onClose: (cb: (res?: { isEnded?: boolean }) => void) => {
          onCloseCb = cb;
        },
      }),
    } as unknown as TapGlobal;
    const ad = createTapRewardedAd();
    const res = await ad!.show();
    expect(res.status).toBe('skipped');
  });

  it('onError → error 且带上错误码（iOS 是字符串）', async () => {
    let onErrorCb: (err: unknown) => void = () => {};
    g.tap = {
      createRewardedVideoAd: () => ({
        show: () => {
          setTimeout(() => onErrorCb({ errCode: '2004', errMsg: '频控' }), 0);
          return Promise.resolve();
        },
        onError: (cb: (err: unknown) => void) => {
          onErrorCb = cb;
        },
      }),
    } as unknown as TapGlobal;
    const ad = createTapRewardedAd();
    const res = await ad!.show();
    expect(res.status).toBe('error');
    expect(res.code).toBe(2004);
  });

  it('normalizeAdErrorCode：数字 / 字符串 / 缺省', () => {
    expect(normalizeAdErrorCode({ errCode: 1004 })).toBe(1004);
    expect(normalizeAdErrorCode({ errCode: '2004' })).toBe(2004);
    expect(normalizeAdErrorCode({ errno: '100' })).toBe(100);
    expect(normalizeAdErrorCode({})).toBeUndefined();
    expect(normalizeAdErrorCode(null)).toBeUndefined();
  });
});

describe('E 线 mock 广告位的注入点', () => {
  it('注册 provider 后 createRewardedAd 用它（宿主没有 tap 广告也能用 mock）', () => {
    g.tap = {};
    const mock = { show: async () => ({ status: 'completed' as const }) };
    setTapAdProvider({ createRewardedAd: () => mock });
    const p = new TapPlatform();
    expect(p.createRewardedAd()).toBe(mock);
  });

  it('没有注册 provider 时回落到 tap 官方 API（没有则 null）', () => {
    g.tap = {};
    const p = new TapPlatform();
    expect(p.createRewardedAd()).toBeNull();
  });
});

describe('能力矩阵', () => {
  it('宿主齐全时报出可用能力', () => {
    g.tap = {
      createRewardedVideoAd: () => ({}),
      shareAppMessage: () => {},
      vibrateShort: () => {},
      getSystemInfoSync: () => ({ windowWidth: 1, windowHeight: 2, pixelRatio: 1 }),
    } as unknown as TapGlobal;
    fakeLocalStorage();
    const caps = probeTapCapabilities();
    expect(caps.inTapHost).toBe(true);
    expect(caps.localStorage).toBe(true);
    expect(caps.rewardedAd).toBe(true);
    expect(caps.share).toBe(true);
    expect(caps.vibrate).toBe(true);
  });
});
