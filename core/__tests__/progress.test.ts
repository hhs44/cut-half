import { describe, expect, it } from 'vitest';
import {
  chaptersIn,
  diffPctOf,
  emptyProgress,
  isChapterCleared,
  isChapterUnlocked,
  isLevelUnlocked,
  levelProgress,
  levelsInChapter,
  loadProgress,
  nextLevel,
  PROGRESS_KEY,
  recordClear,
  recordCut,
  saveProgress,
  starsForClear,
  totalStars,
  zeroLevelProgress,
  type ProgressStore,
} from '../progress';
import { createMemoryStorage } from '../settings';
import type { LevelConfig } from '../types';

/** 3 大关 × 每关 2 小关的测试关卡表 */
function makeLevels(): LevelConfig[] {
  const mk = (id: string, chapter: number): LevelConfig => ({
    id,
    name: id,
    chapter,
    initialKnives: 3,
    countdownSeconds: 3,
    targetRatio: 50,
    background: 0,
    shape: { type: 'rect', x: 0, y: 0, width: 100, height: 100, color: 1 },
  });
  return [
    mk('c1l1', 1),
    mk('c1l2', 1),
    mk('c2l1', 2),
    mk('c2l2', 2),
    mk('c3l1', 3),
    mk('c3l2', 3),
  ];
}

describe('三星评价（ADR-0004：一刀 ⭐⭐⭐ / 两刀 ⭐⭐ / 三刀 ⭐）', () => {
  it('一刀命中 = 3 星', () => {
    expect(starsForClear(1)).toBe(3);
  });

  it('两刀 = 2 星', () => {
    expect(starsForClear(2)).toBe(2);
  });

  it('三刀 = 1 星', () => {
    expect(starsForClear(3)).toBe(1);
  });

  it('超过刀数上限（再切一刀道具）保底 1 星', () => {
    expect(starsForClear(4)).toBe(1);
    expect(starsForClear(99)).toBe(1);
  });

  it('diffPctOf：|比例 − 50|', () => {
    expect(diffPctOf(50)).toBe(0);
    expect(diffPctOf(47)).toBe(3);
    expect(diffPctOf(53)).toBe(3);
    expect(diffPctOf(0)).toBe(50);
    expect(diffPctOf(100)).toBe(50);
  });
});

describe('每关最佳成绩（差多少 %）', () => {
  it('首刀记录最佳成绩', () => {
    const s0 = emptyProgress();
    const s1 = recordCut(s0, 'l1', 47);
    const p = levelProgress(s1, 'l1');
    expect(p.cleared).toBe(false);
    expect(p.stars).toBe(0);
    expect(p.bestDiffPct).toBe(3);
    expect(p.bestRatio).toBe(47);
    expect(p.cuts).toBe(1);
  });

  it('更接近 50 的一刀更新最佳；更差的保持', () => {
    let s = emptyProgress();
    s = recordCut(s, 'l1', 40);
    s = recordCut(s, 'l1', 46);
    expect(levelProgress(s, 'l1').bestDiffPct).toBe(4);
    expect(levelProgress(s, 'l1').bestRatio).toBe(46);
    s = recordCut(s, 'l1', 30);
    expect(levelProgress(s, 'l1').bestDiffPct).toBe(4);
    expect(levelProgress(s, 'l1').bestRatio).toBe(46);
    expect(levelProgress(s, 'l1').cuts).toBe(3);
  });

  it('持平不覆盖（严格更优才更新）', () => {
    let s = emptyProgress();
    s = recordCut(s, 'l1', 46);
    s = recordCut(s, 'l1', 54);
    expect(levelProgress(s, 'l1').bestDiffPct).toBe(4);
    expect(levelProgress(s, 'l1').bestRatio).toBe(46);
  });

  it('没玩过的关卡给零值', () => {
    const s = emptyProgress();
    expect(levelProgress(s, 'nope')).toEqual(zeroLevelProgress());
    expect(levelProgress(s, 'nope').bestDiffPct).toBeNull();
  });
});

describe('通关记录（首通 / 重玩更优 / 持平）', () => {
  it('首通：一刀命中 → 3 星 + 最佳差距 0', () => {
    const s = recordClear(emptyProgress(), 'l1', 50, 1);
    const p = levelProgress(s, 'l1');
    expect(p.cleared).toBe(true);
    expect(p.stars).toBe(3);
    expect(p.bestDiffPct).toBe(0);
    expect(p.bestRatio).toBe(50);
  });

  it('首通用满三刀 → 1 星', () => {
    const s = recordClear(emptyProgress(), 'l1', 50, 3);
    expect(levelProgress(s, 'l1').stars).toBe(1);
  });

  it('重玩更优：星级升级、成绩继续取最优', () => {
    let s = recordClear(emptyProgress(), 'l1', 50, 3); // 1 星
    s = recordCut(s, 'l1', 48);
    s = recordClear(s, 'l1', 50, 1); // 3 星
    const p = levelProgress(s, 'l1');
    expect(p.stars).toBe(3);
    expect(p.bestDiffPct).toBe(0);
    expect(p.cuts).toBe(3); // 1（首通）+ 1（中间失败刀）+ 1（重玩通关）
  });

  it('重玩更差：星级保持历史最高', () => {
    let s = recordClear(emptyProgress(), 'l1', 50, 1); // 3 星
    s = recordClear(s, 'l1', 50, 3); // 1 星
    expect(levelProgress(s, 'l1').stars).toBe(3);
    expect(levelProgress(s, 'l1').cleared).toBe(true);
  });

  it('重玩持平：不变', () => {
    let s = recordClear(emptyProgress(), 'l1', 50, 2);
    s = recordClear(s, 'l1', 50, 2);
    expect(levelProgress(s, 'l1').stars).toBe(2);
  });

  it('记录不可变（纯函数，返回新仓库）', () => {
    const s0 = emptyProgress();
    const s1 = recordCut(s0, 'l1', 47);
    expect(levelProgress(s0, 'l1').cuts).toBe(0);
    expect(levelProgress(s1, 'l1').cuts).toBe(1);
  });
});

describe('解锁链（通关第 N 大关全部小关解锁第 N+1）', () => {
  const levels = makeLevels();

  it('第 1 大关常开', () => {
    expect(isChapterUnlocked(emptyProgress(), levels, 1)).toBe(true);
  });

  it('只通了一部分第 1 大关 → 第 2 大关仍锁', () => {
    let s = emptyProgress();
    s = recordClear(s, 'c1l1', 50, 1);
    expect(isChapterUnlocked(s, levels, 2)).toBe(false);
    expect(isChapterCleared(s, levels, 1)).toBe(false);
  });

  it('第 1 大关全通 → 第 2 大关解锁，第 3 大关仍锁', () => {
    let s = emptyProgress();
    s = recordClear(s, 'c1l1', 50, 1);
    s = recordClear(s, 'c1l2', 50, 2);
    expect(isChapterUnlocked(s, levels, 2)).toBe(true);
    expect(isChapterUnlocked(s, levels, 3)).toBe(false);
  });

  it('前两大关全通 → 第 3 大关解锁', () => {
    let s = emptyProgress();
    for (const id of ['c1l1', 'c1l2', 'c2l1', 'c2l2']) s = recordClear(s, id, 50, 1);
    expect(isChapterUnlocked(s, levels, 3)).toBe(true);
  });

  it('单关可玩性跟随大关（大关内不设小关顺序门）', () => {
    let s = emptyProgress();
    s = recordClear(s, 'c1l1', 50, 1);
    expect(isLevelUnlocked(s, levels, 'c1l2')).toBe(true); // 同大关自由选
    expect(isLevelUnlocked(s, levels, 'c2l1')).toBe(false);
    expect(isLevelUnlocked(s, levels, 'c3l1')).toBe(false);
  });

  it('levelsInChapter / chaptersIn 按数据分组', () => {
    expect(levelsInChapter(levels, 1).map((l) => l.id)).toEqual(['c1l1', 'c1l2']);
    expect(chaptersIn(levels)).toEqual([1, 2, 3]);
  });

  it('nextLevel：推荐第一个未通关的已解锁关卡', () => {
    let s = emptyProgress();
    expect(nextLevel(s, levels)?.id).toBe('c1l1');
    s = recordClear(s, 'c1l1', 50, 1);
    expect(nextLevel(s, levels)?.id).toBe('c1l2');
    s = recordClear(s, 'c1l2', 50, 1);
    expect(nextLevel(s, levels)?.id).toBe('c2l1');
  });

  it('nextLevel：全通后停在最后一关', () => {
    let s = emptyProgress();
    for (const l of levels) s = recordClear(s, l.id, 50, 3);
    expect(nextLevel(s, levels)?.id).toBe('c3l2');
  });

  it('totalStars：星数累计', () => {
    let s = emptyProgress();
    expect(totalStars(s)).toBe(0);
    s = recordClear(s, 'c1l1', 50, 1);
    s = recordClear(s, 'c1l2', 50, 3);
    expect(totalStars(s)).toBe(4);
  });
});

describe('进度持久化（storage 适配器，core 不碰平台 API）', () => {
  it('写入后读回一致', () => {
    const storage = createMemoryStorage();
    let s = emptyProgress();
    s = recordCut(s, 'l1', 47);
    s = recordClear(s, 'l2', 50, 2);
    saveProgress(storage, s);
    expect(loadProgress(storage)).toEqual(s);
  });

  it('空存储 → 空进度', () => {
    const storage = createMemoryStorage();
    expect(loadProgress(storage)).toEqual(emptyProgress());
  });

  it('损坏的 JSON → 空进度', () => {
    const storage = createMemoryStorage();
    storage.write(PROGRESS_KEY, '{oops');
    expect(loadProgress(storage)).toEqual(emptyProgress());
  });

  it('结构不对 / 字段类型不对 → 逐字段消毒', () => {
    const storage = createMemoryStorage();
    storage.write(
      PROGRESS_KEY,
      JSON.stringify({
        levels: {
          a: { cleared: 'yes', stars: 9, bestDiffPct: 'x', cuts: -3 },
          b: null,
          c: { cleared: true, stars: 2, bestDiffPct: 3, bestRatio: 47, cuts: 5 },
        },
      }),
    );
    const s = loadProgress(storage);
    expect(s.levels.a).toEqual(zeroLevelProgress());
    expect(s.levels.b).toBeUndefined();
    expect(s.levels.c).toEqual({ cleared: true, stars: 2, bestDiffPct: 3, bestRatio: 47, cuts: 5 });
  });

  it('写存储抛错不炸（隐私模式兜底）', () => {
    const storage = {
      read: () => null,
      write: () => {
        throw new Error('quota');
      },
    };
    expect(() => saveProgress(storage, emptyProgress() as ProgressStore)).not.toThrow();
  });
});
