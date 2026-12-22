/**
 * 验收辅助：调试 URL 参数（阶段 2 QA）
 *
 * ## 存在的理由
 *
 * 阶段 2 的人工验收有三条盲区，机器跑不到、只能靠人眼看：
 *   - 高光时刻的**节奏**（慢放 1.2s / 特写 / 金横幅）—— 差 1% 的刀要有人打出来；
 *   - 成就面板 / toast / 分享文案的**全量**样子（8 个成就一次全亮）；
 *   - 选关界面**全貌** + 无尽入口的**解锁态**（40 关全三星）。
 *
 * 所以加了这几个 URL 参数。**它们是调试开关，不是玩法**：
 *
 * ## 安全边界（重要）
 *
 *   1. **不写进真实进度键**：只要带了 `?debug=`，本局读写的一切存档
 *      （关卡进度 / 无尽纪录 / 成就）都走**独立命名空间**前缀
 *      （`cut-half.dbg.`），真实键（`cut-half.progress.v1` 等）一个字节都不动；
 *   2. **标记只在内存里生效**：「全成就解锁 / 全关卡通关」是叠加在真实存档上的
 *      **视图**，不落盘（真实存档照旧写自己的键）；
 *   3. **生产构建里也可用**（没有 if (import.meta.env.DEV) 之类的门槛），
 *      因为上面两条保证了它**无副作用** —— 拿不到真实存档的污染。
 *
 * ## 参数表
 *
 * | 参数 | 效果 |
 * |------|------|
 * | `?debug=nearmiss` | 进第 1 关自动打一刀 **49%**（差 1%）—— 慢放 / 特写 / 金横幅的观察入口 |
 * | `?debug=achievements` | 8 个成就全部解锁（面板 / toast / 分享文案验收） |
 * | `?debug=unlock-all` | 40 关全部标记通关 + 三星（选关界面全貌 + 无尽解锁态） |
 *
 * 多个参数可叠加（`?debug=nearmiss&debug=unlock-all`）。
 * `?endless=1`（跳过无尽开放条件）是既有的调试入口，不走本命名空间。
 */

import type { SettingsStorage } from './settings';
import type { AchievementDef, AchievementStore } from './achievements';
import type { LevelConfig } from './types';
import { type LevelProgress, type ProgressStore } from './progress';

/** 调试命名空间前缀：所有调试存档键都带它 —— 真实键不受影响 */
export const DEBUG_STORAGE_PREFIX = 'cut-half.dbg.';

/** 调试开关（由 URL 参数解析而来） */
export interface DebugFlags {
  /** `?debug=nearmiss`：自动打一刀 49%（差 1%），看高光节奏 */
  nearmiss: boolean;
  /** `?debug=achievements`：8 个成就全部解锁 */
  achievements: boolean;
  /** `?debug=unlock-all`：40 关全部通关 + 三星 */
  unlockAll: boolean;
}

/** 无调试开关 */
export const NO_DEBUG: DebugFlags = { nearmiss: false, achievements: false, unlockAll: false };

/**
 * 解析调试参数。
 *
 * @param read 读一个 URL 参数（返回 null = 没有）—— 传 `params.get` 即可；
 *   core 不碰 DOM 类型（URLSearchParams 是平台细节）。
 */
export function parseDebugFlags(read: (name: string) => string | null): DebugFlags {
  const values = read('debug');
  if (values === null) return { ...NO_DEBUG };
  const list = values
    .split(',')
    .map((v) => v.trim().toLowerCase())
    .filter((v) => v.length > 0);
  const has = (name: string): boolean => list.includes(name);
  return {
    nearmiss: has('nearmiss'),
    achievements: has('achievements'),
    unlockAll: has('unlock-all'),
  };
}

/** 是否处于调试模式（决定要不要切到独立命名空间） */
export function isDebugMode(flags: DebugFlags): boolean {
  return flags.nearmiss || flags.achievements || flags.unlockAll;
}

/**
 * 带命名空间的 storage 适配器：所有键加前缀。
 *
 * 调试模式下的关卡进度 / 无尽纪录 / 成就存档全部走它 ——
 * 真实存档键（`cut-half.progress.v1` …）不会被读写。
 *
 * 键的映射：`cut-half.progress.v1` → `cut-half.dbg.progress.v1`
 * （把 `cut-half.` 换成命名空间前缀；其他前缀的键直接加前缀）。
 */
export function namespacedStorage(
  storage: SettingsStorage,
  prefix: string = DEBUG_STORAGE_PREFIX,
): SettingsStorage {
  const map = (key: string): string =>
    key.startsWith('cut-half.') ? `${prefix}${key.slice('cut-half.'.length)}` : `${prefix}${key}`;
  return {
    read: (key) => storage.read(map(key)),
    write: (key, value) => storage.write(map(key), value),
  };
}

/**
 * 「全部关卡通关 + 三星」的**视图叠加**（调试用，不落盘）。
 *
 * 真实存档里没通关的关卡在这里显示为「已通关 / ★★★」，
 * 于是选关界面能看全 40 格、无尽入口也变成解锁态。
 */
export function withAllLevelsCleared(
  store: ProgressStore,
  levels: readonly LevelConfig[],
): ProgressStore {
  const merged: Record<string, LevelProgress> = { ...store.levels };
  for (const level of levels) {
    const current = merged[level.id];
    if (current?.cleared) continue;
    merged[level.id] = {
      cleared: true,
      stars: 3,
      bestDiffPct: 0,
      bestRatio: 50,
      cuts: current?.cuts ?? 0,
      ...(current?.closestHitPct !== undefined ? { closestHitPct: current.closestHitPct } : {}),
    };
  }
  return { levels: merged };
}

/**
 * 「全部成就解锁」的**视图叠加**（调试用，不落盘）。
 *
 * 返回的存档里 8 个成就都是已解锁（解锁时间 = now），
 * 成就面板与 toast 读的就是它 —— 真实成就存档不受影响。
 */
export function withAllAchievementsUnlocked(
  store: AchievementStore,
  defs: readonly AchievementDef[],
  now = Date.now(),
): AchievementStore {
  const unlocked: Record<string, number> = { ...store.unlocked };
  for (const def of defs) {
    if (unlocked[def.id] === undefined) unlocked[def.id] = now;
  }
  return { ...store, unlocked };
}
