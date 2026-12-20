/**
 * 音频管理（BGM 循环 + 短音效）。
 *
 * 素材由 `scripts/gen-audio.mjs` 纯代码合成，不入 git、不进 tt 主包，
 * 通过 `data/game.json` 的 `audio.base` 引用（浏览器走 dist/audio，
 * 真机改 CDN 绝对地址）。
 *
 * 容器 / 浏览器不支持或文件缺失时**静默降级**——绝不因为音频影响玩法。
 */

import { resolveAudioBase } from '../core/config';
import type { Platform } from '../platform/types';

export type SfxName = 'knife' | 'perfect' | 'fail' | 'tick';

export interface AudioConfig {
  base: string;
  bgm: string;
  knife: string;
  perfect: string;
  fail: string;
  tick: string;
}

const MUSIC_VOLUME = 0.5;

export class AudioManager {
  private readonly platform: Platform;
  private readonly cfg: AudioConfig;

  private bgm: ReturnType<Platform['createAudio']> = null;
  private sfxHandles: Partial<Record<SfxName, NonNullable<ReturnType<Platform['createAudio']>>[]>> = {};

  private _musicEnabled: boolean;
  private _soundEnabled: boolean;
  /** BGM 需要等第一次用户交互后再起（iOS 自动播放限制） */
  private bgmWanted = false;
  private unlocked = false;

  constructor(platform: Platform, cfg: AudioConfig, settings: { musicEnabled: boolean; soundEnabled: boolean }) {
    this.platform = platform;
    // 真机 / 审核：用 VITE_AUDIO_BASE 传 CDN 绝对地址（容器读不到相对路径）
    this.cfg = { ...cfg, base: resolveAudioBase(cfg.base) };
    this._musicEnabled = settings.musicEnabled;
    this._soundEnabled = settings.soundEnabled;
  }

  get musicEnabled(): boolean {
    return this._musicEnabled;
  }

  get soundEnabled(): boolean {
    return this._soundEnabled;
  }

  setMusicEnabled(enabled: boolean): void {
    this._musicEnabled = enabled;
    if (enabled) {
      this.startBgm();
    } else {
      this.stopBgm();
    }
  }

  setSoundEnabled(enabled: boolean): void {
    this._soundEnabled = enabled;
    if (!enabled) this.sfxHandles = {};
  }

  /** 第一次用户交互时调用 —— 之后才允许出声 */
  unlock(): void {
    if (this.unlocked) return;
    this.unlocked = true;
    if (this.bgmWanted && this._musicEnabled) this.startBgm();
  }

  startBgm(): void {
    this.bgmWanted = true;
    if (!this.unlocked || !this._musicEnabled || this.bgm) return;
    this.bgm = this.platform.createAudio(this.url(this.cfg.bgm), {
      loop: true,
      volume: MUSIC_VOLUME,
    });
    this.bgm?.play();
  }

  stopBgm(): void {
    this.bgm?.stop();
    this.bgm?.destroy();
    this.bgm = null;
  }

  sfx(name: SfxName): void {
    if (!this.unlocked || !this._soundEnabled) return;
    const file = this.cfg[name];
    if (!file) return;
    // 不复用句柄：短音效要能叠加
    const handle = this.platform.createAudio(this.url(file), { loop: false, volume: 0.9 });
    if (!handle) return;
    handle.play();
    const list = (this.sfxHandles[name] ??= []);
    list.push(handle);
    if (list.length > 8) list.shift()?.destroy();
  }

  destroy(): void {
    this.stopBgm();
    for (const list of Object.values(this.sfxHandles)) list?.forEach((h) => h.destroy());
    this.sfxHandles = {};
  }

  private url(file: string): string {
    const base = this.cfg.base ?? '';
    if (base.startsWith('http://') || base.startsWith('https://') || base.startsWith('/')) {
      return `${base.replace(/\/$/, '')}/${file}`;
    }
    return `${base}${file}`;
  }
}
