/**
 * 抖音小游戏（tt）入口 —— **spike 的主产物**。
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

import { Container, Graphics, Text } from 'pixi.js';
import {
  GameConfig,
  GameSession,
  GameTitle,
  Theme,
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
import { probeTtApis, type ProbeResult } from '../platform/probe';

const STATUS_COLORS: Record<ProbeResult['status'], number> = {
  ok: 0x2ecc71,
  missing: 0xff6b6b,
  'needs-appid': 0xffd700,
  error: 0xff6b6b,
};

function buildProbeOverlay(results: ProbeResult[]): Container {
  const overlay = new Container();
  const card = new Graphics();
  card.roundRect(20, 20, 680, 1240, 20).fill({ color: 0x000000, alpha: 0.82 });
  overlay.addChild(card);

  const title = new Text({
    text: 'tt API 实测（spike）',
    style: { fontFamily: Theme.fonts.family, fontSize: 26, fill: 0xffffff, fontWeight: '700' },
  });
  title.x = 40;
  title.y = 44;
  overlay.addChild(title);

  let y = 84;
  for (const r of results) {
    const line = new Text({
      text: `${r.api}\n   ${r.status} — ${r.detail}`,
      style: {
        fontFamily: Theme.fonts.family,
        fontSize: 16,
        fill: STATUS_COLORS[r.status],
        wordWrap: true,
        wordWrapWidth: 640,
        lineHeight: 20,
      },
    });
    line.x = 40;
    line.y = y;
    overlay.addChild(line);
    y += Math.max(44, line.height + 8);
    if (y > 1180) break;
  }

  return overlay;
}

async function boot(): Promise<void> {
  // 必须在任何 canvas 创建之前装上 tt 版 DOMAdapter
  installTtDomAdapter();

  const levels = parseLevels(levelsJson);
  const session = new GameSession(levels[0]);
  const platform = new TtPlatform();

  // 设置持久化（tt.setStorageSync）
  let settings: GameSettings = loadSettings(platform.storage);
  const audio = new AudioManager(platform, GameConfig.audio, settings);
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

  // 实测 tt API 可用性并显示在画面上（spike 报告里那张表就是它生成的）
  const results = await probeTtApis();
  renderer.addOverlay(buildProbeOverlay(results));
  // 结果同时打到控制台，方便从开发者工具的调试器里直接抄进报告
  console.log('[spike] tt API 实测结果：');
  for (const r of results) console.log(`[spike] ${r.status.padEnd(11)} ${r.api} — ${r.detail}`);

  (globalThis as unknown as { cutHalf: unknown }).cutHalf = { session, platform, results, audio, settings };
}

boot().catch((err) => {
  console.error(`[${GameTitle}] tt 启动失败:`, err);
});
