/**
 * 成就系统 + 完美连击 + 高光数据位（ADR-0004 §四 · 阶段 2 C3）
 *
 * ## 分层纪律
 *
 *   - 成就**定义**（id / 名称 / 描述 / 条件 / 目标值）全部在 `data/achievements.json`，
 *     本文件只做「解析 + 校验 + 判定」，不写死任何成就内容；
 *   - 判定是**纯函数**：`aggregateStats`（从 progress / endless / 成就存档一次性聚合）
 *     + `evaluateAchievements`（声明式条件）；渲染层只读结果，不自己写规则；
 *   - 事件计数（险胜 / 素手 / 韧性 / 连击）也是纯状态转移：宿主层把 core 事件喂进来，
 *     存档风格与 `core/progress.ts` 完全一致（storage 适配器注入、损坏回退）。
 *
 * ## 完美连击（口径，主程拍板）
 *
 *   - 连击 = **连续多次一刀命中**（一局内第一刀就切中 50%）；
 *   - **跨关保留**：换关 / 回菜单不清零，只被「非一刀命中」打断
 *     （多刀通关、失败、超时 —— 即任何 success=false 的 cut-result）；
 *   - 关卡模式与无尽模式**各自计数**（互不打断：在无尽里失手不打断关卡连击）；
 *   - 连击达 N（data 配置，默认 3）的**倍数** → 待发放 +1 刀奖励；
 *     未消费不叠加（上限 bonusCap），**下一关初始刀数 +1**（走 core 的刀数域，
 *     不是判定放宽）；奖励由通关面板的「下一关」推进路径消费。
 *
 * ## 最险命中（progress.closestHitPct）
 *
 *   通关刀恒为 0% 差距（严格 === 50），「差 1% 险胜」类高光需要的是
 *   **制胜之前那一阶段的最小差距**：宿主在每局里跟踪失败刀的最小 |ratio−50|，
 *   通关时随 `recordClear` 的可选参数写进 `levelProgress.closestHitPct`
 *   （该关「先差一点、随后制胜」过的最小差距；可选字段 → 旧存档 / 旧调用不受影响）。
 */

import type { SettingsStorage } from './settings';
import { isChapterCleared, type EndlessProgress, type ProgressStore } from './progress';
import type { LevelConfig } from './types';

// ---------------------------------------------------------------- 数据类型

/** 声明式条件引用的聚合键（schema 的 enum 与这里保持一致） */
export const AGGREGATE_STAT_KEYS = [
  'firstCutClearLevels',
  'clearedChapters',
  'totalCuts',
  'narrowWins',
  'cleanClearStreak',
  'endlessBestCombo',
] as const;

export type AggregateStatKey = (typeof AGGREGATE_STAT_KEYS)[number];

/** 一次性旗标（聚合时算出， schema 的 enum 与这里保持一致） */
export const ACHIEVEMENT_FLAG_KEYS = ['overcameFailStreak', 'allThreeStars'] as const;

export type AchievementFlagKey = (typeof ACHIEVEMENT_FLAG_KEYS)[number];

export type AchievementCondition =
  | { kind: 'stat'; stat: AggregateStatKey; gte: number }
  | { kind: 'flag'; flag: AchievementFlagKey };

/** 成就定义（data/achievements.json 的一条） */
export interface AchievementDef {
  id: string;
  name: string;
  /** 条件描述（面板灰显时给玩家看） */
  description: string;
  icon: string;
  /** 计数型目标（面板显示 x / goal）；flag 型为 null */
  goal: number | null;
  condition: AchievementCondition;
}

/** 完美连击 / 高光 / 韧性的数值配置（全在 data，代码不写死） */
export interface AchievementsConfig {
  /** 连击达 rewardEvery（及其倍数）→ +bonusCap 刀（未消费不叠加） */
  combo: { rewardEvery: number; bonusCap: number };
  /** |比例 − 50| ≤ nearMissPct 的刀是「就差这么一点」 */
  highlight: { nearMissPct: number };
  /** 连败 failStreakNeeded 刀后通关 → 韧性旗标 */
  comeback: { failStreakNeeded: number };
}

export interface AchievementsFile {
  version?: number;
  combo: { rewardEvery: number; bonusCap: number };
  highlight: { nearMissPct: number };
  comeback: { failStreakNeeded: number };
  achievements: AchievementDef[];
}

// ---------------------------------------------------------------- 解析 + 校验

function fail(message: string): never {
  throw new Error(`成就配置非法: ${message}`);
}

function isFiniteInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && Math.floor(v) === v;
}

function parseCondition(raw: unknown, index: number): AchievementCondition {
  if (typeof raw !== 'object' || raw === null) fail(`achievements[${index}].condition 不是对象`);
  const c = raw as Record<string, unknown>;
  if (c.kind === 'stat') {
    if (typeof c.stat !== 'string' || !(AGGREGATE_STAT_KEYS as readonly string[]).includes(c.stat)) {
      fail(
        `achievements[${index}].condition.stat 必须是 ${AGGREGATE_STAT_KEYS.join(' / ')} 之一，收到 ${String(c.stat)}`,
      );
    }
    if (!isFiniteInt(c.gte) || (c.gte as number) < 1) {
      fail(`achievements[${index}].condition.gte 必须是 ≥1 的整数`);
    }
    return { kind: 'stat', stat: c.stat as AggregateStatKey, gte: c.gte as number };
  }
  if (c.kind === 'flag') {
    if (typeof c.flag !== 'string' || !(ACHIEVEMENT_FLAG_KEYS as readonly string[]).includes(c.flag)) {
      fail(
        `achievements[${index}].condition.flag 必须是 ${ACHIEVEMENT_FLAG_KEYS.join(' / ')} 之一，收到 ${String(c.flag)}`,
      );
    }
    return { kind: 'flag', flag: c.flag as AchievementFlagKey };
  }
  fail(`achievements[${index}].condition.kind 必须是 "stat" / "flag"，收到 ${String(c.kind)}`);
}

function parseAchievement(raw: unknown, index: number): AchievementDef {
  if (typeof raw !== 'object' || raw === null) fail(`achievements[${index}] 不是对象`);
  const a = raw as Record<string, unknown>;
  if (typeof a.id !== 'string' || a.id.length === 0) fail(`achievements[${index}].id 缺失`);
  if (typeof a.name !== 'string' || a.name.length === 0) fail(`achievements[${index}].name 缺失`);
  if (typeof a.description !== 'string' || a.description.length === 0) {
    fail(`achievements[${index}].description 缺失`);
  }
  if (typeof a.icon !== 'string' || a.icon.length === 0) fail(`achievements[${index}].icon 缺失`);
  if (a.goal !== null && !isFiniteInt(a.goal)) fail(`achievements[${index}].goal 必须是正整数或 null`);
  if (isFiniteInt(a.goal) && (a.goal as number) < 1) fail(`achievements[${index}].goal 必须 ≥ 1`);
  return {
    id: a.id,
    name: a.name,
    description: a.description,
    icon: a.icon,
    goal: (a.goal ?? null) as number | null,
    condition: parseCondition(a.condition, index),
  };
}

/** 解析并校验整份成就配置（风格同 core/levels.ts：脏数据挡在解析期） */
export function parseAchievementsFile(raw: unknown): AchievementsFile {
  if (typeof raw !== 'object' || raw === null) fail('成就文件不是对象');
  const file = raw as Record<string, unknown>;

  const combo = file.combo;
  if (typeof combo !== 'object' || combo === null) fail('combo 不是对象');
  const cb = combo as Record<string, unknown>;
  if (!isFiniteInt(cb.rewardEvery) || (cb.rewardEvery as number) < 2) {
    fail('combo.rewardEvery 必须是 ≥2 的整数（连击至少 2 连才有意义）');
  }
  if (!isFiniteInt(cb.bonusCap) || (cb.bonusCap as number) < 1 || (cb.bonusCap as number) > 3) {
    fail('combo.bonusCap 必须是 [1, 3] 的整数');
  }

  const highlight = file.highlight;
  if (typeof highlight !== 'object' || highlight === null) fail('highlight 不是对象');
  const hl = highlight as Record<string, unknown>;
  if (!isFiniteInt(hl.nearMissPct) || (hl.nearMissPct as number) < 1 || (hl.nearMissPct as number) > 5) {
    fail('highlight.nearMissPct 必须是 [1, 5] 的整数（百分点）');
  }

  const comeback = file.comeback;
  if (typeof comeback !== 'object' || comeback === null) fail('comeback 不是对象');
  const cc = comeback as Record<string, unknown>;
  if (!isFiniteInt(cc.failStreakNeeded) || (cc.failStreakNeeded as number) < 2) {
    fail('comeback.failStreakNeeded 必须是 ≥2 的整数');
  }

  if (!Array.isArray(file.achievements) || file.achievements.length === 0) {
    fail('achievements 必须是非空数组');
  }
  const achievements = file.achievements.map(parseAchievement);
  const ids = new Set<string>();
  for (const def of achievements) {
    if (ids.has(def.id)) fail(`成就 id 重复: ${def.id}`);
    ids.add(def.id);
  }

  return {
    ...(isFiniteInt(file.version) ? { version: file.version as number } : {}),
    combo: { rewardEvery: cb.rewardEvery as number, bonusCap: cb.bonusCap as number },
    highlight: { nearMissPct: hl.nearMissPct as number },
    comeback: { failStreakNeeded: cc.failStreakNeeded as number },
    achievements,
  };
}

// ---------------------------------------------------------------- 连击状态机

/** 完美连击状态（存档的一部分；关卡 / 无尽各自计数） */
export interface ComboState {
  /** 关卡模式：当前连击（连续一刀命中；跨关保留，被失手清零） */
  current: number;
  /** 关卡模式：历史峰值 */
  best: number;
  /** 无尽模式：当前连击 */
  endlessCurrent: number;
  /** 无尽模式：历史峰值 */
  endlessBest: number;
  /** 待发放的 +1 刀奖励（0 / bonusCap；未消费不叠加） */
  pendingKnifeBonus: number;
  /** 累计发放过的奖励次数（统计用） */
  rewardsGranted: number;
}

export interface AchievementStore {
  /** 已解锁：成就 id → 解锁时间戳（ms epoch） */
  unlocked: Record<string, number>;
  combo: ComboState;
  counters: {
    /** 连续失手刀数（切错 / 超时都算；任何通关清零；跨局保留） */
    failStreak: number;
    /** 连续不用道具通关（素手连击；用道具清零） */
    cleanClearStreak: number;
    /** 险胜次数（本局先差 ≤ 阈值、随后制胜） */
    narrowWins: number;
  };
  flags: {
    /** 韧性：连败 ≥ comeback.failStreakNeeded 后通关过 */
    overcameFailStreak: boolean;
  };
}

export const ACHIEVEMENTS_KEY = 'cut-half.achievements.v1';

export function emptyAchievementStore(): AchievementStore {
  return {
    unlocked: {},
    combo: {
      current: 0,
      best: 0,
      endlessCurrent: 0,
      endlessBest: 0,
      pendingKnifeBonus: 0,
      rewardsGranted: 0,
    },
    counters: { failStreak: 0, cleanClearStreak: 0, narrowWins: 0 },
    flags: { overcameFailStreak: false },
  };
}

/**
 * 一刀命中 → 连击 +1（跨关保留；关卡 / 无尽各自计数）。
 * 达 rewardEvery 的倍数 → 待发放 +bonusCap 刀（未消费不叠加）。
 */
export function achOnPerfectClear(
  store: AchievementStore,
  cfg: AchievementsConfig,
  endless: boolean,
): AchievementStore {
  const combo = store.combo;
  if (endless) {
    const endlessCurrent = combo.endlessCurrent + 1;
    return {
      ...store,
      combo: {
        ...combo,
        endlessCurrent,
        endlessBest: Math.max(combo.endlessBest, endlessCurrent),
      },
    };
  }
  const current = combo.current + 1;
  const atMultiple = cfg.combo.rewardEvery > 0 && current % cfg.combo.rewardEvery === 0;
  const pendingKnifeBonus = atMultiple ? cfg.combo.bonusCap : combo.pendingKnifeBonus;
  return {
    ...store,
    combo: {
      ...combo,
      current,
      best: Math.max(combo.best, current),
      pendingKnifeBonus,
    },
  };
}

/** 失手（切错 / 超时）→ 对应模式的连击清零（峰值 / 待发奖励保留）+ 连败计数 +1 */
export function achOnCutFailed(store: AchievementStore, endless: boolean): AchievementStore {
  return {
    ...store,
    combo: endless
      ? { ...store.combo, endlessCurrent: 0 }
      : { ...store.combo, current: 0 },
    counters: { ...store.counters, failStreak: store.counters.failStreak + 1 },
  };
}

/** 通关一局的收尾转移：韧性旗标 / 连败清零 / 素手连击 / 险胜计数 */
export function achOnLevelCleared(
  store: AchievementStore,
  opts: {
    cfg: AchievementsConfig;
    /** 无尽局的通关（只清连败，不喂素手 / 险胜） */
    endless: boolean;
    /** 本局是否用过道具（撤销 / 再切） */
    usedItem: boolean;
    /** 本局失败刀里的最小 |ratio−50|（null = 本局没有失手刀） */
    runClosestDiffPct: number | null;
  },
): AchievementStore {
  const { cfg, endless, usedItem, runClosestDiffPct } = opts;
  const overcame =
    !endless && store.counters.failStreak >= cfg.comeback.failStreakNeeded;
  return {
    ...store,
    counters: {
      failStreak: 0,
      cleanClearStreak: endless
        ? store.counters.cleanClearStreak
        : usedItem
          ? 0
          : store.counters.cleanClearStreak + 1,
      narrowWins:
        !endless && runClosestDiffPct !== null && runClosestDiffPct <= cfg.highlight.nearMissPct
          ? store.counters.narrowWins + 1
          : store.counters.narrowWins,
    },
    flags: { overcameFailStreak: store.flags.overcameFailStreak || overcame },
  };
}

/** 消费 +1 刀奖励（开下一关时）：返回拿走的刀数并把待发放清零 */
export function comboConsumeBonus(store: AchievementStore): {
  store: AchievementStore;
  bonus: number;
} {
  const bonus = store.combo.pendingKnifeBonus;
  if (bonus <= 0) return { store, bonus: 0 };
  return {
    store: {
      ...store,
      combo: {
        ...store.combo,
        pendingKnifeBonus: 0,
        rewardsGranted: store.combo.rewardsGranted + 1,
      },
    },
    bonus,
  };
}

// ---------------------------------------------------------------- 聚合

/** 判定用聚合快照（一次扫描，成就判定不再重复翻关卡数据） */
export interface AggregateStats {
  /** 累计出刀（关卡 + 无尽） */
  totalCuts: number;
  levelCuts: number;
  endlessCuts: number;
  /** 通关过的关卡数 */
  totalClears: number;
  levelCount: number;
  totalStars: number;
  maxStars: number;
  /** 一刀命中过的关卡数（stars === 3 ⟺ 历史上有一刀通关） */
  firstCutClearLevels: number;
  /** 全清的大关数 */
  clearedChapters: number;
  /** 险胜次数（成就存档计数） */
  narrowWins: number;
  /** 连续素手通关（成就存档计数） */
  cleanClearStreak: number;
  /** 无尽连击峰值（成就存档） */
  endlessBestCombo: number;
  /** 关卡连击峰值（展示用） */
  bestCombo: number;
  flags: {
    overcameFailStreak: boolean;
    /** 所有关卡三星 */
    allThreeStars: boolean;
  };
}

export interface AggregateStatsInput {
  progress: ProgressStore;
  endless: EndlessProgress;
  levels: readonly LevelConfig[];
  achievements: AchievementStore;
}

/**
 * 从 progress / endless 存档 + 成就存档聚合出判定用快照。
 *
 * 这是唯一扫全关卡数据的地方（求和 / 全清判定），
 * `evaluateAchievements` 只读这份快照 —— 判定不重复扫。
 */
export function aggregateStats(input: AggregateStatsInput): AggregateStats {
  const { progress, endless, levels, achievements } = input;
  let levelCuts = 0;
  let totalClears = 0;
  let totalStars = 0;
  let firstCutClearLevels = 0;
  for (const level of levels) {
    const entry = progress.levels[level.id];
    if (!entry) continue;
    levelCuts += entry.cuts;
    if (entry.cleared) totalClears += 1;
    totalStars += entry.stars;
    if (entry.stars === 3) firstCutClearLevels += 1;
  }
  // 野记录（不在关卡目录里的 id，如旧调试关）也计入出刀统计
  for (const [id, entry] of Object.entries(progress.levels)) {
    if (levels.some((l) => l.id === id)) continue;
    levelCuts += entry.cuts;
  }

  let clearedChapters = 0;
  const chapterNumbers = [...new Set(levels.map((l) => l.chapter ?? 1))];
  for (const chapter of chapterNumbers) {
    if (isChapterCleared(progress, levels, chapter)) clearedChapters += 1;
  }

  const levelCount = levels.length;
  return {
    totalCuts: levelCuts + endless.cuts,
    levelCuts,
    endlessCuts: endless.cuts,
    totalClears,
    levelCount,
    totalStars,
    maxStars: levelCount * 3,
    firstCutClearLevels,
    clearedChapters,
    narrowWins: achievements.counters.narrowWins,
    cleanClearStreak: achievements.counters.cleanClearStreak,
    endlessBestCombo: achievements.combo.endlessBest,
    bestCombo: achievements.combo.best,
    flags: {
      overcameFailStreak: achievements.flags.overcameFailStreak,
      allThreeStars:
        levelCount > 0 && levels.every((l) => (progress.levels[l.id]?.stars ?? 0) === 3),
    },
  };
}

// ---------------------------------------------------------------- 判定

/** 判定全部成就：返回新 store 与本次新解锁的成就（幂等，已解锁不重复发） */
export function evaluateAchievements(
  defs: readonly AchievementDef[],
  stats: AggregateStats,
  store: AchievementStore,
  now = Date.now(),
): { store: AchievementStore; unlocked: AchievementDef[] } {
  const unlocked: AchievementDef[] = [];
  const unlockedMap = { ...store.unlocked };
  for (const def of defs) {
    if (unlockedMap[def.id] !== undefined) continue;
    const pass =
      def.condition.kind === 'stat'
        ? stats[def.condition.stat] >= def.condition.gte
        : stats.flags[def.condition.flag] === true;
    if (!pass) continue;
    unlockedMap[def.id] = now;
    unlocked.push(def);
  }
  if (unlocked.length === 0) return { store, unlocked };
  return { store: { ...store, unlocked: unlockedMap }, unlocked };
}

// ---------------------------------------------------------------- 持久化

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  const n = Math.floor(v);
  if (n < min) return fallback;
  if (n > max) return max;
  return n;
}

/** 读取成就存档；缺失 / 损坏 / 结构不对 → 空存档（与 progress 同一套防御） */
export function loadAchievementStore(storage: SettingsStorage): AchievementStore {
  try {
    const raw = storage.read(ACHIEVEMENTS_KEY);
    if (!raw) return emptyAchievementStore();
    const parsed = JSON.parse(raw) as Partial<AchievementStore>;
    if (typeof parsed !== 'object' || parsed === null) return emptyAchievementStore();

    const unlocked: Record<string, number> = {};
    if (parsed.unlocked && typeof parsed.unlocked === 'object') {
      for (const [id, at] of Object.entries(parsed.unlocked)) {
        if (typeof at === 'number' && Number.isFinite(at)) unlocked[id] = at;
      }
    }

    const c = (parsed.combo ?? {}) as Partial<ComboState>;
    const counters = (parsed.counters ?? {}) as Partial<AchievementStore['counters']>;
    const flags = (parsed.flags ?? {}) as Partial<AchievementStore['flags']>;

    return {
      unlocked,
      combo: {
        current: clampInt(c.current, 0, Number.MAX_SAFE_INTEGER, 0),
        best: clampInt(c.best, 0, Number.MAX_SAFE_INTEGER, 0),
        endlessCurrent: clampInt(c.endlessCurrent, 0, Number.MAX_SAFE_INTEGER, 0),
        endlessBest: clampInt(c.endlessBest, 0, Number.MAX_SAFE_INTEGER, 0),
        pendingKnifeBonus: clampInt(c.pendingKnifeBonus, 0, 3, 0),
        rewardsGranted: clampInt(c.rewardsGranted, 0, Number.MAX_SAFE_INTEGER, 0),
      },
      counters: {
        failStreak: clampInt(counters.failStreak, 0, Number.MAX_SAFE_INTEGER, 0),
        cleanClearStreak: clampInt(counters.cleanClearStreak, 0, Number.MAX_SAFE_INTEGER, 0),
        narrowWins: clampInt(counters.narrowWins, 0, Number.MAX_SAFE_INTEGER, 0),
      },
      flags: { overcameFailStreak: flags.overcameFailStreak === true },
    };
  } catch {
    return emptyAchievementStore();
  }
}

/** 写入；存储不可用（隐私模式等）静默降级为会话内成就 */
export function saveAchievementStore(storage: SettingsStorage, store: AchievementStore): void {
  try {
    storage.write(ACHIEVEMENTS_KEY, JSON.stringify(store));
  } catch {
    // 静默降级
  }
}
