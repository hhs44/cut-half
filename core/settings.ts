/**
 * 玩家设置与进度标记（MVP：音效/音乐开关 + 引导完成标记）
 *
 * 持久化通过注入的 storage 适配器完成：
 *   - 浏览器：localStorage
 *   - tt 容器：tt.setStorageSync / getStorageSync
 * core 本身不碰任何平台 API。
 */

export interface SettingsStorage {
  read(key: string): string | null;
  write(key: string, value: string): void;
}

export interface GameSettings {
  /** 音效开关 */
  soundEnabled: boolean;
  /** 音乐开关 */
  musicEnabled: boolean;
  /** 首次引导是否已完成（完成一刀后置 true，永久关闭） */
  guideDone: boolean;
}

export const SETTINGS_KEY = 'cut-half.settings.v1';

export const DEFAULT_SETTINGS: GameSettings = {
  soundEnabled: true,
  musicEnabled: true,
  guideDone: false,
};

/** 从存储读取；缺失 / 损坏时回退默认值 */
export function loadSettings(storage: SettingsStorage): GameSettings {
  try {
    const raw = storage.read(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<GameSettings>;
    return {
      soundEnabled: typeof parsed.soundEnabled === 'boolean' ? parsed.soundEnabled : DEFAULT_SETTINGS.soundEnabled,
      musicEnabled: typeof parsed.musicEnabled === 'boolean' ? parsed.musicEnabled : DEFAULT_SETTINGS.musicEnabled,
      guideDone: parsed.guideDone === true,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

/** 写入存储 */
export function saveSettings(storage: SettingsStorage, settings: GameSettings): void {
  try {
    storage.write(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // 存储不可用（隐私模式等）—— 静默降级为会话内设置
  }
}

/** 内存 storage（测试用 / 平台存储不可用时的兜底） */
export function createMemoryStorage(): SettingsStorage {
  const map = new Map<string, string>();
  return {
    read: (key) => map.get(key) ?? null,
    write: (key, value) => {
      map.set(key, value);
    },
  };
}
