import { describe, expect, it } from 'vitest';
import { defaultLevel, findLevel, parseLevels } from '../levels';
import levelsJson from '../../data/levels.json';

describe('关卡配置（JSON 驱动，PRD 5.3 / 8.2）', () => {
  it('仓库里的 levels.json 能通过校验', () => {
    const levels = parseLevels(levelsJson);
    expect(levels.length).toBeGreaterThan(0);
    for (const level of levels) {
      expect(level.initialKnives).toBeGreaterThan(0);
      expect(level.countdownSeconds).toBeGreaterThanOrEqual(0);
      expect(level.targetRatio).toBe(50);
      expect(level.shape.width).toBeGreaterThan(0);
      expect(level.shape.height).toBeGreaterThan(0);
    }
  });

  it('默认关卡是第一个', () => {
    const levels = parseLevels(levelsJson);
    expect(defaultLevel(levels).id).toBe(levels[0].id);
  });

  it('按 id 查找', () => {
    const levels = parseLevels(levelsJson);
    expect(findLevel(levels, levels[1].id).id).toBe(levels[1].id);
    expect(() => findLevel(levels, 'nope')).toThrow();
  });

  it('拒绝缺字段的配置', () => {
    expect(() => parseLevels({})).toThrow();
    expect(() => parseLevels({ levels: [] })).toThrow();
    expect(() => parseLevels({ levels: [{ id: 'a' }] })).toThrow();
  });

  it('拒绝 id 重复', () => {
    const shape = { type: 'rect', x: 0, y: 0, width: 100, height: 100, color: 1 };
    expect(() =>
      parseLevels({
        levels: [
          { id: 'dup', name: 'a', initialKnives: 3, countdownSeconds: 3, targetRatio: 50, background: 0, shape },
          { id: 'dup', name: 'b', initialKnives: 3, countdownSeconds: 3, targetRatio: 50, background: 0, shape },
        ],
      }),
    ).toThrow();
  });

  it('拒绝未知形状类型（v2 起支持 circle 等 12 种 + polygon，但未知类型仍拒）', () => {
    expect(() =>
      parseLevels({
        levels: [
          {
            id: 'x',
            name: 'x',
            initialKnives: 3,
            countdownSeconds: 3,
            targetRatio: 50,
            background: 0,
            shape: { type: 'blob', x: 0, y: 0, width: 10, height: 10, color: 1 },
          },
        ],
      }),
    ).toThrow();
  });
});
