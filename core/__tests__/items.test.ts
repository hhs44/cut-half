import { describe, expect, it } from 'vitest';
import {
  computeAvailability,
  createInventory,
  itemMatrix,
  scenarioFor,
  ITEM_IDS,
  ITEM_META,
  type ItemScenario,
} from '../items';

describe('道具可用性矩阵（ITEMS-DESIGN §2）', () => {
  it('设计矩阵三行', () => {
    expect(itemMatrix('perfect')).toEqual({ undo: false, recut: false });
    expect(itemMatrix('failed-with-knives')).toEqual({ undo: true, recut: false });
    expect(itemMatrix('failed-no-knives')).toEqual({ undo: false, recut: true });
  });

  it('情景归类', () => {
    expect(scenarioFor(true, 3)).toBe('perfect');
    expect(scenarioFor(false, 3)).toBe('failed-with-knives');
    expect(scenarioFor(false, 1)).toBe('failed-with-knives');
    expect(scenarioFor(false, 0)).toBe('failed-no-knives');
  });

  it('规则口诀：还有刀 → 只能 undo', () => {
    const a = computeAvailability({
      cutSuccess: false,
      knivesRemaining: 2,
      inventory: createInventory(),
    });
    expect(a.undo).toBe(true);
    expect(a.recut).toBe(false);
  });

  it('规则口诀：没刀 → 只能 recut', () => {
    const a = computeAvailability({
      cutSuccess: false,
      knivesRemaining: 0,
      inventory: createInventory(),
    });
    expect(a.undo).toBe(false);
    expect(a.recut).toBe(true);
  });

  it('规则口诀：切中 → 两个都隐藏', () => {
    const a = computeAvailability({
      cutSuccess: true,
      knivesRemaining: 3,
      inventory: createInventory(),
    });
    expect(a.undo).toBe(false);
    expect(a.recut).toBe(false);
  });

  it('库存用尽后，对应道具不可用', () => {
    const a = computeAvailability({
      cutSuccess: false,
      knivesRemaining: 2,
      inventory: { undo: 0, recut: 1 },
    });
    expect(a.undo).toBe(false);
    expect(a.recut).toBe(false); // 还有刀 → recut 本来就不该出现
  });

  it('没刀 + recut 库存耗尽 → 都没有', () => {
    const a = computeAvailability({
      cutSuccess: false,
      knivesRemaining: 0,
      inventory: { undo: 1, recut: 0 },
    });
    expect(a.undo).toBe(false);
    expect(a.recut).toBe(false);
  });

  it('默认库存：undo 1 次 + recut 1 次', () => {
    expect(createInventory()).toEqual({ undo: 1, recut: 1 });
  });

  it('道具 ID 与元信息', () => {
    expect(ITEM_IDS.UNDO).toBe('undo');
    expect(ITEM_IDS.RECUT).toBe('recut');
    expect(ITEM_META[ITEM_IDS.UNDO].icon).toBeTruthy();
    expect(ITEM_META[ITEM_IDS.RECUT].icon).toBeTruthy();
  });

  it('未知情景直接报错（防止 typo 静默通过）', () => {
    expect(() => itemMatrix('nope' as ItemScenario)).toThrow();
  });
});
