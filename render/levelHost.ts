/**
 * 关卡宿主（阶段 2 C1-render）—— app 层与渲染层之间的那层胶水。
 *
 * 职责：**关卡目录 + 进度 + 开关关**。
 * - 关卡目录来自 `data/levels.json`（经 core 的 parseLevelsFile 校验）；
 * - 进度走 core/progress（loadProgress / saveProgress / recordCut / recordClear），
 *   持久化用平台层注入的 storage（浏览器 localStorage / tt setStorageSync）；
 * - 换关 = 换一个 core 的 GameSession（session 与关卡绑定），通过 `install` 回调
 *   交给渲染层（`GameRenderer.installSession`）。
 *
 * **渲染层不碰存储、不碰 session 生命周期** —— 它只认 `LevelHost` 接口。
 * 没有显式传 host 的旧入口（如 tt）会拿到这里的**默认宿主**，
 * 行为与浏览器入口一致（选关 / 进度 / 下一关都有）。
 */

import {
  GameSession,
  levelProgress,
  loadEndlessProgress,
  loadProgress,
  nextLevel,
  recordClear,
  recordCut,
  recordEndlessRun,
  saveEndlessProgress,
  saveProgress,
  type ChapterConfig,
  type EndlessProgress,
  type LevelConfig,
  type ProgressStore,
} from '../core';
import type { Platform } from '../platform/types';

/** 渲染层消费「关卡目录 + 进度 + 开关关」的接口 */
export interface LevelHost {
  /** 全部关卡（顺序 = 关卡地图顺序） */
  readonly levels: LevelConfig[];
  /** 大关元数据（名称 / emoji / 主题色） */
  readonly chapters: ChapterConfig[];
  /** 当前进度快照 */
  getProgress(): ProgressStore;
  /** 开指定关卡（宿主负责建 session / 换 session） */
  startLevel(level: LevelConfig): void;
  /** 主菜单「开始游戏」：下一未通关关（全通关时回第 1 关） */
  startNextLevel(): void;
  /** 最近一次通关的附加信息（通关面板显示「此前最佳差 X%」用） */
  getLastClear?(): { levelId: string; prevBestDiffPct: number | null } | null;

  // ---- 阶段 2 C2-render：无尽模式（ADR-0004 §五）----
  /**
   * 开一局**无尽**关卡（关卡由渲染层用 core 的 `generateEndlessLevel` 生成后传进来）。
   *
   * 与普通关卡的差别：**不进关卡进度**（不计星数、不解锁、不写进 `progressStore`），
   * 成绩只记进无尽纪录（`ENDLESS_KEY` 独立存档键）。
   */
  startEndless?(level: LevelConfig): void;
  /** 无尽纪录快照（最佳「差多少 %」/ 累计出刀） */
  getEndlessProgress?(): EndlessProgress;
  /** 无尽模式是否解锁（口径：**通关全部关卡**后解锁） */
  isEndlessUnlocked?(): boolean;
}

export interface LevelAppOptions {
  platform: Platform;
  levels: LevelConfig[];
  chapters: ChapterConfig[];
  /** 换关时把新 session 装进渲染层 */
  install: (session: GameSession) => void;
  /** 起步用的 session（不传则自己建一个） */
  initialSession?: GameSession;
  /** 调试 URL `?level=<id>`：优先进这一关 */
  debugLevelId?: string;
}

/**
 * 关卡宿主实现。
 *
 * 口径（core 的 recordCut / recordClear 一个字不改）：
 *   - 切错的刀 → recordCut（记最佳差距 + 累计刀数）
 *   - 切中的那一刀 → recordClear（通关 + 星级 + 最佳差距）
 *   （切中时 core 同时发 cut-result 与 level-cleared，这里只记一次，不重复计数）
 */
export class LevelApp {
  private readonly platform: Platform;
  private readonly levels: LevelConfig[];
  private readonly chapters: ChapterConfig[];
  private readonly install: (session: GameSession) => void;
  private readonly debugLevel: LevelConfig | undefined;

  private progressStore: ProgressStore;
  private endlessStore: EndlessProgress;
  private current: GameSession;
  /** 本局已出刀数（星级：一刀 3 星 / 两刀 2 星 / 三刀 1 星） */
  private runCuts = 0;
  /** 最近一次通关的附加信息 */
  private lastClear: { levelId: string; prevBestDiffPct: number | null } | null = null;

  constructor(options: LevelAppOptions) {
    this.platform = options.platform;
    this.levels = options.levels;
    this.chapters = options.chapters;
    this.install = options.install;
    this.debugLevel = options.debugLevelId
      ? options.levels.find((l) => l.id === options.debugLevelId)
      : undefined;
    this.progressStore = loadProgress(options.platform.storage);
    this.endlessStore = loadEndlessProgress(options.platform.storage);

    const first = this.debugLevel ?? options.levels[0];
    this.current = options.initialSession ?? new GameSession(first);
    this.bindProgress(this.current, first);
  }

  /** 当前这一局的 session（换关后对象会换） */
  get session(): GameSession {
    return this.current;
  }

  /** 当前进度快照 */
  get progress(): ProgressStore {
    return this.progressStore;
  }

  /** 渲染层要用的宿主视图 */
  get host(): LevelHost {
    return {
      levels: this.levels,
      chapters: this.chapters,
      getProgress: () => this.progressStore,
      startLevel: (level) => this.startLevel(level),
      startNextLevel: () => this.startLevel(this.pickNextLevel()),
      getLastClear: () => this.lastClear,
      startEndless: (level) => this.startEndless(level),
      getEndlessProgress: () => this.endlessStore,
      isEndlessUnlocked: () => this.isEndlessUnlocked(),
    };
  }

  /** 开一关：建 session、接管进度记录、装进渲染层 */
  startLevel(level: LevelConfig): void {
    const session = new GameSession(level);
    this.bindProgress(session, level);
    this.current = session;
    this.runCuts = 0;
    this.install(session);
  }

  /**
   * 开一局**无尽**关卡（阶段 2 C2-render · ADR-0004 §五）。
   *
   * 与 `startLevel` 的差别只有一处：**不进关卡进度**。
   * 无尽关卡的 id 是 `endless-<seed>-<round>`，不在关卡目录里，
   * 若照普通关卡记进度就会在 `progressStore.levels` 里留下一条野记录
   * （还会被当成「已通关」参与解锁链）—— 所以这里走单独的记录器。
   */
  startEndless(level: LevelConfig): void {
    const session = new GameSession(level);
    this.bindEndless(session);
    this.current = session;
    this.runCuts = 0;
    this.install(session);
  }

  /** 无尽纪录快照 */
  getEndlessProgress(): EndlessProgress {
    return this.endlessStore;
  }

  /**
   * 无尽模式的开放条件：**通关全部关卡**后解锁（主程口径）。
   *
   * 判定走 core 的进度（`levelProgress(...).cleared`），渲染层不自己写规则。
   */
  isEndlessUnlocked(): boolean {
    if (this.levels.length === 0) return false;
    return this.levels.every((l) => levelProgress(this.progressStore, l.id).cleared);
  }

  /**
   * 「开始游戏」的目标关：**下一未通关关**（core 的 nextLevel）。
   * 全通关时回到第 1 关 —— 无尽模式按 ADR-0004 排在 C2，先不做占位。
   * 调试 URL `?level=<id>` 优先（兼容旧的调试入口）。
   */
  private pickNextLevel(): LevelConfig {
    if (this.debugLevel && !levelProgress(this.progressStore, this.debugLevel.id).cleared) {
      return this.debugLevel;
    }
    const allCleared = this.levels.every((l) => levelProgress(this.progressStore, l.id).cleared);
    if (allCleared) return this.levels[0];
    return nextLevel(this.progressStore, this.levels) ?? this.levels[0];
  }

  /**
   * 把一局的刀数与成绩记进 core/progress。
   *
   * 监听器在**渲染层订阅之前**注册（建 session 时就绑），
   * 这样通关面板打开时进度已经是最新（面板要读「此前最佳差 X%」）。
   */
  private bindProgress(session: GameSession, level: LevelConfig): void {
    session.events.on('game:cut-result', ({ ratio, success, reason }) => {
      this.runCuts += 1;
      // 超时（每刀限时到点）**不记成绩**：core 给的 ratio 是 0，
      // 照记会变成「这一关的最好成绩是差 50%」—— 玩家白拿一次「最佳」还把纪录搞脏。
      // （core 的口径：超时 = 这一刀没切出结果，不进成绩榜。渲染层负责跳过。）
      if (reason === 'timeout') return;
      if (!success) {
        this.progressStore = recordCut(this.progressStore, level.id, ratio);
        this.save();
      }
    });
    session.events.on('game:restarted', () => {
      this.runCuts = 0;
    });
    session.events.on('game:level-cleared', ({ ratio }) => {
      // 先记下「此前最佳」——切中之后最佳就变成 0% 了
      this.lastClear = {
        levelId: level.id,
        prevBestDiffPct: levelProgress(this.progressStore, level.id).bestDiffPct,
      };
      this.progressStore = recordClear(
        this.progressStore,
        level.id,
        ratio,
        this.runCuts,
        level.initialKnives,
      );
      this.save();
    });
  }

  /**
   * 无尽局的记录器（阶段 2 C2-render）。
   *
   * 口径：
   *   - 只记「最佳差多少 %」与累计出刀数（core 的 `recordEndlessRun`）；
   *   - **不进关卡进度**（不计星数、不解锁）；
   *   - 超时那一刀同样**不记**（core 给的 ratio=0 不是真实比例）。
   */
  private bindEndless(session: GameSession): void {
    session.events.on('game:cut-result', ({ ratio, reason }) => {
      if (reason === 'timeout') return;
      const diff = Math.abs(ratio - 50);
      this.endlessStore = recordEndlessRun(this.endlessStore, diff, ratio);
      this.saveEndless();
    });
  }

  private save(): void {
    saveProgress(this.platform.storage, this.progressStore);
  }

  private saveEndless(): void {
    saveEndlessProgress(this.platform.storage, this.endlessStore);
  }
}
