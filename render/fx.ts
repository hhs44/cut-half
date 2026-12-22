/**
 * 表现层小特效（阶段 2 B 线）：切开爆汁粒子 + 通关彩带。
 *
 * 性能口径（低端机保护，参数见 render/feel.ts particles 段）：
 *   - 粒子是**固定容量的对象数组**（无每帧 GC），上限 limitHigh/limitLow；
 *   - 全部画在**一张 Graphics** 上每帧重画（合批，不建 DisplayObject）；
 *   - GameRendererOptions.fxQuality:'low' 或连续掉帧会自动把上限降到 limitLow。
 */

import { Graphics } from 'pixi.js';
import { Theme } from '../core/theme';
import { FEEL } from './feel';

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  size: number;
  color: number;
  alive: boolean;
}

interface ConfettiPiece extends Particle {
  width: number;
  height: number;
  rotation: number;
  spin: number;
  /** 横向摇摆相位（彩带飘） */
  swayPhase: number;
  swayAmp: number;
}

const rand = (min: number, max: number): number => min + Math.random() * (max - min);

/** 切开瞬间的「爆汁」：沿切割线段炸开的一圈液滴 */
export class JuiceBurst {
  private readonly particles: Particle[] = [];
  private limit: number;

  constructor(limit = FEEL.particles.limitHigh) {
    this.limit = limit;
  }

  /** 运行期降级（低端机）：收紧粒子上限 */
  setLimit(limit: number): void {
    this.limit = limit;
  }

  /** 沿切割线段 from→to 炸开；colors 轮转取色（物体色 / 白 / 高亮） */
  spawn(from: { x: number; y: number }, to: { x: number; y: number }, colors: number[]): void {
    if (colors.length === 0) return;
    const cfg = FEEL.particles;
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const len = Math.max(1, Math.hypot(dx, dy));
    const nx = -dy / len;
    const ny = dx / len;
    const count = this.limit;
    for (let i = 0; i < count; i += 1) {
      const t = (i + 0.5) / count;
      const px = from.x + dx * t + rand(-4, 4);
      const py = from.y + dy * t + rand(-4, 4);
      // 初速 = 切割线法向（两侧随机）+ 少量沿线分量 + 随机散布
      const side = Math.random() < 0.5 ? -1 : 1;
      const speed = rand(cfg.speedMin, cfg.speedMax);
      const along = rand(-0.35, 0.35);
      this.revive({
        x: px,
        y: py,
        vx: (nx * side + dx / len * along) * speed,
        vy: (ny * side + dy / len * along) * speed - rand(0, 90),
        life: rand(cfg.lifeMin, cfg.lifeMax),
        size: rand(cfg.sizeMin, cfg.sizeMax),
        color: colors[i % colors.length],
      });
    }
  }

  private revive(p: Omit<Particle, 'age' | 'alive'>): void {
    const dead = this.particles.find((q) => !q.alive);
    if (dead) Object.assign(dead, p, { age: 0, alive: true });
    else if (this.particles.length < FEEL.particles.limitHigh) this.particles.push({ ...p, age: 0, alive: true });
  }

  update(dt: number): void {
    const g = FEEL.particles.gravity;
    for (const p of this.particles) {
      if (!p.alive) continue;
      p.age += dt;
      if (p.age >= p.life) {
        p.alive = false;
        continue;
      }
      p.vy += g * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
  }

  render(g: Graphics): void {
    g.clear();
    for (const p of this.particles) {
      if (!p.alive) continue;
      const fade = 1 - p.age / p.life;
      // 后半程加速缩小（液滴收干的感觉）
      const size = p.size * (fade < 0.5 ? fade * 2 * 0.6 + 0.4 : 1);
      g.circle(p.x, p.y, Math.max(0.5, size));
      g.fill({ color: p.color, alpha: fade });
    }
  }

  get empty(): boolean {
    return !this.particles.some((p) => p.alive);
  }

  clear(): void {
    for (const p of this.particles) p.alive = false;
  }
}

/** 通关彩带：从画面顶部两侧 + 中路撒下的纸片（矩形，带旋转与摇摆） */
export class Confetti {
  private readonly pieces: ConfettiPiece[] = [];
  private limit: number;

  constructor(limit = FEEL.celebration.confettiHigh) {
    this.limit = limit;
  }

  setLimit(limit: number): void {
    this.limit = limit;
  }

  /** 撒一场彩带（designW = 设计稿宽） */
  spawn(designW: number): void {
    const palette = [Theme.colors.primary, Theme.colors.secondary, Theme.colors.accent, 0xffffff];
    const duration = FEEL.celebration.confettiDuration;
    for (let i = 0; i < this.limit; i += 1) {
      // 三个「炮口」：左上 / 右上 / 顶部中间
      const source = i % 3;
      const x = source === 0 ? rand(0, designW * 0.25) : source === 1 ? rand(designW * 0.75, designW) : rand(designW * 0.35, designW * 0.65);
      const speed = rand(260, 520);
      const angle = source === 0 ? rand(-0.2, 0.7) : source === 1 ? Math.PI - rand(-0.2, 0.7) : rand(Math.PI * 0.35, Math.PI * 0.65);
      this.revive({
        x,
        y: rand(-40, -5),
        vx: Math.cos(angle) * speed * (source === 1 ? 1 : 1),
        vy: Math.sin(angle) * speed * 0.6 + rand(60, 160),
        life: duration * rand(0.75, 1.15),
        size: 0,
        color: palette[i % palette.length],
        width: rand(7, 13),
        height: rand(10, 20),
        rotation: rand(0, Math.PI * 2),
        spin: rand(-7, 7),
        swayPhase: rand(0, Math.PI * 2),
        swayAmp: rand(30, 90),
      });
    }
  }

  private revive(p: Omit<ConfettiPiece, 'age' | 'alive'>): void {
    const dead = this.pieces.find((q) => !q.alive);
    if (dead) Object.assign(dead, p, { age: 0, alive: true });
    else if (this.pieces.length < FEEL.celebration.confettiHigh) this.pieces.push({ ...p, age: 0, alive: true });
  }

  update(dt: number): void {
    const t = Date.now() / 1000;
    for (const p of this.pieces) {
      if (!p.alive) continue;
      p.age += dt;
      if (p.age >= p.life) {
        p.alive = false;
        continue;
      }
      // 纸片不是炮弹：水平速度衰减 + 正弦摇摆 + 缓慢下落
      p.vx *= Math.pow(0.25, dt);
      p.vy += (140 - p.vy) * dt * 0.9;
      p.x += (p.vx + Math.sin(t * 3.1 + p.swayPhase) * p.swayAmp) * dt;
      p.y += p.vy * dt;
      p.rotation += p.spin * dt;
    }
  }

  render(g: Graphics): void {
    g.clear();
    for (const p of this.pieces) {
      if (!p.alive) continue;
      const fade = p.age / p.life;
      const alpha = fade > 0.7 ? 1 - (fade - 0.7) / 0.3 : 1;
      // 手算旋转矩形（比变换栈省事也省批次）：沿自转轴的「翻面」= 宽度按相位伸缩
      const flip = Math.abs(Math.sin(p.rotation * 1.7 + p.swayPhase));
      const hw = p.width * (0.35 + 0.65 * flip);
      const hh = p.height / 2;
      const cos = Math.cos(p.rotation);
      const sin = Math.sin(p.rotation);
      const px = (x: number, y: number): number => p.x + x * cos - y * sin;
      const py = (x: number, y: number): number => p.y + x * sin + y * cos;
      g.poly([px(-hw, -hh), py(-hw, -hh), px(hw, -hh), py(hw, -hh), px(hw, hh), py(hw, hh), px(-hw, hh), py(-hw, hh)]);
      g.fill({ color: p.color, alpha });
    }
  }

  get empty(): boolean {
    return !this.pieces.some((p) => p.alive);
  }

  clear(): void {
    for (const p of this.pieces) p.alive = false;
  }
}
