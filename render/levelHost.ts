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
  loadProgress,
  nextLevel,
  recordClear,
  recordCut,
  saveProgress,
  type ChapterConfig,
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
    session.events.on('game:cut-result', ({ ratio, success }) => {
      this.runCuts += 1;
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

  private save(): void {
    saveProgress(this.platform.storage, this.progressStore);
  }
}
