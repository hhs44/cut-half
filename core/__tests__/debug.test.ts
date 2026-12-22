/**
 * 阶段 2 QA：调试参数（core/debug.ts）
 *
 * 验收辅助的三条硬约束（这里逐条钉死）：
 *   1. 调试存档走**独立命名空间** —— 真实进度键一个字节都不动；
 *   2. 「全成就解锁 / 全关卡通关」是**内存视图叠加**，不落盘；
 *   3. 生产构建里也可用（没有 DEV 门槛），因为前两条保证它无副作用。
 */

import { describe, expect, it } from 'vitest';
import {
  isDebugMode,
  namespacedStorage,
  parseDebugFlags,
  withAllAchievementsUnlocked,
  withAllLevelsCleared,
} from '../debug';
import { createMemoryStorage } from '../settings';
import { emptyProgress, type ProgressStore } from '../progress';
import { emptyAchievementStore, type AchievementDef } from '../achievements';
import type { LevelConfig } from '../types';

const LEVELS: LevelConfig[] = [
  {
    id: 'l1',
    name: 'l1',
    chapter: 1,
    initialKnives: 3,
    countdownSeconds: 3,
    targetRatio: 50,
    background: 0,
    shape: { type: 'rect', x: 0, y: 0, width: 10, height: 10, color: 1 },
  },
  {
    id: 'l2',
    name: 'l2',
    chapter: 2,
    initialKnives: 3,
    countdownSeconds: 3,
    targetRatio: 50,
    background: 0,
    shape: { type: 'rect', x: 0, y: 0, width: 10, height: 10, color: 1 },
  },
];

describe('调试参数解析', () => {
  it('没有 ?debug= → 全关', () => {
    const flags = parseDebugFlags(() => null);
    expect(flags).toEqual({ nearmiss: false, achievements: false, unlockAll: false });
    expect(isDebugMode(flags)).toBe(false);
  });

  it('?debug=nearmiss', () => {
    const flags = parseDebugFlags((name) => (name === 'debug' ? 'nearmiss' : null));
    expect(flags.nearmiss).toBe(true);
    expect(isDebugMode(flags)).toBe(true);
  });

  it('多个参数可叠加（逗号分隔）', () => {
    const flags = parseDebugFlags(() => 'achievements,unlock-all');
    expect(flags.achievements).toBe(true);
    expect(flags.unlockAll).toBe(true);
    expect(flags.nearmiss).toBe(false);
  });
});

describe('调试存档命名空间', () => {
  it('写进的是带前缀的键，真实键不受影响', () => {
    const real = createMemoryStorage();
    const dbg = namespacedStorage(real);
    dbg.write('cut-half.progress.v1', '{"levels":{}}');
    expect(real.read('cut-half.progress.v1')).toBeNull();
    expect(real.read('cut-half.dbg.progress.v1')).toBe('{"levels":{}}');
  });

  it('读也只读命名空间里的键', () => {
    const real = createMemoryStorage();
    real.write('cut-half.progress.v1', 'real');
    real.write('cut-half.dbg.progress.v1', 'dbg');
    expect(namespacedStorage(real).read('cut-half.progress.v1')).toBe('dbg');
  });
});

describe('调试视图叠加（不落盘）', () => {
  it('全关卡通关：没通关的关卡显示为已通关 + 三星，真实存档不动', () => {
    const real: ProgressStore = emptyProgress();
    const view = withAllLevelsCleared(real, LEVELS);
    expect(view.levels.l1.cleared).toBe(true);
    expect(view.levels.l1.stars).toBe(3);
    expect(view.levels.l2.stars).toBe(3);
    expect(real.levels.l1).toBeUndefined(); // 真实存档没被动过
  });

  it('全成就解锁：8 个成就都在视图里解锁，真实存档不动', () => {
    const defs: AchievementDef[] = [
      { id: 'a1', name: 'A1', description: '', icon: '🎯', goal: 1, condition: { kind: 'stat', stat: 'totalCuts', gte: 1 } },
      { id: 'a2', name: 'A2', description: '', icon: '🌟', goal: null, condition: { kind: 'flag', flag: 'allThreeStars' } },
    ];
    const real = emptyAchievementStore();
    const view = withAllAchievementsUnlocked(real, defs, 1234);
    expect(view.unlocked.a1).toBe(1234);
    expect(view.unlocked.a2).toBe(1234);
    expect(real.unlocked).toEqual({});
  });
});
