import { describe, expect, it } from 'vitest';
import {
  createMemoryStorage,
  DEFAULT_SETTINGS,
  loadSettings,
  saveSettings,
  SETTINGS_KEY,
} from '../settings';

describe('settings —— 玩家设置持久化', () => {
  it('默认值：音效开、音乐开、引导未完成', () => {
    expect(DEFAULT_SETTINGS).toEqual({ soundEnabled: true, musicEnabled: true, guideDone: false });
  });

  it('空存储 → 默认值', () => {
    const storage = createMemoryStorage();
    expect(loadSettings(storage)).toEqual(DEFAULT_SETTINGS);
  });

  it('写入后读回一致', () => {
    const storage = createMemoryStorage();
    saveSettings(storage, { soundEnabled: false, musicEnabled: false, guideDone: true });
    expect(loadSettings(storage)).toEqual({ soundEnabled: false, musicEnabled: false, guideDone: true });
  });

  it('损坏的 JSON → 回退默认值', () => {
    const storage = createMemoryStorage();
    storage.write(SETTINGS_KEY, '{oops');
    expect(loadSettings(storage)).toEqual(DEFAULT_SETTINGS);
  });

  it('部分字段缺失 → 逐字段回退', () => {
    const storage = createMemoryStorage();
    storage.write(SETTINGS_KEY, JSON.stringify({ soundEnabled: false }));
    const s = loadSettings(storage);
    expect(s.soundEnabled).toBe(false);
    expect(s.musicEnabled).toBe(true);
    expect(s.guideDone).toBe(false);
  });

  it('类型不对的字段被忽略', () => {
    const storage = createMemoryStorage();
    storage.write(SETTINGS_KEY, JSON.stringify({ soundEnabled: 'yes', guideDone: 1 }));
    expect(loadSettings(storage)).toEqual(DEFAULT_SETTINGS);
  });

  it('写存储抛错不炸（隐私模式兜底）', () => {
    const storage = {
      read: () => null,
      write: () => {
        throw new Error('quota');
      },
    };
    expect(() => saveSettings(storage, DEFAULT_SETTINGS)).not.toThrow();
  });
});
