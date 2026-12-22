/**
 * 刀光拖尾（水果忍者式）—— ADR-0003 的核心手感（阶段 2 B 线增强）。
 *
 * 维护「带时间戳 + 瞬时速度的轨迹点」，随时间衰减；渲染成多层描边的发光弧线：
 *   外层宽而淡（光晕）→ 中层 → 内芯亮白；最前端一个亮点。
 *
 * 阶段 2 手感增强（参数全部来自 render/feel.ts，可配）：
 *   1. **弧度**：折线改二次贝塞尔（中点平滑），快速变向时留下自然的弧；
 *   2. **速度感**：点的瞬时速度（px/ms，平滑过）越快 → 该段越宽越亮（重量感）；
 *   3. **收刀残像**：end() 时把整条轨迹快照成一道「残影」，活得比本体久、
 *      随淡出微微向外扩散 —— 抬手后刀光有余韵，不是瞬间蒸发。
 *
 * 跟手：push() 即记录，渲染层每帧重画。快速衰减：默认 260ms 后消失。
 */

import { Graphics } from 'pixi.js';
import { Theme } from '../core/theme';
import { FEEL } from './feel';

interface TrailPoint {
  x: number;
  y: number;
  /** 距上次 update 的存活毫秒数 */
  age: number;
  /** 平滑后的瞬时速度（px/ms）—— 亮度/宽度加权用 */
  speed: number;
}

/** 收刀残像：end() 时的轨迹快照，独立更慢地淡出 */
interface TrailGhost {
  points: { x: number; y: number }[];
  centroid: { x: number; y: number };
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
  /** 参考速度（px/ms），达到即吃满宽度/亮度加成 */
  speedRef?: number;
  /** 全力时宽度加成（0.35 = +35%） */
  speedWidthBoost?: number;
  /** 全力时亮度加成（0.5 = +50%，整体封顶） */
  speedGlowBoost?: number;
  /** 收刀残像存活时长（ms） */
  ghostLifetime?: number;
  /** 残像相对主轨迹的透明度 */
  ghostAlpha?: number;
  /** 残像淡出时向外扩散比例 */
  ghostSpread?: number;
}

export class BladeTrail {
  private readonly lifetime: number;
  private readonly maxWidth: number;
  private readonly glowScale: number;
  private readonly maxPoints: number;
  private readonly speedRef: number;
  private readonly speedWidthBoost: number;
  private readonly speedGlowBoost: number;
  private readonly ghostLifetime: number;
  private readonly ghostAlpha: number;
  private readonly ghostSpread: number;

  private points: TrailPoint[] = [];
  private ghosts: TrailGhost[] = [];
  private drawing = false;
  /** 上一次 push 的时刻（算瞬时速度用；tt 容器也有 Date.now） */
  private lastPushAt = 0;

  constructor(options: BladeTrailOptions = {}) {
    const cfg = FEEL.trail;
    this.lifetime = options.lifetime ?? cfg.lifetime;
    this.maxWidth = options.maxWidth ?? cfg.maxWidth;
    this.glowScale = options.glowScale ?? cfg.glowScale;
    this.maxPoints = options.maxPoints ?? cfg.maxPoints;
    this.speedRef = options.speedRef ?? cfg.speedRef;
    this.speedWidthBoost = options.speedWidthBoost ?? cfg.speedWidthBoost;
    this.speedGlowBoost = options.speedGlowBoost ?? cfg.speedGlowBoost;
    this.ghostLifetime = options.ghostLifetime ?? cfg.ghostLifetime;
    this.ghostAlpha = options.ghostAlpha ?? cfg.ghostAlpha;
    this.ghostSpread = options.ghostSpread ?? cfg.ghostSpread;
  }

  get active(): boolean {
    return this.drawing || this.points.length > 0 || this.ghosts.length > 0;
  }

  /** 手指按下 */
  begin(x: number, y: number): void {
    this.drawing = true;
    this.points = [{ x, y, age: 0, speed: 0 }];
    this.lastPushAt = Date.now();
  }

  /** 手指移动 */
  push(x: number, y: number): void {
    if (!this.drawing) return;
    const last = this.points[this.points.length - 1];
    if (last && Math.abs(last.x - x) < 0.5 && Math.abs(last.y - y) < 0.5) return;
    // 瞬时速度（px/ms），指数平滑 —— 速度是「重量感」的来源
    const now = Date.now();
    let speed = 0;
    if (last) {
      const dist = Math.hypot(x - last.x, y - last.y);
      const dt = Math.max(1, now - this.lastPushAt);
      speed = last.speed * 0.6 + (dist / dt) * 0.4;
    }
    this.lastPushAt = now;
    this.points.push({ x, y, age: 0, speed });
    if (this.points.length > this.maxPoints) this.points.shift();
  }

  /** 手指抬起：轨迹继续衰减淡出，并留下一道收刀残像 */
  end(): void {
    if (this.drawing && this.points.length >= 3) {
      let sx = 0;
      let sy = 0;
      for (const p of this.points) {
        sx += p.x;
        sy += p.y;
      }
      this.ghosts.push({
        points: this.points.map((p) => ({ x: p.x, y: p.y })),
        centroid: { x: sx / this.points.length, y: sy / this.points.length },
        age: 0,
      });
      if (this.ghosts.length > 2) this.ghosts.shift();
    }
    this.drawing = false;
  }

  /** 清空 */
  clear(): void {
    this.points = [];
    this.ghosts = [];
    this.drawing = false;
  }

  /** 每帧推进：老化并剔除过期点 / 残像 */
  update(dtMs: number): void {
    if (this.points.length > 0) {
      const next: TrailPoint[] = [];
      for (const p of this.points) {
        const age = p.age + dtMs;
        if (age < this.lifetime) next.push({ x: p.x, y: p.y, age, speed: p.speed });
      }
      this.points = next;
    }
    if (this.ghosts.length > 0) {
      this.ghosts = this.ghosts.filter((gh) => gh.age + dtMs < this.ghostLifetime);
      for (const gh of this.ghosts) gh.age += dtMs;
    }
  }

  /** 画到 Graphics 上（清空重画） */
  render(g: Graphics): void {
    g.clear();
    this.renderGhosts(g);
    if (this.points.length < 2) return;

    // 三层描边：光晕 → 中层 → 内芯
    const layers = [
      { scale: this.glowScale, alpha: 0.16 },
      { scale: 1.9, alpha: 0.45 },
      { scale: 1.0, alpha: 1 },
    ];

    for (const layer of layers) {
      this.strokeSmoothPath(g, layer.scale, layer.alpha);
    }

    // 最前端的亮点（速度越快越大）
    const tip = this.points[this.points.length - 1];
    const tipFade = 1 - tip.age / this.lifetime;
    if (tipFade > 0.02) {
      const boost = this.speedBoost(tip.speed);
      g.circle(tip.x, tip.y, this.maxWidth * (0.9 + 0.35 * boost) * tipFade + 2);
      g.fill({ color: Theme.colors.cutLine, alpha: 0.55 * tipFade });
      g.circle(tip.x, tip.y, this.maxWidth * 0.32 * tipFade + 1);
      g.fill({ color: 0xffffff, alpha: Math.min(1, tipFade * (1 + 0.4 * boost)) });
    }
  }

  /**
   * 用二次贝塞尔画平滑弧线（中点法）：
   * 段 i 从 mid(i-1,i) 经控制点 p_i 弯到 mid(i, i+1) —— 转向处自然成弧。
   * 宽度/亮度沿轨迹渐变（越新越亮越粗）并按该点速度加权。
   */
  private strokeSmoothPath(g: Graphics, scale: number, baseAlpha: number): void {
    const pts = this.points;
    const n = pts.length;
    for (let i = 1; i < n; i += 1) {
      const prev = pts[i - 1];
      const cur = pts[i];
      const next = pts[i + 1];
      // 段的几何：起点 = 上一中点（首段直接用 p0），终点 = 当前中点（末段直接用最新点）
      const ax = i === 1 ? prev.x : (prev.x + cur.x) / 2;
      const ay = i === 1 ? prev.y : (prev.y + cur.y) / 2;
      const bx = next === undefined ? cur.x : (cur.x + next.x) / 2;
      const by = next === undefined ? cur.y : (cur.y + next.y) / 2;

      const t = i / n;
      const ageFade = 1 - cur.age / this.lifetime;
      const boost = this.speedBoost(cur.speed);
      const w = this.maxWidth * scale * (0.25 + 0.75 * t) * (1 + this.speedWidthBoost * boost) * ageFade;
      const alpha = Math.min(1, baseAlpha * (1 + this.speedGlowBoost * boost) * ageFade);
      if (alpha <= 0.01 || w <= 0.5) continue;

      g.moveTo(ax, ay);
      if (next === undefined) {
        g.lineTo(bx, by);
      } else {
        g.quadraticCurveTo(cur.x, cur.y, bx, by);
      }
      g.stroke({ width: Math.max(1, w), color: Theme.colors.cutLine, alpha, cap: 'round', join: 'round' });
    }
  }

  /** 收刀残像：一道细弧，随时间淡出并从中心微微外扩 */
  private renderGhosts(g: Graphics): void {
    for (const gh of this.ghosts) {
      const fade = 1 - gh.age / this.ghostLifetime;
      if (fade <= 0.02 || gh.points.length < 2) continue;
      const spread = 1 + (this.ghostSpread - 1) * (1 - fade);
      const sx = (p: { x: number }) => gh.centroid.x + (p.x - gh.centroid.x) * spread;
      const sy = (p: { y: number }) => gh.centroid.y + (p.y - gh.centroid.y) * spread;
      g.moveTo(sx(gh.points[0]), sy(gh.points[0]));
      for (let i = 1; i < gh.points.length; i += 1) g.lineTo(sx(gh.points[i]), sy(gh.points[i]));
      g.stroke({
        width: Math.max(1, this.maxWidth * 0.55 * fade),
        color: Theme.colors.cutLine,
        alpha: this.ghostAlpha * fade,
        cap: 'round',
        join: 'round',
      });
    }
  }

  /** 速度 → [0,1] 的加成系数（对参考速度归一） */
  private speedBoost(speed: number): number {
    const t = speed / this.speedRef;
    return Math.max(0, Math.min(1, t));
  }

  /** 当前轨迹（测试 / 判定同步用） */
  get path(): ReadonlyArray<{ x: number; y: number }> {
    return this.points.map((p) => ({ x: p.x, y: p.y }));
  }
}
