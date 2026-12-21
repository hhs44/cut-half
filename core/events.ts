/**
 * 事件字典（legacy D002 后果：每个事件都要在字典里登记，防字符串 typo）
 *
 * 事件名用 `域:动作` 形式，避免不同域撞名。
 */

import type { Emotion } from './emotion';
import type { ItemAvailability, ItemId } from './items';
import type { CountdownOutcome } from './countdown';
import type { StrokeEvaluation } from './CutValidator';

export interface CoreEventMap {
  /** 一刀开始（手指按下） */
  'game:stroke-started': { x: number; y: number };

  /** 一刀采样中（手指移动）—— 渲染层画刀光拖尾 */
  'game:stroke-moved': { x: number; y: number };

  /**
   * 一刀结束（手指抬起）。
   * result.kind === 'cut' 时渲染层播放「沿拟合直线分离 + 掉落」动画，
   * 播完调用 session.commitCut()（PRD 2.2：判定时机在掉落动画结束后）。
   */
  'game:stroke-ended': { result: StrokeEvaluation };

  /** 撤销 / 继续 —— 物体恢复未切状态 */
  'game:undo': Record<string, never>;

  /**
   * 判定结果（掉落动画结束后由 commitCut 触发；
   * 限时到点由 failByTimeout 触发 —— 那时没有真正的切割结果）。
   *
   * `reason`：
   *   - 'cut'（缺省）= 切了但比例不对；
   *   - 'timeout' = 每刀限时到点（ADR-0004 C2 大关 4）。
   *     超时没有「实际比例」，ratio 记 0，渲染层应按 reason 显示「超时」。
   */
  'game:cut-result': {
    ratio: number;
    success: boolean;
    knivesRemaining: number;
    reason?: 'cut' | 'timeout';
  };

  /**
   * 每刀限时到点（ADR-0004 C2 大关 4）。
   * 该刀判失败：走现有失败流程（失败面板 + 3 秒倒计时 + 撤销剑 / 再切一刀）。
   * **形状动画不冻结**（冻结会破坏「显示 = 判定」的同相位纪律）。
   */
  'game:cut-timeout': {
    /** 本刀已用时间（毫秒） */
    elapsedMs: number;
    /** 本刀时限（毫秒） */
    limitMs: number;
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
    /** 'cut'（缺省）= 比例不对；'timeout' = 限时到点 */
    reason?: 'cut' | 'timeout';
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
