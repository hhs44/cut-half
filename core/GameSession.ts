/**
 * 一局游戏的编排层（core）
 *
 * ADR-0003 改版：交互从「拖线 + 按钮确认」改为「自由挥刀」。
 * 本类把 判定 / 刀数 / 道具 / 倒计时 / 情绪色 组合成一个可单测的状态机，
 * 并通过事件总线对外广播（legacy D002）。
 *
 * **本类不 import 任何渲染或平台 API** —— 渲染层只订阅事件、调用方法。
 * 手势的两段式仍然保留（PRD 2.2「判定时机：掉落动画结束后」）：
 *   1. `endStroke()` —— 评估刀路、广播「一刀结束」，渲染层播分离/掉落动画；
 *   2. `commitCut()` —— 动画播完后调用，这时才真正消耗刀数 / 判定胜负。
 */

import { EventBus } from './EventBus';
import type { CoreEventMap } from './events';
import {
  differenceFromTarget,
  evaluateStroke,
  evaluateStrokeOnPolygon,
  type StrokeEvaluation,
  type StrokeOptions,
  type StrokeSample,
} from './CutValidator';
import { type Pt } from './geometry';
import { shapePolygon, transformPolygon } from './shapes';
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
import { shapeBBoxOf, TARGET_RATIO, type LevelConfig, type MotionConfig, type ShapeTransform } from './types';

export type GameStatus =
  /** 可以挥刀 */
  | 'playing'
  /** 正在挥刀（采样中） */
  | 'stroking'
  /** 分离 / 掉落动画播放中（等待 commitCut） */
  | 'cutting'
  /** 切失败，等玩家用道具或继续 */
  | 'failed'
  /** 通关 */
  | 'cleared'
  /** 游戏失败 */
  | 'game-over';

/** 主菜单 / 设置属于渲染层的场景切换，core 只关心局内状态 */

export interface GameSessionOptions {
  /** 初始道具库存（MVP：undo 1 次 + recut 1 次） */
  inventory?: ItemInventory;
  /** 刀路判定参数（去噪/误触阈值） */
  strokeOptions?: StrokeOptions;
}

export class GameSession {
  readonly events = new EventBus<CoreEventMap>();

  private readonly level: LevelConfig;
  private readonly levelId: string;
  private readonly strokeOptions: StrokeOptions;
  /** 基础判定多边形（不含机制位移；构造时展开一次） */
  private readonly _basePolygon: Pt[];
  /** 基础包围盒（旋转变换的基准框） */
  private readonly _baseBox: { x: number; y: number; width: number; height: number };
  /** 切刀时刻的形状变换（浮动/旋转关卡由渲染层每帧同步；null = 静态） */
  private _shapeTransform: ShapeTransform | null = null;

  private _status: GameStatus = 'playing';
  private _knives: KnifeState;
  private _inventory: ItemInventory;
  private _countdown: CountdownState;

  /** 当前一刀的采样（endStroke 后清空） */
  private _stroke: StrokeSample[] = [];
  /** 待提交的判定结果（动画结束后 commitCut 用） */
  private _pending: StrokeEvaluation | null = null;

  /** 上一次失败前的刀数快照（undo 要「恢复到用前刀数」） */
  private _knivesBeforeCut: KnifeState | null = null;
  /** 上一次失败时的比例（失败画面用） */
  private _lastRatio = 0;
  /** 最近一次有效的切割（undo 时渲染层恢复物体用） */
  private _lastCut: StrokeEvaluation | null = null;

  constructor(level: LevelConfig, options: GameSessionOptions = {}) {
    this.level = level;
    this.levelId = level.id;
    this.strokeOptions = options.strokeOptions ?? {};
    this._knives = createKnifeState(level.initialKnives);
    this._inventory = options.inventory ? { ...options.inventory } : createInventory();
    this._countdown = startCountdown(0);
    this._basePolygon = shapePolygon(level.shape);
    this._baseBox = shapeBBoxOf(level.shape);
  }

  // ---------------------------------------------------------------- 读取

  get levelConfig(): LevelConfig {
    return this.level;
  }

  /** 物体包围盒（rect 关卡 = 判定矩形；其余形状 = 多边形包围盒）。每次返回新对象。 */
  get rect() {
    return { ...this._baseBox };
  }

  /** 关卡机制（缺省 static —— 渲染层据此决定是否驱动 setShapeTransform） */
  get motion(): MotionConfig | undefined {
    return this.level.motion;
  }

  /** 基础判定多边形（静态关卡直接用它判定） */
  get basePolygon(): Pt[] {
    return this._basePolygon;
  }

  /** 当前判定多边形（= 基础多边形 + 切刀时刻变换；矩形关卡的旧路径不走这里） */
  get cutPolygon(): Pt[] {
    if (!this._shapeTransform) return this._basePolygon;
    return transformPolygon(this._basePolygon, this._baseBox, this._shapeTransform);
  }

  /**
   * 同步浮动/旋转状态（切刀那一刻的形状状态）。
   * 渲染层每帧动画时调用（建议用 shapes.motionTransformAt 保持同相位）；
   * 静态关卡不用调。传 null / 恒等变换 = 回到基础多边形。
   */
  setShapeTransform(transform: ShapeTransform | null): void {
    const isIdentity =
      transform === null ||
      ((transform.dx ?? 0) === 0 && (transform.dy ?? 0) === 0 && (transform.angleDeg ?? 0) === 0);
    this._shapeTransform = isIdentity ? null : { ...transform };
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

  /** 当前一刀的原始采样（渲染层画刀光拖尾用） */
  get stroke(): readonly StrokeSample[] {
    return this._stroke;
  }

  /** 上一次失败的比例 */
  get lastRatio(): number {
    return this._lastRatio;
  }

  /** 最近一次有效切割（渲染层 undo 恢复物体用） */
  get lastCut(): StrokeEvaluation | null {
    return this._lastCut;
  }

  /** 当前可用道具 */
  get availability(): ItemAvailability {
    return computeAvailability({
      cutSuccess: this._status === 'cleared',
      knivesRemaining: this._knives.remaining,
      inventory: this._inventory,
    });
  }

  /** 距离目标还差几个百分点（辅助展示） */
  get distance(): number {
    return differenceFromTarget(this._lastRatio);
  }

  // ---------------------------------------------------------------- 挥刀

  /** 开始一刀（手指按下）。仅在 playing 状态有效。 */
  beginStroke(x: number, y: number, t?: number): boolean {
    if (this._status !== 'playing') return false;
    this._status = 'stroking';
    this._stroke = [];
    this.addStrokePoint(x, y, t);
    this.events.emit('game:stroke-started', { x: Math.round(x), y: Math.round(y) });
    return true;
  }

  /** 追加一个采样点（设计稿坐标） */
  addStrokePoint(x: number, y: number, t?: number): void {
    if (this._status !== 'stroking') return;
    this._stroke.push({ x, y, ...(t !== undefined ? { t } : {}) });
    this.events.emit('game:stroke-moved', { x: Math.round(x), y: Math.round(y) });
  }

  /**
   * 结束一刀（手指抬起）：
   *   - 误触 / 没划到 → 直接回到 playing，不出刀不耗刀
   *   - 切到了 → 进入 cutting，广播「一刀结束」，渲染层播动画后调 commitCut()
   *
   * 矩形关卡走 evaluateStroke（既有行为基准，一个字不动）；
   * 其余形状走 evaluateStrokeOnPolygon（ADR-0004 多边形引擎，
   * 用「切刀那一刻」的 cutPolygon —— 浮动/旋转由渲染层先行同步）。
   *
   * @returns 本次刀路的评估结果；当前状态不允许挥刀时返回 null
   */
  endStroke(): StrokeEvaluation | null {
    if (this._status !== 'stroking') return null;
    const samples = this._stroke;
    this._stroke = [];

    const result =
      this.level.shape.type === 'rect'
        ? evaluateStroke(samples, this.rect, this.strokeOptions)
        : evaluateStrokeOnPolygon(samples, this.cutPolygon, this.strokeOptions);

    if (result.kind !== 'cut') {
      // 误触 / 没划到：不出刀（新的防误触机制，ADR-0003）
      this._status = 'playing';
      this.events.emit('game:stroke-ended', { result });
      return result;
    }

    this._pending = result;
    this._status = 'cutting';
    this.events.emit('game:stroke-ended', { result });
    return result;
  }

  /**
   * 提交判定结果（掉落动画结束后调用）。
   */
  commitCut(): void {
    if (!this._pending || this._pending.kind !== 'cut') return;
    const result: Extract<StrokeEvaluation, { kind: 'cut' }> = this._pending;
    this._pending = null;
    this._lastCut = result;

    if (result.hit) {
      // 切到 50%：0 消耗，直接通关（PRD 2.4）
      this._status = 'cleared';
      this.events.emit('game:cut-result', {
        ratio: result.ratio,
        success: true,
        knivesRemaining: this._knives.remaining,
      });
      this.events.emit('game:level-cleared', { ratio: result.ratio, knivesRemaining: this._knives.remaining });
      this.events.emit('item:availability', { undo: false, recut: false });
      return;
    }

    // 切错：−1 刀
    this._knivesBeforeCut = this._knives;
    this._knives = consumeKnife(this._knives);
    this._lastRatio = result.ratio;
    this._status = 'failed';

    const availability = computeAvailability({
      cutSuccess: false,
      knivesRemaining: this._knives.remaining,
      inventory: this._inventory,
    });

    this.events.emit('game:cut-result', {
      ratio: result.ratio,
      success: false,
      knivesRemaining: this._knives.remaining,
    });
    this.events.emit('game:failed', {
      ratio: result.ratio,
      emotion: emotionForRatio(result.ratio),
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

  // ---------------------------------------------------------------- 倒计时

  /** 推进倒计时一秒。由渲染 / 平台层的定时器驱动。 */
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
        this.useItem(ITEM_IDS.UNDO);
        break;
      case 'offer-recut':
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
        this.events.emit('item:availability', { undo: false, recut: false });
        break;
    }
  }

  // ---------------------------------------------------------------- 道具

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
      this._lastCut = null;
      this._countdown = cancelCountdown(this._countdown);
      this._status = 'playing';
      this.events.emit('item:used', { item, knivesRemaining: this._knives.remaining });
      this.events.emit('item:availability', { undo: false, recut: false });
      // 物体恢复未切状态（渲染层监听）
      this.events.emit('game:undo', {});
      return true;
    }

    // recut：+1 刀，回到游戏
    this._inventory = { ...this._inventory, recut: this._inventory.recut - 1 };
    this._knives = recutKnife(this._knives);
    this._countdown = cancelCountdown(this._countdown);
    this._status = 'playing';
    this.events.emit('item:used', { item, knivesRemaining: this._knives.remaining });
    this.events.emit('item:availability', { undo: false, recut: false });
    this.events.emit('game:undo', {});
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
    this.events.emit('game:undo', {});
    return true;
  }

  /** 重新开始一局（同一关卡，库存重置；机制状态回到基础多边形）。 */
  restart(): void {
    this._status = 'playing';
    this._knives = createKnifeState(this.level.initialKnives);
    this._inventory = createInventory();
    this._countdown = startCountdown(0);
    this._knivesBeforeCut = null;
    this._lastRatio = 0;
    this._lastCut = null;
    this._pending = null;
    this._stroke = [];
    this._shapeTransform = null;
    this.events.emit('game:restarted', { levelId: this.levelId });
    this.events.emit('item:availability', { undo: false, recut: false });
  }
}

export { TARGET_RATIO };
