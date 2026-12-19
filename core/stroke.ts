/**
 * 刀路轨迹处理（ADR-0003）：采样去噪 + 最小二乘直线拟合。
 *
 * 纯函数、零依赖。阈值全部可配，默认值在 `STROKE_DEFAULTS`。
 */

import { polylineLength, type Pt } from './geometry';

export interface StrokeSample {
  x: number;
  y: number;
  /** 毫秒时间戳；测试/无时钟环境可不填 */
  t?: number;
}

export interface StrokeOptions {
  /** 少于这个采样点数视为误触 */
  minPoints?: number;
  /** 折线总长低于此值（设计稿像素）视为误触 */
  minLength?: number;
  /** 离上一个保留点距离小于此值的采样视为抖动丢弃（橡皮筋式去噪） */
  denoiseDistance?: number;
}

export const STROKE_DEFAULTS: Required<StrokeOptions> = {
  minPoints: 3,
  minLength: 24,
  denoiseDistance: 4,
};

export interface FittedLine {
  /** 轨迹起点（取整） */
  from: Pt;
  /** 轨迹终点（取整） */
  to: Pt;
  /** 拟合质量：参与拟合的有效点数 */
  sampleCount: number;
}

/**
 * 去噪：丢弃离上一个保留点太近（或太密）的采样。
 * 首个点总是保留；坐标取整。
 */
export function denoiseStroke(
  samples: readonly StrokeSample[],
  options: StrokeOptions = {},
): StrokeSample[] {
  const { denoiseDistance } = { ...STROKE_DEFAULTS, ...options };
  if (samples.length === 0) return [];

  const out: StrokeSample[] = [];
  for (const raw of samples) {
    if (!Number.isFinite(raw.x) || !Number.isFinite(raw.y)) continue;
    const s: StrokeSample = {
      x: Math.round(raw.x),
      y: Math.round(raw.y),
      ...(raw.t !== undefined ? { t: raw.t } : {}),
    };
    const last = out[out.length - 1];
    if (!last) {
      out.push(s);
      continue;
    }
    // 橡皮筋式去噪：离上一个「保留点」太近视为抖动丢弃。
    // 慢速精细移动不受影响 —— 累计位移一旦超过阈值就会保留，
    // 拟合所需的信息一点不丢。
    if (Math.hypot(s.x - last.x, s.y - last.y) < denoiseDistance) continue;
    out.push(s);
  }
  return out;
}

/** 折线总长（去噪后） */
export function strokeLength(samples: readonly StrokeSample[]): number {
  return polylineLength(samples);
}

/**
 * 最小二乘直线拟合（主轴 = 协方差矩阵的主特征向量）。
 *
 * 把采样点投影到主方向上，取投影的极值两点作为线段端点。
 * 退化情况（点数 < 2、或所有点重合、或协方差为零）退化为**首尾连线**。
 *
 * 返回整数坐标端点；无法拟合（点数 < 2）返回 null。
 */
export function fitLine(samples: readonly StrokeSample[]): FittedLine | null {
  if (samples.length < 2) return null;

  const n = samples.length;
  const mx = samples.reduce((s, p) => s + p.x, 0) / n;
  const my = samples.reduce((s, p) => s + p.y, 0) / n;

  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const p of samples) {
    const dx = p.x - mx;
    const dy = p.y - my;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }

  // 主方向：协方差矩阵 [[sxx, sxy], [sxy, syy]] 的最大特征值对应的特征向量
  const trace = sxx + syy;
  const diff = sxx - syy;
  const disc = Math.sqrt(diff * diff + 4 * sxy * sxy);
  const lambdaMax = (trace + disc) / 2;

  let dx: number;
  let dy: number;
  const eps = 1e-9;
  if (Math.abs(sxy) > eps) {
    dx = lambdaMax - syy;
    dy = sxy;
  } else {
    // 无相关性：沿方差更大的轴
    dx = sxx >= syy ? 1 : 0;
    dy = sxx >= syy ? 0 : 1;
  }
  const len = Math.hypot(dx, dy);
  if (len < eps) {
    // 所有点重合 → 首尾连线（也是重合的，由上层判误触）
    return {
      from: { x: Math.round(samples[0].x), y: Math.round(samples[0].y) },
      to: { x: Math.round(samples[n - 1].x), y: Math.round(samples[n - 1].y) },
      sampleCount: n,
    };
  }
  dx /= len;
  dy /= len;

  // 投影到主方向，取极值
  let minT = Infinity;
  let maxT = -Infinity;
  let minP: StrokeSample = samples[0];
  let maxP: StrokeSample = samples[0];
  for (const p of samples) {
    const t = (p.x - mx) * dx + (p.y - my) * dy;
    if (t < minT) {
      minT = t;
      minP = p;
    }
    if (t > maxT) {
      maxT = t;
      maxP = p;
    }
  }

  return {
    from: { x: Math.round(minP.x), y: Math.round(minP.y) },
    to: { x: Math.round(maxP.x), y: Math.round(maxP.y) },
    sampleCount: n,
  };
}
