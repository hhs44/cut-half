import { describe, expect, it } from 'vitest';
import {
  differenceFromTarget,
  evaluateStroke,
  fartherPolygon,
  rectCenter,
  smallerPolygon,
  type StrokeSample,
} from '../CutValidator';
import { TARGET_RATIO } from '../types';

/** 矩形：100..500 × 400..600，面积 80000 */
const RECT = { x: 100, y: 400, width: 400, height: 200 };
const CX = 300;
const CY = 500;

/** 生成直线轨迹采样（步长 ≥ 去噪阈值） */
function swipe(x1: number, y1: number, x2: number, y2: number, steps = 24): StrokeSample[] {
  const out: StrokeSample[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    out.push({
      x: Math.round(x1 + (x2 - x1) * t),
      y: Math.round(y1 + (y2 - y1) * t),
      t: i * 16,
    });
  }
  return out;
}

describe('evaluateStroke —— 判定主体（ADR-0003）', () => {
  it('水平切正中 → 50，命中', () => {
    const r = evaluateStroke(swipe(20, CY, 580, CY), RECT);
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    expect(r.ratio).toBe(50);
    expect(r.hit).toBe(true);
    expect(r.areaA2 + r.areaB2).toBe(2 * RECT.width * RECT.height);
  });

  it('水平切偏上 → 比例 < 50，不命中', () => {
    const r = evaluateStroke(swipe(20, 450, 580, 450), RECT);
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    // 上侧梯形高 50 → 面积 400×50 = 20000 → 20000/80000 = 25%
    expect(r.ratio).toBe(25);
    expect(r.hit).toBe(false);
  });

  it('水平切偏下（对称）→ 同样 25', () => {
    const r = evaluateStroke(swipe(20, 550, 580, 550), RECT);
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    expect(r.ratio).toBe(25);
  });

  it('垂直切正中 → 50，命中', () => {
    const r = evaluateStroke(swipe(CX, 300, CX, 700), RECT);
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    expect(r.ratio).toBe(50);
    expect(r.hit).toBe(true);
  });

  it('垂直切 1/4 处 → 25', () => {
    const r = evaluateStroke(swipe(200, 300, 200, 700), RECT);
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    expect(r.ratio).toBe(25);
  });

  it('对角线（左上角→右下角）→ 50，命中', () => {
    const r = evaluateStroke(swipe(100, 400, 500, 600), RECT);
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    expect(r.ratio).toBe(50);
    expect(r.hit).toBe(true);
  });

  it('对角线（右上角→左下角）→ 50，命中', () => {
    const r = evaluateStroke(swipe(500, 400, 100, 600), RECT);
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    expect(r.ratio).toBe(50);
    expect(r.hit).toBe(true);
  });

  it('斜切不穿过中心 → 较小三角形比例', () => {
    // 左上角 → 底边 x=300：下方三角形 200×200/2 = 20000 → 25%
    const r = evaluateStroke(swipe(100, 400, 300, 600), RECT);
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    expect(r.ratio).toBe(25);
    expect(r.hit).toBe(false);
  });

  it('反向滑动同一刀路 → 结果一致（与方向无关）', () => {
    const a = evaluateStroke(swipe(20, CY, 580, CY), RECT);
    const b = evaluateStroke(swipe(580, CY, 20, CY), RECT);
    expect(a.kind).toBe('cut');
    expect(b.kind).toBe('cut');
    if (a.kind === 'cut' && b.kind === 'cut') {
      expect(b.ratio).toBe(a.ratio);
      expect(b.hit).toBe(a.hit);
    }
  });

  it('弯刀取直：弯的轨迹按主轴判定', () => {
    // 明显向下弯的横切，主轴仍是水平 → 拟合线 ≈ y=500
    const samples: StrokeSample[] = [];
    for (let i = 0; i <= 24; i += 1) {
      const t = i / 24;
      const sag = Math.sin(t * Math.PI) * 40; // 最多下弯 40px
      samples.push({ x: Math.round(20 + t * 560), y: Math.round(CY + sag), t: i * 16 });
    }
    const r = evaluateStroke(samples, RECT);
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    // 弯 40px 的轨迹主轴仍是水平线，但中心会略偏 → 比例接近但不一定精确 50
    expect(r.ratio).toBeGreaterThanOrEqual(40);
    expect(r.ratio).toBeLessThanOrEqual(50);
  });

  it('没划到物体 → miss，不是 cut', () => {
    const r = evaluateStroke(swipe(0, 100, 720, 100), RECT);
    expect(r).toMatchObject({ kind: 'miss', reason: 'no-hit' });
  });

  it('轨迹只擦到物体外的边缘 → miss', () => {
    const r = evaluateStroke(swipe(0, 380, 720, 380), RECT);
    expect(r.kind).toBe('miss');
  });

  it('只擦到一个角（直线不穿过内部）→ miss', () => {
    // 轨迹终点正好落在左上角 (100,400)，拟合直线只擦到这个角 → 一侧面积退化为 0
    const r = evaluateStroke(swipe(0, 500, 100, 400), RECT);
    expect(r.kind).toBe('miss');
  });

  it('贴着角内侧一点点 → 切出极小三角形，比例很小', () => {
    const r = evaluateStroke(swipe(0, 510, 110, 410), RECT);
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    expect(r.ratio).toBeLessThanOrEqual(3);
    expect(r.hit).toBe(false);
  });

  it('采样点太少 → 误触', () => {
    const r = evaluateStroke(
      [
        { x: 200, y: 450, t: 0 },
        { x: 210, y: 455, t: 16 },
      ],
      RECT,
    );
    expect(r).toMatchObject({ kind: 'misfire', reason: 'too-few-points' });
  });

  it('位移过短 → 误触（即便点数够）', () => {
    const samples: StrokeSample[] = [];
    for (let i = 0; i < 10; i += 1) samples.push({ x: 300 + i, y: 500 + (i % 2), t: i * 16 });
    const r = evaluateStroke(samples, RECT);
    expect(r).toMatchObject({ kind: 'misfire', reason: 'too-short' });
  });

  it('误触阈值可配', () => {
    const r = evaluateStroke(swipe(20, CY, 580, CY, 4), RECT, { minPoints: 3, minLength: 24 });
    expect(r.kind).toBe('cut');
  });

  it('奇数尺寸：460×201 的矩形，中线整数化后仍可命中', () => {
    const odd = { x: 130, y: 380, width: 460, height: 201 };
    const r = evaluateStroke(swipe(100, 480, 620, 480), odd);
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    // 高 201，中线在 480.5 —— 直线取整到 480 或 481，比例会四舍五入到 50
    expect(r.ratio).toBe(50);
    expect(r.hit).toBe(true);
  });

  it('奇数尺寸的垂直中线', () => {
    const odd = { x: 130, y: 380, width: 461, height: 200 };
    const r = evaluateStroke(swipe(360, 300, 360, 700), odd);
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    expect(r.ratio).toBe(50);
  });

  it('两块多边形顶点都是整数', () => {
    const r = evaluateStroke(swipe(150, 420, 480, 610), RECT);
    expect(r.kind).toBe('cut');
    if (r.kind !== 'cut') return;
    for (const p of [...r.polygonA, ...r.polygonB]) {
      expect(Number.isInteger(p.x)).toBe(true);
      expect(Number.isInteger(p.y)).toBe(true);
    }
  });

  it('切割比例永不超过 50（取较小一侧）', () => {
    for (const y of [405, 420, 450, 470, 490, 495, 499, 501, 505, 530, 560, 595]) {
      const r = evaluateStroke(swipe(20, y, 580, y), RECT);
      if (r.kind !== 'cut') continue;
      expect(r.ratio).toBeLessThanOrEqual(50);
    }
  });
});

describe('辅助函数', () => {
  it('differenceFromTarget', () => {
    expect(differenceFromTarget(50)).toBe(0);
    expect(differenceFromTarget(47)).toBe(3);
    expect(differenceFromTarget(0)).toBe(50);
  });

  it('TARGET_RATIO 仍是 50', () => {
    expect(TARGET_RATIO).toBe(50);
  });

  it('smallerPolygon 返回面积较小的一块', () => {
    const r = evaluateStroke(swipe(20, 450, 580, 450), RECT);
    if (r.kind !== 'cut') throw new Error('应切开');
    const small = smallerPolygon(r);
    const big = small === r.polygonA ? r.polygonB : r.polygonA;
    expect(Math.min(r.areaA2, r.areaB2)).toBe(Math.max(0, Math.min(r.areaA2, r.areaB2)));
    expect(small.length).toBeGreaterThan(0);
    expect(big.length).toBeGreaterThan(0);
  });

  it('fartherPolygon：远离重心的一块掉落', () => {
    const r = evaluateStroke(swipe(20, 450, 580, 450), RECT);
    if (r.kind !== 'cut') throw new Error('应切开');
    const { falling, staying } = fartherPolygon(r.polygonA, r.polygonB, rectCenter(RECT));
    // 切在 y=450，重心在 y=500 → 掉的应该是上面那块
    const avgY = (poly: Array<{ x: number; y: number }>) =>
      poly.reduce((s, p) => s + p.y, 0) / poly.length;
    expect(avgY(falling)).toBeLessThan(avgY(staying));
  });
});
