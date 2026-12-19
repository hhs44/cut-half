/**
 * 一局游戏的编排层（core）
 *
 * 把判定 / 刀数 / 道具 / 倒计时 / 情绪色组合成一个可单测的状态机，
 * 并通过事件总线对外广播（legacy D002）。
 *
 * **本类不 import 任何渲染或平台 API** —— 渲染层只订阅事件、调用方法。
 */

import { EventBus } from './EventBus';
import type { CoreEventMap } from './events';
import { clampCutY, computeRatio, differenceFromTarget } from './CutValidator';
import {
  cancelCountdown,
  resolveExpired,
  startCountdown,
  tickCountdown,
  type CountdownOutcome,
  type CountdownState,
} from './countdown';
import { emotionForRatio, gameOverMessage } from './emotion';
import {
  computeAvailability,
  createInventory,
  ITEM_IDS,
  type ItemAvailability,
  type ItemId,
  type ItemInventory,
} from './items';
import {
  consumeKnife,
  createKnifeState,
  recutKnife,
  undoKnife,
  type KnifeState,
} from './knives';
import { TARGET_RATIO, type LevelConfig } from './types';

export type GameStatus =
  /** 可以拖线、可以点切 */
  | 'playing'
  /** 刀光 / 掉落动画播放中（等待 commitCut） */
  | 'cutting'
  /** 切失败，等玩家用道具或继续 */
  | 'failed'
  /** 通关 */
  | 'cleared'
  /** 游戏失败 */
  | 'game-over';

export interface GameSessionOptions {
  /** 初始道具库存（MVP：undo 1 次 + recut 1 次） */
  inventory?: ItemInventory;
}

export class GameSession {
  readonly events = new EventBus<CoreEventMap>();

  private readonly level: LevelConfig;
  private readonly levelId: string;

  private _status: GameStatus = 'playing';
  private _knives: KnifeState;
  private _inventory: ItemInventory;
  private _cutY: number;
  private _countdown: CountdownState;

  /** 上一次失败前的刀数快照（undo 要「恢复到用前刀数」） */
  private _knivesBeforeCut: KnifeState | null = null;
  /** 上一次失败前的切割线位置（undo 要「恢复上次切割线位置」） */
  private _cutYBeforeCut: number | null = null;
  /** 上一次失败时的比例（失败画面用） */
  private _lastRatio = 0;
  /** 当前待提交的判定结果 */
  private _pending: { ratio: number } | null = null;

  constructor(level: LevelConfig, options: GameSessionOptions = {}) {
    this.level = level;
    this.levelId = level.id;
    this._knives = createKnifeState(level.initialKnives);
    this._inventory = options.inventory ? { ...options.inventory } : createInventory();
    // PRD 6.5：切割线初始位置在物体底部（默认会失败的极端位置）
    this._cutY = level.shape.y + level.shape.height;
    this._countdown = startCountdown(0);
  }

  // ---------------------------------------------------------------- 读取

  get levelConfig(): LevelConfig {
    return this.level;
  }

  get status(): GameStatus {
    return this._status;
  }

  get knives(): KnifeState {
    return this._knives;
  }

  get inventory(): ItemInventory {
    return this._inventory;
  }

  get countdown(): CountdownState {
    return this._countdown;
  }

  /** 切割线在设计稿坐标里的 Y（整数像素） */
  get cutY(): number {
    return this._cutY;
  }

  /** 切割线相对物体顶边的偏移（物体坐标系） */
  get cutOffset(): number {
    return this._cutY - this.level.shape.y;
  }

  /** 当前比例（整数百分比） */
  get ratio(): number {
    return computeRatio(this.cutOffset, this.level.shape.height);
  }

  /** 当前可用道具 */
  get availability(): ItemAvailability {
    return computeAvailability({
      cutSuccess: this._status === 'cleared',
      knivesRemaining: this._knives.remaining,
      inventory: this._inventory,
    });
  }

  /** 上一次失败的比例 */
  get lastRatio(): number {
    return this._lastRatio;
  }

  // ---------------------------------------------------------------- 操作

  /**
   * 拖动切割线。会被钳制在物体上下边界内，并吸附到整数像素。
   * 1:1 跟手、无阻尼（PRD 2.2）。
   */
  setCutY(y: number): void {
    if (this._status !== 'playing') return;
    const shape = this.level.shape;
    const top = shape.y;
    const bottom = shape.y + shape.height;
    const raw = Number.isFinite(y) ? Math.round(y) : top;
    const next = Math.min(bottom, Math.max(top, raw));
    if (next === this._cutY) return;
    this._cutY = next;
    this.events.emit('game:cutline-changed', { y: this._cutY, ratio: this.ratio });
  }

  /**
   * 请求切割。
   *
   * 分两段是为了尊重 PRD 2.3「判定时机：掉落动画结束后开始判定」：
   *   1. `requestCut()` —— 立刻算出比例并广播「开始切」，渲染层播动画；
   *   2. `commitCut()` —— 动画播完后调用，这时才真正消耗刀数 / 判定胜负。
   *
   * @returns 本次切割的比例；当前状态下不可切时返回 null
   */
  requestCut(): number | null {
    if (this._status !== 'playing' || this._pending) return null;
    const ratio = this.ratio;
    this._pending = { ratio };
    this._status = 'cutting';
    this.events.emit('game:cut-started', { ratio });
    return ratio;
  }

  /**
   * 提交判定结果（掉落动画结束后调用）。
   */
  commitCut(): void {
    if (!this._pending) return;
    const { ratio } = this._pending;
    this._pending = null;

    if (ratio === this.level.targetRatio) {
      // 切中 50%：0 消耗，直接通关（PRD 2.4）
      this._status = 'cleared';
      this.events.emit('game:cut-result', {
        ratio,
        success: true,
        knivesRemaining: this._knives.remaining,
      });
      this.events.emit('game:level-cleared', { ratio, knivesRemaining: this._knives.remaining });
      this.events.emit('item:availability', { undo: false, recut: false });
      return;
    }

    // 切错：−1 刀
    this._knivesBeforeCut = this._knives;
    this._cutYBeforeCut = this._cutY;
    this._knives = consumeKnife(this._knives);
    this._lastRatio = ratio;
    this._status = 'failed';

    const availability = computeAvailability({
      cutSuccess: false,
      knivesRemaining: this._knives.remaining,
      inventory: this._inventory,
    });

    this.events.emit('game:cut-result', {
      ratio,
      success: false,
      knivesRemaining: this._knives.remaining,
    });
    this.events.emit('game:failed', {
      ratio,
      emotion: emotionForRatio(ratio),
      knivesRemaining: this._knives.remaining,
      availability,
    });
    this.events.emit('item:availability', availability);

    // 启动 3 秒倒计时
    this._countdown = startCountdown(this.level.countdownSeconds);
    this.events.emit('item:countdown-tick', {
      remaining: this._countdown.remaining,
      total: this._countdown.total,
    });
  }

  /**
   * 推进倒计时一秒。由渲染 / 平台层的定时器驱动。
   */
  tickCountdown(): void {
    if (this._status !== 'failed' || !this._countdown.running) return;

    const next = tickCountdown(this._countdown);
    this._countdown = next;

    this.events.emit('item:countdown-tick', {
      remaining: next.remaining,
      total: next.total,
    });

    if (!next.expired) return;

    const outcome: CountdownOutcome = resolveExpired(this.availability, this._knives.remaining);
    this.events.emit('item:countdown-expired', { outcome });

    switch (outcome) {
      case 'auto-undo':
        // 自动使用撤销剑：切割线回退 + 刀数恢复
        this.useItem(ITEM_IDS.UNDO);
        break;
      case 'offer-recut':
        // 弹「看广告 +1 刀」按钮，等玩家点
        this.events.emit('item:recut-offer', { simulated: true });
        break;
      case 'game-over':
        this._status = 'game-over';
        this.events.emit('game:game-over', {
          ratio: this._lastRatio,
          emotion: gameOverMessage(this._lastRatio),
        });
        this.events.emit('item:availability', { undo: false, recut: false });
        break;
      case 'continue':
      default:
        // 还有刀但道具用尽 —— 玩家可以继续切（PRD 2.4：3 刀用完才算游戏失败）
        this.events.emit('item:availability', { undo: false, recut: false });
        break;
    }
  }

  /**
   * 使用道具。
   *
   * @param item `undo` 或 `recut`
   * @returns 是否真的用了（不可用时返回 false，不做任何事）
   */
  useItem(item: ItemId): boolean {
    if (this._status !== 'failed') return false;
    const availability = this.availability;
    if (item === ITEM_IDS.UNDO && !availability.undo) return false;
    if (item === ITEM_IDS.RECUT && !availability.recut) return false;

    if (item === ITEM_IDS.UNDO) {
      this._inventory = { ...this._inventory, undo: this._inventory.undo - 1 };
      // 恢复到「用前刀数」—— 直接回到失败前保存的快照
      this._knives = this._knivesBeforeCut ?? undoKnife(this._knives);
      this._knivesBeforeCut = null;
      if (this._cutYBeforeCut !== null) {
        this._cutY = this._cutYBeforeCut;
      }
      this._countdown = cancelCountdown(this._countdown);
      this._status = 'playing';
      this.events.emit('item:used', { item, knivesRemaining: this._knives.remaining });
      this.events.emit('item:availability', { undo: false, recut: false });
      this.events.emit('game:cutline-changed', { y: this._cutY, ratio: this.ratio });
      return true;
    }

    // recut：+1 刀，回到游戏
    this._inventory = { ...this._inventory, recut: this._inventory.recut - 1 };
    this._knives = recutKnife(this._knives);
    this._countdown = cancelCountdown(this._countdown);
    this._status = 'playing';
    this.events.emit('item:used', { item, knivesRemaining: this._knives.remaining });
    this.events.emit('item:availability', { undo: false, recut: false });
    return true;
  }

  /**
   * 不用道具，直接继续切下一刀。
   *
   * 只有在「切失败」状态下可用；刀还剩着就能继续（PRD 2.4：3 刀用完才算游戏失败）。
   */
  continuePlaying(): boolean {
    if (this._status !== 'failed') return false;
    this._countdown = cancelCountdown(this._countdown);
    this._status = 'playing';
    this.events.emit('item:availability', { undo: false, recut: false });
    return true;
  }

  /**
   * 重新开始一局（同一关卡，库存重置）。
   */
  restart(): void {
    this._status = 'playing';
    this._knives = createKnifeState(this.level.initialKnives);
    this._inventory = createInventory();
    this._cutY = this.level.shape.y + this.level.shape.height;
    this._countdown = startCountdown(0);
    this._knivesBeforeCut = null;
    this._cutYBeforeCut = null;
    this._lastRatio = 0;
    this._pending = null;
    this.events.emit('game:restarted', { levelId: this.levelId });
    this.events.emit('game:cutline-changed', { y: this._cutY, ratio: this.ratio });
    this.events.emit('item:availability', { undo: false, recut: false });
  }

  /** 距离目标还差几个百分点（辅助展示） */
  get distance(): number {
    return differenceFromTarget(this.ratio);
  }
}

export { TARGET_RATIO };
