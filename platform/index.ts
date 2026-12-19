/**
 * 平台检测。
 *
 * 范围决定：**只做抖音**（ADR-0002）—— 没有微信小游戏适配层，也不做多平台抽象。
 * 这里只是「在抖音容器里用 tt 适配层，其它环境用浏览器适配层」的一个入口判断。
 */

import { BrowserPlatform } from './browser';
import { TtPlatform } from './tt';
import type { FitMode, Platform } from './types';

/** 当前是否运行在抖音小游戏容器里 */
export function isTtRuntime(): boolean {
  return typeof globalThis.tt !== 'undefined' && typeof globalThis.tt.createCanvas === 'function';
}

/**
 * 创建平台适配层。
 *
 * @param browserFitMode 浏览器原型的适配策略（tt 容器固定用宽度对齐）
 */
export function createPlatform(browserFitMode: FitMode = 'contain'): Platform {
  if (isTtRuntime()) return new TtPlatform();
  return new BrowserPlatform(browserFitMode);
}

export { BrowserPlatform, TtPlatform };
export type { Platform, ScreenSize, FitMode } from './types';
