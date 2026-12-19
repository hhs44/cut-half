import { describe, expect, it } from 'vitest';
import {
  consumeKnife,
  createKnifeState,
  formatKnives,
  isExhausted,
  knivesUsed,
  recutKnife,
  undoKnife,
} from '../knives';

describe('刀数状态机（PRD 2.4）', () => {
  it('初始 3 刀', () => {
    const s = createKnifeState(3);
    expect(s.remaining).toBe(3);
    expect(s.cap).toBe(3);
    expect(s.initial).toBe(3);
    expect(isExhausted(s)).toBe(false);
  });

  it('切错 −1 刀', () => {
    const s = consumeKnife(createKnifeState(3));
    expect(s.remaining).toBe(2);
  });

  it('连续切错：3 → 2 → 1 → 0', () => {
    let s = createKnifeState(3);
    s = consumeKnife(s);
    expect(s.remaining).toBe(2);
    s = consumeKnife(s);
    expect(s.remaining).toBe(1);
    s = consumeKnife(s);
    expect(s.remaining).toBe(0);
    expect(isExhausted(s)).toBe(true);
  });

  it('刀不会变成负数', () => {
    let s = createKnifeState(3);
    s = consumeKnife(s);
    s = consumeKnife(s);
    s = consumeKnife(s);
    s = consumeKnife(s);
    expect(s.remaining).toBe(0);
  });

  it('undo 恢复到用前刀数', () => {
    const before = createKnifeState(3);
    const after = consumeKnife(before);
    expect(after.remaining).toBe(2);
    const undone = undoKnife(after);
    expect(undone.remaining).toBe(3);
    expect(undone.cap).toBe(3);
  });

  it('undo 不会超过上限', () => {
    const s = undoKnife(createKnifeState(3));
    expect(s.remaining).toBe(3);
  });

  it('recut +1 刀，并且上限同步 +1', () => {
    const s = recutKnife(createKnifeState(3));
    expect(s.remaining).toBe(4);
    expect(s.cap).toBe(4);
  });

  it('recut 可以在 0 刀时救回一命', () => {
    const exhausted = consumeKnife(consumeKnife(consumeKnife(createKnifeState(3))));
    expect(exhausted.remaining).toBe(0);
    const revived = recutKnife(exhausted);
    expect(revived.remaining).toBe(1);
    expect(isExhausted(revived)).toBe(false);
  });

  it('knivesUsed / formatKnives', () => {
    let s = createKnifeState(3);
    s = consumeKnife(s);
    expect(knivesUsed(s)).toBe(1);
    expect(formatKnives(s)).toBe('2/3');
  });

  it('初始刀数为 0 也不会崩', () => {
    const s = createKnifeState(0);
    expect(s.remaining).toBe(0);
    expect(isExhausted(s)).toBe(true);
    expect(consumeKnife(s).remaining).toBe(0);
  });
});
