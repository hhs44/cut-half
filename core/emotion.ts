/**
 * 情绪色分档（PRD 6.4 / legacy D008）
 *
 * 失败画面（还有刀 / 刚失败）：
 *   | 实际比例         | 文案                        | 色调 |
 *   | 49-51%           | 差 X%！就差一点了～         | 黄色 |
 *   | 45-49% 或 51-55% | 差 X%，再来！               | 橙色 |
 *   | 40-45% 或 55-60% | 差 X%，再仔细看看           | 红色 |
 *   | <40% 或 >60%     | 差太远啦，物体中心在哪？     | 深红 |
 *
 * 游戏失败画面（刀用完）：
 *   | 49-51%           | 就差一点点，下次一定能切到！ |
 *   | 40-49% / 51-60%  | 差一点了，再来！            |
 *   | <40% 或 >60%     | 加油，多练练手感            |
 *
 * 边界归属（PRD 两张表的区间在端点上互相重叠，这里明确取「就近」）：
 *   49 / 51 → 黄色档；45 / 55 → 橙色档；40 / 60 → 红色档。
 */

import { Theme } from './theme';
import { GameConfig } from './config';
import { differenceFromTarget } from './CutValidator';

export type EmotionTier = 'close' | 'near' | 'far' | 'wayOff';

export interface Emotion {
  /** 分档 */
  tier: EmotionTier;
  /** 文案 */
  label: string;
  /** 色调（0xRRGGBB） */
  color: number;
  /** 距离 50% 还差几个百分点 */
  distance: number;
}

/** 按比例分档 */
export function emotionTierFor(ratio: number): EmotionTier {
  if (!Number.isFinite(ratio)) return 'wayOff';
  if (ratio >= 49 && ratio <= 51) return 'close';
  if ((ratio >= 45 && ratio < 49) || (ratio > 51 && ratio <= 55)) return 'near';
  if ((ratio >= 40 && ratio < 45) || (ratio > 55 && ratio <= 60)) return 'far';
  return 'wayOff';
}

/** 失败画面的情绪（比例 + 文案 + 色调） */
export function emotionForRatio(ratio: number): Emotion {
  const tier = emotionTierFor(ratio);
  const distance = differenceFromTarget(ratio);
  const d = Number.isFinite(distance) ? distance : 0;

  switch (tier) {
    case 'close':
      return { tier, label: `差 ${d}%！就差一点了～`, color: Theme.emotion.close, distance };
    case 'near':
      return { tier, label: `差 ${d}%，再来！`, color: Theme.emotion.near, distance };
    case 'far':
      return { tier, label: `差 ${d}%，再仔细看看`, color: Theme.emotion.far, distance };
    case 'wayOff':
    default:
      return { tier: 'wayOff', label: '差太远啦，物体中心在哪？', color: Theme.emotion.wayOff, distance };
  }
}

/** 游戏失败画面（刀用完）的文案 —— 语气比失败画面更「收尾」 */
export function gameOverMessage(ratio: number): Emotion {
  const tier = emotionTierFor(ratio);
  const distance = differenceFromTarget(ratio);

  if (tier === 'close') {
    return { tier, label: '就差一点点，下次一定能切到！', color: Theme.emotion.close, distance };
  }
  if (tier === 'near' || tier === 'far') {
    return { tier, label: '差一点了，再来！', color: Theme.emotion.near, distance };
  }
  return { tier: 'wayOff', label: '加油，多练练手感', color: Theme.emotion.wayOff, distance };
}

/** 通关文案（PRD 6.4）—— 文案统一来自 data/game.json */
export const CLEAR_COPY = {
  title: GameConfig.copy.clearTitle,
  /** 「剩 1 刀通关！」 */
  remainSuffix: GameConfig.copy.clearRemain,
} as const;
