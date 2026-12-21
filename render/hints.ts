/**
 * 一次性提示的本地记忆（阶段 2 C2-render）
 *
 * ## 为什么放渲染层
 *
 * C2 的两类新机制需要**首次进入的一次性提示**：
 *   - 一刀双切：「并排的只能横着切，上下叠的只能竖着切」；
 *   - 每刀限时：「每一刀 5 秒」。
 *
 * core 的进度模型（`core/progress.ts`）里**没有**「提示看过没有」这个字段，
 * 而 core 这一轮一个字都不许改 —— 所以提示状态由**渲染层自己记**：
 * 一个独立的存档键（`cut-half.hints.v1`），与关卡进度、无尽纪录都分开。
 *
 * 口径：
 *   - 记的是**关卡 id**（双切 / 限时关各记各的）；
 *   - 存储不可用（隐私模式等）时静默降级为「会话内记忆」（本局不再提示）；
 *   - 提示只影响**显示**，不影响判定与进度。
 */

import type { SettingsStorage } from '../core';

/** 提示记忆的存档键（与关卡进度 / 无尽纪录分开） */
export const HINT_KEY = 'cut-half.hints.v1';

type SeenMap = Record<string, true>;

function load(storage: SettingsStorage): SeenMap {
  try {
    const raw = storage.read(HINT_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null) return {};
    const out: SeenMap = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (v === true) out[k] = true;
    }
    return out;
  } catch {
    return {};
  }
}

/** 提示记忆仓库（渲染层局部状态，持久化走注入的 storage） */
export class HintStore {
  private readonly storage: SettingsStorage;
  private seen: SeenMap;

  constructor(storage: SettingsStorage) {
    this.storage = storage;
    this.seen = load(storage);
  }

  /** 这个提示看过没有 */
  hasSeen(key: string): boolean {
    return this.seen[key] === true;
  }

  /** 记下「这个提示看过了」（幂等） */
  markSeen(key: string): void {
    if (this.seen[key] === true) return;
    this.seen[key] = true;
    try {
      this.storage.write(HINT_KEY, JSON.stringify(this.seen));
    } catch {
      // 静默降级：本次会话内仍然不再提示
    }
  }
}
