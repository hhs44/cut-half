/**
 * 浏览器入口 —— **手感原型就是这里**。
 *
 * `npm run dev` 之后用浏览器打开（手机浏览器也能开）即可玩。
 *
 * URL 参数：
 *   ?fit=width   —— 用真机的宽度对齐策略（默认 contain，方便在电脑上试）
 *   ?level=<id>  —— 指定关卡（见 data/levels.json）
 *   ?menu=0      —— 跳过主菜单直接进游戏（自动化测试用）
 *   ?endless=1   —— 无尽模式：跳过「通关全部关卡」的开放条件，直接进无尽场景
 *                   （阶段 2 C2-render；便于试玩与自动化）
 *
 * 阶段 2 C1-render（关卡进程 + 多边形渲染）：
 *   - **app 层在 `render/levelHost.ts` 的 LevelApp**：关卡目录 + 进度（core/progress）
 *     + 开关关卡；渲染层只画画面、把点击转成「要开哪一关」的意图（LevelHost 接口）。
 *   - 「开始游戏」= 进度里的**下一未通关关**；全通关时回到第 1 关
 *     （无尽模式按 ADR-0004 排在 C2）。
 *   - 换关 = 换一个 GameSession（core 的 session 与关卡绑定），进度走 core。
 */

import 'pixi.js/browser';

import {
  GameConfig,
  GameTitle,
  loadSettings,
  parseLevelsFile,
  saveSettings,
  type GameSettings,
} from '../core';
import levelsJson from '../data/levels.json';
import { GameRenderer } from '../render/GameRenderer';
import { LevelApp } from '../render/levelHost';
import { AudioManager } from '../render/audio';
import { createPlatform } from '../platform';
// 静态 import：避免构建产物里出现动态 import 的 chunk（多一次网络往返 + 失败面）
import { runAutotest, showScene, writeAutotestResult } from './autotest';

function readParams(): URLSearchParams {
  try {
    return new URLSearchParams(globalThis.location?.search ?? '');
  } catch {
    return new URLSearchParams();
  }
}

/** 环境快照 —— 出错时跟着一起打出来，远程排障不用再来回问 */
function environmentSnapshot(): string {
  const lines: string[] = [];
  try {
    lines.push(`UA: ${globalThis.navigator?.userAgent ?? '(no navigator)'}`);
    lines.push(`viewport: ${globalThis.innerWidth}x${globalThis.innerHeight} @${globalThis.devicePixelRatio}x`);
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') ?? c.getContext('webgl');
    lines.push(
      gl
        ? `WebGL: ${(gl as WebGLRenderingContext).getParameter((gl as WebGLRenderingContext).VERSION)}`
        : 'WebGL: 不可用',
    );
  } catch (err) {
    lines.push(`环境信息收集失败: ${String(err)}`);
  }
  return lines.join('\n');
}

/** 未捕获异常显示在页面上（别让报错静默消失） */
function installErrorReporter(): void {
  globalThis.addEventListener('error', (e) => {
    const pre = document.createElement('pre');
    pre.id = 'runtime-error';
    pre.style.cssText =
      'position:fixed;left:0;bottom:0;z-index:99999;font:11px monospace;color:#c00;background:#fff;max-height:40vh;overflow:auto;white-space:pre-wrap';
    const stack = String((e as ErrorEvent).error?.stack ?? (e as ErrorEvent).message);
    pre.textContent = `${stack}\n\n—— 环境 ——\n${environmentSnapshot()}`;
    document.body.appendChild(pre);
  });
}

async function boot(): Promise<void> {
  installErrorReporter();
  const params = readParams();
  const fit = params.get('fit') === 'width' ? 'width' : 'contain';

  // 关卡目录（ADR-0004 v2：chapters 元数据 + 形状 + 机制）
  const levelsFile = parseLevelsFile(levelsJson);
  /** 调试 URL `?level=<id>`（旧调试入口保留：优先进这一关） */
  const levelId = params.get('level') ?? undefined;

  document.title = GameTitle;

  const platform = createPlatform(fit);

  // 设置持久化（浏览器 localStorage；tt 走 setStorageSync）
  let settings: GameSettings = loadSettings(platform.storage);

  const audio = new AudioManager(platform, GameConfig.audio, settings);

  let renderer: GameRenderer | null = null;

  const persist = (): void => {
    settings = {
      soundEnabled: audio.soundEnabled,
      musicEnabled: audio.musicEnabled,
      guideDone: renderer?.isGuideDone ?? settings.guideDone,
    };
    saveSettings(platform.storage, settings);
  };

  /**
   * 关卡宿主（app 层）：关卡目录 + 进度 + 开关关。
   * 进度走 core/progress（星级 / 解锁链 / 每关最佳「差多少 %」），持久化走平台存储。
   */
  const app = new LevelApp({
    platform,
    levels: levelsFile.levels,
    chapters: levelsFile.chapters ?? [],
    debugLevelId: levelId,
    install: (session) => renderer?.installSession(session),
  });

  const r = await GameRenderer.create(platform, app.session, {
    manageImports: false,
    audio,
    guideDone: settings.guideDone,
    onGuideDone: persist,
    host: app.host,
    // `?endless=1`：跳过无尽模式的开放条件（通关全部关卡才解锁），
    // 直接进无尽场景 —— 便于试玩与自动化（e2e 不用先打通 40 关）。
    endlessDebug: params.get('endless') === '1',
  });
  renderer = r;
  r.onSettingsChanged = persist;

  // 方便在控制台里手动驱动 core（调试用）
  // ⚠️ session 是 getter：换关后 session 对象会换，句柄必须跟着走
  (globalThis as unknown as { cutHalf: unknown }).cutHalf = {
    get session() {
      return app.session;
    },
    platform,
    renderer: r,
    audio,
    settings,
    get progress() {
      return app.progress;
    },
    get endlessProgress() {
      return app.host.getEndlessProgress?.() ?? null;
    },
    // 阶段 2 C3：成就 / 连击存档快照（core 的 AchievementStore + 聚合统计）
    get achievements() {
      return app.getAchievements();
    },
  };

  // 自动化：跳过主菜单直接进游戏
  if (params.get('menu') === '0') {
    renderer.simulateStartForTest();
  }

  // 摆场景（`?scene=fail|clear|gameover|play`）—— 给截图 / 演示用
  const scene = params.get('scene');
  if (scene) {
    await showScene(app.session, renderer, scene);
  }

  // 端到端自检（`?autotest=1`）：用真实挥刀输入路径跑一遍
  if (params.get('autotest') === '1') {
    const result = await runAutotest(app.session, renderer);
    writeAutotestResult(result);
    console.log('[autotest]', result.lines.join('\n'));
  }
}

boot().catch((err) => {
  console.error(`[${GameTitle}] 启动失败:`, err);
  const pre = document.createElement('pre');
  pre.style.cssText =
    'position:fixed;inset:0;padding:16px;background:#fff;color:#c00;font:12px/1.5 monospace;white-space:pre-wrap;overflow:auto;z-index:9999';
  pre.textContent = `启动失败：\n${err?.stack ?? String(err)}\n\n—— 环境 ——\n${environmentSnapshot()}`;
  document.body.appendChild(pre);
});
