/**
 * 刀数状态机（PRD 2.4）
 *
 * 规则：
 *   进入关卡       → 3 刀（关卡配置 initialKnives）
 *   切到 50%       → 0 消耗（直接通关）
 *   切错           → −1 刀
 *   刀用完         → 游戏失败
 *   undo（撤销剑） → 恢复到「用前刀数」
 *   recut（再切一刀）→ +1 刀（同时把上限 +1）
 *
 * 纯函数 + 不可变状态，方便单测。
 */

export interface KnifeState {
  /** 关卡初始刀数 */
  readonly initial: number;
  /** 当前刀数上限（recut 会把它 +1） */
  readonly cap: number;
  /** 剩余刀数 */
  readonly remaining: number;
}

/** 建立初始刀数状态 */
export function createKnifeState(initial: number): KnifeState {
  const n = Math.max(0, Math.floor(initial));
  return { initial: n, cap: n, remaining: n };
}

/** 切错一刀：剩余 −1（不低于 0） */
export function consumeKnife(state: KnifeState): KnifeState {
  return {
    ...state,
    remaining: Math.max(0, state.remaining - 1),
  };
}

/**
 * 撤销剑：把刚刚消耗掉的那一刀还回来（封顶到 cap）。
 *
 * 对「失败后」的状态调用 → 恰好回到用前的刀数；
 * cap 的存在保证 recut 补的那一刀也能被正确撤销。
 */
export function undoKnife(state: KnifeState): KnifeState {
  return {
    ...state,
    remaining: Math.min(state.cap, state.remaining + 1),
  };
}

/** 再切一刀：+1 刀，上限同步 +1 */
export function recutKnife(state: KnifeState): KnifeState {
  return {
    ...state,
    cap: state.cap + 1,
    remaining: state.remaining + 1,
  };
}

/** 刀是否已用完 */
export function isExhausted(state: KnifeState): boolean {
  return state.remaining <= 0;
}

/** 已消耗的刀数（不含 recut 补的） */
export function knivesUsed(state: KnifeState): number {
  return Math.max(0, state.initial - state.remaining);
}

/** 「剩余刀数 2/3」这样的展示串 */
export function formatKnives(state: KnifeState): string {
  return `${state.remaining}/${state.cap}`;
}
