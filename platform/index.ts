/**
 * 平台检测。
 *
 * 范围：**抖音小游戏（tt）** + **TapTap（H5 宿主）** —— 两条上架通道并存，
 * 详见 docs/adr/0002-范围决定.md 与 docs/taptap/适配结论.md。
 *
 * 这里只是「在容器里用对应适配层，其它环境用浏览器适配层」的一个入口判断。
 */

import { BrowserPlatform } from './browser';
import { TtPlatform } from './tt';
import { TapPlatform, isTapRuntime } from './tap';
import type { FitMode, Platform } from './types';

/** 当前是否运行在抖音小游戏容器里 */
export function isTtRuntime(): boolean {
  return typeof globalThis.tt !== 'undefined' && typeof globalThis.tt.createCanvas === 'function';
}

/**
 * 创建平台适配层。
 *
 * @param browserFitMode 浏览器原型的适配策略（tt / tap 容器固定用宽度对齐）
 */
export function createPlatform(browserFitMode: FitMode = 'contain'): Platform {
  if (isTtRuntime()) return new TtPlatform();
  if (isTapRuntime()) return new TapPlatform();
  return new BrowserPlatform(browserFitMode);
}

export { BrowserPlatform, TtPlatform, TapPlatform };
export type { Platform, ScreenSize, FitMode } from './types';
