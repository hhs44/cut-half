/**
 * 事件字典（legacy D002 后果：每个事件都要在字典里登记，防字符串 typo）
 *
 * 事件名用 `域:动作` 形式，避免不同域撞名。
 */

import type { Emotion } from './emotion';
import type { ItemAvailability, ItemId } from './items';
import type { CountdownOutcome } from './countdown';

export interface CoreEventMap {
  /** 切割线被拖动 —— 渲染层用来刷新实时百分比 */
  'game:cutline-changed': {
    /** 物体坐标系里的切割线 Y（整数像素） */
    y: number;
    /** 当前比例（整数） */
    ratio: number;
  };

  /** 开始切 —— 渲染层据此播放刀光 + 掉落动画 */
  'game:cut-started': {
    ratio: number;
  };

  /** 判定结果（掉落动画结束后由 commitCut 触发） */
  'game:cut-result': {
    ratio: number;
    success: boolean;
    knivesRemaining: number;
  };

  /** 通关 */
  'game:level-cleared': {
    ratio: number;
    knivesRemaining: number;
  };

  /** 切失败（还有刀或没刀，都会先走这里） */
  'game:failed': {
    ratio: number;
    emotion: Emotion;
    knivesRemaining: number;
    availability: ItemAvailability;
  };

  /** 游戏失败（刀用完且无道具） */
  'game:game-over': {
    ratio: number;
    emotion: Emotion;
  };

  /** 重新开始一局 */
  'game:restarted': {
    levelId: string;
  };

  /** 道具可用性变化 */
  'item:availability': ItemAvailability;

  /** 倒计时每秒一跳 */
  'item:countdown-tick': {
    remaining: number;
    total: number;
  };

  /** 倒计时归零 —— 给出后续分支 */
  'item:countdown-expired': {
    outcome: CountdownOutcome;
  };

  /** 道具被使用 */
  'item:used': {
    item: ItemId;
    knivesRemaining: number;
  };

  /** 「看广告 +1 刀」按钮该出现了 */
  'item:recut-offer': {
    /** 广告是否真的被播放（浏览器原型里是模拟的） */
    simulated: boolean;
  };
}
