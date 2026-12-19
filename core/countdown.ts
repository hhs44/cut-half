/**
 * 3 秒倒计时（PRD 3.2 / ITEMS-DESIGN §3）
 *
 *   失败 → 倒计时 tick 3 → 2 → 1 → 0
 *   倒计时 0 时按可用道具分支：
 *     有 undo  → 自动使用（切割线回退）
 *     有 recut → 弹「看广告」按钮
 *     都没有  → GameOver
 *
 * 纯逻辑，不碰计时器 —— 计时器由渲染 / 平台层驱动，调用 `tickCountdown()`。
 */

import type { ItemAvailability } from './items';

export interface CountdownState {
  /** 倒计时总秒数 */
  readonly total: number;
  /** 剩余秒数 */
  readonly remaining: number;
  /** 是否还在跑 */
  readonly running: boolean;
  /** 是否已经归零（Expired） */
  readonly expired: boolean;
}

/** 倒计时结束后的分支 */
export type CountdownOutcome =
  /** 自动使用撤销剑 */
  | 'auto-undo'
  /** 弹「看广告 +1 刀」按钮 */
  | 'offer-recut'
  /** 无道具可用但还有刀 —— 玩家可以继续切 */
  | 'continue'
  /** 刀用完且无道具 —— 游戏失败 */
  | 'game-over';

/** 开始一次倒计时 */
export function startCountdown(seconds: number): CountdownState {
  const total = Math.max(0, Math.floor(seconds));
  return { total, remaining: total, running: total > 0, expired: total === 0 };
}

/**
 * 推进一秒。
 *
 * `startCountdown(3)` → tick → 2 → tick → 1 → tick → 0（expired）
 */
export function tickCountdown(state: CountdownState): CountdownState {
  if (!state.running || state.expired) return state;
  const remaining = state.remaining - 1;
  if (remaining <= 0) {
    return { ...state, remaining: 0, running: false, expired: true };
  }
  return { ...state, remaining, running: true, expired: false };
}

/** 玩家用了道具 → 取消倒计时 */
export function cancelCountdown(state: CountdownState): CountdownState {
  return { ...state, running: false };
}

/**
 * 倒计时归零后的分支判定。
 *
 * @param availability    当前可用道具
 * @param knivesRemaining 剩余刀数。
 *        省略（默认 0）时退化为 PRD 3.2 的字面三分支：
 *        undo → auto-undo，recut → offer-recut，都没有 → game-over。
 *        传入真实剩余刀数时，还剩刀但道具用尽 → `continue`（玩家可以继续切），
 *        这是 PRD 2.4「3 刀用完 = 游戏失败」与 PRD 3.2 的调和结果。
 */
export function resolveExpired(
  availability: ItemAvailability,
  knivesRemaining = 0,
): CountdownOutcome {
  if (availability.undo) return 'auto-undo';
  if (availability.recut) return 'offer-recut';
  if (knivesRemaining > 0) return 'continue';
  return 'game-over';
}
