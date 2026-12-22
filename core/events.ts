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

  /**
   * 通关
   *
   * `cuts` / `stars` 是**权威值**（ADR-0004 §一 的星级口径）：
   * 渲染层的通关面板与宿主层的进度存档都读这一份，
   * 避免「面板显示 3 星、存档记 2 星」这种各算各的偏差。
   */
  'game:level-cleared': {
    ratio: number;
    knivesRemaining: number;
    /** 本局有效出刀数（含制胜那一刀；撤销剑撤销掉的不算） */
    cuts: number;
    /** 星级：一刀命中 3 星 / 两刀 2 星 / 三刀 1 星（刻度用基础刀数） */
    stars: number;
  };

  /**
   * 一刀命中（阶段 2 C3 · ADR-0004 §四完美连击）：
   * 本局**第一刀**就切中 50% 时发（有效刀数口径：撤销剑撤销掉的那一刀不算，
   * 所以「切错→自动撤销→命中」也算一刀命中 —— 与星级口径同源）。
   * 重开后的一刀命中也算 —— 连击口径：失手在先已经把连击清零了，重开救不回来。
   * 连击的跨局累计在宿主层（core/achievements 的纯状态机）。
   */
  'game:perfect-cut': {
    levelId: string;
    ratio: number;
    knivesRemaining: number;
    /** 是否无尽局（无尽连击与关卡连击各自计数） */
    endless: boolean;
  };

  /**
   * 成就解锁（阶段 2 C3）：宿主层判定出**新**解锁的成就时发在当前 session 的总线上。
   * 渲染层只读（顶部 toast）。
   */
  'game:achievement-unlocked': {
    id: string;
    name: string;
    icon: string;
  };

  /**
   * 中性埋点（阶段 2 C3，可选）：每一刀判定后发一次，平台层可转发给统计后台。
   * core 只广播，不含任何业务逻辑；没人订阅就是空开销。
   */
  'analytics:cut': {
    levelId: string;
    ratio: number;
    /** 'cut' = 切了（含命中）；'timeout' = 每刀限时到点（没有真实比例） */
    reason: 'cut' | 'timeout';
    knivesRemaining: number;
    /** 本刀若通关 → 按本局刀数算出的星级；否则 null */
    stars: number | null;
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
