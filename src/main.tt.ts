/**
 * 抖音小游戏（tt）入口 —— 阶段 1：真正启动游戏（不再是 spike 探针页）。
 *
 * 与浏览器入口（src/main.ts）跑的是**同一套** core / render / 平台层：
 *   主菜单 → 触摸「开始游戏」→ 自由挥刀 → 结算（通关 / 失败 / GameOver）+ 音效 + 设置。
 * 差异只有三件事：
 *   1. 容器补丁：`platform/tt-globals` 必须最先 import（见下）；
 *   2. 平台层用 `TtPlatform`（tt.onTouchStart/Move/End + tt.createCanvas + tt 存储）；
 *   3. 音频外置 CDN：包内不带音频文件，base 见 TT_AUDIO_BASE。
 *
 * ⚠️ 导入顺序至关重要：
 *   `platform/tt-globals` 必须在最前面 —— 它给 `globalThis.navigator` / `document` 打补丁，
 *   而 pixi.js 在**模块顶层**就会读 `navigator`（isMobile / isSafari）。
 *   补丁晚一步，容器里就会直接抛 `Cannot read property 'userAgent' of undefined`。
 */

import '../platform/tt-globals';

// ⚠️ tt 容器的 CSP 禁止 unsafe-eval —— PixiJS v8 默认用 new Function 生成
//    着色器同步代码，会直接抛
//    "Current environment does not allow unsafe-eval"（实测踩坑）。
//    这个模块把 eval 路径换成预生成的 polyfill，必须在渲染器创建之前 import。
import 'pixi.js/unsafe-eval';

import {
  GameConfig,
  GameSession,
  GameTitle,
  loadSettings,
  parseLevels,
  saveSettings,
  type GameSettings,
} from '../core';
import levelsJson from '../data/levels.json';
import { GameRenderer } from '../render/GameRenderer';
import { TtPlatform } from '../platform/tt';
import { AudioManager } from '../render/audio';
import { installTtDomAdapter } from '../platform/tt-pixi-adapter';
import type { AudioHandle } from '../platform/types';

/**
 * tt 侧音频的 CDN 外置地址（阶段 1 质检口径：**包内不进任何音频文件**）。
 * 浏览器构建会顺带把音频发布到 gh-pages，所以这个 URL 天然可用；
 * 真机域名白名单要 AppID 才能配 —— 真机音频是阶段 2 的事，拉不到就静默无声。
 *
 * ⚠️ 这是一个**独立字面量**：`scripts/pack-tt.mjs` 靠整串匹配找到它，
 *    用 `--audio-base` / 环境变量 `TT_AUDIO_BASE` 覆盖时做原样替换（game.js 与
 *    打包产物 game.json 里的 audio.base 始终一致）。别把它拼进别的表达式。
 */
const TT_AUDIO_BASE = 'https://hhs44.github.io/cut-half/audio/';

/**
 * 音频静默降级包装：远程音频 404 / CDN 域名未配白名单时**绝不能**把游戏拖崩。
 * - 异步失败（onError / 拉不到）：`TtPlatform.createAudio` 本来就不监听 onError，
 *   播不出来就是无声，无报错浮层；
 * - 同步抛错（个别容器对非法 src 直接 throw）：这里逐个吞掉，只打一条 console.warn。
 * 玩法路径（触摸 / 判定 / 结算）完全不经过这里。
 */
class TtPlatformSilentAudio extends TtPlatform {
  override createAudio(
    src: string,
    options: { loop?: boolean; volume?: number },
  ): AudioHandle | null {
    const handle = super.createAudio(src, options);
    if (!handle) return null;
    const swallow = (action: () => void): void => {
      try {
        action();
      } catch (err) {
        console.warn(`[${GameTitle}] 音频静默降级（src=${src}）：`, err);
      }
    };
    return {
      play: () => swallow(handle.play),
      stop: () => swallow(handle.stop),
      setVolume: (v) => swallow(() => handle.setVolume(v)),
      destroy: () => swallow(handle.destroy),
    };
  }
}

async function boot(): Promise<void> {
  // 必须在任何 canvas 创建之前装上 tt 版 DOMAdapter
  installTtDomAdapter();

  const levels = parseLevels(levelsJson);
  const session = new GameSession(levels[0]);
  const platform = new TtPlatformSilentAudio();

  // 设置持久化（tt.setStorageSync / getStorageSync）
  let settings: GameSettings = loadSettings(platform.storage);
  const audio = new AudioManager(platform, { ...GameConfig.audio, base: TT_AUDIO_BASE }, settings);
  const persist = (): void => {
    settings = {
      soundEnabled: audio.soundEnabled,
      musicEnabled: audio.musicEnabled,
      guideDone: renderer?.isGuideDone ?? settings.guideDone,
    };
    saveSettings(platform.storage, settings);
  };

  let renderer: GameRenderer | null = null;
  const r = await GameRenderer.create(platform, session, {
    audio,
    guideDone: settings.guideDone,
    onGuideDone: persist,
  });
  renderer = r;
  r.onSettingsChanged = persist;

  // 调试钩子（与浏览器入口同名同构）：CDP / 开发者工具控制台里可驱动 core
  (globalThis as unknown as { cutHalf: unknown }).cutHalf = {
    session,
    platform,
    renderer: r,
    audio,
    settings,
    audioBase: TT_AUDIO_BASE,
  };
}

boot().catch((err) => {
  console.error(`[${GameTitle}] tt 启动失败:`, err);
});
