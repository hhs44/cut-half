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
 *
 * ## ADR-0004 C2 的三处泛化
 *
 * 1. **单形状 → 多形状列表**（一刀双切）：
 *    一局可以有 1~3 个物体，每个物体有自己的基础多边形 / 机制变换 / 判定结果。
 *    旧的单形状 API（`basePolygon` / `cutPolygon` / `rect`）保留，
 *    语义变成「第 0 个物体」的视图 —— 老关卡行为逐字节不变。
 * 2. **单轮廓 → 多轮廓**（镂空形状）：
 *    每个物体是「外环 + 若干洞」，面积 = 外环 − 洞（整数域）。
 * 3. **无时限 → 每刀限时**（大关 4）：
 *    `advanceCutTimer(dtMs)` 由渲染层每帧驱动；到点 = 该刀判失败。
 */

import { EventBus } from './EventBus';
import type { CoreEventMap } from './events';
import {
  differenceFromTarget,
  evaluateStroke,
  evaluateStrokeOnObjects,
  evaluateStrokeOnPolygon,
  type StrokeEvaluation,
  type StrokeOptions,
  type StrokeSample,
} from './CutValidator';
import { shapeContours, transformContours, type ShapeContours } from './contours';
import { type Pt, type Rect } from './geometry';
import {
  cancelCountdown,
  resolveExpired,
  startCountdown,
  tickCountdown,
  type CountdownOutcome,
  type CountdownState,
} from './countdown';
import {
  advanceCutTimer,
  cancelCutTimer,
  cutTimerRemainingMs,
  cutTimerRemainingSeconds,
  startCutTimer,
  type CutTimerState,
} from './cutTimer';
import { emotionForRatio, gameOverMessage } from './emotion';
import { ENDLESS_ID_PREFIX } from './endless';
import { starsForClear } from './progress';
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
import {
  shapeBBoxOf,
  TARGET_RATIO,
  type LevelConfig,
  type MotionConfig,
  type ShapeConfig,
  type ShapeTransform,
} from './types';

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

/** 一局里的一个物体（ADR-0004 C2：单形状 → 多形状列表） */
export interface SessionObject {
  /** 物体序号（0 起） */
  index: number;
  /** 形状配置 */
  config: ShapeConfig;
  /** 基础判定多边形（外环；不含机制位移） */
  basePolygon: Pt[];
  /** 基础轮廓（外环 + 洞） */
  baseContours: ShapeContours;
  /** 包围盒（旋转变换的基准框） */
  box: Rect;
  /** 本物体自己的机制（shape.motion 覆盖关卡级 motion） */
  motion: MotionConfig | undefined;
  /** 切刀时刻的形状变换（null = 静态） */
  transform: ShapeTransform | null;
}

export interface GameSessionOptions {
  /** 初始道具库存（MVP：undo 1 次 + recut 1 次） */
  inventory?: ItemInventory;
  /** 刀路判定参数（去噪/误触阈值） */
  strokeOptions?: StrokeOptions;
  /**
   * 连击奖励刀（阶段 2 C3）：开局额外刀数（完美连击达 N 的奖励，core/knives 域）。
   * `levelConfig.initialKnives` 保持基础值 —— 星级口径不被奖励污染，
   * 本局实际刀数 = initialKnives + knifeBonus；重开同关奖励不没收。
   */
  knifeBonus?: number;
}

export class GameSession {
  readonly events = new EventBus<CoreEventMap>();

  private readonly level: LevelConfig;
  private readonly levelId: string;
  private readonly strokeOptions: StrokeOptions;
  /** 本局的物体列表（1~3 个；单形状关卡只有一个） */
  private readonly _objects: SessionObject[];

  private _status: GameStatus = 'playing';
  private _knives: KnifeState;
  private _inventory: ItemInventory;
  private _countdown: CountdownState;
  /** 本刀的限时状态（无时限关卡 = limitMs 0 的空状态） */
  private _cutTimer: CutTimerState;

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
  /** 连击奖励刀（开局额外刀数；重开不没收） */
  private readonly _knifeBonus: number;
  /**
   * 本局**有效出刀数**（星级口径的唯一数据源）。
   *
   * - 切错 / 超时各 +1（都消耗了刀）；
   * - **撤销剑（含倒计时到点的自动撤销）把这把刀还回去 → 计数 −1**
   *   （那一刀等于没出：撤销后刀数复原，通关面板的「首刀即中」徽标也是按它算的）；
   * - 星级 = `starsForClear(cutsThisRun, level.initialKnives)`：
   *   一刀命中 3 星 / 两刀 2 星 / 三刀 1 星（ADR-0004 §一）；
   * - 「一刀命中」判定（`game:perfect-cut`）用的也是这个计数 —— 与星级口径同源。
   */
  private _cutsThisRun = 0;

  constructor(level: LevelConfig, options: GameSessionOptions = {}) {
    this.level = level;
    this.levelId = level.id;
    this.strokeOptions = options.strokeOptions ?? {};
    this._knifeBonus = Math.max(0, Math.floor(options.knifeBonus ?? 0));
    this._knives = createKnifeState(level.initialKnives + this._knifeBonus);
    this._inventory = options.inventory ? { ...options.inventory } : createInventory();
    this._countdown = startCountdown(0);
    // 空闲态：时限已知，但**不在跑**（计时只在挥刀期间进行）
    this._cutTimer = idleCutTimer(level.timeLimitSeconds);

    const configs: ShapeConfig[] = [level.shape, ...(level.extraShapes ?? [])];
    this._objects = configs.map((config, index) => {
      const contours = shapeContours(config);
      return {
        index,
        config,
        basePolygon: contours.outer,
        baseContours: contours,
        box: shapeBBoxOf(config),
        motion: config.motion ?? level.motion,
        transform: null,
      };
    });
  }

  // ---------------------------------------------------------------- 读取

  get levelConfig(): LevelConfig {
    return this.level;
  }

  /** 本局的物体列表（多形状 / 一刀双切） */
  get objects(): readonly SessionObject[] {
    return this._objects;
  }

  /** 物体个数（单形状关卡 = 1） */
  get objectCount(): number {
    return this._objects.length;
  }

  /** 物体包围盒（rect 关卡 = 判定矩形；其余形状 = 多边形包围盒）。每次返回新对象。 */
  get rect(): Rect {
    return { ...this._objects[0].box };
  }

  /** 全部物体的包围盒 */
  get rects(): Rect[] {
    return this._objects.map((o) => ({ ...o.box }));
  }

  /** 关卡机制（缺省 static —— 渲染层据此决定是否驱动 setShapeTransform） */
  get motion(): MotionConfig | undefined {
    return this.level.motion;
  }

  /** 每个物体自己的机制（shape.motion 覆盖关卡级 motion） */
  get motions(): (MotionConfig | undefined)[] {
    return this._objects.map((o) => o.motion);
  }

  /** 基础判定多边形（静态关卡直接用它判定） */
  get basePolygon(): Pt[] {
    return this._objects[0].basePolygon;
  }

  /** 全部物体的基础判定多边形 */
  get basePolygons(): Pt[][] {
    return this._objects.map((o) => o.basePolygon);
  }

  /** 全部物体的基础轮廓（外环 + 洞） */
  get baseContours(): ShapeContours[] {
    return this._objects.map((o) => o.baseContours);
  }

  /** 当前判定多边形（= 基础多边形 + 切刀时刻变换；矩形关卡的旧路径不走这里） */
  get cutPolygon(): Pt[] {
    return this.cutContours[0].outer;
  }

  /** 全部物体的当前判定轮廓（外环 + 洞，含切刀时刻的变换） */
  get cutContours(): ShapeContours[] {
    return this._objects.map((o) =>
      o.transform ? transformContours(o.baseContours, o.box, o.transform) : o.baseContours,
    );
  }

  /** 全部物体的当前判定多边形（外环） */
  get cutPolygons(): Pt[][] {
    return this.cutContours.map((c) => c.outer);
  }

  /** 本刀的限时状态（HUD 读它显示剩余秒数） */
  get cutTimer(): CutTimerState {
    return this._cutTimer;
  }

  /** 本刀剩余毫秒（无限时 = Infinity） */
  get cutTimerRemainingMs(): number {
    return cutTimerRemainingMs(this._cutTimer);
  }

  /** 本刀剩余秒数（HUD 直接显示这个；无限时 = Infinity） */
  get cutTimerRemainingSeconds(): number {
    return cutTimerRemainingSeconds(this._cutTimer);
  }

  /** 本关是否有限时（true = HUD 要显示倒计时） */
  get hasTimeLimit(): boolean {
    return this._cutTimer.limitMs > 0;
  }

  /**
   * 同步浮动/旋转/变形状态（切刀那一刻的形状状态）。
   * 渲染层每帧动画时调用（建议用 shapes.motionTransformAt 保持同相位）；
   * 静态关卡不用调。传 null / 恒等变换 = 回到基础多边形。
   *
   * @param transform 形状变换
   * @param index     物体序号（缺省 = 第 0 个物体；单形状关卡的既有调用方式不变）
   */
  setShapeTransform(transform: ShapeTransform | null, index = 0): void {
    const object = this._objects[index];
    if (!object) return;
    object.transform = isIdentityTransform(transform) ? null : { ...transform };
  }

  /**
   * 一次性同步所有物体的变换（一刀双切：每个物体各动各的）。
   * 渲染层每帧调一次即可 —— 判定侧与显示侧共用这一份变换（同相位）。
   */
  setShapeTransforms(transforms: ReadonlyArray<ShapeTransform | null>): void {
    for (let i = 0; i < this._objects.length; i += 1) {
      this.setShapeTransform(transforms[i] ?? null, i);
    }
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

  /**
   * 本局**有效出刀数**（星级口径的唯一数据源，见 `_cutsThisRun` 的注释）。
   * 渲染层与宿主层都读它算星，不再各自维护计数器（避免面板与存档各算各的）。
   */
  get cutsThisRun(): number {
    return this._cutsThisRun;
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
    // 每刀独立计时：从手指按下 / 第一笔采样起算
    this._cutTimer = startCutTimer(
      this.level.timeLimitSeconds ? this.level.timeLimitSeconds * 1000 : 0,
    );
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
   * 推进本刀的计时（渲染层每帧调一次，喂这一帧过的毫秒数）。
   *
   * 到点 = **该刀判失败**：走现有失败流程（失败面板 + 3 秒倒计时 +
   * 撤销剑 / 再切一刀），**不冻结形状动画**（冻结会破坏同相位纪律）。
   */
  advanceCutTimer(deltaMs: number): void {
    if (this._status !== 'stroking') return;
    if (!this._cutTimer.running) return;
    this._cutTimer = advanceCutTimer(this._cutTimer, deltaMs);
    if (!this._cutTimer.expired) return;
    this.failByTimeout();
  }

  /**
   * 结束一刀（手指抬起）：
   *   - 误触 / 没划到 → 直接回到 playing，不出刀不耗刀（**本刀计时作废**）
   *   - 切到了 → 进入 cutting，广播「一刀结束」，渲染层播动画后调 commitCut()
   *
   * 单形状单轮廓关卡走 evaluateStroke（矩形）/ evaluateStrokeOnPolygon（其余形状）
   * —— **既有行为基准，一个字不动**；
   * 镂空形状 / 多物体关卡走 evaluateStrokeOnObjects（ADR-0004 C2：
   * 净面积口径 + 一刀双切）。
   *
   * @returns 本次刀路的评估结果；当前状态不允许挥刀时返回 null
   */
  endStroke(): StrokeEvaluation | null {
    if (this._status !== 'stroking') return null;
    const samples = this._stroke;
    this._stroke = [];

    // 限时到点（渲染层没来得及 tick，但采样时已超时）→ 判失败
    if (this._cutTimer.expired) {
      this.failByTimeout();
      return null;
    }

    const result = this.evaluateCurrentStroke(samples);

    if (result.kind !== 'cut') {
      // 误触 / 没划到：不出刀（新的防误触机制，ADR-0003）；本刀计时作废
      this._cutTimer = cancelCutTimer(this._cutTimer);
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
   * 取消这一笔（**不是**正常收笔）。
   *
   * 浏览器把这一段手势判成滚动 / 系统打断时，会发 `pointercancel` 把指针流
   * 收走 —— 那一笔只剩 1~2 个采样点，拿去判定必然是「误触」，而且会让
   * 状态卡在 `stroking`（「按着」）。所以取消要做三件事：
   *   1. 丢掉这一笔的采样（**不把残留点算成一笔**）；
   *   2. 不出刀、不耗刀（本刀计时作废）；
   *   3. 状态回到 `playing`（**不卡在「按着」**）。
   *
   * ⚠️ 判定口径（阈值 / 取直 / 比例）一个字不动 —— 这里只管输入的生命周期。
   */
  cancelStroke(): void {
    if (this._status !== 'stroking') return;
    this._stroke = [];
    this._cutTimer = cancelCutTimer(this._cutTimer);
    this._status = 'playing';
  }

  /** 判定这一刀（单物体单轮廓 → 旧路径；否则 → 多轮廓 / 多物体路径） */
  private evaluateCurrentStroke(samples: readonly StrokeSample[]): StrokeEvaluation {
    const contours = this.cutContours;
    const single = this._objects.length === 1 && contours[0].holes.length === 0;
    if (single) {
      // 旧路径：一个字不动（矩形走 evaluateStroke，其余形状走 evaluateStrokeOnPolygon）
      if (this.level.shape.type === 'rect') {
        return evaluateStroke(samples, this.rect, this.strokeOptions);
      }
      return evaluateStrokeOnPolygon(samples, contours[0].outer, this.strokeOptions);
    }
    return evaluateStrokeOnObjects(samples, contours, this.strokeOptions);
  }

  /**
   * 提交判定结果（掉落动画结束后调用）。
   */
  commitCut(): void {
    if (!this._pending || this._pending.kind !== 'cut') return;
    const result: Extract<StrokeEvaluation, { kind: 'cut' }> = this._pending;
    this._pending = null;
    this._lastCut = result;
    this._cutsThisRun += 1;

    if (result.hit) {
      // 切到 50%：0 消耗，直接通关（PRD 2.4）
      this._status = 'cleared';
      this.events.emit('game:cut-result', {
        ratio: result.ratio,
        success: true,
        knivesRemaining: this._knives.remaining,
      });
      // 一刀命中（本局第一刀就中了）：完美连击的数据源（阶段 2 C3）。
      // 先于 level-cleared 发 —— 通关面板读连击数时已是最新。
      if (this._cutsThisRun === 1) {
        this.events.emit('game:perfect-cut', {
          levelId: this.levelId,
          ratio: result.ratio,
          knivesRemaining: this._knives.remaining,
          endless: this.levelId.startsWith(ENDLESS_ID_PREFIX),
        });
      }
      // 通关事件带上**权威的刀数与星级**（ADR-0004 §一）：
      // 渲染层的通关面板与宿主层的进度存档都读这一份，
      // 面板与选关界面从此不会再各算各的（曾出现「面板 3 星 / 存档 2 星」）。
      this.events.emit('game:level-cleared', {
        ratio: result.ratio,
        knivesRemaining: this._knives.remaining,
        /** 本局有效出刀数（含制胜那一刀；撤销掉的不算） */
        cuts: this._cutsThisRun,
        /** 按基础刀数算出的星级（一刀命中 3 星 / 两刀 2 星 / 三刀 1 星） */
        stars: starsForClear(this._cutsThisRun, this.level.initialKnives),
      });
      this.events.emit('analytics:cut', {
        levelId: this.levelId,
        ratio: result.ratio,
        reason: 'cut',
        knivesRemaining: this._knives.remaining,
        stars: starsForClear(this._cutsThisRun, this.level.initialKnives),
      });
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
    this.events.emit('analytics:cut', {
      levelId: this.levelId,
      ratio: result.ratio,
      reason: 'cut',
      knivesRemaining: this._knives.remaining,
      stars: null,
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

  /**
   * 限时到点 → 该刀判失败（ADR-0004 C2 大关 4）。
   *
   * 与「切错」走**同一条失败流程**：−1 刀 → 失败面板 → 3 秒倒计时 →
   * 撤销剑 / 再切一刀。区别只有两点：
   *   - 没有真正的切割结果（ratio 记 0，事件里带 reason='timeout'）；
   *   - **不冻结形状动画** —— core 不碰任何变换状态，渲染层照常动画。
   */
  private failByTimeout(): void {
    this._stroke = [];
    this._pending = null;
    this._knivesBeforeCut = this._knives;
    this._knives = consumeKnife(this._knives);
    this._lastRatio = 0;
    this._status = 'failed';
    this._cutsThisRun += 1;

    const availability = computeAvailability({
      cutSuccess: false,
      knivesRemaining: this._knives.remaining,
      inventory: this._inventory,
    });

    this.events.emit('game:cut-timeout', {
      elapsedMs: this._cutTimer.elapsedMs,
      limitMs: this._cutTimer.limitMs,
      knivesRemaining: this._knives.remaining,
    });
    this.events.emit('game:cut-result', {
      ratio: 0,
      success: false,
      knivesRemaining: this._knives.remaining,
      reason: 'timeout',
    });
    this.events.emit('analytics:cut', {
      levelId: this.levelId,
      ratio: 0,
      reason: 'timeout',
      knivesRemaining: this._knives.remaining,
      stars: null,
    });
    this.events.emit('game:failed', {
      ratio: 0,
      emotion: emotionForRatio(0),
      knivesRemaining: this._knives.remaining,
      availability,
      reason: 'timeout',
    });
    this.events.emit('item:availability', availability);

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
      // 撤销 = 这一刀没出过（刀还回去了）→ 有效出刀数 −1。
      // 星级与「首刀即中」徽标都按有效刀数算：撤销一次再命中 = 一刀命中 = 3 星。
      this._cutsThisRun = Math.max(0, this._cutsThisRun - 1);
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
    this._knives = createKnifeState(this.level.initialKnives + this._knifeBonus);
    this._inventory = createInventory();
    this._countdown = startCountdown(0);
    this._knivesBeforeCut = null;
    this._lastRatio = 0;
    this._lastCut = null;
    this._pending = null;
    this._stroke = [];
    this._cutsThisRun = 0;
    for (const object of this._objects) object.transform = null;
    this._cutTimer = idleCutTimer(this.level.timeLimitSeconds);
    this.events.emit('game:restarted', { levelId: this.levelId });
    this.events.emit('item:availability', { undo: false, recut: false });
  }
}

/** 空闲态的限时器：时限已知，但不在跑（挥刀时才开表） */
function idleCutTimer(timeLimitSeconds: number | undefined): CutTimerState {
  return cancelCutTimer(startCutTimer(timeLimitSeconds ? timeLimitSeconds * 1000 : 0));
}

/** 变换是否恒等（位移 / 旋转 / 缩放都没有） */
function isIdentityTransform(transform: ShapeTransform | null): boolean {
  if (!transform) return true;
  return (
    (transform.dx ?? 0) === 0 &&
    (transform.dy ?? 0) === 0 &&
    (transform.angleDeg ?? 0) === 0 &&
    (transform.scaleX ?? 1) === 1 &&
    (transform.scaleY ?? 1) === 1
  );
}

export { TARGET_RATIO };
