/**
 * 抖音小游戏（tt）入口 —— 阶段 2：真机上线冲刺。
 *
 * 与浏览器入口（src/main.ts）跑的是**同一套** core / render / 平台层：
 *   主菜单 → 触摸「开始游戏」→ 自由挥刀 → 结算（通关 / 失败 / GameOver）+ 音效 + 设置。
 * 阶段 2 新增的平台能力都从 platform 层进（render/ 不动，B 线并行无冲突）：
 *   - 音频随包：TT_AUDIO_BASE = data/game.json 的 audio.base（相对 "audio/"）；
 *   - 分享卡：installTtShareMenu（右上角菜单，战绩挑衅文案）；
 *   - 防沉迷位点：createComplianceGate（core/compliance，开关默认关，未接真 SDK）；
 *   - 性能降级 / 安全区：TtPlatform 构造时自决（platform/tt-perf，默认 high 不降级）。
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
  GameSession,
  GameTitle,
  loadSettings,
  parseLevels,
  saveSettings,
  type GameSettings,
} from '../core';
// 防沉迷是阶段 2 新增的 core 模块；本 worker 的文件边界不动 core/index.ts（既有文件），
// 所以从子文件深引入 —— 主程后续把它加进 core 公共出口后可改回包根导入。
import { createComplianceGate } from '../core/compliance';
import levelsJson from '../data/levels.json';
import gameJson from '../data/game.json';
import { GameRenderer } from '../render/GameRenderer';
import { TtPlatform } from '../platform/tt';
import { installTtShareMenu } from '../platform/tt-share';
import { AudioManager } from '../render/audio';
import { installTtDomAdapter } from '../platform/tt-pixi-adapter';
import type { AudioHandle } from '../platform/types';

/**
 * tt 侧音频地址（阶段 2 口径：**随包相对地址**，单一事实来源 = data/game.json
 * 的 audio.base，这里是同一值的烘焙引用）。5 个 wav 由 pack-tt 打进 dist-tt/audio/。
 */
const TT_AUDIO_BASE = gameJson.audio.base;

/**
 * 音频静默降级包装：随包音频读不到 / 个别容器对非法 src 直接 throw 时**绝不能**把游戏拖崩。
 * - 异步失败（onError / 拉不到）：`TtPlatform.createAudio` 本来就不监听 onError，
 *   播不出来就是无声，无报错浮层；
 * - 同步抛错：这里逐个吞掉，只打一条 console.warn。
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

  // 防沉迷位点（阶段 2）：默认关，未接真 SDK —— 真「游客拦截」在这里生效
  const compliance = createComplianceGate();
  const verdict = compliance.check();
  console.log(`[${GameTitle}] 防沉迷位点：${verdict.reason}`);
  if (!verdict.allowed) {
    // 位点注释：真接入后这里应停在「健康游戏提醒」拦截页，不进游戏。
    // 当前开关恒关，这段不可达；留着是为了让接入点只有一处、不走丢。
    console.warn(`[${GameTitle}] 防沉迷拦截（当前不可达，开关默认关）：${verdict.reason}`);
  }

  const levels = parseLevels(levelsJson);
  const session = new GameSession(levels[0]);
  const platform = new TtPlatformSilentAudio();

  // 真机适配证据行：屏幕 / 安全区 / 性能档位（开发者工具与真机控制台都可见）
  {
    const s = platform.screen;
    console.log(
      `[${GameTitle}] 屏幕 ${s.width}x${s.height}@${s.pixelRatio}` +
        (s.safeArea ? ` 安全区(t${s.safeArea.top}/b${s.safeArea.bottom}/l${s.safeArea.left}/r${s.safeArea.right})` : '（无 safeArea）') +
        ` 性能档=${platform.perfLevel}（${platform.perf.reason}）`,
    );
  }

  // 设置持久化（tt.setStorageSync / getStorageSync）
  let settings: GameSettings = loadSettings(platform.storage);
  const audio = new AudioManager(platform, { ...gameJson.audio, base: TT_AUDIO_BASE }, settings);
  const persist = (): void => {
    settings = {
      soundEnabled: audio.soundEnabled,
      musicEnabled: audio.musicEnabled,
      guideDone: renderer?.isGuideDone ?? settings.guideDone,
    };
    saveSettings(platform.storage, settings);
  };

  // 分享卡的战绩来源：本局（自 restart 起）最接近 50% 的一刀
  // ⚠️ 换关会换 session 对象（core 的 session 与关卡绑定）—— 监听要跟着重挂，
  //    否则换关后分享卡会一直拿旧关卡的成绩（见 renderer.onSessionChanged）。
  let bestRatio: number | null = null;
  const bindBestRatio = (target: GameSession): void => {
    target.events.on('game:cut-result', ({ ratio }) => {
      if (bestRatio === null || Math.abs(ratio - 50) < Math.abs(bestRatio - 50)) {
        bestRatio = ratio;
      }
    });
    target.events.on('game:restarted', () => {
      bestRatio = null;
    });
  };
  bindBestRatio(session);

  let renderer: GameRenderer | null = null;
  const r = await GameRenderer.create(platform, session, {
    audio,
    guideDone: settings.guideDone,
    onGuideDone: persist,
  });
  renderer = r;
  r.onSettingsChanged = persist;
  // 换关 → 重新挂分享卡的成绩监听（否则成绩停在上一关）
  r.onSessionChanged = (next) => {
    bestRatio = null;
    bindBestRatio(next);
  };

  // 分享卡（右上角系统菜单；游戏内无分享按钮，失败静默降级不阻塞玩法）。
  // 阶段 2 C3：战绩带上高光 / 连击信息（险刀 > 连击 > 常规，见 platform/tt-share.ts），
  // 数据全部来自渲染层只读的 core 存档 —— 这里只做 getter 注入，不动分享机制。
  const share = installTtShareMenu({
    template: gameJson.share.template,
    fallback: gameJson.share.fallback,
    comboTemplate: gameJson.share.comboTemplate,
    nearMissTemplate: gameJson.share.nearMissTemplate,
    bestRatioPercent: () => bestRatio,
    comboCount: () => renderer?.comboCount ?? null,
    nearMissDiff: () => renderer?.highlightDiffThisRun ?? null,
  });
  console.log(`[${GameTitle}] 分享菜单：${share.installed ? '已装上' : '静默降级（容器缺 API）'}`);

  // 调试钩子（与浏览器入口同名同构）：CDP / 开发者工具控制台里可驱动 core
  // ⚠️ session 是 getter：换关后 session 对象会换，句柄必须跟着走
  (globalThis as unknown as { cutHalf: unknown }).cutHalf = {
    get session() {
      return r.currentSession;
    },
    platform,
    renderer: r,
    audio,
    settings,
    audioBase: TT_AUDIO_BASE,
    compliance,
    shareInstalled: share.installed,
    bestRatio: () => bestRatio,
  };
}

boot().catch((err) => {
  console.error(`[${GameTitle}] tt 启动失败:`, err);
});
