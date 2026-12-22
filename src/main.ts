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
 *   ?debug=nearmiss     —— 进第 1 关自动打一刀 **49%**（差 1%）：慢放 / 特写 /
 *                   金横幅的**节奏**要人眼看（阶段 2 QA 的验收入口）
 *   ?debug=achievements —— 8 个成就全部解锁（成就面板 / toast / 分享文案验收）
 *   ?debug=unlock-all    —— 40 关全部标记通关 + 三星（选关界面全貌 / 无尽解锁态）
 *
 * 调试参数的安全边界（core/debug.ts）：
 *   带 `?debug=` 时，关卡进度 / 无尽纪录 / 成就存档全部走**独立命名空间**
 *   （`cut-half.dbg.` 前缀），**真实存档键一个字节都不动**；
 *   「全成就 / 全关卡通关」是内存里的视图叠加，不落盘。生产构建里同样可用。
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
  isDebugMode,
  loadSettings,
  namespacedStorage,
  parseDebugFlags,
  parseLevelsFile,
  saveSettings,
  shapeBBoxOf,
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    globalThis.setTimeout(resolve, ms);
  });
}

/**
 * 调试参数 `?debug=nearmiss`：进第 1 关自动打一刀 **49%**（差 1%）。
 *
 * 这一刀是「险刀」→ 分离动画**慢放**（×2.2）+ 画面**特写** + 金色横幅
 * 「差 1%！就差这么一点」—— 这三样东西的**节奏**只能人眼看，
 * 自动化断言只能验证「文案在不在」。
 *
 * 走的是和玩家完全一样的输入路径（renderer.simulatePointer）。
 */
async function runNearMissDemo(
  renderer: GameRenderer,
  app: LevelApp,
  levelId: string | undefined,
): Promise<void> {
  const id = levelId ?? 'mvp-rect-01';
  if (!renderer.startLevelForTest(id)) return;
  await sleep(500);
  const shape = app.session.levelConfig.shape;
  const box = shapeBBoxOf(shape);
  // 49% = 上侧占 49%（差 1 个百分点，落在 highLight 阈值内）
  const y = box.y + box.height * 0.49;
  const x1 = box.x - 60;
  const x2 = box.x + box.width + 60;
  renderer.simulatePointer('down', x1, y);
  for (let i = 1; i <= 14; i += 1) {
    const t = i / 14;
    renderer.simulatePointer('move', x1 + (x2 - x1) * t, y);
    await sleep(16);
  }
  renderer.simulatePointer('up', x2, y);
}

async function boot(): Promise<void> {
  installErrorReporter();
  const params = readParams();
  const fit = params.get('fit') === 'width' ? 'width' : 'contain';

  // 关卡目录（ADR-0004 v2：chapters 元数据 + 形状 + 机制）
  const levelsFile = parseLevelsFile(levelsJson);
  /** 调试 URL `?level=<id>`（旧调试入口保留：优先进这一关） */
  const levelId = params.get('level') ?? undefined;
  /** 调试 URL `?debug=nearmiss|achievements|unlock-all`（阶段 2 QA 的验收入口） */
  const debug = parseDebugFlags((name) => params.get(name));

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
    // 调试参数 `?debug=*`：存档走**独立命名空间**（真实进度键一个字节都不动）
    storage: isDebugMode(debug) ? namespacedStorage(platform.storage) : undefined,
    debug,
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

  // ---- 调试参数（阶段 2 QA 的验收入口）----
  //
  // `?debug=unlock-all`：40 关全通关 + 三星 → 聚合类成就（全三星 / 初出茅庐 /
  // 首刀即中）也真的成立（判定写进**调试命名空间**，真实成就存档不动）
  if (debug.unlockAll) {
    app.refreshAchievements();
  }

  // `?debug=achievements`：8 个成就逐个弹 toast（成就面板本身一次全亮）
  if (debug.achievements) {
    void app.emitDebugAchievementToasts().catch(() => undefined);
  }

  // `?debug=nearmiss`：进第 1 关自动打一刀 49%（差 1%）——
  // 慢放 / 特写 / 金横幅的节奏要人眼看（自动化只能断言文案）
  if (debug.nearmiss) {
    await runNearMissDemo(renderer, app, levelId);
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
