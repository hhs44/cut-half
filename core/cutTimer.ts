/**
 * 每刀限时（ADR-0004 C2 §二：大关 4「每刀限时 5 秒」）
 *
 * ## 口径（已定，照做）
 *
 *   - **每一刀独立计时**：上一刀用掉的时间不累计到下一刀；
 *   - **计时起点** = 玩家手指按下 / 第一笔采样（与现有挥刀起点口径一致：
 *     `GameSession.beginStroke` 就是挥刀起点）；
 *   - **到点 = 该刀判失败**：走现有失败流程（失败面板 + 3 秒倒计时 +
 *     撤销剑 / 再切一刀），**不冻结形状动画**（冻结会破坏「同相位」纪律）；
 *   - **中途抬手未成型（误触）不计时**：见下方「误触口径」。
 *
 * ## 误触口径（本模块的取舍，理由）
 *
 * 误触（点数太少 / 太短 / 没划到物体）在 ADR-0003 里的口径是
 * 「**不出刀不耗刀**」—— 防误触机制本来就**原谅**玩家手指的意外。
 * 如果误触也按限时惩罚，等于「游戏已经原谅的动作还要再罚一次」，
 * 而且玩家根本没机会瞄准 —— 限时机制想压缩的是**犹豫与瞄准的时间**，
 * 不是误触。因此：
 *
 *   - 误触 → 不耗刀、计时作废、下一刀重新给满时限；
 *   - 但如果玩家**把手指按在屏幕上超过时限**（哪怕没划到物体），
 *     计时照样到点 → 该刀判失败（因为「按住不放地犹豫」正是要压缩的行为）。
 *
 * 换句话说：计时器只统计**这一刀按住不放**的时间；抬手（无论成型与否）
 * 就结束这一刀的计时。
 *
 * ## 纯函数、零平台依赖
 *
 * core 不碰计时器：调用方（渲染 / 平台层）每帧把「这一帧过了多少毫秒」
 * 喂进来（`advanceCutTimer`），core 只管状态与到点判定。
 */

export interface CutTimerState {
  /** 本刀的总时限（毫秒；0 = 不限时） */
  readonly limitMs: number;
  /** 本刀已用时间（毫秒） */
  readonly elapsedMs: number;
  /** 是否还在跑（false = 不限时 / 已到点 / 已作废） */
  readonly running: boolean;
  /** 是否已经到点 */
  readonly expired: boolean;
}

/** 无限时（limitMs ≤ 0）的计时器状态 */
export function startCutTimer(limitMs: number): CutTimerState {
  const limit = Math.max(0, Math.floor(limitMs));
  if (limit === 0) {
    return { limitMs: 0, elapsedMs: 0, running: false, expired: false };
  }
  return { limitMs: limit, elapsedMs: 0, running: true, expired: false };
}

/**
 * 推进计时（喂入经过的毫秒数；负数按 0 处理）。
 * 到点后 elapsed 停在 limitMs，running = false，expired = true。
 */
export function advanceCutTimer(state: CutTimerState, deltaMs: number): CutTimerState {
  if (!state.running || state.expired) return state;
  const delta = Math.max(0, Math.floor(deltaMs));
  if (delta <= 0) return state;
  const elapsed = state.elapsedMs + delta;
  if (elapsed >= state.limitMs) {
    return { limitMs: state.limitMs, elapsedMs: state.limitMs, running: false, expired: true };
  }
  return { ...state, elapsedMs: elapsed };
}

/** 作废计时（抬手 / 误触 / 换关） */
export function cancelCutTimer(state: CutTimerState): CutTimerState {
  if (!state.running) return state;
  return { ...state, running: false };
}

/** 剩余毫秒（无限时 = Infinity） */
export function cutTimerRemainingMs(state: CutTimerState): number {
  if (state.limitMs <= 0) return Number.POSITIVE_INFINITY;
  return Math.max(0, state.limitMs - state.elapsedMs);
}

/** 剩余秒数（HUD 显示用；无限时 = Infinity） */
export function cutTimerRemainingSeconds(state: CutTimerState): number {
  return cutTimerRemainingMs(state) / 1000;
}

/** 是否是「限时」关卡（有真实时限） */
export function hasCutTimer(state: CutTimerState): boolean {
  return state.limitMs > 0;
}
