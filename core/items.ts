/**
 * 道具系统（MVP 2 个：撤销剑 undo / 再切一刀 recut）
 *
 * 来源：PRD 第三章 + legacy/ITEMS-DESIGN-v0.4.md 第 2 节。
 *
 * 可用性矩阵（ITEMS-DESIGN §2）：
 *   | 情景            | 剩余刀数 | undo | recut |
 *   | 切到完美 50%    |    —     | 隐藏 |  隐藏 |
 *   | 切失败          |   ≥ 1    |  ✅  |   ❌  |
 *   | 切失败          |    0     |   ❌  |  ✅  |
 *
 * 规则口诀：
 *   还有刀 → 只能 undo（撤销重来）
 *   没刀   → 只能 recut（再给你一刀）
 *   完美   → 两个都隐藏
 */

export const ITEM_IDS = {
  UNDO: 'undo',
  RECUT: 'recut',
} as const;

export type ItemId = (typeof ITEM_IDS)[keyof typeof ITEM_IDS];

/** MVP 库存模型：每局 undo / recut 各 1 次（ITEMS-DESIGN §4） */
export interface ItemInventory {
  undo: number;
  recut: number;
}

/** 某时刻两个道具是否可用 */
export interface ItemAvailability {
  undo: boolean;
  recut: boolean;
}

/** MVP 默认库存 */
export function createInventory(undo = 1, recut = 1): ItemInventory {
  return { undo: Math.max(0, Math.floor(undo)), recut: Math.max(0, Math.floor(recut)) };
}

/** 情景分类（ITEMS-DESIGN §2 的三行） */
export type ItemScenario =
  /** 切到完美 50% */
  | 'perfect'
  /** 切失败且还剩刀 */
  | 'failed-with-knives'
  /** 切失败且刀已用完 */
  | 'failed-no-knives';

/**
 * 设计矩阵：只看情景，不看库存。
 * 这是 ITEMS-DESIGN §2 那张表的机器可读版本。
 */
export function itemMatrix(scenario: ItemScenario): ItemAvailability {
  switch (scenario) {
    case 'perfect':
      return { undo: false, recut: false };
    case 'failed-with-knives':
      return { undo: true, recut: false };
    case 'failed-no-knives':
      return { undo: false, recut: true };
    default: {
      const exhaustive: never = scenario;
      throw new Error(`未知情景: ${String(exhaustive)}`);
    }
  }
}

/** 根据切中与否 + 剩余刀数，归类到矩阵里的某一行 */
export function scenarioFor(cutSuccess: boolean, knivesRemaining: number): ItemScenario {
  if (cutSuccess) return 'perfect';
  return knivesRemaining > 0 ? 'failed-with-knives' : 'failed-no-knives';
}

/**
 * 实际可用性 = 设计矩阵 ∧ 库存里还有。
 */
export function computeAvailability(input: {
  cutSuccess: boolean;
  knivesRemaining: number;
  inventory: ItemInventory;
}): ItemAvailability {
  const matrix = itemMatrix(scenarioFor(input.cutSuccess, input.knivesRemaining));
  return {
    undo: matrix.undo && input.inventory.undo > 0,
    recut: matrix.recut && input.inventory.recut > 0,
  };
}

/** 道具的中文名 / 图标（emoji + 纯色扁平，legacy D005） */
export const ITEM_META: Record<ItemId, { label: string; icon: string; description: string }> = {
  [ITEM_IDS.UNDO]: {
    label: '撤销',
    icon: '↩️',
    description: '恢复上次切割线位置，不消耗刀',
  },
  [ITEM_IDS.RECUT]: {
    label: '再切一刀',
    icon: '🔪',
    description: '看广告 +1 刀，回到游戏',
  },
};
