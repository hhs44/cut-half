/**
 * 可复现随机数（ADR-0004 C2 §五：无尽模式）
 *
 * 无尽模式要「同一个种子 → 同一关」，所以**不能用** Math.random：
 * core 里统一走这里的**种子化 PRNG**（mulberry32）。
 *
 * - 纯函数、零平台依赖；
 * - 同种子 → 同序列（跨平台、跨版本稳定：mulberry32 只用 32 位整数运算）；
 * - 便于测试与「重放某一局」。
 */

export interface Rng {
  /** 下一个 [0, 1) 浮点 */
  next(): number;
  /** [min, max] 闭区间整数 */
  int(min: number, max: number): number;
  /** [min, max) 浮点 */
  float(min: number, max: number): number;
  /** 随机取一个元素（空数组会抛错） */
  pick<T>(items: readonly T[]): T;
  /** 以概率 p 为真 */
  chance(p: number): boolean;
}

/** mulberry32：32 位种子化 PRNG（快、分布好、实现只有几行） */
export function createRng(seed: number): Rng {
  let a = seed >>> 0;
  const next = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min, max) => {
      const lo = Math.ceil(min);
      const hi = Math.floor(max);
      if (hi < lo) return lo;
      return lo + Math.floor(next() * (hi - lo + 1));
    },
    float: (min, max) => min + next() * (max - min),
    pick: <T,>(items: readonly T[]): T => {
      if (items.length === 0) throw new Error('随机取值：候选为空');
      return items[Math.floor(next() * items.length)];
    },
    chance: (p) => next() < p,
  };
}
