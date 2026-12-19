import { describe, expect, it } from 'vitest';
import {
  cancelCountdown,
  resolveExpired,
  startCountdown,
  tickCountdown,
} from '../countdown';

describe('3 秒倒计时（PRD 3.2）', () => {
  it('开始时是 3 秒', () => {
    const s = startCountdown(3);
    expect(s.remaining).toBe(3);
    expect(s.total).toBe(3);
    expect(s.running).toBe(true);
    expect(s.expired).toBe(false);
  });

  it('tick 3 → 2 → 1 → 0，第四拍才 expired', () => {
    let s = startCountdown(3);
    s = tickCountdown(s);
    expect(s.remaining).toBe(2);
    expect(s.expired).toBe(false);
    s = tickCountdown(s);
    expect(s.remaining).toBe(1);
    expect(s.expired).toBe(false);
    s = tickCountdown(s);
    expect(s.remaining).toBe(0);
    expect(s.running).toBe(false);
    expect(s.expired).toBe(true);
  });

  it('expired 之后再 tick 不变', () => {
    let s = startCountdown(1);
    s = tickCountdown(s);
    const after = tickCountdown(s);
    expect(after.remaining).toBe(0);
    expect(after.expired).toBe(true);
  });

  it('0 秒倒计时：直接 expired', () => {
    const s = startCountdown(0);
    expect(s.remaining).toBe(0);
    expect(s.running).toBe(false);
    expect(s.expired).toBe(true);
  });

  it('取消倒计时', () => {
    let s = startCountdown(3);
    s = tickCountdown(s);
    s = cancelCountdown(s);
    expect(s.running).toBe(false);
    expect(s.remaining).toBe(2);
  });
});

describe('倒计时归零后的分支（PRD 3.2）', () => {
  it('有 undo → 自动使用', () => {
    expect(resolveExpired({ undo: true, recut: false })).toBe('auto-undo');
  });

  it('有 recut → 弹广告', () => {
    expect(resolveExpired({ undo: false, recut: true })).toBe('offer-recut');
  });

  it('都没有 → 游戏失败（PRD 字面分支）', () => {
    expect(resolveExpired({ undo: false, recut: false })).toBe('game-over');
  });

  it('还剩刀但道具用尽 → 继续（PRD 2.4：3 刀用完才算失败）', () => {
    expect(resolveExpired({ undo: false, recut: false }, 2)).toBe('continue');
    expect(resolveExpired({ undo: false, recut: false }, 1)).toBe('continue');
  });

  it('还剩刀但没刀了的情况以剩余刀数为准：0 刀 → game-over', () => {
    expect(resolveExpired({ undo: false, recut: false }, 0)).toBe('game-over');
  });
});
