/**
 * 极简补间 / 计时器（不依赖 pixi 的 Ticker）。
 *
 * 为什么要自己写：
 *   - pixi 的 Ticker 依赖全局 `requestAnimationFrame`，tt 容器里不一定有；
 *   - 渲染层要能被平台层的时钟驱动（浏览器 / tt 用同一套代码）。
 */

export interface TweenTask {
  duration: number;
  elapsed: number;
  onUpdate: (progress: number) => void;
  onDone?: () => void;
  done: boolean;
}

export class Tweener {
  private tasks: TweenTask[] = [];

  /** 注册一段动画。progress 从 0 → 1。 */
  add(duration: number, onUpdate: (progress: number) => void, onDone?: () => void): void {
    this.tasks.push({ duration: Math.max(0.0001, duration), elapsed: 0, onUpdate, onDone, done: false });
  }

  /** 推进时间（秒） */
  update(dt: number): void {
    if (this.tasks.length === 0) return;
    const snapshot = this.tasks;
    this.tasks = [];
    for (const task of snapshot) {
      if (task.done) continue;
      task.elapsed += dt;
      const progress = Math.min(1, task.elapsed / task.duration);
      task.onUpdate(progress);
      if (progress >= 1) {
        task.done = true;
        task.onDone?.();
      } else {
        this.tasks.push(task);
      }
    }
  }

  /** 清空所有未完成的动画 */
  clear(): void {
    this.tasks.length = 0;
  }

  get busy(): boolean {
    return this.tasks.length > 0;
  }
}
