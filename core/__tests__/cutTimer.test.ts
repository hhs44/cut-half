/**
 * ADR-0004 C2 §二：每刀限时（5 秒）的计时状态机。
 *
 * 口径：每一刀独立计时；到点 = 该刀判失败；误触抬手 → 计时作废。
 */

import { describe, expect, it } from 'vitest';
import {
  advanceCutTimer,
  cancelCutTimer,
  cutTimerRemainingMs,
  cutTimerRemainingSeconds,
  hasCutTimer,
  startCutTimer,
} from '../cutTimer';

describe('startCutTimer —— 开一刀的计时', () => {
  it('限时 5 秒：从 0 开始、在跑', () => {
    const s = startCutTimer(5000);
    expect(s.limitMs).toBe(5000);
    expect(s.elapsedMs).toBe(0);
    expect(s.running).toBe(true);
    expect(s.expired).toBe(false);
  });

  it('不限时（limitMs ≤ 0）：不在跑、也不到点', () => {
    const s = startCutTimer(0);
    expect(s.running).toBe(false);
    expect(s.expired).toBe(false);
    expect(s.limitMs).toBe(0);
    expect(hasCutTimer(s)).toBe(false);
  });

  it('负时限按 0 处理（不限时）', () => {
    const s = startCutTimer(-100);
    expect(s.limitMs).toBe(0);
    expect(s.running).toBe(false);
  });
});

describe('advanceCutTimer —— 推进计时', () => {
  it('累加经过的毫秒数', () => {
    let s = startCutTimer(5000);
    s = advanceCutTimer(s, 1000);
    expect(s.elapsedMs).toBe(1000);
    s = advanceCutTimer(s, 1500);
    expect(s.elapsedMs).toBe(2500);
    expect(s.expired).toBe(false);
    expect(s.running).toBe(true);
  });

  it('到点：elapsed 停在时限、running = false、expired = true', () => {
    let s = startCutTimer(5000);
    s = advanceCutTimer(s, 5000);
    expect(s.expired).toBe(true);
    expect(s.running).toBe(false);
    expect(s.elapsedMs).toBe(5000);
  });

  it('超过时限也停在时限（不溢出）', () => {
    let s = startCutTimer(5000);
    s = advanceCutTimer(s, 9999);
    expect(s.elapsedMs).toBe(5000);
    expect(s.expired).toBe(true);
  });

  it('已到点后再推进 → 状态不变', () => {
    let s = startCutTimer(1000);
    s = advanceCutTimer(s, 2000);
    const after = advanceCutTimer(s, 1000);
    expect(after).toBe(s);
  });

  it('负增量按 0 处理（时间不倒流）', () => {
    let s = startCutTimer(5000);
    s = advanceCutTimer(s, -100);
    expect(s.elapsedMs).toBe(0);
  });

  it('不限时的计时器推进后仍是不限时', () => {
    const s = startCutTimer(0);
    expect(advanceCutTimer(s, 1000)).toBe(s);
  });
});

describe('cancelCutTimer / 剩余时间', () => {
  it('作废：不再跑、保留已用时间', () => {
    let s = startCutTimer(5000);
    s = advanceCutTimer(s, 2000);
    s = cancelCutTimer(s);
    expect(s.running).toBe(false);
    expect(s.expired).toBe(false);
    expect(s.elapsedMs).toBe(2000);
  });

  it('作废后再推进 → 不变', () => {
    let s = startCutTimer(5000);
    s = cancelCutTimer(advanceCutTimer(s, 1000));
    expect(advanceCutTimer(s, 1000)).toBe(s);
  });

  it('剩余毫秒 = 时限 − 已用', () => {
    let s = startCutTimer(5000);
    s = advanceCutTimer(s, 1200);
    expect(cutTimerRemainingMs(s)).toBe(3800);
    expect(cutTimerRemainingSeconds(s)).toBeCloseTo(3.8, 10);
  });

  it('剩余毫秒不会为负', () => {
    let s = startCutTimer(5000);
    s = advanceCutTimer(s, 9000);
    expect(cutTimerRemainingMs(s)).toBe(0);
  });

  it('不限时 → 剩余时间为 Infinity（HUD 不用显示）', () => {
    const s = startCutTimer(0);
    expect(cutTimerRemainingMs(s)).toBe(Number.POSITIVE_INFINITY);
    expect(cutTimerRemainingSeconds(s)).toBe(Number.POSITIVE_INFINITY);
  });
});
