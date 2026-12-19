import { describe, expect, it } from 'vitest';
import { EventBus } from '../EventBus';

interface TestEvents extends Record<string, unknown> {
  ping: { n: number };
  pong: { text: string };
}

describe('EventBus（legacy D002）', () => {
  it('订阅与广播', () => {
    const bus = new EventBus<TestEvents>();
    const got: number[] = [];
    bus.on('ping', (p) => got.push(p.n));
    bus.emit('ping', { n: 1 });
    bus.emit('ping', { n: 2 });
    expect(got).toEqual([1, 2]);
  });

  it('退订函数', () => {
    const bus = new EventBus<TestEvents>();
    const got: number[] = [];
    const off = bus.on('ping', (p) => got.push(p.n));
    bus.emit('ping', { n: 1 });
    off();
    bus.emit('ping', { n: 2 });
    expect(got).toEqual([1]);
  });

  it('once 只触发一次', () => {
    const bus = new EventBus<TestEvents>();
    const got: number[] = [];
    bus.once('ping', (p) => got.push(p.n));
    bus.emit('ping', { n: 1 });
    bus.emit('ping', { n: 2 });
    expect(got).toEqual([1]);
  });

  it('监听器抛错不影响其他监听器', () => {
    const bus = new EventBus<TestEvents>();
    const got: number[] = [];
    bus.on('ping', () => {
      throw new Error('boom');
    });
    bus.on('ping', (p) => got.push(p.n));
    expect(() => bus.emit('ping', { n: 1 })).not.toThrow();
    expect(got).toEqual([1]);
  });

  it('没有订阅者时 emit 不报错', () => {
    const bus = new EventBus<TestEvents>();
    expect(() => bus.emit('pong', { text: 'x' })).not.toThrow();
  });

  it('has / clear', () => {
    const bus = new EventBus<TestEvents>();
    expect(bus.has('ping')).toBe(false);
    bus.on('ping', () => undefined);
    expect(bus.has('ping')).toBe(true);
    bus.clear();
    expect(bus.has('ping')).toBe(false);
  });
});
