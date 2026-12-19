import { describe, expect, it } from 'vitest';
import { emotionForRatio, emotionTierFor, gameOverMessage } from '../emotion';
import { Theme } from '../theme';

describe('情绪色分档（PRD 6.4）', () => {
  it('49-51% → 黄色「就差一点了」', () => {
    expect(emotionTierFor(50)).toBe('close');
    expect(emotionTierFor(49)).toBe('close');
    expect(emotionTierFor(51)).toBe('close');
    expect(emotionForRatio(49).color).toBe(Theme.emotion.close);
    expect(emotionForRatio(49).label).toBe('差 1%！就差一点了～');
    expect(emotionForRatio(51).label).toBe('差 1%！就差一点了～');
  });

  it('45-49 / 51-55 → 橙色「再来」', () => {
    expect(emotionTierFor(45)).toBe('near');
    expect(emotionTierFor(48)).toBe('near');
    expect(emotionTierFor(52)).toBe('near');
    expect(emotionTierFor(55)).toBe('near');
    expect(emotionForRatio(47).color).toBe(Theme.emotion.near);
    expect(emotionForRatio(47).label).toBe('差 3%，再来！');
  });

  it('40-45 / 55-60 → 红色「再仔细看看」', () => {
    expect(emotionTierFor(40)).toBe('far');
    expect(emotionTierFor(44)).toBe('far');
    expect(emotionTierFor(56)).toBe('far');
    expect(emotionTierFor(60)).toBe('far');
    expect(emotionForRatio(42).color).toBe(Theme.emotion.far);
    expect(emotionForRatio(42).label).toBe('差 8%，再仔细看看');
  });

  it('<40 或 >60 → 深红「差太远啦」', () => {
    expect(emotionTierFor(39)).toBe('wayOff');
    expect(emotionTierFor(0)).toBe('wayOff');
    expect(emotionTierFor(61)).toBe('wayOff');
    expect(emotionTierFor(100)).toBe('wayOff');
    expect(emotionForRatio(30).color).toBe(Theme.emotion.wayOff);
    expect(emotionForRatio(30).label).toBe('差太远啦，物体中心在哪？');
  });

  it('distance 是离 50 的百分点差', () => {
    expect(emotionForRatio(47).distance).toBe(3);
    expect(emotionForRatio(56).distance).toBe(6);
    expect(emotionForRatio(50).distance).toBe(0);
  });
});

describe('游戏失败文案（PRD 6.4）', () => {
  it('49-51%', () => {
    expect(gameOverMessage(50).label).toBe('就差一点点，下次一定能切到！');
  });

  it('40-49 / 51-60', () => {
    expect(gameOverMessage(45).label).toBe('差一点了，再来！');
    expect(gameOverMessage(58).label).toBe('差一点了，再来！');
  });

  it('<40 或 >60', () => {
    expect(gameOverMessage(20).label).toBe('加油，多练练手感');
    expect(gameOverMessage(90).label).toBe('加油，多练练手感');
  });
});
