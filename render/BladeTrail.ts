/**
 * 刀光拖尾（水果忍者式）—— ADR-0003 的核心手感。
 *
 * 维护「带时间戳的轨迹点」，随时间衰减；渲染成多层描边的发光折线：
 *   外层宽而淡（光晕）→ 中层 → 内芯亮白；最前端一个亮点。
 *
 * 跟手：push() 即记录，渲染层每帧重画。
 * 快速衰减：默认 240ms 后消失。
 */

import { Graphics } from 'pixi.js';
import { Theme } from '../core/theme';

interface TrailPoint {
  x: number;
  y: number;
  /** 距上次 update 的存活毫秒数 */
  age: number;
}

export interface BladeTrailOptions {
  /** 轨迹点存活时长（ms） */
  lifetime?: number;
  /** 最大宽度（设计稿像素） */
  maxWidth?: number;
  /** 光晕宽度倍数 */
  glowScale?: number;
  /** 最多保留多少个点 */
  maxPoints?: number;
}

export class BladeTrail {
  private readonly lifetime: number;
  private readonly maxWidth: number;
  private readonly glowScale: number;
  private readonly maxPoints: number;

  private points: TrailPoint[] = [];
  private drawing = false;

  constructor(options: BladeTrailOptions = {}) {
    this.lifetime = options.lifetime ?? 240;
    this.maxWidth = options.maxWidth ?? 14;
    this.glowScale = options.glowScale ?? 3.2;
    this.maxPoints = options.maxPoints ?? 96;
  }

  get active(): boolean {
    return this.drawing || this.points.length > 0;
  }

  /** 手指按下 */
  begin(x: number, y: number): void {
    this.drawing = true;
    this.points = [{ x, y, age: 0 }];
  }

  /** 手指移动 */
  push(x: number, y: number): void {
    if (!this.drawing) return;
    const last = this.points[this.points.length - 1];
    if (last && Math.abs(last.x - x) < 0.5 && Math.abs(last.y - y) < 0.5) return;
    this.points.push({ x, y, age: 0 });
    if (this.points.length > this.maxPoints) this.points.shift();
  }

  /** 手指抬起（轨迹继续衰减淡出） */
  end(): void {
    this.drawing = false;
  }

  /** 清空 */
  clear(): void {
    this.points = [];
    this.drawing = false;
  }

  /** 每帧推进：老化并剔除过期点 */
  update(dtMs: number): void {
    if (this.points.length === 0) return;
    const next: TrailPoint[] = [];
    for (const p of this.points) {
      const age = p.age + dtMs;
      if (age < this.lifetime) next.push({ x: p.x, y: p.y, age });
    }
    this.points = next;
  }

  /** 画到 Graphics 上（清空重画） */
  render(g: Graphics): void {
    g.clear();
    if (this.points.length < 2) return;

    // 三层描边：光晕 → 中层 → 内芯
    const layers = [
      { scale: this.glowScale, alpha: 0.16 },
      { scale: 1.9, alpha: 0.45 },
      { scale: 1.0, alpha: 1 },
    ];

    for (const layer of layers) {
      for (let i = 1; i < this.points.length; i += 1) {
        const a = this.points[i - 1];
        const b = this.points[i];
        // 越新（越靠后）越亮越粗
        const t = i / this.points.length;
        const ageFade = 1 - b.age / this.lifetime;
        const w = this.maxWidth * layer.scale * (0.25 + 0.75 * t) * ageFade;
        const alpha = layer.alpha * ageFade;
        if (alpha <= 0.01) continue;
        g.moveTo(a.x, a.y);
        g.lineTo(b.x, b.y);
        g.stroke({ width: Math.max(1, w), color: Theme.colors.cutLine, alpha, cap: 'round', join: 'round' });
      }
    }

    // 最前端的亮点
    const tip = this.points[this.points.length - 1];
    const tipFade = 1 - tip.age / this.lifetime;
    if (tipFade > 0.02) {
      g.circle(tip.x, tip.y, this.maxWidth * 0.9 * tipFade + 2);
      g.fill({ color: Theme.colors.cutLine, alpha: 0.55 * tipFade });
      g.circle(tip.x, tip.y, this.maxWidth * 0.32 * tipFade + 1);
      g.fill({ color: 0xffffff, alpha: tipFade });
    }
  }

  /** 当前轨迹（测试 / 判定同步用） */
  get path(): ReadonlyArray<{ x: number; y: number }> {
    return this.points.map((p) => ({ x: p.x, y: p.y }));
  }
}
