/**
 * 性能降级策略（platform/tt-perf）的单测：档位解算纯函数。
 */

import { describe, expect, it } from 'vitest';
import { LOW_END_BENCHMARK_LEVEL, PERF_HIGH, PERF_LOW, resolvePerfProfile, TT_PERF_SWITCH } from '../tt-perf';

describe('resolvePerfProfile —— 降级档位解算', () => {
  it('全局开关默认 high（不降级；与阶段 1 行为一致）', () => {
    expect(TT_PERF_SWITCH).toBe('high');
  });

  it('high：任何设备信号都不降级', () => {
    const a = resolvePerfProfile('high', { platform: 'android', benchmarkLevel: 1 });
    expect(a.dprCap).toBe(PERF_HIGH.dprCap);
    expect(a.fpsCap).toBe(PERF_HIGH.fpsCap);
    const b = resolvePerfProfile('high', {});
    expect(b.dprCap).toBe(0);
    expect(b.fpsCap).toBe(0);
  });

  it('low：强制降级（DPR≤2 + 30fps）', () => {
    const p = resolvePerfProfile('low', { platform: 'ios' });
    expect(p.dprCap).toBe(PERF_LOW.dprCap);
    expect(p.fpsCap).toBe(PERF_LOW.fpsCap);
  });

  it('auto：安卓 benchmarkLevel ≤ 阈值才降级', () => {
    const low = resolvePerfProfile('auto', { platform: 'android', benchmarkLevel: 5 });
    expect(low.dprCap).toBe(2);
    expect(low.fpsCap).toBe(30);
    expect(low.reason).toContain('benchmarkLevel=5');

    const high = resolvePerfProfile('auto', { platform: 'android', benchmarkLevel: LOW_END_BENCHMARK_LEVEL + 1 });
    expect(high.dprCap).toBe(0);
    expect(high.fpsCap).toBe(0);
  });

  it('auto：iOS（无 benchmarkLevel）与未取到（-1）都不降级（从严误伤方向相反）', () => {
    expect(resolvePerfProfile('auto', { platform: 'ios' }).dprCap).toBe(0);
    expect(resolvePerfProfile('auto', { platform: 'android', benchmarkLevel: -1 }).dprCap).toBe(0);
    expect(resolvePerfProfile('auto', {}).dprCap).toBe(0);
  });
});
