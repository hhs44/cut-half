/**
 * 阶段 2 C3：分享卡文案带高光 / 连击信息（platform/tt-share.ts）。
 *
 * 优先级（与 data/game.json share 段的 note 一致）：
 *   没战绩 → fallback；险刀（未通关局）→ nearMissTemplate；
 *   连击 ≥2 → comboTemplate；常规 → template。
 * 既有用例（platform/__tests__/tt-share.test.ts）的行为一字不动。
 */
import { describe, expect, it } from 'vitest';
import { formatShareTitle, type ShareCardSource } from '../tt-share';

const base: ShareCardSource = {
  template: '我切到了 {ratio}%，你能切到 50% 吗？',
  fallback: '一刀切出一半，你能切到 50% 吗？',
  comboTemplate: '连击 ×{combo}！我切到了 {ratio}%，你能切到 50% 吗？',
  nearMissTemplate: '我差 {diff}% 就切出完美一半，你行你上',
  bestRatioPercent: () => 47,
};

describe('formatShareTitle —— C3：连击 / 险刀（高光）信息', () => {
  it('连击 ≥2 → comboTemplate，{combo} 与 {ratio} 都替换', () => {
    const title = formatShareTitle({ ...base, comboCount: () => 3 });
    expect(title).toBe('连击 ×3！我切到了 47%，你能切到 50% 吗？');
  });

  it('连击 <2 → 走常规模板（comboTemplate 不出现）', () => {
    expect(formatShareTitle({ ...base, comboCount: () => 1 })).toBe(
      '我切到了 47%，你能切到 50% 吗？',
    );
    expect(formatShareTitle({ ...base, comboCount: () => null })).toBe(
      '我切到了 47%，你能切到 50% 吗？',
    );
  });

  it('本局出过险刀（未通关）→ nearMissTemplate 优先于连击', () => {
    const title = formatShareTitle({ ...base, comboCount: () => 5, nearMissDiff: () => 1 });
    expect(title).toBe('我差 1% 就切出完美一半，你行你上');
  });

  it('已经切中（best = 50）→ 险刀模板让位（打脸文案不给通关局用）', () => {
    const title = formatShareTitle({
      ...base,
      bestRatioPercent: () => 50,
      comboCount: () => 2,
      nearMissDiff: () => 1,
    });
    expect(title).toBe('连击 ×2！我切到了 50%，你能切到 50% 吗？');
  });

  it('没有险刀 getter / 险刀为 null → 不走 nearMissTemplate', () => {
    expect(formatShareTitle({ ...base, nearMissDiff: () => null })).toBe(
      '我切到了 47%，你能切到 50% 吗？',
    );
    expect(formatShareTitle(base)).toBe('我切到了 47%，你能切到 50% 吗？');
  });

  it('没战绩 → fallback（连击再多也不硬凑）', () => {
    const title = formatShareTitle({ ...base, bestRatioPercent: () => null, comboCount: () => 9 });
    expect(title).toBe('一刀切出一半，你能切到 50% 吗？');
  });

  it('老式调用（只有 template/fallback/bestRatioPercent）→ 行为不变', () => {
    const legacy: ShareCardSource = {
      template: 'T {ratio}',
      fallback: 'F',
      bestRatioPercent: () => 49,
    };
    expect(formatShareTitle(legacy)).toBe('T 49');
    expect(formatShareTitle({ ...legacy, bestRatioPercent: () => null })).toBe('F');
  });
});
