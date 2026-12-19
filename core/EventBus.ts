/**
 * 极简类型化事件总线（legacy D002 —— 事件驱动替代全局单例直接调用）
 *
 * 没有第三方依赖，没有 DOM，可在 Node（单测）里跑。
 * `on()` 返回一个退订函数，调用方不需要保存 listener 引用就能解绑。
 */

export type EventListener<TPayload> = (payload: TPayload) => void;

export class EventBus<TEvents extends Record<string, unknown>> {
  private readonly listeners = new Map<keyof TEvents, Set<EventListener<never>>>();

  /** 订阅事件，返回退订函数 */
  on<K extends keyof TEvents>(type: K, listener: EventListener<TEvents[K]>): () => void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener as EventListener<never>);
    return () => this.off(type, listener);
  }

  /** 只订阅一次 */
  once<K extends keyof TEvents>(type: K, listener: EventListener<TEvents[K]>): () => void {
    const off = this.on(type, (payload) => {
      off();
      listener(payload);
    });
    return off;
  }

  /** 退订 */
  off<K extends keyof TEvents>(type: K, listener: EventListener<TEvents[K]>): void {
    const set = this.listeners.get(type);
    if (!set) return;
    set.delete(listener as EventListener<never>);
    if (set.size === 0) this.listeners.delete(type);
  }

  /** 广播。监听器内部抛错不影响其他监听器。 */
  emit<K extends keyof TEvents>(type: K, payload: TEvents[K]): void {
    const set = this.listeners.get(type);
    if (!set || set.size === 0) return;
    // 复制一份，允许监听器在回调里退订
    for (const listener of Array.from(set)) {
      try {
        (listener as EventListener<TEvents[K]>)(payload);
      } catch (err) {
        console.error(`[EventBus] 处理 "${String(type)}" 时出错:`, err);
      }
    }
  }

  /** 当前某个事件是否有订阅者 */
  has(type: keyof TEvents): boolean {
    return (this.listeners.get(type)?.size ?? 0) > 0;
  }

  /** 清空所有订阅 */
  clear(): void {
    this.listeners.clear();
  }
}
