/**
 * 阶段 2 C3：成就系统 + 完美连击 + 高光数据位（core/achievements.ts）
 *
 * 覆盖：
 *   - parseAchievementsFile：真实 data/achievements.json 的解析与校验
 *   - 完美连击状态机（纯函数）：跨关保留 / 被失手打断 / N 的倍数发 +1 刀（上限 1）
 *   - aggregateStats：从 progress / endless / 成就存档聚合
 *   - evaluateAchievements：8 个成就的判定（声明式条件）
 *   - AchievementStore 持久化（损坏回退，风格同 progress）
 *   - 事件计数（险胜 / 素手 / 韧性）的状态转移
 *   - progress.closestHitPct（最险命中）与旧存档迁移
 *   - GameSession：game:perfect-cut / analytics:cut / 连击奖励刀（knifeBonus）
 */
import { describe, expect, it } from 'vitest';
import achievementsJson from '../../data/achievements.json';
import { GameSession } from '../GameSession';
import {
  emptyEndlessProgress,
  emptyProgress,
  levelProgress,
  loadProgress,
  PROGRESS_KEY,
  recordClear,
  recordCut,
  saveProgress,
} from '../progress';
import { createMemoryStorage, type SettingsStorage } from '../settings';
import type { LevelConfig } from '../types';
import type { CoreEventMap } from '../events';
import {
  ACHIEVEMENTS_KEY,
  achOnCutFailed,
  achOnLevelCleared,
  achOnPerfectClear,
  aggregateStats,
  comboConsumeBonus,
  emptyAchievementStore,
  evaluateAchievements,
  loadAchievementStore,
  parseAchievementsFile,
  saveAchievementStore,
  type AggregateStats,
} from '../achievements';

const FILE = parseAchievementsFile(achievementsJson);
const CFG = FILE;

/** 4 关 × 2 大关的测试关卡表（rect：一刀水平中线必中） */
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
  return [mk('a1', 1), mk('a2', 1), mk('b1', 2), mk('b2', 2)];
}

// ---------------------------------------------------------------- 解析

describe('parseAchievementsFile（数据驱动）', () => {
  it('真实 data/achievements.json 解析出首批 8 个成就', () => {
    expect(FILE.achievements).toHaveLength(8);
    expect(FILE.combo.rewardEvery).toBe(3);
    expect(FILE.combo.bonusCap).toBe(1);
    expect(FILE.highlight.nearMissPct).toBe(1);
    expect(FILE.comeback.failStreakNeeded).toBe(10);
  });

  it('id 唯一且条件都是声明式（stat/flag）', () => {
    const ids = FILE.achievements.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const def of FILE.achievements) {
      if (def.condition.kind === 'stat') {
        expect(def.condition.gte).toBeGreaterThan(0);
        expect(typeof def.condition.stat).toBe('string');
      } else {
        expect(['overcameFailStreak', 'allThreeStars']).toContain(def.condition.flag);
      }
    }
  });

  it('重复 id 拒绝', () => {
    const raw = {
      combo: { rewardEvery: 3, bonusCap: 1 },
      highlight: { nearMissPct: 1 },
      comeback: { failStreakNeeded: 10 },
      achievements: [
        { id: 'x', name: 'x', description: 'x', icon: 'x', goal: 1, condition: { kind: 'stat', stat: 'totalCuts', gte: 1 } },
        { id: 'x', name: 'x', description: 'x', icon: 'x', goal: 1, condition: { kind: 'stat', stat: 'totalCuts', gte: 1 } },
      ],
    };
    expect(() => parseAchievementsFile(raw)).toThrow();
  });

  it('未知 stat 名拒绝', () => {
    const raw = {
      combo: { rewardEvery: 3, bonusCap: 1 },
      highlight: { nearMissPct: 1 },
      comeback: { failStreakNeeded: 10 },
      achievements: [
        { id: 'x', name: 'x', description: 'x', icon: 'x', goal: 1, condition: { kind: 'stat', stat: 'nope', gte: 1 } },
      ],
    };
    expect(() => parseAchievementsFile(raw)).toThrow();
  });

  it('rewardEvery < 2 拒绝（连击至少要 2 连才有意义）', () => {
    const raw = {
      combo: { rewardEvery: 1, bonusCap: 1 },
      highlight: { nearMissPct: 1 },
      comeback: { failStreakNeeded: 10 },
      achievements: [],
    };
    expect(() => parseAchievementsFile(raw)).toThrow();
  });
});

// ---------------------------------------------------------------- 连击状态机

describe('完美连击状态机（跨关保留，被失手打断）', () => {
  it('一刀命中 → 连击 +1，峰值跟进', () => {
    let s = emptyAchievementStore();
    s = achOnPerfectClear(s, CFG, false);
    s = achOnPerfectClear(s, CFG, false);
    expect(s.combo.current).toBe(2);
    expect(s.combo.best).toBe(2);
  });

  it('失手 → 连击清零，峰值保留', () => {
    let s = emptyAchievementStore();
    s = achOnPerfectClear(s, CFG, false);
    s = achOnPerfectClear(s, CFG, false);
    s = achOnCutFailed(s, false);
    expect(s.combo.current).toBe(0);
    expect(s.combo.best).toBe(2);
  });

  it('达 N（3）的倍数 → 待发放 +1 刀；未消费不叠加（上限 bonusCap）', () => {
    let s = emptyAchievementStore();
    s = achOnPerfectClear(s, CFG, false); // 1
    expect(s.combo.pendingKnifeBonus).toBe(0);
    s = achOnPerfectClear(s, CFG, false); // 2
    expect(s.combo.pendingKnifeBonus).toBe(0);
    s = achOnPerfectClear(s, CFG, false); // 3 → 发放
    expect(s.combo.pendingKnifeBonus).toBe(1);
    s = achOnPerfectClear(s, CFG, false); // 4
    s = achOnPerfectClear(s, CFG, false); // 5
    expect(s.combo.pendingKnifeBonus).toBe(1); // 不叠加
    s = achOnPerfectClear(s, CFG, false); // 6 → 又一个倍数，仍封顶 1
    expect(s.combo.pendingKnifeBonus).toBe(1);
  });

  it('消费奖励：拿走 pending 并清零；已发放计数 +1', () => {
    let s = emptyAchievementStore();
    for (let i = 0; i < 3; i += 1) s = achOnPerfectClear(s, CFG, false);
    const { store, bonus } = comboConsumeBonus(s);
    expect(bonus).toBe(1);
    expect(store.combo.pendingKnifeBonus).toBe(0);
    expect(store.combo.rewardsGranted).toBe(1);
    const again = comboConsumeBonus(store);
    expect(again.bonus).toBe(0); // 只发一次
  });

  it('连击中断不清 pending（中断前挣的奖励还在）', () => {
    let s = emptyAchievementStore();
    for (let i = 0; i < 3; i += 1) s = achOnPerfectClear(s, CFG, false);
    s = achOnCutFailed(s, false);
    expect(s.combo.pendingKnifeBonus).toBe(1);
  });

  it('无尽连击独立计数；关卡失手不打断无尽连击', () => {
    let s = emptyAchievementStore();
    s = achOnPerfectClear(s, CFG, true); // 无尽 1
    s = achOnPerfectClear(s, CFG, true); // 无尽 2
    s = achOnCutFailed(s, false); // 关卡失手
    expect(s.combo.endlessCurrent).toBe(2);
    expect(s.combo.endlessBest).toBe(2);
    expect(s.combo.current).toBe(0);
    s = achOnCutFailed(s, true); // 无尽失手
    expect(s.combo.endlessCurrent).toBe(0);
    expect(s.combo.endlessBest).toBe(2);
  });

  it('无尽的一刀命中不喂关卡连击的 +1 刀奖励', () => {
    let s = emptyAchievementStore();
    for (let i = 0; i < 3; i += 1) s = achOnPerfectClear(s, CFG, true);
    expect(s.combo.pendingKnifeBonus).toBe(0);
  });
});

// ---------------------------------------------------------------- 聚合

describe('aggregateStats（progress / endless / 成就存档的一次性聚合）', () => {
  it('汇总出刀 / 通关 / 星数 / 一刀命中关卡数', () => {
    const levels = makeLevels();
    let p = emptyProgress();
    p = recordCut(p, 'a1', 40);
    p = recordClear(p, 'a1', 50, 1); // 一刀命中 → 3 星
    p = recordClear(p, 'a2', 47, 2); // 两刀 → 2 星
    const endless = { ...emptyEndlessProgress(), cuts: 7 };
    const stats = aggregateStats({ progress: p, endless, levels, achievements: emptyAchievementStore() });
    expect(stats.totalCuts).toBe(10); // 1 + 2 + 7
    expect(stats.levelCuts).toBe(3);
    expect(stats.endlessCuts).toBe(7);
    expect(stats.totalClears).toBe(2);
    expect(stats.totalStars).toBe(5);
    expect(stats.maxStars).toBe(12);
    expect(stats.firstCutClearLevels).toBe(1); // 只有 a1 是 3 星
    expect(stats.levelCount).toBe(4);
  });

  it('全清的大关数（clearedChapters）', () => {
    const levels = makeLevels();
    let p = emptyProgress();
    p = recordClear(p, 'a1', 50, 1);
    const one = aggregateStats({ progress: p, endless: emptyEndlessProgress(), levels, achievements: emptyAchievementStore() });
    expect(one.clearedChapters).toBe(0);
    p = recordClear(p, 'a2', 50, 2);
    const two = aggregateStats({ progress: p, endless: emptyEndlessProgress(), levels, achievements: emptyAchievementStore() });
    expect(two.clearedChapters).toBe(1);
  });

  it('allThreeStars 旗标：所有关卡 3 星才亮', () => {
    const levels = makeLevels();
    let p = emptyProgress();
    p = recordClear(p, 'a1', 50, 1);
    p = recordClear(p, 'a2', 50, 1);
    p = recordClear(p, 'b1', 50, 1);
    const almost = aggregateStats({ progress: p, endless: emptyEndlessProgress(), levels, achievements: emptyAchievementStore() });
    expect(almost.flags.allThreeStars).toBe(false);
    p = recordClear(p, 'b2', 50, 1);
    const all = aggregateStats({ progress: p, endless: emptyEndlessProgress(), levels, achievements: emptyAchievementStore() });
    expect(all.flags.allThreeStars).toBe(true);
    expect(all.totalStars).toBe(12);
  });

  it('成就存档里的计数（险胜 / 素手 / 无尽连击峰值）进聚合', () => {
    let a = emptyAchievementStore();
    a = { ...a, counters: { ...a.counters, narrowWins: 3, cleanClearStreak: 2 } };
    a = { ...a, combo: { ...a.combo, endlessBest: 7 } };
    const stats = aggregateStats({ progress: emptyProgress(), endless: emptyEndlessProgress(), levels: makeLevels(), achievements: a });
    expect(stats.narrowWins).toBe(3);
    expect(stats.cleanClearStreak).toBe(2);
    expect(stats.endlessBestCombo).toBe(7);
  });
});

// ---------------------------------------------------------------- 判定

/** 造一份聚合：全部字段可控（缺省 0 / false） */
function makeStats(over: Partial<AggregateStats> = {}): AggregateStats {
  return aggregateStats({
    progress: emptyProgress(),
    endless: emptyEndlessProgress(),
    levels: makeLevels(),
    achievements: emptyAchievementStore(),
    ...over,
  }) as AggregateStats;
}

function statsWith(patch: Record<string, unknown>): AggregateStats {
  const base = makeStats();
  return { ...base, ...patch } as AggregateStats;
}

describe('evaluateAchievements（声明式条件 + 幂等）', () => {
  const NOW = 1_700_000_000_000;

  it('首刀即中：firstCutClearLevels ≥ 1', () => {
    const { store, unlocked } = evaluateAchievements(FILE.achievements, statsWith({ firstCutClearLevels: 1 }), emptyAchievementStore(), NOW);
    expect(unlocked.map((d) => d.id)).toContain('first-perfect-cut');
    expect(store.unlocked['first-perfect-cut']).toBe(NOW);
  });

  it('初出茅庐：clearedChapters ≥ 1', () => {
    const { unlocked } = evaluateAchievements(FILE.achievements, statsWith({ clearedChapters: 1 }), emptyAchievementStore(), NOW);
    expect(unlocked.map((d) => d.id)).toContain('chapter-one-clear');
  });

  it('百折不挠：overcameFailStreak 旗标', () => {
    const { unlocked } = evaluateAchievements(FILE.achievements, statsWith({ flags: { overcameFailStreak: true, allThreeStars: false } }), emptyAchievementStore(), NOW);
    expect(unlocked.map((d) => d.id)).toContain('comeback-ten');
  });

  it('百炼成刀：totalCuts ≥ 100（99 不亮）', () => {
    const no = evaluateAchievements(FILE.achievements, statsWith({ totalCuts: 99 }), emptyAchievementStore(), NOW);
    expect(no.unlocked).toHaveLength(0);
    const yes = evaluateAchievements(FILE.achievements, statsWith({ totalCuts: 100 }), emptyAchievementStore(), NOW);
    expect(yes.unlocked.map((d) => d.id)).toContain('cuts-100');
  });

  it('险中求胜：narrowWins ≥ 5', () => {
    const { unlocked } = evaluateAchievements(FILE.achievements, statsWith({ narrowWins: 5 }), emptyAchievementStore(), NOW);
    expect(unlocked.map((d) => d.id)).toContain('narrow-wins-5');
  });

  it('素手通关：cleanClearStreak ≥ 5', () => {
    const { unlocked } = evaluateAchievements(FILE.achievements, statsWith({ cleanClearStreak: 5 }), emptyAchievementStore(), NOW);
    expect(unlocked.map((d) => d.id)).toContain('clean-clears-5');
  });

  it('全三星：allThreeStars 旗标', () => {
    const { unlocked } = evaluateAchievements(FILE.achievements, statsWith({ flags: { overcameFailStreak: false, allThreeStars: true } }), emptyAchievementStore(), NOW);
    expect(unlocked.map((d) => d.id)).toContain('all-three-stars');
  });

  it('无尽十连：endlessBestCombo ≥ 10', () => {
    const no = evaluateAchievements(FILE.achievements, statsWith({ endlessBestCombo: 9 }), emptyAchievementStore(), NOW);
    expect(no.unlocked).toHaveLength(0);
    const yes = evaluateAchievements(FILE.achievements, statsWith({ endlessBestCombo: 10 }), emptyAchievementStore(), NOW);
    expect(yes.unlocked.map((d) => d.id)).toContain('endless-streak-10');
  });

  it('幂等：已解锁的不重复发', () => {
    const first = evaluateAchievements(FILE.achievements, statsWith({ totalCuts: 100 }), emptyAchievementStore(), NOW);
    const second = evaluateAchievements(FILE.achievements, statsWith({ totalCuts: 120 }), first.store, NOW + 5);
    expect(second.unlocked).toHaveLength(0);
    expect(second.store.unlocked['cuts-100']).toBe(NOW); // 时间戳保持首次
  });
});

// ---------------------------------------------------------------- 事件计数转移

describe('成就存档的事件计数转移（纯函数）', () => {
  it('失手 → failStreak +1（跨局保留，通关才清）', () => {
    let s = emptyAchievementStore();
    s = achOnCutFailed(s, false);
    s = achOnCutFailed(s, true);
    expect(s.counters.failStreak).toBe(2);
  });

  it('十连败后通关 → 韧性旗标 + failStreak 清零', () => {
    let s = emptyAchievementStore();
    for (let i = 0; i < 10; i += 1) s = achOnCutFailed(s, false);
    s = achOnLevelCleared(s, { cfg: CFG, endless: false, usedItem: false, runClosestDiffPct: null });
    expect(s.flags.overcameFailStreak).toBe(true);
    expect(s.counters.failStreak).toBe(0);
  });

  it('九连败通关 → 旗标不亮', () => {
    let s = emptyAchievementStore();
    for (let i = 0; i < 9; i += 1) s = achOnCutFailed(s, false);
    s = achOnLevelCleared(s, { cfg: CFG, endless: false, usedItem: false, runClosestDiffPct: null });
    expect(s.flags.overcameFailStreak).toBe(false);
  });

  it('素手通关连击 +1；用过道具 → 清零', () => {
    let s = emptyAchievementStore();
    s = achOnLevelCleared(s, { cfg: CFG, endless: false, usedItem: false, runClosestDiffPct: null });
    s = achOnLevelCleared(s, { cfg: CFG, endless: false, usedItem: false, runClosestDiffPct: null });
    expect(s.counters.cleanClearStreak).toBe(2);
    s = achOnLevelCleared(s, { cfg: CFG, endless: false, usedItem: true, runClosestDiffPct: null });
    expect(s.counters.cleanClearStreak).toBe(0);
  });

  it('险胜：本局先差 ≤1% 后制胜 → narrowWins +1；差 2% 不算；没有失手刀不算', () => {
    let s = emptyAchievementStore();
    s = achOnLevelCleared(s, { cfg: CFG, endless: false, usedItem: false, runClosestDiffPct: 1 });
    expect(s.counters.narrowWins).toBe(1);
    s = achOnLevelCleared(s, { cfg: CFG, endless: false, usedItem: false, runClosestDiffPct: 2 });
    expect(s.counters.narrowWins).toBe(1);
    s = achOnLevelCleared(s, { cfg: CFG, endless: false, usedItem: false, runClosestDiffPct: null });
    expect(s.counters.narrowWins).toBe(1);
  });

  it('无尽通关：只清 failStreak，不喂素手 / 险胜', () => {
    let s = emptyAchievementStore();
    s = achOnCutFailed(s, true);
    s = achOnLevelCleared(s, { cfg: CFG, endless: true, usedItem: false, runClosestDiffPct: 1 });
    expect(s.counters.cleanClearStreak).toBe(0);
    expect(s.counters.narrowWins).toBe(0);
    expect(s.counters.failStreak).toBe(0);
  });
});

// ---------------------------------------------------------------- 持久化

describe('AchievementStore 持久化（风格同 progress）', () => {
  const storage = (): SettingsStorage => createMemoryStorage();

  it('保存 → 读取往返', () => {
    const mem = storage();
    let s = emptyAchievementStore();
    s = achOnPerfectClear(s, CFG, false);
    s = achOnPerfectClear(s, CFG, false);
    const evaluated = evaluateAchievements(FILE.achievements, statsWith({ totalCuts: 100 }), s, 42);
    saveAchievementStore(mem, evaluated.store);
    const back = loadAchievementStore(mem);
    expect(back.combo.current).toBe(2);
    expect(back.unlocked['cuts-100']).toBe(42);
  });

  it('缺失 / 损坏 JSON → 空存档', () => {
    const mem = storage();
    expect(loadAchievementStore(mem)).toEqual(emptyAchievementStore());
    mem.write(ACHIEVEMENTS_KEY, '{oops');
    expect(loadAchievementStore(mem)).toEqual(emptyAchievementStore());
    mem.write(ACHIEVEMENTS_KEY, 'null');
    expect(loadAchievementStore(mem)).toEqual(emptyAchievementStore());
  });

  it('字段缺失 / 类型不对 → 按零值回退（旧版本存档不炸）', () => {
    const mem = storage();
    mem.write(ACHIEVEMENTS_KEY, JSON.stringify({ unlocked: { 'cuts-100': 'not-a-number' }, combo: { current: 'x' } }));
    const back = loadAchievementStore(mem);
    expect(back.combo.current).toBe(0);
    expect(back.unlocked).toEqual({});
  });
});

// ---------------------------------------------------------------- progress.closestHitPct

describe('最险命中（levelProgress.closestHitPct，迁移兼容）', () => {
  it('recordClear 带 runClosestDiffPct → 记录本局最险一刀', () => {
    const s = recordClear(emptyProgress(), 'l1', 50, 2, 3, 1);
    expect(levelProgress(s, 'l1').closestHitPct).toBe(1);
  });

  it('多次「先险后胜」取更险（最小）', () => {
    let s = recordClear(emptyProgress(), 'l1', 50, 2, 3, 2);
    s = recordClear(s, 'l1', 50, 3, 3, 1);
    expect(levelProgress(s, 'l1').closestHitPct).toBe(1);
  });

  it('不传参数 → 字段不出现（老调用行为逐字节不变）', () => {
    const s = recordClear(emptyProgress(), 'l1', 50, 1);
    expect('closestHitPct' in levelProgress(s, 'l1')).toBe(false);
    const cut = recordCut(s, 'l1', 47);
    expect('closestHitPct' in levelProgress(cut, 'l1')).toBe(false);
  });

  it('旧存档（没有该字段）读取不炸，按无记录处理', () => {
    const mem = createMemoryStorage();
    mem.write(PROGRESS_KEY, JSON.stringify({ levels: { l1: { cleared: true, stars: 3, bestDiffPct: 0, bestRatio: 50, cuts: 1 } } }));
    const p = loadProgress(mem);
    expect(levelProgress(p, 'l1').closestHitPct).toBeUndefined();
  });

  it('新存档带该字段 → 读取保留', () => {
    const mem = createMemoryStorage();
    saveProgress(mem, recordClear(emptyProgress(), 'l1', 50, 2, 3, 1));
    expect(loadProgress(mem).levels['l1']?.closestHitPct).toBe(1);
  });
});

// ---------------------------------------------------------------- GameSession 集成

const SESSION_LEVEL: LevelConfig = {
  id: 'c3-test-rect',
  name: 'C3 测试矩形',
  initialKnives: 3,
  countdownSeconds: 3,
  targetRatio: 50,
  background: 0xfff8f0,
  shape: { type: 'rect', x: 130, y: 380, width: 460, height: 300, color: 0xff7f50, cornerRadius: 24 },
};
const CY = 380 + 300 / 2;

function swipe(session: GameSession, y: number): void {
  session.beginStroke(20, y, 0);
  for (let i = 1; i <= 20; i += 1) {
    session.addStrokePoint(20 + (680 * i) / 20, y, i * 16);
  }
  session.endStroke();
}

function recordAll(session: GameSession) {
  const seen: Array<{ type: keyof CoreEventMap; payload: unknown }> = [];
  const types = ['game:perfect-cut', 'game:achievement-unlocked', 'analytics:cut'] as const;
  for (const type of types) {
    session.events.on(type, (payload) => seen.push({ type, payload }));
  }
  return {
    seen,
    of: <T extends (typeof types)[number]>(type: T) =>
      seen.filter((s) => s.type === type).map((s) => s.payload as CoreEventMap[T]),
  };
}

describe('GameSession：game:perfect-cut / analytics:cut（C3 新事件）', () => {
  it('首刀即中 → 发 game:perfect-cut（endless=false）', () => {
    const session = new GameSession(SESSION_LEVEL);
    const rec = recordAll(session);
    swipe(session, CY);
    session.commitCut();
    const cuts = rec.of('game:perfect-cut');
    expect(cuts).toHaveLength(1);
    expect(cuts[0]).toMatchObject({ levelId: 'c3-test-rect', ratio: 50, endless: false });
  });

  it('多刀通关 → 不发 game:perfect-cut', () => {
    const session = new GameSession(SESSION_LEVEL);
    const rec = recordAll(session);
    swipe(session, 420); // 切偏
    session.commitCut();
    session.continuePlaying();
    swipe(session, CY); // 制胜
    session.commitCut();
    expect(rec.of('game:perfect-cut')).toHaveLength(0);
  });

  it('重开后再一刀命中 → 仍算一刀命中（连击口径由上层跨局累计）', () => {
    const session = new GameSession(SESSION_LEVEL);
    const rec = recordAll(session);
    swipe(session, 420);
    session.commitCut();
    session.restart();
    swipe(session, CY);
    session.commitCut();
    expect(rec.of('game:perfect-cut')).toHaveLength(1);
  });

  it('无尽关（id 前缀 endless-）→ perfect-cut 带 endless=true', () => {
    const session = new GameSession({ ...SESSION_LEVEL, id: 'endless-123-0' });
    const rec = recordAll(session);
    swipe(session, CY);
    session.commitCut();
    expect(rec.of('game:perfect-cut')[0]).toMatchObject({ endless: true });
  });

  it('每一刀（含超时）都发 analytics:cut', () => {
    const session = new GameSession({ ...SESSION_LEVEL, timeLimitSeconds: 5 });
    const rec = recordAll(session);
    swipe(session, CY);
    session.commitCut();
    const clearCut = rec.of('analytics:cut');
    expect(clearCut).toHaveLength(1);
    expect(clearCut[0]).toMatchObject({ levelId: 'c3-test-rect', ratio: 50, reason: 'cut' });
    expect(typeof clearCut[0].stars).toBe('number');
  });

  it('失败刀的 analytics:cut stars 为 null', () => {
    const session = new GameSession(SESSION_LEVEL);
    const rec = recordAll(session);
    swipe(session, 420);
    session.commitCut();
    const failed = rec.of('analytics:cut');
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ reason: 'cut' });
    expect(failed[0].stars).toBeNull();
  });
});

describe('GameSession：连击奖励刀（knifeBonus，core/knives 域）', () => {
  it('knifeBonus=1 → 开局 4 刀，上限 4；levelConfig.initialKnives 仍是 3（星级口径不被奖励污染）', () => {
    const session = new GameSession(SESSION_LEVEL, { knifeBonus: 1 });
    expect(session.knives.remaining).toBe(4);
    expect(session.knives.cap).toBe(4);
    expect(session.levelConfig.initialKnives).toBe(3);
  });

  it('重开一局 → 奖励刀还在（同一关的奖励不因重开没收）', () => {
    const session = new GameSession(SESSION_LEVEL, { knifeBonus: 1 });
    swipe(session, 420);
    session.commitCut();
    session.restart();
    expect(session.knives.remaining).toBe(4);
  });

  it('不传 knifeBonus → 行为与以前逐字节一致（3 刀）', () => {
    const session = new GameSession(SESSION_LEVEL);
    expect(session.knives.remaining).toBe(3);
    session.restart();
    expect(session.knives.remaining).toBe(3);
  });
});

// ---------------------------------------------------------------- 端到端（core 层）：一条 mini 通关流水

describe('一条 mini 流水：切偏 → 险胜通关 → 成就判定', () => {
  it('差 1% 后制胜：narrowWins / cleanClearStreak / closestHitPct 全链路', () => {
    const levels = makeLevels();
    let progress = emptyProgress();
    let store = emptyAchievementStore();
    // 第一刀差 1%（49%）
    progress = recordCut(progress, 'a1', 49);
    store = achOnCutFailed(store, false);
    const runClosest = 1;
    // 第二刀制胜
    progress = recordClear(progress, 'a1', 50, 2, 3, runClosest);
    store = achOnLevelCleared(store, { cfg: CFG, endless: false, usedItem: false, runClosestDiffPct: runClosest });
    const stats = aggregateStats({ progress, endless: emptyEndlessProgress(), levels, achievements: store });
    expect(stats.narrowWins).toBe(1);
    expect(stats.cleanClearStreak).toBe(1);
    expect(stats.firstCutClearLevels).toBe(0); // 两刀通关不算首刀即中
    expect(levelProgress(progress, 'a1').closestHitPct).toBe(1);
    const { unlocked } = evaluateAchievements(FILE.achievements, stats, store, 1);
    expect(unlocked.map((d) => d.id)).not.toContain('first-perfect-cut');
  });
});
