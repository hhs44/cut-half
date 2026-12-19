import { describe, expect, it } from 'vitest';
import { denoiseStroke, fitLine, strokeLength, STROKE_DEFAULTS } from '../stroke';

/** 生成一条直线轨迹的采样 */
function line(x1: number, y1: number, x2: number, y2: number, steps = 20, dt = 16): Array<{x:number;y:number;t?:number}> {
  const out = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    out.push({
      x: x1 + (x2 - x1) * t + (i === 5 ? 0.4 : 0), // 一点点亚像素噪声
      y: y1 + (y2 - y1) * t,
      t: i * dt,
    });
  }
  return out;
}

describe('denoiseStroke —— 采样去噪', () => {
  it('距离太近的采样被丢弃', () => {
    const out = denoiseStroke([
      { x: 0, y: 0, t: 0 },
      { x: 1, y: 1, t: 16 },
      { x: 2, y: 2, t: 32 },
      { x: 100, y: 100, t: 48 },
      { x: 101, y: 101, t: 64 },
    ]);
    expect(out.map((p) => p.x)).toEqual([0, 100]);
  });

  it('纯空间去噪：时间戳不参与判定（慢速移动靠累计位移保信息）', () => {
    // 0 → 2 距离太近被丢；0 → 200 距离够远被留
    const out = denoiseStroke([
      { x: 0, y: 0, t: 0 },
      { x: 2, y: 0, t: 500 },
      { x: 200, y: 0, t: 1000 },
    ]);
    expect(out.map((p) => p.x)).toEqual([0, 200]);
  });

  it('没有时间戳时只看距离', () => {
    const out = denoiseStroke([
      { x: 0, y: 0 },
      { x: 1, y: 1 },
      { x: 200, y: 0 },
    ]);
    expect(out).toHaveLength(2);
  });

  it('坐标取整', () => {
    const out = denoiseStroke([{ x: 10.6, y: 20.4, t: 0 }]);
    expect(out[0]).toMatchObject({ x: 11, y: 20 });
  });

  it('非法坐标被丢弃', () => {
    const out = denoiseStroke([
      { x: Number.NaN, y: 0 },
      { x: 0, y: 0, t: 0 },
      { x: 100, y: 0, t: 16 },
    ]);
    expect(out).toHaveLength(2);
  });

  it('阈值可配', () => {
    const out = denoiseStroke(
      [
        { x: 0, y: 0, t: 0 },
        { x: 10, y: 0, t: 16 },
      ],
      { denoiseDistance: 20 },
    );
    expect(out).toHaveLength(1);
  });
});

describe('fitLine —— 最小二乘直线拟合', () => {
  it('水平轨迹拟合成水平线', () => {
    const f = fitLine(line(50, 500, 550, 500))!;
    expect(f.from.y).toBe(500);
    expect(f.to.y).toBe(500);
    expect(f.from.x).toBe(50);
    expect(f.to.x).toBe(550);
  });

  it('垂直轨迹拟合成垂直线', () => {
    const f = fitLine(line(300, 350, 300, 650))!;
    expect(f.from.x).toBe(300);
    expect(f.to.x).toBe(300);
  });

  it('带噪声的斜线仍拟合回原方向', () => {
    const samples = line(0, 0, 100, 100).map((p, i) => ({ ...p, y: p.y + (i % 2 === 0 ? 3 : -3) }));
    const f = fitLine(samples)!;
    // 端点应接近 (0,±3) 与 (100,100∓3)
    expect(Math.abs(f.from.x - 0)).toBeLessThanOrEqual(1);
    expect(Math.abs(f.to.x - 100)).toBeLessThanOrEqual(1);
    expect(Math.abs(f.from.y - f.from.x)).toBeLessThanOrEqual(4);
    expect(Math.abs(f.to.y - f.to.x)).toBeLessThanOrEqual(4);
  });

  it('弯曲轨迹取主轴（取直）', () => {
    // 一条明显弯的轨迹：主轴仍是 y=x 方向
    const samples = [
      { x: 0, y: 0, t: 0 },
      { x: 50, y: 40, t: 16 },
      { x: 100, y: 105, t: 32 },
      { x: 150, y: 145, t: 48 },
      { x: 200, y: 210, t: 64 },
    ];
    const f = fitLine(samples)!;
    expect(f.from).toEqual({ x: 0, y: 0 });
    expect(f.to.x).toBe(200);
    expect(Math.abs(f.to.y - 210)).toBeLessThanOrEqual(2);
  });

  it('少于 2 个点返回 null', () => {
    expect(fitLine([{ x: 1, y: 1 }])).toBeNull();
    expect(fitLine([])).toBeNull();
  });

  it('所有点重合 → 退化为首尾连线', () => {
    const f = fitLine([
      { x: 5, y: 5, t: 0 },
      { x: 5, y: 5, t: 16 },
      { x: 5, y: 5, t: 32 },
    ])!;
    expect(f.from).toEqual({ x: 5, y: 5 });
    expect(f.to).toEqual({ x: 5, y: 5 });
  });
});

describe('strokeLength', () => {
  it('折线长度', () => {
    expect(strokeLength([
      { x: 0, y: 0 },
      { x: 30, y: 40 },
    ])).toBe(50);
  });

  it('默认阈值导出', () => {
    expect(STROKE_DEFAULTS.minPoints).toBe(3);
    expect(STROKE_DEFAULTS.minLength).toBeGreaterThan(0);
  });
});
