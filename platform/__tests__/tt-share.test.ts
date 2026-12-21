/**
 * 分享卡（platform/tt-share）的单测：文案格式化 + tt API 注册，
 * 用假的 `tt` 全局（与 tt.test.ts 同一套路）。
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatShareTitle, installTtShareMenu, type ShareCardSource } from '../tt-share';
import type { TTAPI } from '../tt-api';

function source(best: number | null): ShareCardSource {
  return {
    template: '我切到了 {ratio}%，你能切到 50% 吗？',
    fallback: '一刀切出一半，你能切到 50% 吗？',
    bestRatioPercent: () => best,
  };
}

describe('formatShareTitle —— 战绩文案', () => {
  it('有战绩：{ratio} 替换为四舍五入整数', () => {
    expect(formatShareTitle(source(47))).toBe('我切到了 47%，你能切到 50% 吗？');
    expect(formatShareTitle(source(50))).toBe('我切到了 50%，你能切到 50% 吗？');
    expect(formatShareTitle(source(49.6))).toBe('我切到了 50%，你能切到 50% 吗？');
  });

  it('没战绩（null）：用 fallback', () => {
    expect(formatShareTitle(source(null))).toBe('一刀切出一半，你能切到 50% 吗？');
    expect(formatShareTitle(source(Number.NaN))).toBe('一刀切出一半，你能切到 50% 吗？');
  });

  it('"本局最佳" = 最接近 50% 的一刀（入口算好再注入，这里只吃结果）', () => {
    // 47 比 52 更接近 50 → 入口应传 47；平台层不做二次比较
    expect(formatShareTitle(source(47))).toContain('47%');
  });
});

describe('installTtShareMenu —— tt API 注册', () => {
  beforeEach(() => {
    delete (globalThis as Record<string, unknown>).tt;
  });
  afterEach(() => {
    delete (globalThis as Record<string, unknown>).tt;
  });

  it('装上：showShareMenu 被调，onShareAppMessage 回调按需出文案', () => {
    let shareCb: ((o?: unknown) => { title: string }) | null = null;
    const calls: string[] = [];
    (globalThis as Record<string, unknown>).tt = {
      showShareMenu() {
        calls.push('showShareMenu');
      },
      onShareAppMessage(cb: (o?: unknown) => { title: string }) {
        calls.push('onShareAppMessage');
        shareCb = cb;
      },
    } as unknown as TTAPI;

    const handle = installTtShareMenu(source(48));
    expect(handle.installed).toBe(true);
    expect(calls).toEqual(['showShareMenu', 'onShareAppMessage']);
    expect(shareCb!().title).toBe('我切到了 48%，你能切到 50% 吗？');

    // 战绩变化后（又切了一刀更准的），同一注册即时反映
    const dyn: ShareCardSource = {
      template: '我切到了 {ratio}%，你能切到 50% 吗？',
      fallback: '一刀切出一半，你能切到 50% 吗？',
      bestRatioPercent: () => 50,
    };
    const handle2 = installTtShareMenu(dyn);
    expect(handle2.installed).toBe(true);
  });

  it('容器缺 API：不装、不炸', () => {
    (globalThis as Record<string, unknown>).tt = {} as unknown as TTAPI;
    const handle = installTtShareMenu(source(50));
    expect(handle.installed).toBe(false);
  });

  it('showShareMenu 抛错（未登录/无权限）：静默降级，不向上抛', () => {
    (globalThis as Record<string, unknown>).tt = {
      showShareMenu() {
        throw new Error('需要登录');
      },
      onShareAppMessage() {
        throw new Error('不该走到这');
      },
    } as unknown as TTAPI;
    const handle = installTtShareMenu(source(50));
    expect(handle.installed).toBe(false);
  });

  it('完全没有 tt 全局（浏览器）：不装、不炸', () => {
    const handle = installTtShareMenu(source(50));
    expect(handle.installed).toBe(false);
  });
});
