/**
 * 全局配置（单一事实来源）。
 *
 * ⚠️ **游戏名只有一个地方能改**：`data/game.json` 的 `title`。
 *    UI（标题 / 页面 title / 文案 / 引导语）一律从这里读，
 *    任何业务代码都不许再硬编码游戏名字面量。
 *
 * 名字还没最终定（必须与软著 / 版号完全一致），
 * 候选见 docs/compliance/命名候选.md。
 */

import gameConfigJson from '../data/game.json';

export interface GameConfigShape {
  title: string;
  titleNote: string;
  slogan: string;
  subtitle: string;
  guide: { initial: string; dragging: string };
  copy: {
    clearTitle: string;
    clearRemain: string;
    failHint: string;
    failRemain: string;
    again: string;
    restart: string;
    playAgain: string;
    cut: string;
    gameOver: string;
    adRetry: string;
    start: string;
    settings: string;
    back: string;
    soundOn: string;
    soundOff: string;
    musicOn: string;
    musicOff: string;
  };
  audio: {
    base: string;
    note: string;
    bgm: string;
    knife: string;
    perfect: string;
    fail: string;
    tick: string;
  };
}

export const GameConfig: GameConfigShape = gameConfigJson as GameConfigShape;

/** 游戏名 —— 唯一入口 */
export const GameTitle = GameConfig.title;

/** 一句话玩法说明 */
export const GameSlogan = GameConfig.slogan;

/**
 * 音频根地址 —— 真机 / 审核时要用 **CDN 绝对地址**（容器读不到相对路径）。
 *
 * 优先级：构建期环境变量 `VITE_AUDIO_BASE` > `data/game.json` 的 `audio.base`。
 * 例：VITE_AUDIO_BASE=https://cdn.example.com/cut-half/audio npm run build:tt
 */
export function resolveAudioBase(fallback: string): string {
  const fromEnv =
    typeof import.meta !== 'undefined' ? (import.meta.env?.VITE_AUDIO_BASE as string | undefined) : undefined;
  return fromEnv && fromEnv.length > 0 ? fromEnv : fallback;
}
