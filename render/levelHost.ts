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
  loadAchievementStore,
  loadEndlessProgress,
  loadProgress,
  nextLevel,
  parseAchievementsFile,
  recordClear,
  recordCut,
  recordEndlessRun,
  saveAchievementStore,
  saveEndlessProgress,
  saveProgress,
  achOnCutFailed,
  achOnLevelCleared,
  achOnPerfectClear,
  aggregateStats,
  comboConsumeBonus,
  evaluateAchievements,
  NO_DEBUG,
  withAllAchievementsUnlocked,
  withAllLevelsCleared,
  type AchievementDef,
  type AchievementStore,
  type AchievementsConfig,
  type AggregateStats,
  type ChapterConfig,
  type DebugFlags,
  type EndlessProgress,
  type LevelConfig,
  type ProgressStore,
  type SettingsStorage,
} from '../core';
import type { Platform } from '../platform/types';
import achievementsJson from '../data/achievements.json';

/** 成就配置（data/achievements.json 单一事实来源；解析失败 = 启动期炸，脏数据不进游戏） */
const ACHIEVEMENTS_FILE = parseAchievementsFile(achievementsJson);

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

  // ---- 阶段 2 C3：成就系统 + 完美连击（ADR-0004 §四）----
  /**
   * 成就视图数据：定义（data/achievements.json）+ 存档快照（解锁 / 连击 / 计数）
   * + 聚合统计（面板进度用）。**渲染层只读这一份，不自己判定。**
   */
  getAchievements?(): {
    defs: AchievementDef[];
    store: AchievementStore;
    stats: AggregateStats;
    cfg: AchievementsConfig;
  };
  /**
   * 「下一关」推进路径的开局（通关面板的「下一关 / 下一章」走这里）：
   * 与 `startLevel` 唯一的差别是**消费完美连击的 +1 刀奖励**
   * （连击达 N → 下一关初始刀数 +1，每关最多一次；从菜单 / 选关进入不消费）。
   */
  startLevelWithComboBonus?(level: LevelConfig): void;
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
  /**
   * 存档适配器（缺省 = 平台存储）。
   *
   * 调试模式（`?debug=*`）注入的是**带命名空间的适配器**
   * （`cut-half.dbg.` 前缀）—— 真实存档键一个字节都不动。
   */
  storage?: SettingsStorage;
  /** 调试开关（`?debug=nearmiss|achievements|unlock-all`；缺省 = 全关） */
  debug?: DebugFlags;
}

/**
 * 关卡宿主实现。
 *
 * 口径（core 的 recordCut / recordClear 一个字不改）：
 *   - 切错的刀 → recordCut（记最佳差距 + 累计刀数）
 *   - 切中的那一刀 → recordClear（通关 + 星级 + 最佳成绩）
 *   （切中时 core 同时发 cut-result 与 level-cleared，这里只记一次，不重复计数）
 *
 * **星级口径（ADR-0004 §一 · 阶段 2 QA 修正）**：星数按 core 在
 * `game:level-cleared` 里给的**权威值**记（`cuts` 有效出刀数 + 基础刀数），
 * 宿主层**不再自己数刀** —— 面板与存档从此同源。
 */
export class LevelApp {
  private readonly platform: Platform;
  private readonly levels: LevelConfig[];
  private readonly chapters: ChapterConfig[];
  private readonly install: (session: GameSession) => void;
  private readonly debugLevel: LevelConfig | undefined;
  /** 存档适配器（调试模式下是带命名空间的适配器） */
  private readonly storage: SettingsStorage;
  /** 调试开关（`?debug=*`） */
  private readonly debug: DebugFlags;

  private progressStore: ProgressStore;
  private endlessStore: EndlessProgress;
  /** 成就存档（阶段 2 C3：解锁 / 完美连击 / 事件计数；独立键 cut-half.achievements.v1） */
  private achievementStore: AchievementStore;
  private current: GameSession;
  /** 本局是否用过道具（素手成就：连续不用道具通关） */
  private runUsedItem = false;
  /** 本局失败刀里的最小 |ratio−50|（险胜数据位；null = 还没失手过） */
  private runClosestDiffPct: number | null = null;
  /** 最近一次通关的附加信息 */
  private lastClear: { levelId: string; prevBestDiffPct: number | null } | null = null;

  constructor(options: LevelAppOptions) {
    this.platform = options.platform;
    this.levels = options.levels;
    this.chapters = options.chapters;
    this.install = options.install;
    this.storage = options.storage ?? options.platform.storage;
    this.debug = options.debug ?? NO_DEBUG;
    this.debugLevel = options.debugLevelId
      ? options.levels.find((l) => l.id === options.debugLevelId)
      : undefined;
    this.progressStore = loadProgress(this.storage);
    this.endlessStore = loadEndlessProgress(this.storage);
    this.achievementStore = loadAchievementStore(this.storage);

    const first = this.debugLevel ?? options.levels[0];
    this.current = options.initialSession ?? new GameSession(first);
    this.bindProgress(this.current, first);
  }

  /** 当前这一局的 session（换关后对象会换） */
  get session(): GameSession {
    return this.current;
  }

  /**
   * 当前进度**视图**（渲染层读的）。
   *
   * 调试模式 `?debug=unlock-all` 时叠加一层「全部关卡通关 + 三星」——
   * 只在内存里生效（真实存档照旧写自己的键），于是选关界面能看全 40 格、
   * 无尽入口变成解锁态。
   */
  get progress(): ProgressStore {
    if (!this.debug.unlockAll) return this.progressStore;
    return withAllLevelsCleared(this.progressStore, this.levels);
  }

  /** 渲染层要用的宿主视图 */
  get host(): LevelHost {
    return {
      levels: this.levels,
      chapters: this.chapters,
      getProgress: () => this.progress,
      startLevel: (level) => this.startLevel(level),
      startNextLevel: () => this.startLevel(this.pickNextLevel()),
      getLastClear: () => this.lastClear,
      startEndless: (level) => this.startEndless(level),
      getEndlessProgress: () => this.endlessStore,
      isEndlessUnlocked: () => this.isEndlessUnlocked(),
      getAchievements: () => this.getAchievements(),
      startLevelWithComboBonus: (level) => this.startLevelWithComboBonus(level),
    };
  }

  /** 开一关：建 session、接管进度记录、装进渲染层 */
  startLevel(level: LevelConfig): void {
    const session = new GameSession(level);
    this.bindProgress(session, level);
    this.current = session;
    this.runUsedItem = false;
    this.runClosestDiffPct = null;
    this.install(session);
  }

  /**
   * 「下一关」推进路径的开局（阶段 2 C3）：消费完美连击的 +1 刀奖励。
   *
   * 奖励只挂在**乘胜追击**的推进上（通关面板「下一关 / 下一章」）——
   * 从主菜单「开始游戏」/ 选关场景进入**不消费**（口径见 PRD 6.9）。
   * `levelConfig.initialKnives` 保持基础值：星级口径不被奖励刀污染
   * （bindProgress 记星用的是 data 里的原关卡）。
   */
  startLevelWithComboBonus(level: LevelConfig): void {
    const { store, bonus } = comboConsumeBonus(this.achievementStore);
    this.achievementStore = store;
    if (bonus > 0) this.saveAchievements();
    const session = new GameSession(level, { knifeBonus: bonus });
    this.bindProgress(session, level);
    this.current = session;
    this.runUsedItem = false;
    this.runClosestDiffPct = null;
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
    this.runUsedItem = false;
    this.runClosestDiffPct = null;
    this.install(session);
  }

  // ---------------------------------------------------------------- 成就（阶段 2 C3）

  /** 成就视图数据（渲染层只读这一份，判定全在 core 的纯函数里） */
  getAchievements(): {
    defs: AchievementDef[];
    store: AchievementStore;
    stats: AggregateStats;
    cfg: AchievementsConfig;
  } {
    return {
      defs: ACHIEVEMENTS_FILE.achievements,
      // 调试模式 `?debug=achievements`：8 个成就在**视图**里全部解锁
      //（不落盘 —— 真实成就存档照旧写自己的键）。
      store: this.debug.achievements
        ? withAllAchievementsUnlocked(this.achievementStore, ACHIEVEMENTS_FILE.achievements)
        : this.achievementStore,
      stats: this.statsSnapshot(),
      cfg: ACHIEVEMENTS_FILE,
    };
  }

  /**
   * 调试模式 `?debug=achievements`：把 8 个成就的解锁事件**逐个**发出去
   * （渲染层的 toast 读这个事件）—— 入口在渲染层就绪之后调用。
   *
   * 一次只显示一个 toast，所以间隔 1.2s 一个才看得清；
   * 成就面板本身一次就展示全部 8 条（那是主路径）。
   */
  async emitDebugAchievementToasts(intervalMs = 1200): Promise<void> {
    if (!this.debug.achievements) return;
    for (const def of ACHIEVEMENTS_FILE.achievements) {
      this.current.events.emit('game:achievement-unlocked', {
        id: def.id,
        name: def.name,
        icon: def.icon,
      });
      await new Promise<void>((resolve) => {
        this.platform.setTimeout(resolve, intervalMs);
      });
    }
  }

  /**
   * 立刻按当前聚合统计判定一次成就（**调试模式用**）。
   *
   * 有了它，`?debug=unlock-all` 的「40 关全三星」也会让**聚合类成就**
   * （全三星 / 初出茅庐 / 首刀即中）在面板与 toast 里真的成立 ——
   * 否则选关界面全解锁了，成就面板却还写着「未解锁」，两处对不上。
   * （正常游戏路径的判定时机不变：失手 / 通关时各判一次。）
   */
  refreshAchievements(): void {
    this.evaluateAndSave();
  }

  /** 判定用聚合快照（core 的 aggregateStats：唯一扫全关卡数据的地方） */
  private statsSnapshot(): AggregateStats {
    return aggregateStats({
      progress: this.progress,
      endless: this.endlessStore,
      levels: this.levels,
      achievements: this.achievementStore,
    });
  }

  /** 判定 + 持久化 + 广播新解锁（发在当前 session 的总线上，渲染层 toast 只读） */
  private evaluateAndSave(): void {
    const { store, unlocked } = evaluateAchievements(
      ACHIEVEMENTS_FILE.achievements,
      this.statsSnapshot(),
      this.achievementStore,
    );
    this.achievementStore = store;
    this.saveAchievements();
    for (const def of unlocked) {
      this.current.events.emit('game:achievement-unlocked', {
        id: def.id,
        name: def.name,
        icon: def.icon,
      });
    }
  }

  private saveAchievements(): void {
    saveAchievementStore(this.storage, this.achievementStore);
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
    // 用**进度视图**（调试模式 `?debug=unlock-all` 时叠加了「全通关」层）
    return this.levels.every((l) => levelProgress(this.progress, l.id).cleared);
  }

  /**
   * 「开始游戏」的目标关：**下一未通关关**（core 的 nextLevel）。
   * 全通关时回到第 1 关 —— 无尽模式按 ADR-0004 排在 C2，先不做占位。
   * 调试 URL `?level=<id>` 优先（兼容旧的调试入口）。
   */
  private pickNextLevel(): LevelConfig {
    if (this.debugLevel && !levelProgress(this.progress, this.debugLevel.id).cleared) {
      return this.debugLevel;
    }
    const allCleared = this.levels.every((l) => levelProgress(this.progress, l.id).cleared);
    if (allCleared) return this.levels[0];
    return nextLevel(this.progress, this.levels) ?? this.levels[0];
  }

  /**
   * 把一局的刀数与成绩记进 core/progress + 成就存档（阶段 2 C3 扩展）。
   *
   * 监听器在**渲染层订阅之前**注册（建 session 时就绑），
   * 这样通关面板打开时进度已经是最新（面板要读「此前最佳差 X%」/ 连击数）。
   *
   * 成就侧的口径（core/achievements 的纯函数，这里只喂事件）：
   *   - 任何失手（切错 / 超时）→ 连败 +1、对应模式的完美连击打断；
   *   - 一刀命中（core 发 game:perfect-cut，本局第一刀就中）→ 连击 +1；
   *   - 通关 → 韧性旗标（连败 ≥ 阈值）/ 素手连击 / 险胜计数 / 最险命中入档。
   */
  private bindProgress(session: GameSession, level: LevelConfig): void {
    const endless = level.id.startsWith('endless-');
    session.events.on('game:cut-result', ({ ratio, success, reason }) => {
      if (!success) {
        this.achievementStore = achOnCutFailed(this.achievementStore, endless);
      }
      // 超时（每刀限时到点）**不记成绩**：core 给的 ratio 是 0，
      // 照记会变成「这一关的最好成绩是差 50%」—— 玩家白拿一次「最佳」还把纪录搞脏。
      // （core 的口径：超时 = 这一刀没切出结果，不进成绩榜。渲染层负责跳过。）
      if (reason === 'timeout') {
        this.evaluateAndSave();
        return;
      }
      if (!success) {
        this.progressStore = recordCut(this.progressStore, level.id, ratio);
        // 险胜数据位：本局失败刀里最接近 50% 的一刀（通关时随 recordClear 入档）
        const diff = Math.abs(ratio - 50);
        this.runClosestDiffPct =
          this.runClosestDiffPct === null ? diff : Math.min(this.runClosestDiffPct, diff);
        this.save();
        this.evaluateAndSave();
        return;
      }
    });
    session.events.on('item:used', () => {
      this.runUsedItem = true;
    });
    session.events.on('game:restarted', () => {
      this.runUsedItem = false;
      this.runClosestDiffPct = null;
    });
    session.events.on('game:perfect-cut', () => {
      // 一刀命中 → 完美连击 +1（跨关保留；core 的纯状态机）
      this.achievementStore = achOnPerfectClear(this.achievementStore, ACHIEVEMENTS_FILE, endless);
    });
    session.events.on('game:level-cleared', ({ ratio, cuts }) => {
      // 先记下「此前最佳」——切中之后最佳就变成 0% 了
      this.lastClear = {
        levelId: level.id,
        prevBestDiffPct: levelProgress(this.progressStore, level.id).bestDiffPct,
      };
      // **刀数用 core 给的权威值**（`cuts` = 有效出刀数，撤销剑撤销掉的不算）：
      // 宿主层不再自己数刀 —— 面板显示的星级与这里存档的星级从此同源。
      this.progressStore = recordClear(
        this.progressStore,
        level.id,
        ratio,
        cuts,
        level.initialKnives,
        endless ? null : this.runClosestDiffPct,
      );
      this.achievementStore = achOnLevelCleared(this.achievementStore, {
        cfg: ACHIEVEMENTS_FILE,
        endless,
        usedItem: this.runUsedItem,
        runClosestDiffPct: endless ? null : this.runClosestDiffPct,
      });
      this.runUsedItem = false;
      this.runClosestDiffPct = null;
      this.save();
      this.evaluateAndSave();
    });
  }

  /**
   * 无尽局的记录器（阶段 2 C2-render；C3 扩展成就计数）。
   *
   * 口径：
   *   - 只记「最佳差多少 %」与累计出刀数（core 的 `recordEndlessRun`）；
   *   - **不进关卡进度**（不计星数、不解锁）；
   *   - 超时那一刀同样**不记**（core 给的 ratio=0 不是真实比例）；
   *   - 成就侧（C3）：无尽的一刀命中喂**无尽连击**（与关卡连击分开计数），
   *     失手打断无尽连击、连败 +1；无尽通关只清连败，不喂素手 / 险胜。
   */
  private bindEndless(session: GameSession): void {
    session.events.on('game:cut-result', ({ ratio, reason, success }) => {
      if (!success) this.achievementStore = achOnCutFailed(this.achievementStore, true);
      if (reason === 'timeout') {
        this.evaluateAndSave();
        return;
      }
      const diff = Math.abs(ratio - 50);
      this.endlessStore = recordEndlessRun(this.endlessStore, diff, ratio);
      this.saveEndless();
    });
    session.events.on('game:perfect-cut', () => {
      this.achievementStore = achOnPerfectClear(this.achievementStore, ACHIEVEMENTS_FILE, true);
    });
    session.events.on('game:level-cleared', () => {
      this.achievementStore = achOnLevelCleared(this.achievementStore, {
        cfg: ACHIEVEMENTS_FILE,
        endless: true,
        usedItem: false,
        runClosestDiffPct: null,
      });
      this.evaluateAndSave();
    });
  }

  private save(): void {
    saveProgress(this.storage, this.progressStore);
  }

  private saveEndless(): void {
    saveEndlessProgress(this.storage, this.endlessStore);
  }
}
