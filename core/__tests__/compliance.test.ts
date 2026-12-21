/**
 * 防沉迷位点（core/compliance）的单测：纯逻辑，全量覆盖判定分支。
 * 时间口径：窗口 20:00–21:00（左闭右开）、停服 22:00–次日 8:00（跨午夜）、
 * 可玩日 = 周五/周六/周日 + 法定节假日（配置注入）。
 */

import { describe, expect, it } from 'vitest';
import {
  checkPlayWindow,
  createComplianceGate,
  DEFAULT_COMPLIANCE_POLICY,
  isCurfewTime,
  isMinorPlayDay,
  isMinorPlayWindow,
  type CompliancePolicy,
} from '../compliance';

/** 本地时区的某个时刻（避免用 UTC 拼字符串踩时区） */
function at(y: number, m: number, d: number, h = 12, min = 30): Date {
  return new Date(y, m - 1, d, h, min, 0, 0);
}

const POLICY_ON: CompliancePolicy = { ...DEFAULT_COMPLIANCE_POLICY, enabled: true };

describe('开关默认关', () => {
  it('DEFAULT_COMPLIANCE_POLICY.enabled === false，check 永远放行', () => {
    expect(DEFAULT_COMPLIANCE_POLICY.enabled).toBe(false);
    // 未成年人 + 周一早高峰 + 停服时段，只要开关关就放行
    const v = checkPlayWindow(at(2026, 12, 21, 8), DEFAULT_COMPLIANCE_POLICY, 'minor');
    expect(v.allowed).toBe(true);
    expect(v.reason).toContain('未启用');
  });

  it('闸门默认身份 unknown（真接入前），但开关关仍放行', () => {
    const gate = createComplianceGate();
    expect(gate.audience()).toBe('unknown');
    expect(gate.check(at(2026, 12, 21, 3)).allowed).toBe(true);
  });
});

describe('可玩日 / 窗口 / 停服的纯函数', () => {
  it('周五六日是可玩日，周一不是；节假日表能把周一变可玩日', () => {
    // 2026-12：21=周一 25=周五 26=周六 27=周日
    expect(isMinorPlayDay(at(2026, 12, 25), POLICY_ON)).toBe(true);
    expect(isMinorPlayDay(at(2026, 12, 26), POLICY_ON)).toBe(true);
    expect(isMinorPlayDay(at(2026, 12, 27), POLICY_ON)).toBe(true);
    expect(isMinorPlayDay(at(2026, 12, 21), POLICY_ON)).toBe(false);
    const holidayPolicy: CompliancePolicy = { ...POLICY_ON, holidays: ['2026-12-21'] };
    expect(isMinorPlayDay(at(2026, 12, 21), holidayPolicy)).toBe(true);
  });

  it('窗口 20:00–21:00 左闭右开', () => {
    expect(isMinorPlayWindow(at(2026, 12, 25, 19, 59), POLICY_ON)).toBe(false);
    expect(isMinorPlayWindow(at(2026, 12, 25, 20, 0), POLICY_ON)).toBe(true);
    expect(isMinorPlayWindow(at(2026, 12, 25, 20, 59), POLICY_ON)).toBe(true);
    expect(isMinorPlayWindow(at(2026, 12, 25, 21, 0), POLICY_ON)).toBe(false);
  });

  it('停服 22:00–次日 8:00 跨午夜', () => {
    expect(isCurfewTime(at(2026, 12, 25, 22, 0), POLICY_ON)).toBe(true);
    expect(isCurfewTime(at(2026, 12, 26, 2, 0), POLICY_ON)).toBe(true);
    expect(isCurfewTime(at(2026, 12, 26, 7, 59), POLICY_ON)).toBe(true);
    expect(isCurfewTime(at(2026, 12, 26, 8, 0), POLICY_ON)).toBe(false);
    expect(isCurfewTime(at(2026, 12, 25, 21, 59), POLICY_ON)).toBe(false);
  });
});

describe('checkPlayWindow —— 判定组合', () => {
  it('成年人：任何时候放行', () => {
    expect(checkPlayWindow(at(2026, 12, 21, 3), POLICY_ON, 'adult').allowed).toBe(true);
    expect(checkPlayWindow(at(2026, 12, 25, 20, 30), POLICY_ON, 'adult').allowed).toBe(true);
  });

  it('未成年人：可玩日 + 窗口内 = 放行', () => {
    const v = checkPlayWindow(at(2026, 12, 25, 20, 30), POLICY_ON, 'minor');
    expect(v.allowed).toBe(true);
    expect(v.reason).toContain('可玩日');
  });

  it('未成年人：非可 play 日拒绝', () => {
    const v = checkPlayWindow(at(2026, 12, 21, 20, 30), POLICY_ON, 'minor');
    expect(v.allowed).toBe(false);
    expect(v.reason).toContain('不是可玩日');
  });

  it('未成年人：可玩日但窗口外拒绝', () => {
    const v = checkPlayWindow(at(2026, 12, 25, 19, 30), POLICY_ON, 'minor');
    expect(v.allowed).toBe(false);
    expect(v.reason).toContain('可玩时段');
  });

  it('未成年人：停服时段优先拒绝（哪怕是可 play 日窗口边）', () => {
    const v = checkPlayWindow(at(2026, 12, 25, 23, 0), POLICY_ON, 'minor');
    expect(v.allowed).toBe(false);
    expect(v.reason).toContain('停服');
  });

  it('身份未知：按未成年人从严（不得提供游客模式）', () => {
    expect(checkPlayWindow(at(2026, 12, 21, 20, 30), POLICY_ON, 'unknown').allowed).toBe(false);
    expect(checkPlayWindow(at(2026, 12, 25, 20, 30), POLICY_ON, 'unknown').allowed).toBe(true);
    expect(checkPlayWindow(at(2026, 12, 25, 20, 30), POLICY_ON, 'unknown').reason).toContain('身份未知');
  });

  it('节假日（配置进来的周一）窗口内放行', () => {
    const holidayPolicy: CompliancePolicy = { ...POLICY_ON, holidays: ['2026-12-21'] };
    expect(checkPlayWindow(at(2026, 12, 21, 20, 30), holidayPolicy, 'minor').allowed).toBe(true);
  });
});

describe('createComplianceGate —— 接入位点', () => {
  it('getAudience 注入（未来实名 SDK 的回填点）', () => {
    const gate = createComplianceGate(POLICY_ON, () => 'adult');
    expect(gate.audience()).toBe('adult');
    expect(gate.check(at(2026, 12, 21, 3)).allowed).toBe(true);
  });

  it('check 不传时间用当下（不炸即可，别断言当下值）', () => {
    const gate = createComplianceGate();
    const v = gate.check();
    expect(typeof v.allowed).toBe('boolean');
    expect(typeof v.reason).toBe('string');
  });
});
