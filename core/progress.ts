/**
 * 关卡进程（ADR-0004 §一）：三星评价 + 解锁链 + 每关最佳成绩
 *
 * 纯逻辑、纯函数；持久化走注入的 storage 适配器（与 core/settings.ts
 * 同一套模式 —— core 不碰平台 API，浏览器 localStorage / tt setStorageSync
 * 由平台层注入）。
 *
 * 口径（ADR-0004 §一 原文 + 阶段 2 QA 的最终澄清）：
 *   - 一刀命中 = ⭐⭐⭐、两刀 = ⭐⭐、三刀 = ⭐（通关最少保底 1 星）
 *   - 刻度用**基础刀数**（`initialKnives`）：奖励刀（完美连击 +1 / 再切一刀）
 *     不进刻度，只是余量
 *   - 「刀数」= **有效出刀数**：撤销剑撤销掉的那一刀不算
 *   - 每关记最佳「差多少 %」（|比例 − 50| 的最小值，重玩目标明确）
 *   - 解锁链：通关第 N 大关**全部小关**解锁第 N+1 大关（第 1 大关常开）
 *   - 星级取历史最高（重玩更优才升级，持平/更差不动）
 */

import type { SettingsStorage } from './settings';
import { TARGET_RATIO, type LevelConfig } from './types';

export const PROGRESS_KEY = 'cut-half.progress.v1';

/** 单关进度（零值 = 从未玩过） */
export interface LevelProgress {
  /** 是否通关过 */
  cleared: boolean;
  /** 历史最高星级（0 = 未通关） */
  stars: 0 | 1 | 2 | 3;
  /** 最佳成绩：|比例 − 50| 的最小值（百分点；null = 还没出过刀） */
  bestDiffPct: number | null;
  /** 取得最佳成绩那一刀的实际比例 */
  bestRatio: number | null;
  /** 累计出刀数（统计用） */
  cuts: number;
  /**
   * 最险命中（阶段 2 C3，可选字段）：该关「先差一点、随后制胜」过的局里，
   * 制胜前失败刀的最小 |比例 − 50|（百分点）。
   *
   * 通关刀恒为 0% 差距（严格 === 50），bestDiffPct 分不出「险胜」——
   * 这个字段就是「差 1% 险胜」类高光 / 成就的数据位。
   * **只在真的发生过「先险后胜」时才写入**：旧存档没有它（按无记录处理），
   * 老调用不传参数则字段不出现（既有单测的 toEqual 字面量不受影响）。
   */
  closestHitPct?: number;
}

/** 进度仓库：关卡 id → 单关进度 */
export interface ProgressStore {
  levels: Record<string, LevelProgress>;
}

export function emptyProgress(): ProgressStore {
  return { levels: {} };
}

export function zeroLevelProgress(): LevelProgress {
  return { cleared: false, stars: 0, bestDiffPct: null, bestRatio: null, cuts: 0 };
}

/** 读取单关进度（没玩过给零值） */
export function levelProgress(store: ProgressStore, levelId: string): LevelProgress {
  return store.levels[levelId] ?? zeroLevelProgress();
}

/** |比例 − 目标|（百分点） */
export function diffPctOf(ratio: number): number {
  return Math.abs(ratio - TARGET_RATIO);
}

/**
 * 通关星级（ADR-0004 §一 的**最终口径**）：
 *   - **一刀命中 = 3 星 / 两刀 = 2 星 / 三刀 = 1 星**（超过三刀保底 1 星）；
 *   - 刻度 = 关卡的**基础刀数**（data 的 `initialKnives`，40 关恒为 3）；
 *     **奖励刀不进入刻度** —— 完美连击的 +1 刀与「再切一刀」道具只是余量，
 *     一刀命中仍按 1 刀算 3 星（C3 已定：`levelConfig.initialKnives` 恒为基础值）；
 *   - `cutsThrown` = 本局**有效出刀数**：撤销剑（含倒计时自动撤销）撤销掉的那一刀
 *     不计入（刀已经还回去了，等于没出这一刀）—— 见 core/GameSession 的 `cutsThisRun`；
 *   - 重玩取历史最高（见 recordClear）。
 */
export function starsForClear(cutsThrown: number, initialKnives = 3): 1 | 2 | 3 {
  // 刻度上限 3 星（星级是三档制；基础刀数 < 3 的关卡按自己的刀数缩放）
  const scale = Math.max(1, Math.min(3, Math.floor(initialKnives)));
  const cuts = Math.max(1, Math.floor(cutsThrown));
  return Math.max(1, Math.min(scale, scale + 1 - cuts)) as 1 | 2 | 3;
}

function withBetterScore(
  entry: LevelProgress,
  ratio: number,
): { bestDiffPct: number; bestRatio: number } {
  const diff = diffPctOf(ratio);
  if (entry.bestDiffPct === null || diff < entry.bestDiffPct) {
    return { bestDiffPct: diff, bestRatio: ratio };
  }
  return { bestDiffPct: entry.bestDiffPct, bestRatio: entry.bestRatio ?? ratio };
}

/** 记一刀（未通关的刀也要记）：只更新最佳成绩与累计刀数。 */
export function recordCut(store: ProgressStore, levelId: string, ratio: number): ProgressStore {
  const entry = levelProgress(store, levelId);
  const next: LevelProgress = {
    ...entry,
    cuts: entry.cuts + 1,
    ...withBetterScore(entry, ratio),
  };
  return { levels: { ...store.levels, [levelId]: next } };
}

/**
 * 记通关：星级取历史最高；最佳成绩继续取最小差距（通关那刀差距必为 0）。
 *
 * @param cutsThrown 这一局从开局到制胜**有效**出了几刀
 *   （撤销剑撤销掉的那一刀不算 —— 见 core/GameSession 的 `cutsThisRun`）。
 *   ⚠️ 撤销**不回退成绩记录**（最佳差距 / 累计出刀次数照旧记）：
 *   撤销回退的是「星级口径的刀数」与刀数状态，不是挥刀历史。
 * @param initialKnives 关卡的**基础刀数**（刻度用；奖励刀不进来）。
 * @param runClosestDiffPct （阶段 2 C3，可选）本局失败刀里的最小 |比例 − 50|：
 *   「先差一点、随后制胜」的险胜证据，取历史最小写进 `closestHitPct`。
 *   不传 / null（本局没有失手刀）→ 字段不动（老行为逐字节不变）。
 */
export function recordClear(
  store: ProgressStore,
  levelId: string,
  ratio: number,
  cutsThrown: number,
  initialKnives = 3,
  runClosestDiffPct?: number | null,
): ProgressStore {
  const entry = levelProgress(store, levelId);
  const stars = starsForClear(cutsThrown, initialKnives);
  const nextClosest =
    runClosestDiffPct !== undefined && runClosestDiffPct !== null
      ? entry.closestHitPct === undefined
        ? runClosestDiffPct
        : Math.min(entry.closestHitPct, runClosestDiffPct)
      : entry.closestHitPct;
  const next: LevelProgress = {
    cleared: true,
    stars: Math.max(entry.stars, stars) as 1 | 2 | 3,
    cuts: entry.cuts + 1,
    ...withBetterScore(entry, ratio),
    ...(nextClosest === undefined ? {} : { closestHitPct: nextClosest }),
  };
  return { levels: { ...store.levels, [levelId]: next } };
}

// ---------------------------------------------------------------- 大关 / 解锁链

/** 某一大关的全部小关（按 levels 数组中的出现顺序） */
export function levelsInChapter(levels: readonly LevelConfig[], chapter: number): LevelConfig[] {
  return levels.filter((l) => (l.chapter ?? 1) === chapter);
}

/** 已出现的大关序号列表（从 levels 数据推导，连续从 1 起） */
export function chaptersIn(levels: LevelConfig[]): number[] {
  const set = new Set(levels.map((l) => l.chapter ?? 1));
  return [...set].sort((a, b) => a - b);
}

/** 大关是否已通关（全部小关 cleared） */
export function isChapterCleared(store: ProgressStore, levels: readonly LevelConfig[], chapter: number): boolean {
  const inChapter = levelsInChapter(levels, chapter);
  if (inChapter.length === 0) return false;
  return inChapter.every((l) => levelProgress(store, l.id).cleared);
}

/** 解锁链：第 1 大关常开；第 N 大关解锁 ⟺ 第 N−1 大关全部小关通关。 */
export function isChapterUnlocked(store: ProgressStore, levels: readonly LevelConfig[], chapter: number): boolean {
  if (chapter <= 1) return true;
  return isChapterCleared(store, levels, chapter - 1);
}

/** 单关是否可玩（= 所在大关已解锁） */
export function isLevelUnlocked(store: ProgressStore, levels: readonly LevelConfig[], levelId: string): boolean {
  const level = levels.find((l) => l.id === levelId);
  if (!level) return false;
  return isChapterUnlocked(store, levels, level.chapter ?? 1);
}

/** 推荐的下一关：第一个未通关的已解锁关卡（全通后回到最后一关）。 */
export function nextLevel(
  store: ProgressStore,
  levels: readonly LevelConfig[],
): LevelConfig | undefined {
  for (const level of levels) {
    if (!levelProgress(store, level.id).cleared && isLevelUnlocked(store, levels, level.id)) {
      return level;
    }
  }
  return levels[levels.length - 1];
}

/** 全部星数总和（关卡选择界面 / 解锁进度展示用） */
export function totalStars(store: ProgressStore): number {
  return Object.values(store.levels).reduce((s, e) => s + e.stars, 0);
}

// ---------------------------------------------------------------- 持久化

/** 从存储读取；缺失 / 损坏 / 结构不对时回退空进度（和 settings 同一套防御） */
export function loadProgress(storage: SettingsStorage): ProgressStore {
  try {
    const raw = storage.read(PROGRESS_KEY);
    if (!raw) return emptyProgress();
    const parsed = JSON.parse(raw) as Partial<ProgressStore>;
    if (typeof parsed !== 'object' || parsed === null || typeof parsed.levels !== 'object') {
      return emptyProgress();
    }
    const levels: Record<string, LevelProgress> = {};
    for (const [id, value] of Object.entries(parsed.levels)) {
      if (typeof value !== 'object' || value === null) continue;
      const v = value as Partial<LevelProgress>;
      levels[id] = {
        cleared: v.cleared === true,
        stars: (v.stars === 1 || v.stars === 2 || v.stars === 3 ? v.stars : 0) as 0 | 1 | 2 | 3,
        bestDiffPct: typeof v.bestDiffPct === 'number' && Number.isFinite(v.bestDiffPct) ? v.bestDiffPct : null,
        bestRatio: typeof v.bestRatio === 'number' && Number.isFinite(v.bestRatio) ? v.bestRatio : null,
        cuts: typeof v.cuts === 'number' && Number.isFinite(v.cuts) && v.cuts >= 0 ? Math.floor(v.cuts) : 0,
        // 最险命中（C3）：旧存档没有就按「无记录」处理（字段不出现），不炸
        ...(typeof v.closestHitPct === 'number' && Number.isFinite(v.closestHitPct) && v.closestHitPct >= 0
          ? { closestHitPct: v.closestHitPct }
          : {}),
      };
    }
    return { levels };
  } catch {
    return emptyProgress();
  }
}

/** 写入存储；存储不可用（隐私模式等）静默降级为会话内进度 */
export function saveProgress(storage: SettingsStorage, store: ProgressStore): void {
  try {
    storage.write(PROGRESS_KEY, JSON.stringify(store));
  } catch {
    // 静默降级
  }
}

// ---------------------------------------------------------------- 无尽模式纪录

/** 无尽模式的存档键（与关卡进度分开存 —— 无尽不计星数、不解锁） */
export const ENDLESS_KEY = 'cut-half.endless.v1';

/** 无尽模式纪录（只记「最佳差多少 %」） */
export interface EndlessProgress {
  /** 最佳成绩：|比例 − 50| 的最小值（百分点；null = 还没出过刀） */
  bestDiffPct: number | null;
  /** 取得最佳成绩那一刀的实际比例 */
  bestRatio: number | null;
  /** 累计出刀数（统计用） */
  cuts: number;
}

/** 空纪录（还没玩过） */
export function emptyEndlessProgress(): EndlessProgress {
  return { bestDiffPct: null, bestRatio: null, cuts: 0 };
}

/**
 * 记一刀无尽成绩：只更新最佳「差多少 %」，**不计星数、不解锁**。
 *
 * @param diffPct 本刀与目标的差距（百分点）
 * @param ratio  本刀的实际比例
 */
export function recordEndlessRun(
  store: EndlessProgress,
  diffPct: number,
  ratio: number,
): EndlessProgress {
  const next: EndlessProgress = {
    bestDiffPct: store.bestDiffPct === null ? diffPct : Math.min(store.bestDiffPct, diffPct),
    bestRatio: store.bestDiffPct === null || diffPct < store.bestDiffPct ? ratio : store.bestRatio,
    cuts: store.cuts + 1,
  };
  return next;
}

/** 读取无尽纪录；缺失 / 损坏时回退空纪录 */
export function loadEndlessProgress(storage: SettingsStorage): EndlessProgress {
  try {
    const raw = storage.read(ENDLESS_KEY);
    if (!raw) return emptyEndlessProgress();
    const parsed = JSON.parse(raw) as Partial<EndlessProgress>;
    if (typeof parsed !== 'object' || parsed === null) return emptyEndlessProgress();
    return {
      bestDiffPct:
        typeof parsed.bestDiffPct === 'number' && Number.isFinite(parsed.bestDiffPct)
          ? parsed.bestDiffPct
          : null,
      bestRatio:
        typeof parsed.bestRatio === 'number' && Number.isFinite(parsed.bestRatio)
          ? parsed.bestRatio
          : null,
      cuts: typeof parsed.cuts === 'number' && Number.isFinite(parsed.cuts) && parsed.cuts >= 0
        ? Math.floor(parsed.cuts)
        : 0,
    };
  } catch {
    return emptyEndlessProgress();
  }
}

/** 写入无尽纪录；存储不可用时静默降级 */
export function saveEndlessProgress(storage: SettingsStorage, store: EndlessProgress): void {
  try {
    storage.write(ENDLESS_KEY, JSON.stringify(store));
  } catch {
    // 静默降级
  }
}
