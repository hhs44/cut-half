/**
 * PixiJS v8 渲染层（阶段 1：自由挥刀版）
 *
 * 原则（DESIGN「逻辑层与渲染层分离」）：
 *   - **渲染层不写任何判定逻辑**：比例、命中、刀数、道具一律来自 `core/`；
 *   - 渲染层只做：画、把触摸翻译成 core 的挥刀调用、订阅 core 事件更新画面；
 *   - 触摸用平台层原始坐标自己做命中测试（不依赖 Pixi EventSystem，tt 容器里没有 DOM）。
 *
 * 场景：主菜单 / 游戏（含 通关、失败、GameOver、设置 四种面板）。
 */

import { Container, Graphics, Text, WebGLRenderer } from 'pixi.js';
import {
  DESIGN_HEIGHT,
  DESIGN_WIDTH,
  fartherPolygon,
  GameConfig,
  generateEndlessLevel,
  ITEM_IDS,
  ITEM_META,
  isLevelUnlocked,
  levelProgress,
  motionTransformAt,
  parseLevelsFile,
  polygonBBox,
  polygonCenter,
  Theme,
  transformPolygon,
  unlockedShapePool,
  emotionForRatio,
  type ContourHalf,
  type Emotion,
  type GameSession,
  type ItemId,
  type LevelConfig,
  type Line,
  type ObjectCutResult,
  type Pt,
  type Rect as CoreRect,
  type ShapeTransform,
  type StrokeEvaluation,
} from '../core';
import type { Platform } from '../platform/types';
import { Tweener } from './tweener';
import {
  hitTest,
  makeButton,
  makeCard,
  makeText,
  panelTextureLayer,
  type ButtonHandle,
  type Rect,
} from './widgets';
import { BladeTrail } from './BladeTrail';
import { AudioManager } from './audio';
import { FEEL, type FxQuality } from './feel';
import { Confetti, JuiceBurst } from './fx';
import {
  createTexturedNode,
  drawContourOutline,
  drawContours,
  updateTexturedNode,
  type TexturedNode,
} from './shapeDraw';
import {
  DEFAULT_TEXTURE_MANIFEST_URL,
  TextureStore,
  fetchTextureManifest,
  parseTextureManifest,
  type TextureBinding,
  type TextureStatus,
} from './textures';
import {
  buildLevelSelect,
  hitLevelCell,
  LEVELSELECT_VIEWPORT,
  type LevelSelectView,
} from './LevelSelect';
import { buildEndlessView, type EndlessView } from './endless';
import { buildAchievementsView, type AchievementsView } from './Achievements';
import { HintStore } from './hints';
import { LevelApp, type LevelHost } from './levelHost';
import { UiTheme, emotionInkOf } from './uiTheme';
import { buildBackground, loadUiMaterials, type BackgroundView } from './uiBackground';
import { OverlayManager } from './uiOverlay';
import { mixColor, drawShadow, glossyGradient } from './uiPaint';
import levelsJson from '../data/levels.json';

export type { LevelHost };

/**
 * data/game.json copy 表的阶段 2 扩展键（连败安慰 / 首刀即中 / mock 广告 / C3 成就与连击）。
 * core/config.ts 的类型定义不动（B 线不碰 core），渲染层自己认这些 key。
 */
const Copy = GameConfig.copy as typeof GameConfig.copy & {
  failComfort1: string;
  failComfort2: string;
  failComfort3: string;
  perfectFirstCut: string;
  adPlaying: string;
  adPlaceholder: string;
  adSkip: string;
  achievements: string;
  achUnlockedPrefix: string;
  achUnlockedOn: string;
  achLocked: string;
  highlightPerfect: string;
  highlightNearMiss: string;
  comboHud: string;
  comboHudEndless: string;
  comboRewardHint: string;
  copyShare: string;
  copiedShare: string;
};

/** data/game.json share 段（core 的类型没登记；渲染层自己认） */
const ShareCopy = (GameConfig as typeof GameConfig & {
  share: {
    template: string;
    fallback: string;
    comboTemplate: string;
    nearMissTemplate: string;
  };
}).share;

/** |比例 - 50| → knife 挥刀音档（0 低 ~ 4 高；边界阈值在 FEEL.audio.knifeTierEdges） */
function knifeTierFor(ratio: number): number {
  const d = Math.abs(ratio - 50);
  const edges = FEEL.audio.knifeTierEdges;
  for (let i = 0; i < edges.length; i += 1) {
    if (d <= edges[i]) return edges.length - i;
  }
  return 0;
}

/** 通关时剩余刀数 → perfect 音档（首刀即中 = 剩满刀 = 最华丽；表在 FEEL.audio） */
function perfectTierFor(knivesRemaining: number): number {
  const table = FEEL.audio.perfectTierByKnives;
  return table[Math.max(0, Math.min(table.length - 1, Math.round(knivesRemaining)))];
}

/** 切割线 ax+by+c=0 与物体矩形的交线段 —— 爆汁粒子沿它撒开 */
function cutSegmentOf(line: Line, x0: number, y0: number, x1: number, y1: number): { a: Pt; b: Pt } | null {
  const pts: Pt[] = [];
  const { a, b, c } = line;
  if (Math.abs(b) > 1e-9) {
    for (const x of [x0, x1]) {
      const y = -(a * x + c) / b;
      if (y >= y0 - 0.5 && y <= y1 + 0.5) pts.push({ x, y });
    }
  }
  if (Math.abs(a) > 1e-9) {
    for (const y of [y0, y1]) {
      const x = -(b * y + c) / a;
      if (x >= x0 - 0.5 && x <= x1 + 0.5) pts.push({ x, y });
    }
  }
  if (pts.length < 2) return null;
  if (Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) < 1) return null;
  return { a: pts[0], b: pts[1] };
}

/** 过冲缓动（弹跳感）：0 → 峰值约 1.10 → 落定 1 */
function easeOutBack(p: number): number {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  const q = p - 1;
  return 1 + c3 * q * q * q + c1 * q * q;
}

const TOP_BAR_Y = 64;
/**
 * 顶栏**第二层**（连击 HUD / 无尽小字 / +1 刀奖励）。
 *
 * 第一层（关卡名 / 限时 / 刀数）在 y=64，第二层在 y=118，
 * 动态提示条在 y=196 —— 三层各占各的，**互不重叠**（官方驳回：动态文字易遮挡）。
 */
const HUD_ROW2_Y = 118;
const RESULT_TEXT_Y = 620;

/** 限时 HUD 的位置（顶栏正中；左边是关卡名、右边是刀数，都不压） */
const TIMER_X = DESIGN_WIDTH / 2;

const MENU_START_RECT: Rect = { x: 210, y: 760, w: 300, h: 104 };
const MENU_SETTINGS_RECT: Rect = { x: 210, y: 888, w: 300, h: 84 };
/** 主菜单「选关」入口（C1-render 新增；放在设置按钮下方，不动已有按钮位置） */
const MENU_LEVELS_RECT: Rect = { x: 210, y: 996, w: 300, h: 76 };
/**
 * 主菜单「无尽模式」入口（阶段 2 C2-render 新增）。
 *
 * 位置口径：**不动「开始游戏」「选关」「设置」的任何坐标**，
 * 无尽入口排在最下面（选关按钮下方），中心 (360, 1130)。
 */
const MENU_ENDLESS_RECT: Rect = { x: 210, y: 1092, w: 300, h: 76 };
/**
 * 主菜单「成就」入口（阶段 2 C3 新增）。
 *
 * 位置口径同上：排在无尽入口下方，中心 (360, 1206)，
 * 「开始游戏 / 设置 / 选关 / 无尽模式」四个既有坐标一个字不动。
 */
const MENU_ACHIEVEMENTS_RECT: Rect = { x: 210, y: 1168, w: 300, h: 76 };
/** 主菜单总星数（host 存在时才显示） */
const MENU_STARS_Y = 706;

/* ---------------------------------------------------------------- 动态提示层的 key */

/** 主菜单提示（提示条） */
const MENU_TOAST_KEY = 'menu-toast';
/** 成就解锁 toast（提示条 · critical） */
const ACHIEVEMENT_TOAST_KEY = 'achievement-toast';
/** 险刀横幅（大字条 · critical · 允许压在结算面板之上） */
const HIGHLIGHT_BANNER_KEY = 'highlight-banner';

const SETTINGS_CARD: Rect = { x: 110, y: 420, w: 500, h: 440 };
/**
 * 结算卡片：高度**罩住面板里的全部按钮**（含最下方的幽灵按钮）。
 *
 * 美术官复核：底部 ghost 按钮（「← 主菜单」/「复制战绩」）压在卡片边线上，
 * 有一道横线穿过按钮 —— 读起来像「被裁切」。这里把卡片**向下延伸**，
 * 让所有按钮都落在卡片底之内。
 *
 * ⚠️ 按钮**矩形与命中区一个字没动**（自动化 e2e 断言的就是那些坐标）——
 * 只加长卡片底衬，不挪按钮。
 */
const FAIL_CARD: Rect = { x: 60, y: 250, w: 600, h: 900 };
/** 通关卡片：向上长高（塞得下星级 + 下一关），下方两个按钮的位置一字未动 */
const CLEAR_CARD: Rect = { x: 60, y: 270, w: 600, h: 720 };
const OVER_CARD: Rect = { x: 60, y: 330, w: 600, h: 700 };

type PanelKind = 'none' | 'fail' | 'clear' | 'gameover' | 'settings';
type SceneKind = 'menu' | 'game' | 'levelselect' | 'endless' | 'achievements';

/**
 * 一个物体（形状）的视图（阶段 2 C2-render：一刀双切 = 一局多个物体）。
 *
 * 每个物体有**自己的**多边形、自己的机制变换、自己的 emoji 贴纸；
 * 判定侧对应的是 `session.objects[i]`。
 *
 * **贴图模式**（阶段 2 贴图挂点线）：有贴图时，物体的填充由贴图精灵承担
 * （`textured` 非空），多边形只保留描边；没有贴图时（`textured` 为空）
 * 走**原样的纯色 + emoji** 路径 —— 出厂默认，行为逐字节不变。
 */
interface ObjectView {
  /** 物体序号（0 起；与 `session.objects` 下标一致） */
  index: number;
  /** 本物体的容器（多边形 + 贴纸） */
  container: Container;
  /** 本物体的多边形 */
  gfx: Graphics;
  /** 本物体的 emoji 贴纸（镂空形状没有 —— 贴纸会盖住洞，环就看不出来了） */
  emoji: Text | null;
  /** 贴纸锚点（多边形视觉重心） */
  anchor: Pt;
  /** 本物体自己的机制变换（最近一帧；null = 静态） */
  transform: Required<ShapeTransform> | null;
  /** 贴图模式：贴图精灵 + 遮罩（null = 纯色 + emoji 模式） */
  textured: TexturedNode | null;
  /** 贴图模式：命中的清单键与贴图绑定（null = 纯色模式） */
  textureBinding: TextureBinding | null;
}

interface HitTarget {
  rect: Rect;
  onTap: () => void;
  enabled: () => boolean;
  /** 按钮句柄（有的话）—— 用来做「按下」视觉反馈 */
  button?: ButtonHandle;
}

export interface GameRendererOptions {
  manageImports?: boolean;
  /** 音频管理（可缺省 = 静音运行） */
  audio?: AudioManager;
  /** 引导是否已完成（未完成则游戏里显示引导语） */
  guideDone?: boolean;
  /** 引导完成后回调（持久化） */
  onGuideDone?: () => void;
  /**
   * 特效档位（低端机保护）：'low' 时切开粒子 / 通关彩带用低配上限，
   * 运行期连续掉帧也会自动降级（见 updateFx / FEEL.particles）。
   */
  fxQuality?: FxQuality;
  /**
   * 关卡宿主（阶段 2 C1-render）：提供关卡地图 + 进度 + 开关入口。
   * 不传 = 渲染层自建**默认宿主**（关卡数据 + 平台存储），
   * 行为与显式传入一致（选关 / 三星 / 解锁链 / 下一关都有）。
   */
  host?: LevelHost;
  /**
   * 调试参数 `?endless=1`：**跳过无尽模式的开放条件**（通关全部关卡才解锁）。
   *
   * 便于试玩与自动化（e2e 不用先打通 40 关）。
   */
  endlessDebug?: boolean;
  /**
   * 贴图清单的位置（阶段 2 贴图挂点线）。
   *
   * 默认 `data/textures.json`（相对页面根；构建时复制到 `dist/data/`）。
   * 清单拉不到 / 为空 / 贴图加载失败 → **静默降级**为纯色 + emoji 模式。
   * 真机（tt 容器读不到相对路径）可以用绝对地址（CDN）传进来。
   */
  textureManifestUrl?: string;
}

export class GameRenderer {
  private readonly platform: Platform;
  private session: GameSession;
  private readonly renderer: WebGLRenderer;
  private readonly stage = new Container();
  private readonly tweener = new Tweener();
  private readonly audio?: AudioManager;
  private readonly onGuideDone?: () => void;
  private readonly host: LevelHost;

  // ---- 贴图（阶段 2 贴图挂点线）----
  /** 贴图仓库：清单 → 预载 → 按物体取贴图 */
  private readonly textures = new TextureStore();
  /** 贴图清单的位置（相对页面根；默认 `data/textures.json`） */
  private readonly textureManifestUrl: string;
  /** 贴图预载是否已经发起（只发一次） */
  private textureLoadingStarted = false;

  // 场景与图层
  private readonly menuLayer = new Container();
  private readonly gameLayer = new Container();
  private readonly shapeLayer = new Container();
  private readonly originalShape = new Container();
  private readonly trailLayer = new Container();
  private readonly panelLayer = new Container();
  /** 切开爆汁粒子层（物体之上、刀光之下） */
  private readonly fxLayer = new Container();
  /** 通关庆祝层（彩带 / 闪光，盖在面板上 —— 命中测试按矩形算，遮挡不影响点击） */
  private readonly celebrateLayer = new Container();
  /** mock 激励视频广告层（最高层，E · 假广告位） */
  private readonly adLayer = new Container();
  /** 选关场景层（阶段 2 C1-render；盖在菜单之上） */
  private readonly levelSelectLayer = new Container();
  /**
   * 动态提示层（阶段 2 · UI 改造线）。
   *
   * 连击 / +1 刀 / 成就 toast / 险刀横幅 / 菜单提示**全部**走这一层：
   * 固定条带 + 优先级 + 安全区 —— 官方驳回里「动态提示文字易遮挡」由此解决。
   */
  private readonly overlay = new OverlayManager();
  /** 主界面背景（渐变 + 程序化纹理 + 可插拔材质层） */
  private menuBg: BackgroundView | null = null;
  /** 游戏场景背景（渐变随关卡主题色派生） */
  private gameBg: BackgroundView | null = null;
  private readonly adTargets: HitTarget[] = [];
  private adCountdownTimer: number | null = null;

  private readonly trail = new BladeTrail({ ...FEEL.trail });
  private trailGfx = new Graphics();
  private readonly fxGfx = new Graphics();
  private readonly celebrateGfx = new Graphics();
  private readonly juice = new JuiceBurst();
  private readonly confetti = new Confetti();

  /** 连败计数（渲染层自记：core 未暴露连败状态；通关或重开一局清零） */
  private failStreak = 0;
  /** 低端机特效降级标记（fxQuality 选项或连续慢帧自动触发，一次性不回升） */
  private fxLowQuality = false;
  private slowFrames = 0;

  // 菜单
  private menuTitle!: Text;
  private menuSlogan!: Text;
  private menuStarsText: Text | null = null;
  private startButton!: ButtonHandle;
  private settingsButton!: ButtonHandle;
  private levelsButton: ButtonHandle | null = null;
  private endlessButton: ButtonHandle | null = null;

  // 游戏 HUD
  private levelNameText!: Text;
  private knivesText!: Text;
  private guideText!: Text;
  private resultText!: Text;
  /** 顶栏左（关卡名）/ 右（刀数）的信息底衬 */
  private hudLeftPill: Graphics | null = null;
  private hudRightPill: Graphics | null = null;

  // 物体（多边形）
  /** 本局的物体视图（阶段 2 C2-render：一局 1~3 个物体，各画各的） */
  private objectViews: ObjectView[] = [];
  /** 动画时钟（毫秒）—— 机制变换与判定共用它，保证同相位 */
  private motionClockMs = 0;
  /** 最近一次喂给判定的变换（每个物体一份；渲染与判定同源的证明） */
  private lastTransforms: (Required<ShapeTransform> | null)[] = [];
  /**
   * 最近一次通关的**权威刀数与星级**（core 在 `game:level-cleared` 里给的）。
   *
   * 面板不再自己数刀、不再拿 `session.knives.cap` 当刻度 ——
   * 那样会出现「面板 3 星 / 存档 2 星」（奖励刀把刻度撑大了）。
   * 刻度与存档现在同源：core 的 `starsForClear(有效刀数, initialKnives)`。
   */
  private lastClearCuts = 0;
  private lastClearStars = 0;

  // 每刀限时（阶段 2 C2-render）
  /** 限时 HUD 的底（药丸形） */
  private timerPill: Graphics | null = null;
  /** 限时 HUD 的文字（剩余秒数） */
  private timerText: Text | null = null;
  /** 无尽模式的 HUD 小字（最佳纪录；普通关卡不显示） */
  private endlessHudText: Text | null = null;
  /** 上一次失败的原因（'cut' = 切歪了；'timeout' = 每刀限时到点） */
  private lastFailReason: 'cut' | 'timeout' = 'cut';
  /** 上一次切割的**每个物体**的判定结果（双切关的失败面板要逐个展示） */
  private lastCutObjects: ObjectCutResult[] | null = null;

  // 一次性提示（双切 / 限时；阶段 2 C2-render）
  /** 提示气泡（容器：底 + 字） */
  private hintBubble: Container | null = null;
  /** 提示气泡的存储（看过没有；渲染层自己的存档键） */
  private hintStore: HintStore;

  // 无尽模式（阶段 2 C2-render）
  /** 无尽场景层（盖在菜单之上） */
  private endlessLayer = new Container();
  /** 无尽场景的视图 */
  private endlessView: EndlessView | null = null;
  /** 无尽场景里的可点元素 */
  private endlessTargets: HitTarget[] = [];
  /** 当前生成的那一局（种子 / 局数 / 关卡配置） */
  private endlessState: { seed: number; round: number; level: LevelConfig } | null = null;
  /** 调试参数 `?endless=1`：跳过「通关全部关卡」的开放条件 */
  private endlessDebug = false;

  // 选关场景
  private levelSelectView: LevelSelectView | null = null;
  /** 选关场景的拖动状态（自己实现滚动：touch-action 是 none） */
  private levelScroll: { startY: number; lastY: number; moved: boolean } | null = null;

  // ---- 阶段 2 C3：成就 / 完美连击 / 高光 ----
  /** 成就场景层（盖在菜单之上） */
  private readonly achievementsLayer = new Container();
  /** 成就场景的视图 */
  private achievementsView: AchievementsView | null = null;
  /** 成就场景里的可点元素（返回键） */
  private achievementsTargets: HitTarget[] = [];
  /** 连击 HUD（一刀命中 ≥2 连才显示；中断不提示，静默消失） */
  private comboHudText: Text | null = null;
  /** 成就解锁 toast（顶部一次性；点击忽略 / 7 秒自动消失） */
  /** 成就 toast 是否正在展示（点击忽略用；命中区跟着提示条走） */
  private achievementToastActive = false;
  /** 高光阈值（data/achievements.json 的 highlight.nearMissPct；宿主存在时读宿主） */
  private nearMissPct = 1;
  /** 高光慢放因子（险刀的分离动画放慢倍数） */
  private static readonly HIGHLIGHT_SLOWMO = 2.2;
  /** 最近一次 perfect-cut（自动化断言用） */
  private lastPerfectCutAt: { levelId: string; combo: number } | null = null;
  /** 最近一次成就 toast 的成就名（自动化断言用） */
  private lastToastName: string | null = null;
  /** 最近一次高光横幅文案（自动化断言用） */
  private lastHighlightBannerText: string | null = null;
  /** 高光横幅的节点（tweener 被清时要能收掉） */
  /** 高光特写的缩放容器状态（shapeLayer 复位用） */
  private highlightZooming = false;
  /** 本局（自 restart 起）最接近 50% 的一刀（分享文案口径；core 没记，渲染层自记） */
  private runBestRatio: number | null = null;
  /** 本局出过的最险一刀（与 50% 的差距；null = 没有险刀）—— 分享卡带高光信息用 */
  private lastHighlightDiff: number | null = null;

  // 面板
  private panel: PanelKind = 'none';
  private scene: SceneKind = 'menu';
  /** 菜单上的可点元素（主菜单两个按钮）—— 必须进这里，否则点不动 */
  private readonly menuTargets: HitTarget[] = [];
  /** 面板上的可点元素（失败/通关/GameOver/设置 面板里的按钮） */
  private readonly panelTargets: HitTarget[] = [];
  private itemButtons: Partial<Record<ItemId, ButtonHandle>> = {};
  private itemLabels: Partial<Record<ItemId, Text>> = {};
  private countdownText: Text | null = null;
  private countdownPill: Graphics | null = null;
  private failRatioText: Text | null = null;
  private failEmotionText: Text | null = null;
  private failKnivesText: Text | null = null;
  private soundButton: ButtonHandle | null = null;
  private musicButton: ButtonHandle | null = null;

  private dragging = false;
  private rafId = 0;
  private watchdogId: number | null = null;
  private lastFrame = 0;
  private elapsed = 0;
  private countdownTimer: number | null = null;
  private guideDone: boolean;
  private guideShown = false;
  private destroyed = false;
  /** session 事件订阅的退订函数（换关时统一退订，避免旧 session 继续回调） */
  private sessionUnsubs: Array<() => void> = [];

  private constructor(
    platform: Platform,
    session: GameSession,
    renderer: WebGLRenderer,
    options: GameRendererOptions,
  ) {
    this.platform = platform;
    this.session = session;
    this.renderer = renderer;
    this.audio = options.audio;
    this.onGuideDone = options.onGuideDone;
    this.guideDone = options.guideDone ?? true;
    // 宿主：显式传入优先；没传就自建默认宿主（关卡数据 + 平台存储），
    // 这样 tt 那种没接 app 层的入口也有选关 / 进度 / 下一关。
    if (options.host) {
      this.host = options.host;
    } else {
      const file = parseLevelsFile(levelsJson);
      const app = new LevelApp({
        platform,
        levels: file.levels,
        chapters: file.chapters ?? [],
        install: (next) => this.installSession(next),
        initialSession: session,
      });
      this.host = app.host;
    }
    this.hintStore = new HintStore(platform.storage);
    this.endlessDebug = options.endlessDebug === true;
    this.textureManifestUrl = options.textureManifestUrl ?? DEFAULT_TEXTURE_MANIFEST_URL;
    if (options.fxQuality === 'low') this.setFxQuality('low');
    // 贴图预载：**不阻塞启动** —— 拉清单 + 加载都是异步的，
    // 加载失败 / 没有清单 → 保持纯色 + emoji 模式（出厂行为）。
    this.startTextureLoading();
  }

  /** 创建渲染器（异步：WebGL 初始化） */
  static async create(
    platform: Platform,
    session: GameSession,
    options: GameRendererOptions = {},
  ): Promise<GameRenderer> {
    const canvas = platform.createCanvas();
    const screen = platform.screen;
    const canvasW = Math.round(screen.width * screen.pixelRatio);
    const canvasH = Math.round(screen.height * screen.pixelRatio);

    if (typeof canvas.getContext !== 'function') {
      throw new Error(`平台层返回的 canvas 不支持 getContext（kind=${platform.kind}）`);
    }

    const initOptions = {
      canvas: canvas as unknown as HTMLCanvasElement,
      width: canvasW,
      height: canvasH,
      resolution: 1,
      antialias: true,
      autoDensity: false,
      background: session.levelConfig.background,
      ...(options.manageImports === false ? { manageImports: false } : {}),
    };

    const build = (r: WebGLRenderer) => {
      try {
        (r.events as unknown as { setTargetElement: (el: unknown) => void }).setTargetElement(null);
      } catch {
        /* 某些渲染器没有 events */
      }
      const view = new GameRenderer(platform, session, r, options);
      view.build();
      view.bindSession();
      view.bindInput();
      view.relayout();
      view.start();
      return view;
    };

    const renderer = new WebGLRenderer();
    try {
      await renderer.init(initOptions);
      return build(renderer);
    } catch (firstError) {
      if (initOptions.manageImports === false) throw firstError;
      console.warn('[GameRenderer] 渲染器初始化失败，跳过扩展导入重试一次：', firstError);
      try {
        renderer.destroy(true);
      } catch {
        /* ignore */
      }
      const retry = new WebGLRenderer();
      await retry.init({ ...initOptions, manageImports: false });
      return build(retry);
    }
  }

  // ------------------------------------------------------------------ 构建

  private build(): void {
    this.stage.addChild(this.gameLayer, this.menuLayer, this.levelSelectLayer, this.endlessLayer);
    // 游戏场景背景（渐变 + 程序化纹理 + 可插拔材质层）—— 压在所有局内元素之下
    this.gameBg = buildBackground('game', this.session.levelConfig.background, 'game');
    this.gameLayer.addChild(this.gameBg.container);
    this.gameLayer.addChild(
      this.shapeLayer,
      this.fxLayer,
      this.trailLayer,
      this.celebrateLayer,
      this.adLayer,
    );
    this.shapeLayer.addChild(this.originalShape);
    this.trailLayer.addChild(this.trailGfx);
    this.fxLayer.addChild(this.fxGfx);
    this.celebrateLayer.addChild(this.celebrateGfx);
    this.adLayer.visible = false;
    this.levelSelectLayer.visible = false;
    this.endlessLayer.visible = false;
    // C3：成就场景层不进 stage（与 levelSelect/endless 一样按需 add），
    // 这里先建好并挂上（buildAchievementsView 时才填内容）
    this.stage.addChild(this.achievementsLayer);
    this.achievementsLayer.visible = false;
    // 面板层跨场景：挂在 stage 顶层，**不能**留在 gameLayer 里 ——
    // 菜单场景 gameLayer 不可见，挂在里面时「设置」面板弹出来是看不见的
    // （panel 状态已经变成 settings，屏幕上却还是菜单）。
    this.stage.addChild(this.panelLayer);
    this.panelLayer.visible = false;
    // 动态提示层永远在最上面（跨场景共用；换场景时清空）
    this.stage.addChild(this.overlay.container);
    // 高光阈值：宿主有成就配置就用 data 的那份
    const cfg = this.host.getAchievements?.();
    if (cfg) this.nearMissPct = cfg.cfg.highlight.nearMissPct;

    this.buildMenu();
    this.buildGameHud();
    this.buildShape();
    // 初始关卡的主题色（背景渐变 / 清屏色 / 顶栏信息）先对上一次
    this.applyLevelChrome();
    this.showScene('menu');
    // 调试参数 `?endless=1`：直接进无尽场景（跳过开放条件）
    if (this.endlessDebug) this.openEndless();
    // UI 材质预载：**不阻塞启动** —— 拉不到就只剩渐变 + 程序化纹理
    void this.loadUiMaterialLayer();
  }

  /**
   * 拉 UI 材质（背景贴图）并挂到各场景背景上。
   *
   * 拉不到 / 404 / 容器不支持位图 → **静默降级**（渐变 + 程序化纹理），游戏照跑。
   */
  private async loadUiMaterialLayer(): Promise<void> {
    try {
      // 材质到位后，`render/uiBackground.ts` 会给**所有**已建的背景补挂材质层
      // （选关 / 无尽 / 成就这些按需建的场景也在内）
      await loadUiMaterials();
    } catch {
      /* 素材缺席 —— 保持渐变 + 程序化纹理 */
    }
  }

  // ------------------------------------------------------------------ 贴图
  // （阶段 2 贴图挂点线：美术方向变更「纯色卡片 + emoji」→「实物感贴图」的准备线）
  //
  // 纪律：
  //   - **加载失败绝不阻断游戏** —— 拉不到清单 / 贴图 404 / 容器不支持位图
  //     → 静默降级为现有的纯色 + emoji 模式；
  //   - 预载**不阻塞启动** —— 游戏先跑起来，贴图到位后再把物体切成贴图模式；
  //   - 渲染层**不认任何硬编码的形状 id** —— 一切由 `data/textures.json` 决定。

  /** 发起贴图预载（只发一次；构造时调用） */
  private startTextureLoading(): void {
    if (this.textureLoadingStarted) return;
    this.textureLoadingStarted = true;
    void this.loadTextures();
  }

  /** 拉清单 → 预载贴图 → 应用到当前这一局 */
  private async loadTextures(): Promise<void> {
    // 整段包在 try 里：**贴图这条线任何异常都不许冒到游戏主流程**
    // （冒出去 = 未捕获的 promise rejection = 页面报错浮层）。
    try {
      const raw = await fetchTextureManifest(this.textureManifestUrl);
      const manifest = parseTextureManifest(raw);
      this.textures.setManifest(manifest, raw !== null);
      await this.textures.preload();
      // 贴图到位 → 重建物体视图（切到贴图模式）。
      // 只在「局里且没有正在播的切开动画」时重建 —— 动画播到一半换视图会把画面撕掉。
      if (this.scene === 'game' && this.session.status === 'playing') {
        this.buildShape();
      }
    } catch {
      // 拉不到 / 加载失败 / 重建出错 → 保持纯色 + emoji 模式（出厂行为）
    }
  }

  private buildMenu(): void {
    // 背景：**渐变 + 程序化纹理 + 可插拔材质层**（官方驳回：纯色空底）
    this.menuBg = buildBackground('menu', undefined, 'menu');
    this.menuLayer.addChild(this.menuBg.container);

    // 装饰：一块「切果砧板」+ 右下角的小徽标（砧板有厚度，不是扁平色块）
    const deco = new Graphics();
    const cx = DESIGN_WIDTH / 2;
    const cy = 336;
    drawShadow(
      deco,
      cx - 132,
      cy - 92,
      264,
      184,
      40,
      UiTheme.shadow.button,
      UiTheme.shadow.buttonAlpha,
      UiTheme.shadow.buttonOffsetY,
      UiTheme.shadow.buttonBlur,
    );
    deco.roundRect(cx - 132, cy - 92, 264, 184, 40);
    deco.fill(glossyGradient(UiTheme.color.brandSoft, UiTheme.color.brand, 0.3));
    deco.roundRect(cx - 132, cy - 92, 264, 184, 40);
    // 描边用可可棕（奶白描边压在蜜橘填充上只有 2.49:1，边界看不见）
    deco.stroke({ width: 4, color: UiTheme.color.cocoa, alpha: 0.85 });
    // 徽标（金币）
    deco.circle(cx + 100, cy + 62, 46);
    deco.fill(glossyGradient(UiTheme.color.honeySoft, UiTheme.color.honey, 0.25));
    deco.circle(cx + 100, cy + 62, 46);
    deco.stroke({ width: 4, color: UiTheme.color.cocoa, alpha: 0.9 });
    this.menuLayer.addChild(deco);
    const decoEmoji = makeText('🍊', { fontSize: 96 });
    decoEmoji.x = cx - 8;
    decoEmoji.y = cy;
    this.menuLayer.addChild(decoEmoji);
    const decoHalf = makeText('½', {
      fontSize: 44,
      color: UiTheme.color.cocoa,
      bold: true,
      role: 'title',
    });
    decoHalf.x = cx + 100;
    decoHalf.y = cy + 62;
    this.menuLayer.addChild(decoHalf);

    // 主标题：**最大字号 + 最重字重 + 描边 + 投影**（层级第一档）
    this.menuTitle = makeText(GameConfig.title, {
      role: 'display',
      color: UiTheme.color.brandDeep,
      bold: true,
      strokeColor: UiTheme.color.cream,
      strokeWidth: 12,
      letterSpacing: 2,
      dropShadow: {
        color: UiTheme.shadow.text,
        alpha: 0.28,
        distance: 6,
        blur: 8,
      },
    });
    this.menuTitle.x = cx;
    this.menuTitle.y = 520;
    this.menuLayer.addChild(this.menuTitle);

    // 副标题：第二档（比主标题小一截，颜色沉一档）
    this.menuSlogan = makeText(GameConfig.slogan, {
      role: 'body',
      color: UiTheme.text.primary,
      bold: true,
    });
    this.menuSlogan.x = cx;
    this.menuSlogan.y = 606;
    this.menuLayer.addChild(this.menuSlogan);

    // 底部小字：第三档（最小字号 + 最浅颜色）
    const subtitle = makeText(GameConfig.subtitle, {
      role: 'caption',
      color: UiTheme.text.tertiary,
    });
    subtitle.x = cx;
    subtitle.y = 650;
    this.menuLayer.addChild(subtitle);

    // ---- 按钮：三级层次（主操作 / 次操作 / 幽灵）----
    this.startButton = makeButton({
      label: GameConfig.copy.start,
      rect: MENU_START_RECT,
      variant: 'primary',
      fontSize: 44,
    });
    this.settingsButton = makeButton({
      label: GameConfig.copy.settings,
      rect: MENU_SETTINGS_RECT,
      variant: 'secondary',
      fontSize: 34,
    });
    // ⚠️ 菜单按钮必须登记进命中表 —— 否则它们只是画出来的，死按钮
    this.addMenuButton(this.startButton, () => this.onStartPressed());
    this.addMenuButton(this.settingsButton, () => this.openPanel('settings'));

    // 「选关」入口（阶段 2 C1-render）。
    // 位置在设置按钮下方，不动「开始游戏」「设置」的坐标 —— 门禁用例不失效。
    this.levelsButton = makeButton({
      label: '选关',
      rect: MENU_LEVELS_RECT,
      variant: 'secondary',
      fontSize: 36,
    });
    this.addMenuButton(this.levelsButton, () => this.openLevelSelect());

    // 「无尽模式」入口（阶段 2 C2-render · ADR-0004 §五）。
    // 位置在「选关」下方 —— 开始游戏 / 选关 / 设置三个按钮的坐标一个字没动。
    // 开放条件：通关全部关卡（没解锁就灰显 + 一句提示）。
    this.endlessButton = makeButton({
      label: '无尽模式',
      rect: MENU_ENDLESS_RECT,
      variant: 'ghost',
      fontSize: 32,
    });
    this.addMenuButton(
      this.endlessButton,
      () => this.onEndlessPressed(),
      () => this.isEndlessUnlocked(),
    );
    this.refreshMenuEndless();

    // 「成就」入口（阶段 2 C3 · ADR-0004 §四）。
    // 排在无尽入口下方 —— 上面四个按钮的坐标一个字不动。
    const achievementsButton = makeButton({
      label: Copy.achievements,
      rect: MENU_ACHIEVEMENTS_RECT,
      variant: 'ghost',
      fontSize: 32,
    });
    this.addMenuButton(achievementsButton, () => this.openAchievements());

    // 总星数：小胶囊（比标题低两档，但比底部小字高一档）
    const starsPill = new Graphics();
    starsPill.roundRect(cx - 108, MENU_STARS_Y - 24, 216, 48, 24);
    starsPill.fill({ color: UiTheme.color.cream, alpha: 0.92 });
    starsPill.roundRect(cx - 108, MENU_STARS_Y - 24, 216, 48, 24);
    starsPill.stroke({ width: 2, color: UiTheme.color.outline, alpha: 0.85 });
    this.menuLayer.addChild(starsPill);

    this.menuStarsText = makeText('', {
      role: 'label',
      color: UiTheme.color.brandDeep,
      bold: true,
      numeric: true,
    });
    this.menuStarsText.x = cx;
    this.menuStarsText.y = MENU_STARS_Y;
    this.menuLayer.addChild(this.menuStarsText);
    this.refreshMenuStars();
  }

  /** 主菜单总星数（host 进度快照） */
  private refreshMenuStars(): void {
    if (!this.menuStarsText) return;
    const store = this.host.getProgress();
    const max = this.host.levels.length * 3;
    const earned = this.host.levels.reduce((s, l) => s + levelProgress(store, l.id).stars, 0);
    this.menuStarsText.text = `★ ${earned} / ${max}`;
  }

  // ---------------------------------------------------------------- 无尽模式

  /**
   * 无尽模式是否解锁。
   *
   * 开放条件（主程口径）：**通关全部 40 关**后解锁；
   * 调试参数 `?endless=1` 直接放行（便于试玩与自动化）。
   */
  isEndlessUnlocked(): boolean {
    if (this.endlessDebug) return true;
    const host = this.host;
    if (host.isEndlessUnlocked) return host.isEndlessUnlocked();
    // 没有该能力的旧入口（tt）：自己按 core 的进度算一遍（口径一样）
    const store = host.getProgress();
    return host.levels.length > 0 && host.levels.every((l) => levelProgress(store, l.id).cleared);
  }

  /** 刷新主菜单的无尽入口（解锁态 / 锁定态） */
  private refreshMenuEndless(): void {
    const button = this.endlessButton;
    if (!button) return;
    const unlocked = this.isEndlessUnlocked();
    button.setLabel(unlocked ? '无尽模式' : '无尽模式（未解锁）');
    button.setEnabled(unlocked);
  }

  /** 点「无尽模式」：没解锁 → 提示一句；解锁 → 进无尽场景 */
  private onEndlessPressed(): void {
    this.audio?.unlock();
    if (!this.isEndlessUnlocked()) {
      this.showMenuToast('通关全部关卡后解锁无尽模式');
      return;
    }
    this.openEndless();
  }

  /**
   * 主菜单上的一行小提示（淡出后自毁）。
   *
   * 走**统一提示层**（`render/uiOverlay.ts`）：与成就 toast 抢同一条带 ——
   * 优先级高的先上，低的排队；结算面板打开时自动让位，绝不压面板文字。
   */
  private showMenuToast(text: string): void {
    this.overlay.dismiss(MENU_TOAST_KEY);
    this.overlay.push({
      key: MENU_TOAST_KEY,
      slot: 'toast',
      priority: 'medium',
      create: () => {
        const root = new Container();
        const label = makeText(text, {
          role: 'bodySm',
          color: UiTheme.text.primary,
          bold: true,
        });
        const w = Math.min(620, Math.max(240, label.width + 72));
        const pill = new Graphics();
        pill.roundRect(-w / 2, -34, w, 68, 34);
        pill.fill({ color: UiTheme.color.cream, alpha: 0.96 });
        pill.roundRect(-w / 2, -34, w, 68, 34);
        pill.stroke({ width: 2, color: UiTheme.color.outline, alpha: 0.85 });
        root.addChild(pill, label);
        return root;
      },
    });
    this.tweener.add(1.8, (p) => {
      const node = this.overlay.nodeFor(MENU_TOAST_KEY);
      if (!GameRenderer.alive(node)) return;
      node.alpha = p < 0.15 ? p / 0.15 : Math.max(0, 1 - (p - 0.15) / 0.85);
    }, () => {
      this.overlay.dismiss(MENU_TOAST_KEY);
    });
  }

  /** 打开无尽场景（生成 / 刷新当前这一局 + 画界面） */
  private openEndless(): void {
    this.audio?.unlock();
    if (!this.endlessState) this.rollEndless();
    const state = this.endlessState;
    if (!state) return;
    const record = this.host.getEndlessProgress?.() ?? {
      bestDiffPct: null,
      bestRatio: null,
      cuts: 0,
    };
    const view = buildEndlessView({
      round: state.round + 1,
      seed: state.seed,
      level: state.level,
      bestDiffPct: record.bestDiffPct,
      bestRatio: record.bestRatio,
      cuts: record.cuts,
    });
    for (const child of this.endlessLayer.removeChildren()) {
      child.destroy({ children: true });
    }
    this.endlessLayer.addChild(view.root);
    this.endlessView = view;
    this.endlessTargets = [
      {
        rect: view.startRect,
        onTap: () => this.startEndlessRound(),
        enabled: () => true,
        button: view.buttons[0],
      },
      {
        rect: view.rerollRect,
        onTap: () => {
          this.rollEndless();
          this.openEndless();
        },
        enabled: () => true,
        button: view.buttons[1],
      },
      {
        rect: view.backRect,
        onTap: () => this.showScene('menu'),
        enabled: () => true,
        button: view.buttons[2],
      },
    ];
    this.showScene('endless');
  }

  /** 换一局：新的随机种子 + 局数 +1（core 的生成器保证「一定有解」） */
  private rollEndless(): void {
    const pool = unlockedShapePool(this.host.levels, this.host.getProgress());
    const shapes = pool.length > 0 ? pool : [this.host.levels[0].shape];
    const seed = Math.floor(Math.random() * 900000) + 100000;
    const round = (this.endlessState?.round ?? -1) + 1;
    const level = generateEndlessLevel({
      seed,
      shapePool: shapes,
      objectCount: 1 + Math.floor(Math.random() * 3),
      allowHoles: true,
      allowMotion: true,
      allowTimeLimit: true,
      round,
    });
    this.endlessState = { seed, round, level };
  }

  /** 开始这一局（同 seed 重玩）：交给宿主建 session（不计星数 / 不解锁） */
  private startEndlessRound(): void {
    const state = this.endlessState;
    if (!state) return;
    const host = this.host;
    if (host.startEndless) host.startEndless(state.level);
    else host.startLevel(state.level);
    this.audio?.startBgm();
  }

  // ---------------------------------------------------------------- 连击 / 成就 toast / 分享文案（阶段 2 C3）

  /** 当前模式的连击数（关卡 / 无尽各自计数；数值只来自 core 的成就存档） */
  private currentCombo(): number {
    const data = this.host.getAchievements?.();
    if (!data) return 0;
    const endless = this.session.levelConfig.id.startsWith('endless-');
    return endless ? data.store.combo.endlessCurrent : data.store.combo.current;
  }

  /** 连击 HUD：N ≥ 2 才显示；中断不惩罚不提示（静默消失） */
  private refreshComboHud(): void {
    const text = this.comboHudText;
    if (!text) return;
    const endless = this.session.levelConfig.id.startsWith('endless-');
    const n = this.currentCombo();
    if (n < 2) {
      text.visible = false;
      return;
    }
    text.text = (endless ? Copy.comboHudEndless : Copy.comboHud).replaceAll('{n}', String(n));
    text.visible = true;
    this.popIn(text, 1.2);
  }

  /** 隐藏连击 HUD（被失手打断：不提示，直接收掉） */
  private hideComboHud(): void {
    if (this.comboHudText) this.comboHudText.visible = false;
  }

  /**
   * 连击 +1 刀奖励的一次性浮动提示（2.6 秒淡出）。
   *
   * 落在**顶栏第二层**（y=118）的右端 —— 那一层是预留区：
   * 上不压顶栏（第一层 y=64），下不压提示条（y=196）。
   */
  private showComboRewardHint(): void {
    const hint = makeText(Copy.comboRewardHint, {
      role: 'caption',
      color: UiTheme.color.brandDeep,
      bold: true,
      strokeColor: UiTheme.color.cream,
      strokeWidth: 5,
    });
    hint.anchor.set(1, 0.5);
    hint.x = DESIGN_WIDTH - 40;
    hint.y = HUD_ROW2_Y;
    this.gameLayer.addChild(hint);
    this.tweener.add(2.6, (p) => {
      hint.alpha = p < 0.12 ? p / 0.12 : Math.max(0, 1 - (p - 0.55) / 0.45);
    }, () => {
      hint.destroy();
    });
  }

  /**
   * 成就解锁 toast：提示条（顶部）一次性，点击忽略 / 7 秒自动消失。
   *
   * 走统一提示层：与菜单提示抢同一条带（成就 critical → 菜单提示让位排队），
   * 结算面板打开时自动隐藏，绝不压住面板文字。
   */
  private showAchievementToast(name: string, icon: string): void {
    this.dismissAchievementToast();
    this.lastToastName = name;
    this.achievementToastActive = true;
    this.overlay.push({
      key: ACHIEVEMENT_TOAST_KEY,
      slot: 'toast',
      priority: 'critical',
      create: () => {
        const root = new Container();
        const pill = new Graphics();
        pill.roundRect(-300, -42, 600, 84, 42);
        // 高光带压到 0.1（0.22 时白字压在高光上只有 2.90:1，看不清）
        pill.fill(
          glossyGradient(
            mixColor(UiTheme.color.leaf, UiTheme.color.honeySoft, 0.22),
            UiTheme.color.leaf,
            0.1,
          ),
        );
        pill.roundRect(-300, -42, 600, 84, 42);
        pill.stroke({ width: 3, color: UiTheme.color.star, alpha: 0.9 });
        root.addChild(pill);
        const label = makeText(`${icon} ${Copy.achUnlockedPrefix}：${name}`, {
          role: 'body',
          color: UiTheme.text.onDark,
          bold: true,
        });
        root.addChild(label);
        return root;
      },
      onDismiss: () => {
        this.achievementToastActive = false;
      },
    });
    this.tweener.add(0.35, (p) => {
      const node = this.overlay.nodeFor(ACHIEVEMENT_TOAST_KEY);
      if (!GameRenderer.alive(node)) return;
      node.alpha = p;
    });
    this.tweener.add(7, (p) => {
      const node = this.overlay.nodeFor(ACHIEVEMENT_TOAST_KEY);
      if (!GameRenderer.alive(node)) return;
      if (p > 0.94) node.alpha = Math.max(0, 1 - (p - 0.94) / 0.06);
    }, () => this.dismissAchievementToast());
    this.audio?.sfx('perfect', { tier: 1 });
  }

  /** 收掉成就 toast（点击忽略 / 7 秒到点 / 换关） */
  private dismissAchievementToast(): void {
    this.achievementToastActive = false;
    this.overlay.dismiss(ACHIEVEMENT_TOAST_KEY);
  }

  /**
   * 高光横幅（险刀）：金底大字「差 X%！就差这么一点」。
   *
   * 走**统一提示层**的「大字条」（y=300）：
   *   - 允许压在结算面板之上（`overPanel`）—— 险刀必然接着失败面板，
   *     横幅要压在面板上让玩家先看到「有多险」；
   *   - 但落在**面板文字之外**（失败面板的标题在 y=368，大字条到 332 为止），
   *     所以压的是面板底，不是面板字 —— 官方驳回里「动态文字易遮挡」不成立；
   *   - 2.4 秒后自己淡出。
   */
  private showHighlightBanner(diff: number): void {
    this.clearHighlightBanner();
    const text = Copy.highlightNearMiss.replaceAll('{diff}', String(diff));
    this.lastHighlightBannerText = text;
    this.overlay.push({
      key: HIGHLIGHT_BANNER_KEY,
      slot: 'hero',
      priority: 'critical',
      overPanel: true,
      create: () => {
        const banner = makeText(text, {
          role: 'title',
          fontSize: 52,
          color: UiTheme.color.brandDeep,
          bold: true,
          strokeColor: UiTheme.color.cream,
          strokeWidth: 10,
          dropShadow: {
            color: UiTheme.shadow.text,
            alpha: 0.3,
            distance: 5,
            blur: 6,
          },
        });
        return banner;
      },
    });
    const banner = this.overlay.nodeFor(HIGHLIGHT_BANNER_KEY);
    if (banner) this.popIn(banner, 1.25);
    this.tweener.add(2.4, (p) => {
      const node = this.overlay.nodeFor(HIGHLIGHT_BANNER_KEY);
      if (!GameRenderer.alive(node)) return;
      if (p > 0.8) node.alpha = Math.max(0, 1 - (p - 0.8) / 0.2);
    }, () => this.clearHighlightBanner());
  }

  /** 收掉高光横幅（淡出完成 / tweener 被清 / 重开 / 换关） */
  private clearHighlightBanner(): void {
    this.overlay.dismiss(HIGHLIGHT_BANNER_KEY);
  }

  /**
   * 浏览器端的分享文案（「复制战绩」按钮用；tt 端走 platform 的分享菜单）。
   * 口径与 platform/tt-share.ts 一致：险刀 > 连击 > 常规。
   */
  private buildShareCopy(): string {
    const ratio = this.bestRatioThisRun();
    const combo = this.currentCombo();
    if (this.lastHighlightDiff !== null && ratio !== null) {
      return ShareCopy.nearMissTemplate
        .replaceAll('{diff}', String(this.lastHighlightDiff))
        .replaceAll('{ratio}', String(Math.round(ratio)));
    }
    if (ratio === null) return ShareCopy.fallback;
    if (combo >= 2) {
      return ShareCopy.comboTemplate
        .replaceAll('{combo}', String(combo))
        .replaceAll('{ratio}', String(Math.round(ratio)));
    }
    return ShareCopy.template.replaceAll('{ratio}', String(Math.round(ratio)));
  }

  private bestRatioThisRun(): number | null {
    return this.runBestRatio;
  }

  private buildGameHud(): void {
    // ---- 顶栏：两层信息（第一层 = 关卡名 / 限时 / 刀数，第二层 = 连击 / 无尽小字）----
    // 顶栏信息压在渐变背景上 → 垫一层奶白底衬，任何底色上都读得清。
    this.hudLeftPill = new Graphics();
    this.hudRightPill = new Graphics();
    this.gameLayer.addChild(this.hudLeftPill, this.hudRightPill);

    this.levelNameText = makeText(this.session.levelConfig.name, {
      role: 'hud',
      color: UiTheme.text.primary,
      bold: true,
      align: 'left',
    });
    this.levelNameText.anchor.set(0, 0.5);
    this.levelNameText.x = 40;
    this.levelNameText.y = TOP_BAR_Y;
    this.gameLayer.addChild(this.levelNameText);

    this.knivesText = makeText('', {
      role: 'hud',
      color: UiTheme.text.primary,
      bold: true,
      align: 'right',
    });
    this.knivesText.anchor.set(1, 0.5);
    this.knivesText.x = DESIGN_WIDTH - 40;
    this.knivesText.y = TOP_BAR_Y;
    this.gameLayer.addChild(this.knivesText);

    // 每刀限时的 HUD（阶段 2 C2-render）：顶栏**正中**。
    // 左边是关卡名、右边是刀数 —— 三者互不重叠（关卡名右缘 ≲ 200 / 药丸 288~432 / 刀数左缘 ≳ 590）。
    this.timerPill = new Graphics();
    this.drawTimerPill(FEEL.timer.normalColor);
    this.gameLayer.addChild(this.timerPill);
    this.timerText = makeText('', {
      role: 'hudNum',
      color: FEEL.timer.normalColor,
      bold: true,
      numeric: true,
    });
    this.timerText.x = TIMER_X;
    this.timerText.y = TOP_BAR_Y;
    this.gameLayer.addChild(this.timerText);

    // 无尽模式的 HUD 小字（普通关卡不显示）—— 第二层信息
    this.endlessHudText = makeText('', {
      role: 'caption',
      color: UiTheme.text.tertiary,
      bold: true,
      align: 'left',
    });
    this.endlessHudText.anchor.set(0, 0.5);
    this.endlessHudText.x = 40;
    this.endlessHudText.y = HUD_ROW2_Y;
    this.endlessHudText.visible = false;
    this.gameLayer.addChild(this.endlessHudText);

    // 完美连击 HUD（阶段 2 C3）：顶栏**第二层**居中；N ≥ 2 才显示，
    // 中断不惩罚不提示（静默消失）。数值来自 core（host 的成就存档）。
    // ⚠️ 第二层（y=118）与提示条（y=196）之间留了 78px —— 动态提示不压顶栏。
    this.comboHudText = makeText('', {
      role: 'label',
      color: UiTheme.color.brandDeep,
      bold: true,
      strokeColor: UiTheme.color.cream,
      strokeWidth: 5,
    });
    this.comboHudText.x = TIMER_X;
    this.comboHudText.y = HUD_ROW2_Y;
    this.comboHudText.visible = false;
    this.gameLayer.addChild(this.comboHudText);

    // 引导语（一刀切出一半）
    const shape = this.session.levelConfig.shape;
    this.guideText = makeText(GameConfig.guide.initial, {
      role: 'body',
      color: UiTheme.color.brandDeep,
      bold: true,
      strokeColor: UiTheme.color.cream,
      strokeWidth: 6,
    });
    this.guideText.x = shape.x + shape.width / 2;
    this.guideText.y = shape.y - 46;
    this.guideText.visible = false;
    this.gameLayer.addChild(this.guideText);

    // 结果大字（一刀结束后弹出）—— 关键数字用**等宽字族**（数字变化不跳）
    this.resultText = makeText('', {
      role: 'metric',
      color: UiTheme.color.brand,
      bold: true,
      numeric: true,
      strokeColor: UiTheme.color.cream,
      strokeWidth: 8,
      dropShadow: {
        color: UiTheme.shadow.text,
        alpha: 0.25,
        distance: 5,
        blur: 6,
      },
    });
    this.resultText.x = DESIGN_WIDTH / 2;
    this.resultText.y = RESULT_TEXT_Y;
    this.resultText.visible = false;
    this.gameLayer.addChild(this.resultText);

    this.refreshHudPills();
  }

  /** 限时药丸（顶栏正中）：奶白底 + 描边 + 阴影 */
  private drawTimerPill(color: number): void {
    const pill = this.timerPill;
    if (!pill) return;
    pill.clear();
    pill.roundRect(TIMER_X - 72, TOP_BAR_Y - 26, 144, 52, 26);
    pill.fill({ color: UiTheme.color.cream, alpha: 0.95 });
    pill.roundRect(TIMER_X - 72, TOP_BAR_Y - 26, 144, 52, 26);
    pill.stroke({ width: 2, color, alpha: 0.85 });
  }

  /**
   * 顶栏两侧的信息底衬（跟着文字宽度走）。
   *
   * 顶栏信息压在渐变背景上，没有底衬就读不清 —— 官方驳回里
   * 「顶栏信息…拉不开设计主次」的一部分由这层解决。
   */
  private refreshHudPills(): void {
    const left = this.hudLeftPill;
    const right = this.hudRightPill;
    if (!left || !right) return;
    const draw = (g: Graphics, x: number, w: number): void => {
      g.clear();
      g.roundRect(x, TOP_BAR_Y - 26, w, 52, 26);
      g.fill({ color: UiTheme.color.cream, alpha: 0.88 });
      g.roundRect(x, TOP_BAR_Y - 26, w, 52, 26);
      g.stroke({ width: 2, color: UiTheme.color.outline, alpha: 0.85 });
    };
    const nameW = Math.min(240, Math.max(96, this.levelNameText.width + 36));
    draw(left, 28, nameW);
    const knifeW = Math.min(200, Math.max(96, this.knivesText.width + 36));
    draw(right, DESIGN_WIDTH - 28 - knifeW, knifeW);
  }

  /**
   * 顶栏 HUD 的显隐。
   *
   * 结算 / 失败 / GameOver 弹窗打开时**淡出**顶栏（关卡名胶囊 / 刀数胶囊 /
   * 限时药丸 / 连击 HUD / 无尽小字）—— 美术官复核：弹窗出现时顶栏仍在屏上，
   * 与弹窗信息并存，读起来像两层界面叠在一起。
   *
   * 弹窗关掉再淡回来（玩家立刻看到「还剩几刀」）。
   */
  private setHudVisible(visible: boolean): void {
    // 只改 alpha，不改 visible —— 连击 HUD / 限时药丸有自己的显隐逻辑
    //（`comboHudText.visible` / `timerPill.visible` 由别处控制），
    // 这里动了 visible 会把那些逻辑冲掉。
    const alpha = visible ? 1 : 0;
    for (const node of [
      this.hudLeftPill,
      this.hudRightPill,
      this.timerPill,
      this.levelNameText,
      this.knivesText,
      this.timerText,
      this.comboHudText,
      this.endlessHudText,
    ]) {
      if (node) node.alpha = alpha;
    }
  }

  /**
   * 画一个物体（阶段 2 C2-render：一局 1~3 个物体，各画各的）。
   *
   * **显示 = 判定**：轮廓直接取 `session.cutContours[i]` ——
   * 那是 core 用来判定的**同一份**轮廓（同一份 tr、同一套变换函数、同一套取整口径）。
   * 渲染层不自己算几何。
   *
   * **贴图模式**（阶段 2 贴图挂点线）：有贴图时多边形只描边（填充由贴图承担），
   * 贴图精灵按同一份包围盒摆放、同一份轮廓做遮罩 —— 摆放与遮罩都不另算一套几何。
   */
  private drawObject(view: ObjectView): void {
    const object = this.session.objects[view.index];
    if (!object) return;
    const contours = this.session.cutContours[view.index];
    const g = view.gfx;
    g.clear();
    if (!contours || contours.outer.length < 3) return;
    if (view.textured) {
      // 贴图模式：轮廓只描边；精灵与遮罩跟着判定轮廓走
      drawContourOutline(g, contours.outer, contours.holes);
      updateTexturedNode(view.textured, {
        box: object.box,
        transform: view.transform,
        outer: contours.outer,
        holes: contours.holes,
      });
      return;
    }
    drawContours(
      g,
      contours.outer,
      contours.holes,
      object.config.color,
      this.session.levelConfig.background,
    );
    this.placeObjectEmoji(view);
  }

  /** 画全部物体（每个物体各画各的） */
  private drawObjects(): void {
    for (const view of this.objectViews) this.drawObject(view);
  }

  /**
   * emoji 贴纸跟着多边形一起动（浮动平移 / 旋转 / 缩放 同相位）。
   *
   * 位置直接用 `transformPolygon` 变换 —— 与形状**同一个函数、同一份 tr**，
   * 含缩放（变形机制）→ 贴纸跟着形状一起「呼吸」，不会掉队。
   */
  private placeObjectEmoji(view: ObjectView): void {
    const emoji = view.emoji;
    if (!emoji) return;
    const object = this.session.objects[view.index];
    if (!object) return;
    const tr = view.transform;
    const p = tr ? transformPolygon([view.anchor], object.box, tr)[0] : view.anchor;
    emoji.x = p.x;
    emoji.y = p.y;
    emoji.rotation = ((tr?.angleDeg ?? 0) * Math.PI) / 180;
    emoji.scale.set(tr?.scaleX ?? 1, tr?.scaleY ?? 1);
  }

  /**
   * 建本局的物体视图（阶段 2 C2-render：一刀双切 = 一局多个物体）。
   *
   * 每个物体一个容器（多边形 + 贴纸 + 可切区提示），各画各的；
   * 机制变换、emoji 锚点、判定轮廓都按物体自己的那份来。
   *
   * **贴图模式**（阶段 2 贴图挂点线）：清单里给这个物体配了贴图且贴图加载成功
   * → 用「贴图精灵 + 判定轮廓遮罩」；否则走**原样的纯色 + emoji** 路径
   * （出厂默认；没有贴图时行为与现在逐字节一致）。
   */
  private buildShape(): void {
    // 旧节点先摘下来再销毁（换关 / 重进场景会反复重建，别攒着）
    this.originalShape.removeChildren();
    for (const view of this.objectViews) {
      view.gfx.destroy();
      view.emoji?.destroy();
      view.textured?.container.destroy({ children: true });
    }
    this.objectViews = [];

    const levelId = this.session.levelConfig.id;

    for (const object of this.session.objects) {
      const container = new Container();
      const gfx = new Graphics();

      const view: ObjectView = {
        index: object.index,
        container,
        gfx,
        emoji: null,
        // 贴纸锚点 = 多边形视觉重心（凹形别掉进缺口里）
        anchor: polygonCenter(object.basePolygon),
        transform: null,
        textured: null,
        textureBinding: null,
      };
      this.objectViews.push(view);
      this.originalShape.addChild(container);

      // 贴图模式：这个物体有贴图吗？（清单驱动；加载失败 → 没有 → 纯色模式）
      // 顺序：贴图先挂（在下层），多边形的描边后挂（在上层，轮廓才看得见）
      const binding = this.textures.bindingFor(levelId, object.config, object.index);
      if (binding) {
        const contours = this.session.cutContours[object.index];
        const node = createTexturedNode({
          texture: binding.texture,
          spec: binding.spec,
          box: object.box,
          transform: view.transform,
          outer: contours?.outer ?? object.baseContours.outer,
          holes: contours?.holes ?? object.baseContours.holes,
        });
        container.addChild(node.container);
        view.textured = node;
        view.textureBinding = binding;
      }
      container.addChild(gfx);

      // 可切区提示：只给静态的矩形 / 正方形（多边形形状自带轮廓，横条会出界）
      if (!object.motion && (object.config.type === 'rect' || object.config.type === 'square')) {
        const hint = new Graphics();
        hint.rect(object.box.x, object.box.y, object.box.width, 6).fill({ color: 0xffffff, alpha: 0.3 });
        hint
          .rect(object.box.x, object.box.y + object.box.height - 6, object.box.width, 6)
          .fill({ color: 0xffffff, alpha: 0.3 });
        container.addChild(hint);
      }

      // emoji 贴纸：贴在多边形的视觉重心上。
      // 镂空形状**不贴** —— 贴纸正好落在洞里，会把「这是个环」盖没。
      // 贴图模式**不贴** —— 贴图本身就是这个物体的「脸」（纯色卡片 + emoji 才需要贴纸）。
      if (!view.textured && object.config.emoji && object.baseContours.holes.length === 0) {
        const emoji = makeText(object.config.emoji, { fontSize: Math.round(object.box.height * 0.42) });
        container.addChild(emoji);
        view.emoji = emoji;
      }
    }

    this.drawObjects();
    this.originalShape.visible = true;
  }

  // ------------------------------------------------------------------ 事件

  private bindSession(): void {
    const e = this.session.events;

    this.sessionUnsubs.push(
      e.on('game:stroke-ended', ({ result }) => this.onStrokeEnded(result)),
      e.on('game:cut-result', ({ ratio, success, reason }) => {
        this.onCutResult(ratio, success, reason);
      }),
      e.on('game:cut-timeout', () => {
        // 每刀限时到点：这一刀没有「实际比例」（core 给的 ratio = 0），
        // 面板必须说「超时」而不是显示 0%。
        this.lastFailReason = 'timeout';
        this.lastCutObjects = null;
      }),
      e.on('game:perfect-cut', (payload) => {
        // 一刀命中（阶段 2 C3）：刷新连击 HUD（数值来自 core 的成就存档）
        const combo = this.currentCombo();
        this.lastPerfectCutAt = { levelId: payload.levelId, combo };
        this.refreshComboHud();
      }),
      e.on('game:achievement-unlocked', ({ name, icon }) => {
        // 成就解锁（阶段 2 C3）：顶部一次性 toast（点击忽略 / 7 秒自动消失）
        this.showAchievementToast(name, icon);
      }),
      e.on('game:level-cleared', ({ knivesRemaining, cuts, stars }) => {
        // 权威刀数 / 星级（core 算好）：面板显示的就是存档里那一颗
        this.lastClearCuts = cuts;
        this.lastClearStars = stars;
        this.openPanel('clear');
        // 通关音随剩余刀数加花（首刀即中 = 剩满刀 = 最华丽一档）
        this.audio?.sfx('perfect', { tier: perfectTierFor(knivesRemaining) });
      }),
      e.on('game:failed', ({ reason }) => {
        this.lastFailReason = reason === 'timeout' ? 'timeout' : 'cut';
        this.openPanel('fail');
        this.startCountdownTimer();
        this.audio?.sfx('fail');
      }),
      e.on('game:game-over', () => this.openPanel('gameover')),
      e.on('game:restarted', () => this.restartScene()),
      e.on('game:undo', () => this.restoreObject()),
      e.on('item:availability', (a) => this.refreshItems(a)),
      e.on('item:countdown-tick', ({ remaining }) => {
        this.refreshCountdown(remaining);
        if (remaining > 0) this.audio?.sfx('tick');
      }),
      e.on('item:countdown-expired', ({ outcome }) => this.onCountdownExpired(outcome)),
      e.on('item:used', () => {
        this.closePanel();
        this.refreshAll();
      }),
    );
  }

  /** 退订当前 session 的全部事件（换关时调用） */
  private unbindSession(): void {
    for (const off of this.sessionUnsubs) off();
    this.sessionUnsubs = [];
  }

  /**
   * 换关（阶段 2 C1-render）：装入新的一局。
   *
   * 入口（src/main.ts）负责建 session 与记进度，这里只管把渲染层切过去：
   * 退订旧事件 → 换 session → 订阅新事件 → 重画关卡（背景 / 关卡名 / 物体 / 引导）。
   */
  installSession(session: GameSession): void {
    this.unbindSession();
    this.stopCountdownTimer();
    this.tweener.clear();
    this.clearFlash();
    // C3 的一次性浮层不跨局挂着（toast / 高光横幅；tweener 清了淡出回调不会再来）
    this.dismissAchievementToast();
    this.clearHighlightBanner();
    this.session = session;
    this.motionClockMs = 0;
    this.lastTransforms = [];
    this.lastCutObjects = null;
    this.lastFailReason = 'cut';
    this.lastClearCuts = 0;
    this.lastClearStars = 0;
    this.bindSession();
    this.applyLevelChrome();
    this.showScene('game');
    // 连击 HUD 跟着新一局走（跨关保留的连击在进关时就要亮出来）
    this.refreshComboHud();
    // 连击奖励刀（阶段 2 C3）：这一局带着 +1 刀开局 → 一次性浮动提示
    if (session.knives.initial > session.levelConfig.initialKnives) {
      this.showComboRewardHint();
    }
    // 换关后 session 对象变了 —— 入口可以在这里重新挂自己的监听（分享卡 / 调试钩子）
    this.onSessionChanged?.(session);
  }

  /**
   * 换关回调（入口注入）。
   *
   * 换关 = 换一个 GameSession 对象 —— 入口自己挂在旧 session 上的监听
   * （分享卡的「本局最佳比例」、控制台调试钩子）需要在这里重新挂一次。
   */
  onSessionChanged: ((session: GameSession) => void) | null = null;

  /** 当前这一局的 session（换关后对象会换） */
  get currentSession(): GameSession {
    return this.session;
  }

  /** 按当前关卡刷新「关卡相关」的界面元素 */
  private applyLevelChrome(): void {
    const level = this.session.levelConfig;
    const shape = level.shape;
    // 背景色跟着关卡走（core 判定的关卡背景是唯一事实来源）
    //
    // 阶段 2 · UI 改造线：**不再是纯色空底** —— 底色由关卡背景色派生成
    // 一条暖色渐变（章节主题色还在，但整体往切物题材的暖色域拉），
    // 再叠一层程序化纹理 + 可插拔材质位图。
    this.gameBg?.setBaseColor(level.background);
    try {
      // 画布清屏色 = 渐变底端色（黑边不突兀）
      this.renderer.background.color = this.gameBg?.baseColor ?? level.background;
    } catch {
      /* 某些环境不支持运行时改背景色：忽略（不影响玩法） */
    }
    this.levelNameText.text = level.name;
    this.refreshHudPills();
    this.guideText.x = shape.x + shape.width / 2;
    this.guideText.y = shape.y - 46;
    // 限时 HUD：没有时限的关卡不显示（药丸与文字都藏起来）
    const timed = level.timeLimitSeconds !== undefined && level.timeLimitSeconds > 0;
    if (this.timerPill) this.timerPill.visible = timed;
    if (this.timerText) this.timerText.visible = timed;
    // 无尽模式的 HUD 小字（普通关卡不显示）
    if (this.endlessHudText) {
      const endless = level.id.startsWith('endless-');
      this.endlessHudText.visible = endless;
      if (endless) {
        const record = this.host.getEndlessProgress?.();
        this.endlessHudText.text =
          record && record.bestDiffPct !== null
            ? `无尽 · 最佳差 ${record.bestDiffPct}%`
            : '无尽 · 还没有纪录';
      }
    }
  }

  private bindInput(): void {
    this.platform.onTouchStart((x, y) => this.onPointerDown(x, y));
    this.platform.onTouchMove((x, y) => this.onPointerMove(x, y));
    this.platform.onTouchEnd((x, y) => {
      this.dragging = false;
      // 按钮复原（pressed → normal）
      this.releasePressedButton();
      if (this.levelScroll) {
        this.onLevelSelectUp(this.toDesign(x, y));
        return;
      }
      if (this.session.status === 'stroking') {
        this.session.endStroke();
        this.trail.end();
      }
    });
    // 浏览器把这一笔取消了（手势被判成滚动 / 系统打断 → pointercancel）：
    // 这一笔**作废** —— 不出刀、不耗刀、不卡在「按着」状态。
    this.platform.onTouchCancel?.(() => this.onPointerCancel());
    this.platform.onResize(() => this.relayout());
  }

  /** 指针被取消：这一笔作废（不出刀、不耗刀），状态回到「没按着」 */
  private onPointerCancel(): void {
    this.dragging = false;
    this.trail.end();
    // 按钮复原（指针被系统收走 → 按钮不能一直停在按下态）
    this.releasePressedButton();
    if (this.levelScroll) {
      // 选关场景：取消的拖动不算点击（也不滚动）
      this.levelScroll = null;
      return;
    }
    this.session.cancelStroke();
  }

  // ------------------------------------------------------------------ 输入

  private toDesign(clientX: number, clientY: number): { x: number; y: number } {
    const screen = this.platform.screen;
    const px = clientX * screen.pixelRatio;
    const py = clientY * screen.pixelRatio;
    const { scale, offsetX, offsetY } = this.layout();
    return { x: (px - offsetX) / scale, y: (py - offsetY) / scale };
  }

  private layout(): { scale: number; offsetX: number; offsetY: number } {
    const screen = this.platform.screen;
    const canvasW = screen.width * screen.pixelRatio;
    const canvasH = screen.height * screen.pixelRatio;
    const scale =
      this.platform.fitMode === 'width'
        ? canvasW / DESIGN_WIDTH
        : Math.min(canvasW / DESIGN_WIDTH, canvasH / DESIGN_HEIGHT);
    return {
      scale,
      offsetX: (canvasW - DESIGN_WIDTH * scale) / 2,
      offsetY: (canvasH - DESIGN_HEIGHT * scale) / 2,
    };
  }

  private onPointerDown(clientX: number, clientY: number): void {
    this.audio?.unlock();
    const { x, y } = this.toDesign(clientX, clientY);

    // mock 广告层最高优先：开着时只响应它自己的「跳过」，其余指针一律吞掉
    if (this.adLayer.visible) {
      for (const target of this.adTargets) {
        if (target.enabled() && hitTest(target.rect, x, y)) target.onTap();
      }
      return;
    }

    // 选关场景优先（自己实现滚动与点击；面板 / 菜单不在这层）
    if (this.scene === 'levelselect') {
      this.onLevelSelectDown(x, y);
      return;
    }

    // 无尽场景（阶段 2 C2-render）：自己的三个按钮，不落到菜单 / 挥刀上
    if (this.scene === 'endless') {
      this.pressButtonAt(x, y, this.endlessTargets);
      for (const target of this.endlessTargets) {
        if (target.enabled() && hitTest(target.rect, x, y)) {
          target.onTap();
          return;
        }
      }
      return;
    }

    // 成就场景（阶段 2 C3）：返回键
    if (this.scene === 'achievements') {
      this.pressButtonAt(x, y, this.achievementsTargets);
      for (const target of this.achievementsTargets) {
        if (target.enabled() && hitTest(target.rect, x, y)) {
          target.onTap();
          return;
        }
      }
      return;
    }

    // 面板优先（设置面板可以从菜单打开），其次是主菜单；都没有才轮到挥刀
    const inPanel = this.panel !== 'none';
    const inMenu = this.scene === 'menu';
    if (inPanel || inMenu) {
      const targets = inPanel ? this.panelTargets : this.menuTargets;
      // 先给命中的按钮进入 pressed 态（视觉反馈），再执行点击
      this.pressButtonAt(x, y, targets);
      for (const target of targets) {
        if (target.enabled() && hitTest(target.rect, x, y)) {
          target.onTap();
          return;
        }
      }
      // 在面板/菜单上但没点中按钮 → 吃掉这次指针，不让挥刀穿过去
      return;
    }

    // 成就解锁 toast（阶段 2 C3）：点击 = 忽略（吃掉这次指针，不当一刀）
    // 命中区跟着提示条走（安全区变化时提示条会挪，命中区跟着挪）
    if (
      this.achievementToastActive &&
      this.overlay.occupant('toast') === ACHIEVEMENT_TOAST_KEY &&
      hitTest(this.overlay.slotRect('toast'), x, y)
    ) {
      this.dismissAchievementToast();
      return;
    }

    // 上一笔卡在「进行中」（浏览器把指针流整个吃掉了：既没 pointerup 也没
    // pointercancel）→ 先作废它，再开新的一笔。
    // 否则玩家会「划一次之后就卡住」：后续每一笔的采样都追加到那一笔里，
    // 永远凑不成一次有效判定（看得见刀痕，就是不切）。
    if (this.session.status === 'stroking') this.session.cancelStroke();

    if (this.session.status !== 'playing') return;
    if (this.session.beginStroke(x, y)) {
      this.dragging = true;
      this.trail.begin(x, y);
      // 一开始挥刀就把提示收掉（提示不该挡着刀路）
      this.clearHintBubble();
      if (!this.guideDone && this.guideShown) {
        this.guideText.text = GameConfig.guide.dragging;
      }
    }
  }

  private onPointerMove(clientX: number, clientY: number): void {
    const { x, y } = this.toDesign(clientX, clientY);
    // 选关场景：拖动 = 滚动
    if (this.levelScroll) {
      this.onLevelSelectMove(y);
      return;
    }
    if (!this.dragging) return;
    this.session.addStrokePoint(x, y);
    this.trail.push(x, y);
  }

  private onStartPressed(): void {
    this.audio?.unlock();
    // 有 host（关卡目录 + 进度）时：「开始游戏」直达**下一未通关关**
    // （入口负责挑关；全通关时入口回第 1 关 —— 无尽模式排在 C2）。
    // 没 host（tt 老入口）时保持阶段 1 行为：重开当前关。
    this.host.startNextLevel();
    this.audio?.startBgm();
  }

  // ------------------------------------------------------------------ 一刀

  private onStrokeEnded(result: StrokeEvaluation): void {
    this.trail.end();

    if (result.kind !== 'cut') {
      // 误触 / 没划到：不出刀（防误触机制）
      return;
    }

    // 记下**每个物体**的判定结果（双切关的失败面板要逐个展示「各偏了多少」）
    this.lastCutObjects = result.objects ?? null;

    // 音效分层：越接近 50% 音调越高（档位阈值见 FEEL.audio.knifeTierEdges）
    this.audio?.sfx('knife', { tier: knifeTierFor(result.ratio) });
    this.playSplitAnimation(result);
  }

  /**
   * 沿拟合直线分离 + 远离重心的一侧掉落（阶段 1 语义不变：动画结束才 commitCut）。
   *
   * 阶段 2 C2-render：**逐个物体**做（一刀双切 = 一局多个物体，各切各的）。
   *   - 两半各装进以**质心为轴**的容器 —— 掉落平移 / 旋转 / 果冻挤压都绕质心发生；
   *   - 果冻回弹：衰减正弦的 squash & stretch（参数 FEEL.juice）；
   *   - 爆汁粒子：沿切割线在物体范围内的交线段炸开（上限 / 降级见 FEEL.particles）；
   *   - 镂空形状：两半各带自己的洞（`contoursA` / `contoursB`）—— 洞被切线劈开时
   *     一瓣压在切割线上，那种洞用「背景色填洞」（视觉等价于挖空）。
   */
  private playSplitAnimation(result: Extract<StrokeEvaluation, { kind: 'cut' }>): void {
    const { line } = result;
    const objects = this.session.objects;
    const cuts = result.objects ?? [];
    const bgColor = this.session.levelConfig.background;

    const centroid = (poly: Pt[]): Pt => {
      let sx = 0;
      let sy = 0;
      for (const p of poly) {
        sx += p.x;
        sy += p.y;
      }
      return { x: sx / Math.max(1, poly.length), y: sy / Math.max(1, poly.length) };
    };

    const area = (p: Pt[]): number =>
      Math.abs(
        p.reduce((s, q, i) => {
          const r = p[(i + 1) % p.length];
          return s + q.x * r.y - r.x * q.y;
        }, 0),
      );

    // 每半块一个以质心为轴的容器：初始恒等变换（几何用绝对坐标画），之后缩放/旋转都绕质心
    //
    // **贴图模式**（阶段 2 贴图挂点线）：两半各放**同一张贴图**，
    // 用各自那半的判定轮廓做遮罩 —— 于是「一个果子被切成两半」，
    // 两半显示的是同一张图上对应的位置（不是各贴一张图）。
    const makePieceNode = (
      contours: ContourHalf,
      color: number,
      binding: TextureBinding | null,
      box: CoreRect,
      transform: Required<ShapeTransform> | null,
    ): Container => {
      const node = new Container();
      if (binding) {
        const piece = createTexturedNode({
          texture: binding.texture,
          spec: binding.spec,
          box,
          transform,
          outer: contours.outer,
          holes: contours.holes,
        });
        node.addChild(piece.container);
      } else {
        const g = new Graphics();
        drawContours(g, contours.outer, contours.holes, color, bgColor);
        node.addChild(g);
      }
      const c = centroid(contours.outer);
      node.pivot.set(c.x, c.y);
      node.position.set(c.x, c.y);
      return node;
    };

    const stayers: Container[] = [];
    const fallers: Array<{ node: Container; base: Pt; bias: number; sign: number }> = [];
    const gravity = Theme.sizes.fallGravity;

    for (let i = 0; i < objects.length; i += 1) {
      const object = objects[i];
      const cut = cuts[i];
      const outerA = cut ? cut.polygonA : result.polygonA;
      const outerB = cut ? cut.polygonB : result.polygonB;
      const contoursA: ContourHalf = cut
        ? cut.contoursA
        : (result.contoursA ?? { outer: result.polygonA, holes: [], area2: result.areaA2 });
      const contoursB: ContourHalf = cut
        ? cut.contoursB
        : (result.contoursB ?? { outer: result.polygonB, holes: [], area2: result.areaB2 });

      // 物体中心（浮动 / 旋转后的真实位置 —— 判定用的多边形就是变换后的那一份）
      const tr = this.lastTransforms[i] ?? null;
      const center = {
        x: object.box.x + object.box.width / 2 + (tr?.dx ?? 0),
        y: object.box.y + object.box.height / 2 + (tr?.dy ?? 0),
      };
      const { falling } = fartherPolygon(outerA, outerB, center);
      const fallingIsA = falling === outerA;
      const fallingContours = fallingIsA ? contoursA : contoursB;
      const stayingContours = fallingIsA ? contoursB : contoursA;

      // 该物体有没有贴图（贴图模式：两半共用同一张）
      const binding = this.textures.bindingFor(
        this.session.levelConfig.id,
        object.config,
        object.index,
      );

      const stayingNode = makePieceNode(stayingContours, object.config.color, binding, object.box, tr);
      const fallingNode = makePieceNode(fallingContours, object.config.color, binding, object.box, tr);
      stayers.push(stayingNode);
      fallers.push({
        node: fallingNode,
        base: centroid(fallingContours.outer),
        bias: 0,
        sign: 1,
      });

      // emoji 归到较大的一块，作为该块容器的子节点 —— 自然继承掉落 / 果冻抖动
      // （镂空形状没有贴纸：贴纸会正好落在洞里，把「这是个环」盖没）
      // 贴图模式**不贴** —— 贴图本身就是这个物体的「脸」。
      if (!binding && object.config.emoji && object.baseContours.holes.length === 0) {
        const toFalling = area(fallingContours.outer) >= area(stayingContours.outer);
        const hostOuter = toFalling ? fallingContours.outer : stayingContours.outer;
        if (hostOuter.length >= 3) {
          const c = centroid(hostOuter);
          const emoji = makeText(object.config.emoji, {
            fontSize: Math.round(object.box.height * 0.42),
          });
          emoji.x = c.x;
          emoji.y = c.y;
          (toFalling ? fallingNode : stayingNode).addChild(emoji);
        }
      }

      // 切开瞬间：沿切割线爆汁（颜色 = 物体色 / 白 / 金黄点缀；低端机自动降上限）
      // 交线段按「切刀那一刻的多边形包围盒」算（浮动 / 旋转后不是原始盒子）
      const cutPoly = this.session.cutPolygons[i] ?? outerA;
      const cutBox = polygonBBox(cutPoly.length >= 3 ? cutPoly : outerA);
      const seg = cutSegmentOf(
        line,
        cutBox.x,
        cutBox.y,
        cutBox.x + cutBox.width,
        cutBox.y + cutBox.height,
      );
      if (seg) this.juice.spawn(seg.a, seg.b, [object.config.color, 0xffffff, Theme.colors.accent]);

      // 掉落方向：远离重心的法向 + 重力（阶段 1 原逻辑）
      const fallDx =
        (fallingContours.outer.reduce((s, p) => s + p.x, 0) / Math.max(1, fallingContours.outer.length)) -
        (stayingContours.outer.reduce((s, p) => s + p.x, 0) / Math.max(1, stayingContours.outer.length));
      const fallDy =
        (fallingContours.outer.reduce((s, p) => s + p.y, 0) / Math.max(1, fallingContours.outer.length)) -
        (stayingContours.outer.reduce((s, p) => s + p.y, 0) / Math.max(1, stayingContours.outer.length));
      const bias = Math.max(
        -1,
        Math.min(1, fallDx / Math.max(1, Math.abs(fallDx) + Math.abs(fallDy))),
      );
      const f = fallers[fallers.length - 1];
      f.bias = bias;
      f.sign = fallDy >= 0 ? 1 : -1;
    }

    for (const s of stayers) this.shapeLayer.addChild(s);
    for (const f of fallers) this.shapeLayer.addChild(f.node);
    this.originalShape.visible = false;

    // ---- 高光时刻（阶段 2 C3 · ADR-0004 §四）----
    // 险刀（|比例 − 50| ≤ 阈值且没中）：分离动画**慢放**（同一份物理、更长的墙钟时间）
    // + 画面**特写**（shapeLayer 绕切割区域中心放大，结算后复位）。
    // 命中刀（差距恒 0）不搞慢放 —— 每关都放就成负担了，它的高光在通关面板上。
    const nearMiss = !result.hit && Math.abs(result.ratio - 50) <= this.nearMissPct;
    const slowFactor = nearMiss ? GameRenderer.HIGHLIGHT_SLOWMO : 1;
    if (nearMiss) {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const poly of this.session.cutPolygons) {
        if (poly.length < 3) continue;
        const b = polygonBBox(poly);
        minX = Math.min(minX, b.x);
        minY = Math.min(minY, b.y);
        maxX = Math.max(maxX, b.x + b.width);
        maxY = Math.max(maxY, b.y + b.height);
      }
      if (Number.isFinite(minX)) {
        const zx = (minX + maxX) / 2;
        const zy = (minY + maxY) / 2;
        this.shapeLayer.pivot.set(zx, zy);
        this.shapeLayer.position.set(zx, zy);
        this.highlightZooming = true;
      }
    }

    const wob = FEEL.juice;
    /**
     * 果冻抖动（ADR-0006 口径：`wobbleDuration` 是**真的**在用的时长上限）。
     *
     * 抖动的自然衰减是 e^(-decay·t)：到 0.45s 时振幅只剩 4.3%（肉眼几乎无感），
     * 但「时长」这个参数必须真的成立 —— 到点归零，末段线性收尾（避免硬截断的
     * 尺度跳变）。
     */
    const jellyAt = (t: number): number => {
      const d = wob.wobbleDuration;
      if (t >= d) return 0;
      const fade = t > d * 0.8 ? (d - t) / (d * 0.2) : 1;
      return (
        wob.wobbleAmplitude *
        fade *
        Math.exp(-wob.wobbleDecay * t) *
        Math.sin(Math.PI * 2 * wob.wobbleFrequency * t)
      );
    };

    this.tweener.add(Theme.sizes.fallDuration * slowFactor, (p) => {
      const t = p * Theme.sizes.fallDuration;
      // 特写：前 40% 快速推近，之后hold（结束 / 撤销时 clearShapePieces 复位）
      if (this.highlightZooming) {
        const z = Math.min(1, p / 0.4);
        this.shapeLayer.scale.set(1 + 0.45 * z);
      }
      // 果冻：两半都做绕质心的挤压回弹（x/y 反相，近似保体积）
      const jelly = jellyAt(t);
      for (const s of stayers) s.scale.set(1 + jelly, 1 - jelly);
      for (const f of fallers) {
        const fall = 0.5 * gravity * t * t * f.sign;
        const drift = f.bias * 120 * p;
        f.node.position.set(f.base.x + drift, f.base.y + fall);
        f.node.scale.set(1 + jelly, 1 - jelly);
        f.node.rotation = f.bias * 0.9 * p;
        if (p > 0.45) f.node.alpha = 1 - (p - 0.45) / 0.55;
      }
    }, () => {
      this.clearShapePieces();
      // 动画结束 → 正式判定（PRD 2.2：判定时机在掉落动画结束后）
      this.session.commitCut();
    });
  }

  /** 清掉切开动画的碎块（保留主体容器）；高光特写的缩放也在这里复位 */
  private clearShapePieces(): void {
    if (this.highlightZooming) {
      this.shapeLayer.scale.set(1);
      this.shapeLayer.pivot.set(0, 0);
      this.shapeLayer.position.set(0, 0);
      this.highlightZooming = false;
    }
    const removed = this.shapeLayer.removeChildren();
    for (const child of removed) {
      if (child !== this.originalShape) child.destroy({ children: true });
    }
    this.shapeLayer.addChild(this.originalShape);
    this.originalShape.visible = false;
  }

  private onCutResult(ratio: number, success: boolean, reason?: 'cut' | 'timeout'): void {
    // 连败计数（渲染层自记，core 未暴露连败状态）：通关清零，重开一局也清零（restartScene）
    if (success) this.failStreak = 0;
    else this.failStreak += 1;
    // 连击被打断（阶段 2 C3）：不惩罚不提示，HUD 静默消失
    if (!success) this.hideComboHud();
    // 分享文案用的「本局最佳」（口径同 tt 入口的 bestRatio）
    if (reason !== 'timeout') {
      this.runBestRatio =
        this.runBestRatio === null || Math.abs(ratio - 50) < Math.abs(this.runBestRatio - 50)
          ? ratio
          : this.runBestRatio;
    }

    if (reason === 'timeout') {
      // 超时：这一刀没有「实际比例」（core 给的 ratio = 0）——
      // 显示「超时」，**不显示比例数字**（免得玩家以为切了 0%）。
      this.resultText.text = FEEL.timeout.inline;
      this.resultText.style.fill = FEEL.timeout.color;
      this.resultText.visible = true;
      this.resultText.alpha = 1;
      this.popIn(this.resultText, 1.08);
      this.tweener.add(1.6, (p) => {
        if (p > 0.6) this.resultText.alpha = 1 - (p - 0.6) / 0.4;
      }, () => {
        this.resultText.visible = false;
      });
      if (!this.guideDone) {
        this.guideDone = true;
        this.guideText.visible = false;
        this.onGuideDone?.();
      }
      this.refreshAll();
      return;
    }

    // 高光时刻（阶段 2 C3 · ADR-0004 §四）：|比例 − 50| ≤ 阈值（默认 1%）。
    // 命中刀（差距恒 0）的高光行在通关面板上（buildClearPanel）；
    // 这里管**险刀**：横幅「差 X%！就差这么一点」+ 记进本局高光（分享卡用）。
    {
      const diff = Math.abs(ratio - 50);
      if (!success && diff <= this.nearMissPct) {
        this.lastHighlightDiff = diff;
        this.showHighlightBanner(diff);
      }
    }

    const emotion: Emotion = success
      ? { tier: 'close', label: GameConfig.copy.clearTitle, color: Theme.emotion.close, distance: 0 }
      : emotionForRatio(ratio);
    this.resultText.text = `${ratio}%`;
    // 局内大字压在场景渐变上 → 用**界面墨色**（判定语义色在暖底上偏浅）
    this.resultText.style.fill = emotionInkOf(emotion.tier);
    this.resultText.visible = true;
    this.resultText.alpha = 1;
    // 结果大字弹一下（过冲回弹），失败也更「有反应」而不是干巴巴浮现
    this.popIn(this.resultText, 1.08);
    this.tweener.add(1.6, (p) => {
      if (p > 0.6) this.resultText.alpha = 1 - (p - 0.6) / 0.4;
    }, () => {
      this.resultText.visible = false;
    });

    // 完成第一刀 → 引导永久关闭
    if (!this.guideDone) {
      this.guideDone = true;
      this.guideText.visible = false;
      this.onGuideDone?.();
    }
    this.refreshAll();
  }

  /** 连败安慰文案：达到档位阈值时替换常规失败提示（阈值 / 文案见 FEEL.streak 与 copy.failComfort1/2/3） */
  private comfortCopy(): string | null {
    const [at1, at2, at3] = FEEL.streak.tiers;
    if (this.failStreak >= at3) return Copy.failComfort3;
    if (this.failStreak >= at2) return Copy.failComfort2;
    if (this.failStreak >= at1) return Copy.failComfort1;
    return null;
  }

  /** 文字过冲弹入：从 0 冲过 1 到 peak 再落定（delay 为起步延迟比例） */
  /**
   * 节点还活着吗（tween 回调里要问一句 —— 动态提示层的节点会被提前销毁，
   * 销毁后的对象再 set 会抛 TypeError，把整帧渲染打断）。
   */
  private static alive<T extends object>(node: T | null): node is T {
    return !!node && !(node as unknown as { destroyed?: boolean }).destroyed;
  }

  private popIn(text: Text | Container, peak: number, delay = 0): void {
    text.scale.set(0.01);
    this.tweener.add(0.5, (p) => {
      if (!GameRenderer.alive(text)) return;
      const q = Math.max(0, (p - delay) / (1 - delay));
      const amp = (peak - 1) / 0.1; // easeOutBack 天然过冲 ≈ 0.1，按 peak 放大
      const s = q <= 0 ? 0.01 : Math.max(0.01, 1 + (easeOutBack(q) - 1) * amp);
      text.scale.set(s);
    });
  }

  private restoreObject(): void {
    this.tweener.clear();
    // 撤销也会清 tweener —— 高光横幅 / 特写缩放同步复位（C3）
    this.clearHighlightBanner();
    if (this.highlightZooming) {
      this.shapeLayer.scale.set(1);
      this.shapeLayer.pivot.set(0, 0);
      this.shapeLayer.position.set(0, 0);
      this.highlightZooming = false;
    }
    this.clearShapePieces();
    this.originalShape.visible = true;
  }

  // ------------------------------------------------------------------ 场景

  private showScene(scene: SceneKind): void {
    this.scene = scene;
    // 换场景 → 一次性浮层（提示 / 横幅）不跨场景挂着
    this.overlay.clear();
    this.menuLayer.visible = scene === 'menu';
    this.gameLayer.visible = scene === 'game';
    this.levelSelectLayer.visible = scene === 'levelselect';
    this.endlessLayer.visible = scene === 'endless';
    this.achievementsLayer.visible = scene === 'achievements';
    if (scene === 'menu') {
      this.closePanel();
      this.trail.clear();
      this.juice.clear();
      this.confetti.clear();
      this.refreshMenuStars();
      this.refreshMenuEndless();
    } else if (scene === 'levelselect') {
      this.closePanel();
      this.trail.clear();
      this.juice.clear();
      this.confetti.clear();
    } else if (scene === 'endless') {
      this.closePanel();
      this.trail.clear();
      this.juice.clear();
      this.confetti.clear();
    } else if (scene === 'achievements') {
      this.closePanel();
      this.trail.clear();
      this.juice.clear();
      this.confetti.clear();
    } else {
      this.closePanel();
      this.buildShape();
      this.refreshAll();
      this.refreshGuide();
      this.showLevelHints();
    }
  }

  // ---------------------------------------------------------------- 成就场景（阶段 2 C3）

  /**
   * 打开成就面板（每次进入都按当前存档重建 —— 解锁状态是最新的）。
   * 数据全部来自 core（host.getAchievements：定义 + 存档 + 聚合统计），
   * 这里只把声明式条件翻译成「x / goal」的进度串。
   */
  private openAchievements(): void {
    this.audio?.unlock();
    const data = this.host.getAchievements?.();
    const rows = data
      ? data.defs.map((def) => {
          const unlockedAt = data.store.unlocked[def.id] ?? null;
          let progress: string | null = null;
          if (def.condition.kind === 'stat' && def.goal !== null) {
            const current = data.stats[def.condition.stat];
            progress = `${Math.min(current, def.goal)} / ${def.goal}`;
          }
          return {
            id: def.id,
            name: def.name,
            description: def.description,
            icon: def.icon,
            unlocked: unlockedAt !== null,
            unlockedAt,
            progress,
          };
        })
      : [];
    const view = buildAchievementsView(rows);
    this.achievementsLayer.removeChildren();
    this.achievementsLayer.addChild(view.root);
    this.achievementsView = view;
    this.achievementsTargets = [
      {
        rect: view.backRect,
        onTap: () => this.showScene('menu'),
        enabled: () => true,
        button: view.button,
      },
    ];
    this.showScene('achievements');
  }

  // ------------------------------------------------------------------ 选关场景

  /** 打开选关场景（每次进入都按当前进度重建 —— 星级 / 解锁状态是最新的） */
  private openLevelSelect(): void {
    this.audio?.unlock();
    const view = buildLevelSelect(this.host.levels, this.host.chapters, this.host.getProgress());
    this.levelSelectLayer.removeChildren();
    this.levelSelectLayer.addChild(view.root);
    this.levelSelectView = view;
    view.content.y = 0;
    this.levelScroll = null;
    this.showScene('levelselect');
  }

  /** 选关场景：按下（顶栏返回键 or 开始拖动滚动） */
  private onLevelSelectDown(x: number, y: number): void {
    const view = this.levelSelectView;
    if (!view) return;
    if (hitTest(view.backRect, x, y)) {
      this.levelScroll = null;
      this.showScene('menu');
      return;
    }
    this.levelScroll = { startY: y, lastY: y, moved: false };
  }

  /** 选关场景：拖动 = 上下滚动（touch-action 是 none，滚动自己实现） */
  private onLevelSelectMove(y: number): void {
    const scroll = this.levelScroll;
    const view = this.levelSelectView;
    if (!scroll || !view) return;
    if (Math.abs(y - scroll.startY) > 12) scroll.moved = true;
    if (!scroll.moved) return;
    const delta = y - scroll.lastY;
    scroll.lastY = y;
    this.scrollLevelSelect(delta);
  }

  /** 选关场景：抬起（没拖动 = 点击某格关卡） */
  private onLevelSelectUp(point: { x: number; y: number }): void {
    const scroll = this.levelScroll;
    const view = this.levelSelectView;
    this.levelScroll = null;
    if (!scroll || !view || scroll.moved) return;
    const cell = hitLevelCell(view, point.x, point.y);
    if (!cell || !cell.unlocked) return; // 锁定关：点了没反应
    this.host.startLevel(cell.level);
  }

  /** 滚动内容（带上下限） */
  private scrollLevelSelect(delta: number): void {
    const view = this.levelSelectView;
    if (!view) return;
    const maxScroll = Math.min(0, LEVELSELECT_VIEWPORT.h - view.contentHeight);
    const next = Math.max(maxScroll, Math.min(0, view.content.y + delta));
    view.content.y = next;
  }

  private refreshGuide(): void {
    if (this.guideDone) {
      this.guideText.visible = false;
      return;
    }
    this.guideShown = true;
    this.guideText.text = GameConfig.guide.initial;
    this.guideText.visible = true;
  }

  /**
   * 一次性提示（阶段 2 C2-render）：双切构图提示 + 每刀限时提示。
   *
   * - **双切**：几何上只有两种解 —— 并排的只能横着切，上下叠的只能竖着切；
   * - **限时**：告诉玩家「每一刀几秒」。
   *
   * 「看过没有」记在渲染层自己的存档键里（`render/hints.ts`），
   * 同一关再进就不提示了；提示只影响显示，不影响判定与进度。
   */
  private showLevelHints(): void {
    this.clearHintBubble();
    const level = this.session.levelConfig;
    const lines: string[] = [];
    if ((level.objectCount ?? 1) > 1 && !this.hintStore.hasSeen(`dual:${level.id}`)) {
      lines.push(FEEL.hints.dual);
      this.hintStore.markSeen(`dual:${level.id}`);
    }
    if (
      level.timeLimitSeconds &&
      !this.hintStore.hasSeen(`timeLimit:${level.id}`)
    ) {
      lines.push(FEEL.hints.timeLimit(level.timeLimitSeconds));
      this.hintStore.markSeen(`timeLimit:${level.id}`);
    }
    if (lines.length === 0) return;

    // 位置：所有物体**下方**（上方是引导语的位置，两边不打架）
    let minX = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const object of this.session.objects) {
      minX = Math.min(minX, object.box.x);
      maxX = Math.max(maxX, object.box.x + object.box.width);
      maxY = Math.max(maxY, object.box.y + object.box.height);
    }
    const centerX = Number.isFinite(minX) ? (minX + maxX) / 2 : DESIGN_WIDTH / 2;
    const bubbleY = Math.min(DESIGN_HEIGHT - 120, (Number.isFinite(maxY) ? maxY : 600) + 76);

    const bubble = new Container();
    const text = makeText(lines.join('\n'), {
      role: 'bodySm',
      color: UiTheme.text.primary,
      bold: true,
      align: 'center',
      wordWrapWidth: DESIGN_WIDTH - 160,
      lineHeight: 34,
    });
    text.x = centerX;
    text.y = bubbleY;
    // 提示气泡：奶白药丸 + 描边（和结算面板同一套皮，不是裸文字）
    const bubbleW = Math.min(DESIGN_WIDTH - 80, Math.max(240, text.width + 72));
    const bubbleH = text.height + 44;
    const bubbleBg = new Graphics();
    bubbleBg.roundRect(centerX - bubbleW / 2, bubbleY - bubbleH / 2, bubbleW, bubbleH, bubbleH / 2);
    bubbleBg.fill({ color: UiTheme.color.cream, alpha: 0.95 });
    bubbleBg.roundRect(centerX - bubbleW / 2, bubbleY - bubbleH / 2, bubbleW, bubbleH, bubbleH / 2);
    bubbleBg.stroke({ width: 2, color: UiTheme.color.outline, alpha: 0.8 });
    bubble.addChild(bubbleBg, text);
    this.gameLayer.addChild(bubble);
    this.hintBubble = bubble;

    // 一开始挥刀就收掉（提示不该挡着玩家的刀路）；没人挥刀就 7 秒后自己淡出
    this.tweener.add(7, (p) => {
      if (p > 0.85) bubble.alpha = Math.max(0, 1 - (p - 0.85) / 0.15);
    }, () => this.clearHintBubble());
  }

  /** 收掉提示气泡（进下一刀 / 重开一局时也走这里） */
  private clearHintBubble(): void {
    if (!this.hintBubble) return;
    this.gameLayer.removeChild(this.hintBubble);
    this.hintBubble.destroy({ children: true });
    this.hintBubble = null;
  }

  private restartScene(): void {
    this.closePanel();
    this.tweener.clear();
    this.clearFlash();
    this.restoreObject();
    this.trail.clear();
    this.juice.clear();
    this.confetti.clear();
    // 重开一局 → 连败计数清零（连败保护文案只在「本局连续失手」的语境下出现）
    this.failStreak = 0;
    // 分享口径的「本局最佳」/ 高光信息跟着重开归零；成就 toast 不跨局挂着
    this.runBestRatio = null;
    this.lastHighlightDiff = null;
    // 上一次的通关刀数 / 星级也跟着重开归零（面板只在通关时读它们）
    this.lastClearCuts = 0;
    this.lastClearStars = 0;
    this.dismissAchievementToast();
    this.clearHighlightBanner();
    // 机制动画回到起点（浮动从中间开始、旋转从 0° 开始 —— 可预期）
    this.motionClockMs = 0;
    this.lastTransforms = [];
    this.session.setShapeTransforms(this.session.objects.map(() => null));
    for (const view of this.objectViews) view.transform = null;
    this.drawObjects();
    this.refreshAll();
    this.refreshGuide();
  }

  // ------------------------------------------------------------------ 面板

  private openPanel(kind: PanelKind): void {
    this.closePanel();
    this.panel = kind;
    this.panelLayer.visible = true;
    // 结算面板自己会显示比例（通关面板 / 失败面板都有大字）——
    // 局内那个弹出的比例大字这时是重复的，收掉，免得压在面板上。
    this.resultText.visible = false;
    // 面板打开 → 动态提示让位（不压住面板文字；险刀横幅是例外）
    this.overlay.setPanelOpen(true);
    // 面板打开 → 顶栏 HUD 淡出（美术官复核：弹窗出现时顶栏「关卡名 / 刀数」
    // 仍在屏上，与弹窗信息并存，读起来是两层界面叠在一起）
    this.setHudVisible(false);
    if (kind === 'fail') this.buildFailPanel();
    else if (kind === 'clear') this.buildClearPanel();
    else if (kind === 'gameover') this.buildGameOverPanel();
    else if (kind === 'settings') this.buildSettingsPanel();
    this.refreshAll();
  }

  private closePanel(): void {
    this.panel = 'none';
    this.panelLayer.visible = false;
    this.panelLayer.removeChildren();
    this.panelTargets.length = 0;
    // 面板的按钮被销毁了 → 按下态不能还挂在旧句柄上
    this.releasePressedButton();
    this.itemButtons = {};
    this.itemLabels = {};
    this.countdownText = null;
    this.countdownPill = null;
    this.failRatioText = null;
    this.failEmotionText = null;
    this.failKnivesText = null;
    this.soundButton = null;
    this.musicButton = null;
    // 面板关掉 → 提示层恢复（排队的提示这时补位）
    this.overlay.setPanelOpen(false);
    // 面板关掉 → 顶栏 HUD 淡回来（玩家立刻看到「还剩几刀」）
    this.setHudVisible(true);
  }

  /**
   * 结算面板后面的压暗层。
   *
   * 面板是「浮在游戏画面上的一层」—— 压暗 + 面板投影 = 空间感，
   * 不再是一块白底卡片直接盖在画面上（官方驳回：通用扁平方板）。
   */
  private panelScrim(): Graphics {
    const g = new Graphics();
    g.rect(0, 0, DESIGN_WIDTH, DESIGN_HEIGHT);
    g.fill({ color: UiTheme.scene.scrim, alpha: UiTheme.scene.scrimAlpha });
    return g;
  }

  /**
   * 面板底纹（美术官的 panel.png，平铺）。
   *
   * 材质是**异步**加载的 —— 没到位时这一层缺席，面板只有渐变底 + 描边。
   */
  private addPanelTexture(rect: Rect): void {
    const layer = panelTextureLayer(rect);
    if (layer) this.panelLayer.addChild(layer);
  }

  /**
   * 面板里的按钮：加到面板层 + 登记进命中表。
   *
   * 同时登记**按下反馈**：指针按下时按钮进入 pressed 态（压暗 + 投影收缩 + 文字下沉），
   * 抬起时复原 —— 这是「按钮三态」里的 pressed 态（normal / pressed / disabled）。
   */
  private addButton(button: ButtonHandle, onTap: () => void): void {
    this.panelLayer.addChild(button.container);
    this.panelTargets.push({
      rect: button.rect,
      onTap,
      enabled: () => button.container.visible,
      button,
    });
  }

  /**
   * 主菜单里的按钮：加到菜单层 + 登记进命中表（不进这张表 = 点不动）。
   *
   * 同样登记按下反馈（见 `addButton`）。
   */
  private addMenuButton(
    button: ButtonHandle,
    onTap: () => void,
    enabled?: () => boolean,
  ): void {
    this.menuLayer.addChild(button.container);
    this.menuTargets.push({
      rect: button.rect,
      onTap,
      enabled: enabled
        ? () => button.container.visible && enabled()
        : () => button.container.visible,
      button,
    });
  }

  /** 当前按下的按钮（按下时进入 pressed 态，抬起复原） */
  private pressedButton: ButtonHandle | null = null;

  /**
   * 按下某个按钮 → 进入 pressed 态。
   *
   * 命中区与按钮矩形**完全一致**（自动化 e2e 断言的就是这些坐标，不能动）。
   */
  private pressButtonAt(x: number, y: number, targets: readonly HitTarget[]): void {
    for (const target of targets) {
      if (!target.enabled()) continue;
      if (!hitTest(target.rect, x, y)) continue;
      if (target.button) {
        this.pressedButton = target.button;
        target.button.setPressed(true);
      }
      return;
    }
  }

  /** 抬起 / 取消 → 按钮复原 */
  private releasePressedButton(): void {
    const button = this.pressedButton;
    if (!button) return;
    this.pressedButton = null;
    // 按钮可能已经被销毁（换场景时整个场景层被 destroy）—— 只复原还活着的
    if (GameRenderer.alive(button.container)) button.setPressed(false);
  }

  /**
   * 双切关的失败明细：「第一个 50% ✓ · 第二个 43%（偏 7%）」。
   *
   * 口径：core 的整刀比例取**最差**的那个物体；这里把每个物体都摊开给玩家看，
   * 一眼就知道差在哪个物体上（是第一个没切准，还是第二个）。
   */
  private describeObjectResults(objects: ObjectCutResult[]): string {
    const ordinals = ['第一个', '第二个', '第三个'];
    return objects
      .map((o, i) => {
        const name = ordinals[i] ?? `第 ${i + 1} 个`;
        if (o.hit) return `${name} ${o.ratio}% ✓`;
        const diff = Math.abs(o.ratio - 50);
        return `${name} ${o.ratio}%（偏 ${diff}%）`;
      })
      .join(' · ');
  }

  private buildFailPanel(): void {
    // 压暗层 + 面板（统一到同一套面板皮肤：渐变底 + 描边 + 投影 + 底纹）
    this.panelLayer.addChild(this.panelScrim());
    this.panelLayer.addChild(makeCard(FAIL_CARD));
    this.addPanelTexture(FAIL_CARD);

    // 超时（每刀限时到点）走**另一套文案**：独立情绪色 + 不显示比例数字
    const timeout = this.lastFailReason === 'timeout';
    const objects = this.lastCutObjects;
    const dual = !timeout && !!objects && objects.length > 1;

    // 双切多一行「各偏了多少」，下面的行整体往下顺延
    const yRatio = FAIL_CARD.y + (dual ? 112 : 120);
    const yEmotion = FAIL_CARD.y + (dual ? 182 : 200);
    const yDetail = FAIL_CARD.y + 240;
    const yHint = FAIL_CARD.y + (dual ? 292 : 260);
    const yKnives = FAIL_CARD.y + (dual ? 322 : 305);

    if (timeout) {
      // 面板标题（第一档：最大字号 + 最重字重）
      const title = makeText(FEEL.timeout.title, {
        role: 'title',
        fontSize: 76,
        color: FEEL.timeout.color,
        bold: true,
        strokeColor: UiTheme.color.cream,
        strokeWidth: 8,
      });
      title.x = DESIGN_WIDTH / 2;
      title.y = FAIL_CARD.y + 118;
      this.panelLayer.addChild(title);

      // 情绪标签（第二档）
      this.failEmotionText = makeText(FEEL.timeout.label, {
        role: 'body',
        color: FEEL.timeout.color,
        bold: true,
      });
      this.failEmotionText.x = DESIGN_WIDTH / 2;
      this.failEmotionText.y = FAIL_CARD.y + 196;
      this.panelLayer.addChild(this.failEmotionText);

      // 超时没有「实际比例」（core 给的 ratio = 0）—— 面板上**不出现比例数字**
      this.failRatioText = null;
    } else {
      // 关键数字（比例）—— 最大的一档，等宽字族
      // 情绪色用**界面墨色**（core 的判定色在奶白面板上只有 1.35:1，看不清）
      this.failRatioText = makeText('50%', {
        role: 'metric',
        color: emotionInkOf(emotionForRatio(this.session.lastRatio).tier),
        bold: true,
        numeric: true,
        strokeColor: UiTheme.color.cream,
        strokeWidth: 8,
      });
      this.failRatioText.x = DESIGN_WIDTH / 2;
      this.failRatioText.y = yRatio;
      this.panelLayer.addChild(this.failRatioText);

      const emotion = emotionForRatio(this.session.lastRatio);
      this.failEmotionText = makeText(emotion.label, {
        role: 'body',
        color: emotionInkOf(emotion.tier),
        bold: true,
      });
      this.failEmotionText.x = DESIGN_WIDTH / 2;
      this.failEmotionText.y = yEmotion;
      this.panelLayer.addChild(this.failEmotionText);
    }

    // 双切关：每个物体各偏了多少 —— 一眼看出差在哪个
    if (dual && objects) {
      const detail = makeText(this.describeObjectResults(objects), {
        role: 'caption',
        color: UiTheme.text.secondary,
        bold: true,
        wordWrapWidth: FAIL_CARD.w - 60,
      });
      detail.x = DESIGN_WIDTH / 2;
      detail.y = yDetail;
      this.panelLayer.addChild(detail);
    }

    // 连败保护：连续失败达到档位阈值时，提示换成温和 / 鼓励式文案（见 comfortCopy）
    const hint = makeText(this.comfortCopy() ?? GameConfig.copy.failHint, {
      role: 'bodySm',
      color: UiTheme.text.secondary,
    });
    hint.x = DESIGN_WIDTH / 2;
    hint.y = yHint;
    this.panelLayer.addChild(hint);

    this.failKnivesText = makeText(`${GameConfig.copy.failRemain}3/3`, {
      role: 'label',
      color: UiTheme.text.secondary,
    });
    this.failKnivesText.x = DESIGN_WIDTH / 2;
    this.failKnivesText.y = yKnives;
    this.panelLayer.addChild(this.failKnivesText);

    const itemY = FAIL_CARD.y + 348;
    const undoButton = makeButton({
      label: ITEM_META[ITEM_IDS.UNDO].icon,
      rect: { x: 236, y: itemY, w: 104, h: 104 },
      variant: 'secondary',
      fontSize: 48,
      radius: 26,
    });
    const recutButton = makeButton({
      label: ITEM_META[ITEM_IDS.RECUT].icon,
      rect: { x: 380, y: itemY, w: 104, h: 104 },
      variant: 'primary',
      fontSize: 48,
      radius: 26,
    });
    this.addButton(undoButton, () => this.session.useItem('undo'));
    this.addButton(recutButton, () => this.session.useItem('recut'));
    this.itemButtons = { undo: undoButton, recut: recutButton };

    const undoLabel = makeText(ITEM_META[ITEM_IDS.UNDO].label, {
      role: 'caption',
      color: UiTheme.text.tertiary,
    });
    undoLabel.x = 288;
    undoLabel.y = itemY + 128;
    const recutLabel = makeText(ITEM_META[ITEM_IDS.RECUT].label, {
      role: 'caption',
      color: UiTheme.text.tertiary,
    });
    recutLabel.x = 432;
    recutLabel.y = itemY + 128;
    this.panelLayer.addChild(undoLabel, recutLabel);
    this.itemLabels = { undo: undoLabel, recut: recutLabel };

    // 倒计时药丸（下一局自动重开）
    this.countdownPill = new Graphics();
    this.countdownPill
      .roundRect(DESIGN_WIDTH / 2 - 140, FAIL_CARD.y + 530, 280, 64, 32)
      .fill({ color: UiTheme.color.brand, alpha: 0.92 });
    this.countdownPill
      .roundRect(DESIGN_WIDTH / 2 - 140, FAIL_CARD.y + 530, 280, 64, 32)
      .stroke({ width: 2, color: UiTheme.color.cocoa, alpha: 0.8 });
    this.countdownText = makeText('⏱ 3', {
      role: 'bodySm',
      color: UiTheme.color.cocoa,
      bold: true,
    });
    this.countdownText.x = DESIGN_WIDTH / 2;
    this.countdownText.y = FAIL_CARD.y + 562;
    this.panelLayer.addChild(this.countdownPill, this.countdownText);

    // ---- 按钮三级层次：主操作（再切一刀）/ 次操作（重新开始）/ 幽灵（← 主菜单）----
    const again = makeButton({
      label: GameConfig.copy.again,
      rect: { x: 170, y: FAIL_CARD.y + 600, w: 380, h: 96 },
      variant: 'primary',
      fontSize: 38,
    });
    this.addButton(again, () => this.continueFromFail());

    const restart = makeButton({
      label: GameConfig.copy.restart,
      rect: { x: 170, y: FAIL_CARD.y + 712, w: 380, h: 78 },
      variant: 'secondary',
      fontSize: 32,
    });
    this.addButton(restart, () => this.session.restart());

    const backMenu = makeButton({
      label: '← 主菜单',
      rect: { x: 170, y: FAIL_CARD.y + 800, w: 380, h: 60 },
      variant: 'ghost',
      fontSize: 24,
      radius: 20,
    });
    this.addButton(backMenu, () => this.showScene('menu'));
  }

  private buildClearPanel(): void {
    // 压暗层 + 面板（统一面板皮肤）
    this.panelLayer.addChild(this.panelScrim());
    this.panelLayer.addChild(makeCard(CLEAR_CARD));
    this.addPanelTexture(CLEAR_CARD);

    // 首刀即中 → 庆祝强化：徽标 + 彩带 + 白闪（参数见 FEEL.celebration）
    //
    // 口径：**有效出刀数 = 1**（core 算的权威值）。
    // 旧写法是「剩满刀」（remaining >= cap）—— 撤销剑把刀还回去之后也成立，
    // 于是会出现「徽标写着首刀即中、星级却是 2 星」的自相矛盾（第三轮试玩撞到过）。
    const firstCut = this.lastClearCuts === 1;

    // 面板标题（第一档）
    const title = makeText(GameConfig.copy.clearTitle, {
      role: 'title',
      color: UiTheme.color.brandDeep,
      bold: true,
      strokeColor: UiTheme.color.cream,
      strokeWidth: 8,
      dropShadow: {
        color: UiTheme.shadow.text,
        alpha: 0.25,
        distance: 5,
        blur: 6,
      },
    });
    title.x = DESIGN_WIDTH / 2;
    title.y = 348;
    this.panelLayer.addChild(title);
    this.popIn(title, FEEL.celebration.titleBounceScale);

    if (firstCut) {
      const badge = makeText(Copy.perfectFirstCut, {
        role: 'bodySm',
        color: UiTheme.color.brandDeep,
        bold: true,
        strokeColor: UiTheme.color.cream,
        strokeWidth: 5,
      });
      badge.x = DESIGN_WIDTH / 2;
      badge.y = 400;
      this.panelLayer.addChild(badge);
      this.popIn(badge, 1.35, 0.18);
    }

    // ---- 星级（阶段 2 C1-render）：1~3 星逐颗弹入 ----
    // 星级**直接用 core 算好的权威值**（`game:level-cleared` 的 stars）：
    // 一刀命中 3 星 / 两刀 2 星 / 三刀 1 星，刻度用关卡基础刀数
    // —— 面板显示的与选关界面存档里的从此是同一颗星。
    const stars = this.lastClearStars;
    const starY = firstCut ? 466 : 452;
    for (let i = 0; i < 3; i += 1) {
      const earned = i < stars;
      const star = makeText(earned ? '★' : '☆', {
        fontSize: 58,
        // 星标当**文字**用 → 深金墨（金色本身在奶白面板上只有 1.36:1）
        color: earned ? UiTheme.color.starInk : UiTheme.text.tertiary,
        bold: true,
        strokeColor: UiTheme.color.cream,
        strokeWidth: 4,
      });
      star.x = DESIGN_WIDTH / 2 + (i - 1) * 110;
      star.y = starY;
      this.panelLayer.addChild(star);
      if (earned) this.popIn(star, 1.3, 0.1 + i * 0.12);
      else star.alpha = 0.5;
    }

    // 关键数字（比例）—— 等宽字族 + 大字号，与标题拉开一档
    const ratio = makeText('50%', {
      role: 'metricSm',
      color: UiTheme.color.brand,
      bold: true,
      numeric: true,
      strokeColor: UiTheme.color.cream,
      strokeWidth: 7,
    });
    ratio.x = DESIGN_WIDTH / 2;
    ratio.y = 536;
    this.panelLayer.addChild(ratio);
    this.popIn(ratio, 1.12, 0.08);

    // 剩余刀数 + 此前最佳成绩（「差 X%」——重玩目标：把 47% 磨到 50%）
    // + 高光行（阶段 2 C3）：通关刀差距恒 ≤ 阈值（严格 === 50）→
    //   「🎯 完美命中 · 差 0%」，连击 ≥2 再带一段连击数。
    const last = this.host.getLastClear?.() ?? null;
    const endlessLevel = this.session.levelConfig.id.startsWith('endless-');
    const combo = endlessLevel
      ? (this.host.getAchievements?.().store.combo.endlessCurrent ?? 0)
      : this.currentCombo();
    const highlightLine =
      Copy.highlightPerfect + (combo >= 2 ? ` · 连击 ×${combo}` : '');
    const hintText = endlessLevel
      ? (() => {
          const record = this.host.getEndlessProgress?.();
          const best = record?.bestDiffPct ?? null;
          return best === null
            ? `剩 ${this.session.knives.remaining} ${GameConfig.copy.clearRemain} · 无尽首刀\n${highlightLine}`
            : `剩 ${this.session.knives.remaining} ${GameConfig.copy.clearRemain} · 无尽最佳差 ${best}%\n${highlightLine}`;
        })()
      : (() => {
          const prevBest =
            last && last.levelId === this.session.levelConfig.id ? last.prevBestDiffPct : null;
          return prevBest === null
            ? `剩 ${this.session.knives.remaining} ${GameConfig.copy.clearRemain} · 首次通关\n${highlightLine}`
            : `剩 ${this.session.knives.remaining} ${GameConfig.copy.clearRemain} · 此前最佳差 ${prevBest}%\n${highlightLine}`;
        })();
    const remain = makeText(hintText, {
      role: 'caption',
      color: UiTheme.text.secondary,
      lineHeight: 30,
    });
    remain.x = DESIGN_WIDTH / 2;
    remain.y = 600;
    this.panelLayer.addChild(remain);

    // ---- 「下一关」/「下一章」/「回选关」（阶段 2 C1-render）----
    // ---- 按钮三级层次：主操作（下一关）/ 次操作（再来一局）/ 幽灵（← 主菜单）----
    const next = this.nextLevelTarget();
    if (next) {
      const nextButton = makeButton({
        label: next.label,
        rect: { x: 170, y: 630, w: 380, h: 80 },
        variant: 'primary',
        fontSize: 34,
      });
      this.addButton(nextButton, () => this.onNextLevelPressed(next));
    }

    const again = makeButton({
      label: GameConfig.copy.playAgain,
      rect: { x: 170, y: 720, w: 380, h: 96 },
      variant: next ? 'secondary' : 'primary',
      fontSize: 40,
    });
    this.addButton(again, () => this.session.restart());

    const backMenu = makeButton({
      label: '← 主菜单',
      rect: { x: 170, y: 826, w: 380, h: 60 },
      variant: 'ghost',
      fontSize: 24,
      radius: 20,
    });
    this.addButton(backMenu, () => this.showScene('menu'));

    // 「复制战绩」（阶段 2 C3）：浏览器端展示一段可复制的分享文案
    // （tt 端分享走右上角系统菜单，游戏内不放按钮 —— 既有口径）。
    if (this.platform.kind === 'browser') {
      // 用 **secondary** 而不是 ghost：ghost 没有填充，文字直接压在场景底上 ——
      // 美术官实测只有 2.83:1，读起来像禁用态（官方驳回：次要按钮对比度低）。
      // secondary 有奶白填充 + 深橘描边，文字 10.44:1。
      const copyShare = makeButton({
        label: Copy.copyShare,
        rect: { x: 170, y: 896, w: 380, h: 54 },
        variant: 'secondary',
        fontSize: 22,
        radius: 18,
      });
      this.addButton(copyShare, () => this.onCopySharePressed(copyShare));
    }

    if (firstCut || !FEEL.celebration.confettiFirstCutOnly) {
      this.confetti.spawn(DESIGN_WIDTH);
      this.flash();
    }
  }

  /** 「复制战绩」：把分享文案写进剪贴板（失败静默；按钮反馈「已复制 ✓」） */
  private onCopySharePressed(button: ButtonHandle): void {
    const text = this.buildShareCopy();
    button.setLabel(Copy.copiedShare);
    try {
      const nav = (
        globalThis as unknown as {
          navigator?: { clipboard?: { writeText(t: string): Promise<void> } };
        }
      ).navigator;
      const written = nav?.clipboard?.writeText(text);
      if (written && typeof written.catch === 'function') written.catch(() => undefined);
    } catch {
      // 剪贴板不可用（非安全上下文等）：静默降级 —— 文案生成不受影响
    }
    this.platform.setTimeout(() => button.setLabel(Copy.copyShare), 1600);
  }

  /**
   * 通关面板的「下一关」目标（阶段 2 C1-render）。
   *
   * - 下一关在同章 → 「下一关 →」
   * - 下一关跨章（大关解锁链：上一章全清即解锁）→ 「下一章 →」
   * - 已经是最后一关 → 「回选关 →」（回选关场景；无尽模式排在 C2）
   */
  private nextLevelTarget(): { label: string; level?: LevelConfig } | null {
    const levels = this.host.levels;
    const idx = levels.findIndex((l) => l.id === this.session.levelConfig.id);
    if (idx < 0) return null;
    const next = levels[idx + 1];
    if (!next) return { label: '回选关 →' };
    const sameChapter = (next.chapter ?? 1) === (this.session.levelConfig.chapter ?? 1);
    return { label: sameChapter ? '下一关 →' : '下一章 →', level: next };
  }

  /** 点「下一关」：进下一关；目标关没解锁 / 没有下一关时回选关场景 */
  private onNextLevelPressed(target: { label: string; level?: LevelConfig }): void {
    const host = this.host;
    const level = target.level;
    if (!level) {
      this.openLevelSelect();
      return;
    }
    // 解锁判定走 core（isLevelUnlocked）—— 渲染层不自己写规则
    if (!isLevelUnlocked(host.getProgress(), host.levels, level.id)) {
      this.openLevelSelect();
      return;
    }
    // 「下一关」是连击 +1 刀奖励的发放路径（阶段 2 C3）：
    // 乘胜追击的推进才消费奖励；菜单 / 选关进入走 host.startLevel（不消费）。
    if (host.startLevelWithComboBonus) host.startLevelWithComboBonus(level);
    else host.startLevel(level);
  }

  /** 首刀即中的白闪（快速淡出的全屏高光）。tweener 被清时也要能收掉，故留引用。 */
  private flashGfx: Graphics | null = null;

  private flash(): void {
    this.clearFlash();
    const g = new Graphics();
    g.rect(0, 0, DESIGN_WIDTH, DESIGN_HEIGHT).fill({ color: 0xffffff, alpha: 0.8 });
    this.celebrateLayer.addChild(g);
    this.flashGfx = g;
    this.tweener.add(FEEL.celebration.flashDuration, (p) => {
      g.alpha = 1 - p;
    }, () => this.clearFlash());
  }

  private clearFlash(): void {
    if (!this.flashGfx) return;
    this.celebrateLayer.removeChild(this.flashGfx);
    this.flashGfx.destroy();
    this.flashGfx = null;
  }

  private buildGameOverPanel(): void {
    // 压暗层 + 面板（统一面板皮肤）
    this.panelLayer.addChild(this.panelScrim());
    this.panelLayer.addChild(makeCard(OVER_CARD));
    this.addPanelTexture(OVER_CARD);

    // 面板标题（第一档）
    const title = makeText(GameConfig.copy.gameOver, {
      role: 'title',
      color: UiTheme.color.berry,
      bold: true,
      strokeColor: UiTheme.color.cream,
      strokeWidth: 8,
    });
    title.x = DESIGN_WIDTH / 2;
    title.y = OVER_CARD.y + 100;
    this.panelLayer.addChild(title);

    // 关键数字（比例）—— 等宽字族（情绪色用界面墨色，看得清）
    const ratio = makeText(`${this.session.lastRatio}%`, {
      role: 'metric',
      fontSize: 76,
      color: emotionInkOf(emotionForRatio(this.session.lastRatio).tier),
      bold: true,
      numeric: true,
      strokeColor: UiTheme.color.cream,
      strokeWidth: 8,
    });
    ratio.x = DESIGN_WIDTH / 2;
    ratio.y = OVER_CARD.y + 200;
    this.panelLayer.addChild(ratio);

    // 连败保护：连续失败达到档位阈值时，收尾语换成更温和的安慰文案
    const msg = makeText(this.comfortCopy() ?? '差一点了，再来！', {
      role: 'body',
      color: UiTheme.text.primary,
    });
    msg.x = DESIGN_WIDTH / 2;
    msg.y = OVER_CARD.y + 280;
    this.panelLayer.addChild(msg);

    const knives = makeText(`${GameConfig.copy.failRemain}0`, {
      role: 'label',
      color: UiTheme.text.secondary,
    });
    knives.x = DESIGN_WIDTH / 2;
    knives.y = OVER_CARD.y + 330;
    this.panelLayer.addChild(knives);

    // ---- 按钮三级层次：主操作（再来一局）/ 次操作（看广告）/ 幽灵（← 主菜单）----
    const again = makeButton({
      label: GameConfig.copy.playAgain,
      rect: { x: 170, y: OVER_CARD.y + 390, w: 380, h: 96 },
      variant: 'primary',
      fontSize: 40,
    });
    this.addButton(again, () => this.session.restart());

    const ad = makeButton({
      label: GameConfig.copy.adRetry,
      rect: { x: 170, y: OVER_CARD.y + 496, w: 380, h: 78 },
      variant: 'secondary',
      fontSize: 30,
    });
    this.addButton(ad, () => this.onRewardedAdPressed());

    const backMenu = makeButton({
      label: '← 主菜单',
      rect: { x: 170, y: OVER_CARD.y + 586, w: 380, h: 60 },
      variant: 'ghost',
      fontSize: 24,
      radius: 20,
    });
    this.addButton(backMenu, () => this.showScene('menu'));
  }

  private buildSettingsPanel(): void {
    // 压暗层 + 面板（统一面板皮肤）
    this.panelLayer.addChild(this.panelScrim());
    this.panelLayer.addChild(makeCard(SETTINGS_CARD));
    this.addPanelTexture(SETTINGS_CARD);

    const title = makeText(GameConfig.copy.settings, {
      role: 'title',
      fontSize: 46,
      color: UiTheme.color.brandDeep,
      bold: true,
    });
    title.x = DESIGN_WIDTH / 2;
    title.y = SETTINGS_CARD.y + 90;
    this.panelLayer.addChild(title);

    const soundLabel = makeText('音效', {
      role: 'body',
      color: UiTheme.text.primary,
    });
    soundLabel.anchor.set(0, 0.5);
    soundLabel.x = SETTINGS_CARD.x + 70;
    soundLabel.y = SETTINGS_CARD.y + 190;
    this.panelLayer.addChild(soundLabel);

    const musicLabel = makeText('音乐', {
      role: 'body',
      color: UiTheme.text.primary,
    });
    musicLabel.anchor.set(0, 0.5);
    musicLabel.x = SETTINGS_CARD.x + 70;
    musicLabel.y = SETTINGS_CARD.y + 290;
    this.panelLayer.addChild(musicLabel);

    this.soundButton = makeButton({
      label: this.audio?.soundEnabled ? GameConfig.copy.soundOn : GameConfig.copy.soundOff,
      rect: { x: SETTINGS_CARD.x + 260, y: SETTINGS_CARD.y + 155, w: 190, h: 70 },
      variant: 'secondary',
      fontSize: 28,
      radius: 20,
    });
    this.musicButton = makeButton({
      label: this.audio?.musicEnabled ? GameConfig.copy.musicOn : GameConfig.copy.musicOff,
      rect: { x: SETTINGS_CARD.x + 260, y: SETTINGS_CARD.y + 255, w: 190, h: 70 },
      variant: 'secondary',
      fontSize: 28,
      radius: 20,
    });
    this.addButton(this.soundButton, () => this.toggleSound());
    this.addButton(this.musicButton, () => this.toggleMusic());

    const back = makeButton({
      label: GameConfig.copy.back,
      rect: { x: 170, y: SETTINGS_CARD.y + 360, w: 380, h: 76 },
      variant: 'primary',
      fontSize: 34,
    });
    this.addButton(back, () => this.closePanel());
  }

  private toggleSound(): void {
    const next = !this.audio?.soundEnabled;
    this.audio?.setSoundEnabled(next);
    this.soundButton?.setLabel(next ? GameConfig.copy.soundOn : GameConfig.copy.soundOff);
    if (this.soundButton) this.soundButton.setEnabled(true);
    this.onSettingsChanged();
  }

  private toggleMusic(): void {
    const next = !this.audio?.musicEnabled;
    this.audio?.setMusicEnabled(next);
    this.musicButton?.setLabel(next ? GameConfig.copy.musicOn : GameConfig.copy.musicOff);
    this.onSettingsChanged();
  }

  /** 设置变化回调（由入口注入持久化） */
  onSettingsChanged: () => void = () => undefined;

  // ------------------------------------------------------------------ 刷新

  private refreshAll(): void {
    this.knivesText.text = `刀 ${this.session.knives.remaining}/${this.session.knives.cap}`;
    // 刀数变了 → 顶栏右侧底衬的宽度跟着变
    this.refreshHudPills();
    if (this.failRatioText) this.failRatioText.text = `${this.session.lastRatio}%`;
    if (this.failKnivesText) {
      this.failKnivesText.text = `${GameConfig.copy.failRemain}${this.session.knives.remaining}/${this.session.knives.cap}`;
    }
    // 无尽的 HUD 小字跟着最新纪录走（出刀后立即刷新）
    if (this.endlessHudText && this.session.levelConfig.id.startsWith('endless-')) {
      const record = this.host.getEndlessProgress?.();
      this.endlessHudText.text =
        record && record.bestDiffPct !== null
          ? `无尽 · 最佳差 ${record.bestDiffPct}%`
          : '无尽 · 还没有纪录';
    }
  }

  private refreshItems(availability: { undo: boolean; recut: boolean }): void {
    const undo = this.itemButtons.undo;
    const recut = this.itemButtons.recut;
    if (undo) {
      undo.container.visible = availability.undo;
      undo.setEnabled(availability.undo);
      if (this.itemLabels.undo) this.itemLabels.undo.visible = availability.undo;
    }
    if (recut) {
      recut.container.visible = availability.recut;
      recut.setEnabled(availability.recut);
      if (this.itemLabels.recut) this.itemLabels.recut.visible = availability.recut;
    }
  }

  private refreshCountdown(remaining: number): void {
    if (!this.countdownPill || !this.countdownText) return;
    this.countdownPill.clear();
    this.countdownPill
      .roundRect(DESIGN_WIDTH / 2 - 140, FAIL_CARD.y + 530, 280, 64, 32)
      .fill({ color: UiTheme.color.brand, alpha: 0.92 });
    this.countdownPill
      .roundRect(DESIGN_WIDTH / 2 - 140, FAIL_CARD.y + 530, 280, 64, 32)
      .stroke({ width: 2, color: UiTheme.color.cocoa, alpha: 0.8 });
    this.countdownText.text = `⏱ ${remaining}`;
  }

  /** 失败面板「再切一刀」：回到游戏并**关掉面板**（不关的话面板会挡住下一次挥刀） */
  private continueFromFail(): void {
    if (this.session.continuePlaying()) this.closePanel();
  }

  /**
   * GameOver 的「看广告 + 再来一局」—— E · 假广告位。
   *
   * 弹一个**纯渲染的 mock 激励视频层**：全屏遮罩 + 3 秒倒计时假装播广告 +
   * 「跳过」位；倒计时走完才触发既有的再来一局动作（session.restart）。
   * 跳过 = 放弃奖励（真激励视频语义）。**不接任何真 SDK。**
   */
  private onRewardedAdPressed(): void {
    this.openMockAd();
  }

  private openMockAd(): void {
    this.closeMockAd();
    const seconds = FEEL.ad.countdownSeconds;

    const mask = new Graphics();
    mask.rect(0, 0, DESIGN_WIDTH, DESIGN_HEIGHT).fill({ color: 0x101018, alpha: 0.88 });
    this.adLayer.addChild(mask);

    const card = makeCard({ x: 90, y: 470, w: 540, h: 340 });
    this.adLayer.addChild(card);

    const icon = makeText('🎬', { fontSize: 84 });
    icon.x = DESIGN_WIDTH / 2;
    icon.y = 580;
    this.adLayer.addChild(icon);

    const placeholder = makeText(Copy.adPlaceholder, {
      role: 'bodySm',
      color: UiTheme.text.secondary,
    });
    placeholder.x = DESIGN_WIDTH / 2;
    placeholder.y = 668;
    this.adLayer.addChild(placeholder);

    const countdown = makeText(`${Copy.adPlaying} ${seconds}`, {
      role: 'body',
      color: UiTheme.text.primary,
      bold: true,
    });
    countdown.x = DESIGN_WIDTH / 2;
    countdown.y = 736;
    this.adLayer.addChild(countdown);

    const skip = makeButton({
      label: `⏭ ${Copy.adSkip}`,
      rect: { x: 520, y: 100, w: 140, h: 64 },
      variant: 'ghost',
      fontSize: 26,
      radius: 18,
    });
    this.adLayer.addChild(skip.container);
    this.adTargets.push({ rect: skip.rect, onTap: () => this.closeMockAd(), enabled: () => this.adLayer.visible });
    this.adLayer.visible = true;

    let remain = seconds;
    this.audio?.sfx('tick');
    const tick = (): void => {
      this.adCountdownTimer = null;
      remain -= 1;
      if (remain > 0) {
        countdown.text = `${Copy.adPlaying} ${remain}`;
        this.audio?.sfx('tick');
        this.adCountdownTimer = this.platform.setTimeout(tick, 1000);
        return;
      }
      this.closeMockAd();
      // TODO(sdk): 接真激励视频 SDK 时替换此处 —— 用 SDK 的 onClose(onRewarded) 回调驱动下面这行
      this.session.restart();
    };
    this.adCountdownTimer = this.platform.setTimeout(tick, 1000);
  }

  private closeMockAd(): void {
    if (this.adCountdownTimer !== null) {
      this.platform.clearTimeout(this.adCountdownTimer);
      this.adCountdownTimer = null;
    }
    this.adLayer.removeChildren();
    this.adLayer.visible = false;
    this.adTargets.length = 0;
  }

  private onCountdownExpired(outcome: string): void {
    if (outcome === 'offer-recut') {
      const recut = this.itemButtons.recut;
      if (recut) {
        recut.setLabel('看广告 +1 刀');
        recut.container.visible = true;
        recut.setEnabled(true);
      }
    }
  }

  // ------------------------------------------------------------------ 计时器

  private startCountdownTimer(): void {
    this.stopCountdownTimer();
    const tick = () => {
      this.countdownTimer = null;
      this.session.tickCountdown();
      if (this.session.countdown.running) {
        this.countdownTimer = this.platform.setTimeout(tick, 1000);
      }
    };
    this.countdownTimer = this.platform.setTimeout(tick, 1000);
  }

  private stopCountdownTimer(): void {
    if (this.countdownTimer !== null) {
      this.platform.clearTimeout(this.countdownTimer);
      this.countdownTimer = null;
    }
  }

  // ------------------------------------------------------------------ 主循环

  private start(): void {
    this.lastFrame = this.platform.now();
    let generation = 0;
    let pending = false;

    const frame = (): void => {
      pending = false;
      if (this.destroyed) return;
      const now = this.platform.now();
      const dtMs = Math.min(100, Math.max(0, now - this.lastFrame));
      const dt = dtMs / 1000;
      this.lastFrame = now;
      this.elapsed += dtMs;

      this.tweener.update(dt);
      this.trail.update(dtMs);
      this.trail.render(this.trailGfx);
      this.updateFx(dt, dtMs);
      this.updateMotion(dtMs);
      // 每刀限时的计时由 core 推进（与机制动画**同一个 dtMs**）
      this.session.advanceCutTimer(dtMs);
      this.updateHud();
      this.animateMenu(dtMs);
      this.renderer.render(this.stage);
      schedule();
    };

    const schedule = (): void => {
      if (this.destroyed) return;
      const gen = ++generation;
      pending = true;
      this.rafId = this.platform.requestAnimationFrame(() => {
        if (gen !== generation) return;
        frame();
      });
      this.watchdogId = this.platform.setTimeout(() => {
        if (gen !== generation) return;
        if (pending) frame();
      }, 100);
    };

    schedule();
  }

  /** 主菜单的呼吸动画（标题 + 装饰） */
  private animateMenu(dtMs: number): void {
    void dtMs;
    if (!this.menuLayer.visible) return;
    const t = this.elapsed / 1000;
    this.menuTitle.y = 520 + Math.sin(t * 1.6) * 12;
    this.menuTitle.rotation = Math.sin(t * 0.8) * 0.02;
    this.menuSlogan.alpha = 0.75 + 0.25 * Math.sin(t * 2.2);
  }

  /**
   * 机制动画（浮动 / 旋转 / 变形）与判定**同相位** —— 阶段 2 C2-render 扩展到多物体。
   *
   * 每帧：
   *   1. 每个物体各自 tr = core 的 motionTransformAt(该物体自己的 motion, t)
   *      ← 唯一的时间→变换来源（渲染层不许自己写插值）
   *   2. session.setShapeTransforms([tr0, tr1, ...])  ← 判定侧：core 记下这一刻的形状状态
   *   3. 渲染 = session.cutContours[i]（core 用同一份 tr 变换出来的轮廓）
   *
   * 三步用的是**同一个 tr**（同一个函数、同一个时刻），所以玩家看到的形状
   * 与切刀那一刻参与判定的形状逐顶点一致 —— 不会出现「看到的是 A、判的是 B」。
   *
   * 变形（deform）的缩放也在同一份 tr 里（scaleX / scaleY）：
   * 形状绕包围盒中心做**平滑的正弦呼吸**（不是逐顶点乱抖），
   * emoji 贴纸用同一个 transformPolygon 变换 → 跟着一起呼吸。
   *
   * 静态关卡：setShapeTransform(null)，判定多边形 = 基础多边形。
   */
  private updateMotion(dtMs: number): void {
    if (this.scene !== 'game') return;
    const motions = this.session.motions;
    const anyMotion = motions.some((m) => m !== undefined);
    if (anyMotion) this.motionClockMs += dtMs;

    // 每个物体**各自**的变换（多物体关卡：各动各的）
    const transforms: (Required<ShapeTransform> | null)[] = [];
    for (let i = 0; i < motions.length; i += 1) {
      const motion = motions[i];
      const tr = motion ? motionTransformAt(motion, this.motionClockMs) : null;
      transforms.push(tr);
      const view = this.objectViews[i];
      if (view) view.transform = tr;
    }
    this.lastTransforms = transforms;

    // 判定侧：喂给 core（core 只认「切刀那一刻」的形状状态）
    this.session.setShapeTransforms(transforms);
    // 渲染侧：同一份 tr → 同一份顶点。
    // 静态关卡不重画（buildShape 时画过一次）；机制关每帧重画（同相位的要求）。
    if (this.originalShape.visible && anyMotion) this.drawObjects();
  }

  /**
   * 限时 HUD（阶段 2 C2-render）。
   *
   * - 剩余秒数来自 core（`session.cutTimerRemainingSeconds`）——
   *   渲染层不自己计时，计时口径只有 core 一份；
   * - 剩余 ≤ 2 秒进入「紧迫」态：变色 + 脉动（参数见 FEEL.timer）；
   * - 计时**只在挥刀期间**跑（core 的口径：抬手就结束这一刀的计时）。
   */
  private updateHud(): void {
    const pill = this.timerPill;
    const text = this.timerText;
    if (!pill || !text) return;
    const level = this.session.levelConfig;
    if (!level.timeLimitSeconds) {
      pill.visible = false;
      text.visible = false;
      return;
    }
    pill.visible = true;
    text.visible = true;

    const timer = this.session.cutTimer;
    const shown = timer.running
      ? this.session.cutTimerRemainingSeconds
      : timer.expired
        ? 0
        : level.timeLimitSeconds;
    text.text = `⏱ ${shown.toFixed(1)}`;

    const urgent = shown <= FEEL.timer.urgentSeconds;
    const timerColor = urgent ? FEEL.timer.urgentColor : FEEL.timer.normalColor;
    text.style.fill = timerColor;
    // 药丸描边跟着变色（紧迫态一眼看得出来）
    this.drawTimerPill(timerColor);
    if (urgent) {
      const pulse = Math.sin((this.elapsed / 1000) * Math.PI * 2 * FEEL.timer.pulseHz);
      text.scale.set(1 + pulse * FEEL.timer.pulseAmount);
    } else {
      text.scale.set(1);
    }
  }

  /**
   * 粒子推进 + 低端机自动降级：
   * 连续 slowFrameLimit 帧掉到 slowFrameMs 以下（默认 30 帧 × 50ms ≈ 卡了 1.5s）
   * 就把爆汁 / 彩带上限收到低配（一次性，不回升；也可经 fxQuality 选项直接指定）。
   */
  private updateFx(dt: number, dtMs: number): void {
    if (!this.fxLowQuality && dtMs > FEEL.particles.slowFrameMs) {
      this.slowFrames += 1;
      if (this.slowFrames >= FEEL.particles.slowFrameLimit) this.setFxQuality('low');
    } else {
      this.slowFrames = 0;
    }
    this.juice.update(dt);
    this.juice.render(this.fxGfx);
    this.confetti.update(dt);
    this.confetti.render(this.celebrateGfx);
  }

  /** 切换特效档位（低端机降级入口：选项传入或连续掉帧自动触发） */
  private setFxQuality(quality: FxQuality): void {
    this.fxLowQuality = quality === 'low';
    this.juice.setLimit(this.fxLowQuality ? FEEL.particles.limitLow : FEEL.particles.limitHigh);
    this.confetti.setLimit(this.fxLowQuality ? FEEL.celebration.confettiLow : FEEL.celebration.confettiHigh);
  }

  private relayout(): void {
    const screen = this.platform.screen;
    this.renderer.resize(
      Math.round(screen.width * screen.pixelRatio),
      Math.round(screen.height * screen.pixelRatio),
    );
    const { scale, offsetX, offsetY } = this.layout();
    this.stage.scale.set(scale);
    this.stage.position.set(offsetX, offsetY);
    // 设备安全区变了 → 动态提示层跟着挪（刘海 / 底部横条）
    this.updateSafeArea();
  }

  /**
   * 设备安全区（刘海 / 底部横条）→ **设计稿坐标**。
   *
   * 平台层给的是「逻辑像素内边距」，这里换算到 720×1280 的设计稿坐标系：
   * 设计稿区域在物理像素上占据 [offsetY, offsetY + 1280×scale]，
   * 安全区落在这段之外的部分就是**黑边**（天然避开刘海），落在里面的部分才需要挪。
   */
  private safeInsetsDesign(): { top: number; bottom: number } {
    const screen = this.platform.screen;
    const sa = screen.safeArea;
    if (!sa) return { top: 0, bottom: 0 };
    const { scale, offsetY } = this.layout();
    const dpr = screen.pixelRatio;
    const heightPx = screen.height * dpr;
    const top = Math.max(0, (sa.top * dpr - offsetY) / scale);
    const bottom = Math.max(0, DESIGN_HEIGHT - (heightPx - sa.bottom * dpr - offsetY) / scale);
    return {
      top: Math.min(top, DESIGN_HEIGHT),
      bottom: Math.min(bottom, DESIGN_HEIGHT),
    };
  }

  /** 把安全区交给动态提示层（提示条 / 大字条 / 底部条按安全区让位） */
  private updateSafeArea(): void {
    const { top, bottom } = this.safeInsetsDesign();
    this.overlay.setSafeArea(top, bottom);
  }

  destroy(): void {
    this.destroyed = true;
    this.closeMockAd();
    this.stopCountdownTimer();
    this.platform.cancelAnimationFrame(this.rafId);
    if (this.watchdogId !== null) {
      this.platform.clearTimeout(this.watchdogId);
      this.watchdogId = null;
    }
    this.tweener.clear();
    this.audio?.destroy();
    this.renderer.destroy(true);
  }

  /**
   * 叠加层（spike 探针用）。
   *
   * 默认**不显示** —— 真机 / 审核时这层遮罩会盖住整个游戏。
   * 需要时用 `VITE_SHOW_SPIKE_OVERLAY=1 npm run build:tt` 打开。
   */
  addOverlay(container: Container): void {
    const enabled =
      typeof import.meta !== 'undefined' &&
      (import.meta.env?.VITE_SHOW_SPIKE_OVERLAY as string | undefined) === '1';
    if (!enabled) return;
    this.stage.addChild(container);
  }

  /** 引导是否已完成（入口用来持久化） */
  get isGuideDone(): boolean {
    return this.guideDone;
  }

  /** 当前场景（menu / game）—— 自动化测试用 */
  get currentScene(): SceneKind {
    return this.scene;
  }

  /** 当前面板（none / fail / clear / gameover / settings）—— 自动化测试用 */
  get currentPanel(): PanelKind {
    return this.panel;
  }

  /** 面板上可见的文字 —— 自动化测试用来断言「结算 UI 真的画出来了」 */
  get panelTexts(): string[] {
    const texts: string[] = [];
    const walk = (node: Container): void => {
      for (const child of node.children ?? []) {
        if (child instanceof Text && child.visible && child.text) texts.push(child.text);
        if (child instanceof Container) walk(child);
      }
    };
    walk(this.panelLayer);
    return texts;
  }

  /** 物体是否可见 —— 自动化测试用 */
  hasShapeVisible(): boolean {
    return this.originalShape.visible && this.originalShape.parent !== null;
  }

  /**
   * 设计稿坐标 → 画布内 CSS 像素坐标 —— 自动化测试用真实指针事件点击。
   */
  designToCanvas(dx: number, dy: number): { x: number; y: number } {
    const screen = this.platform.screen;
    const { scale, offsetX, offsetY } = this.layout();
    return {
      x: (dx * scale + offsetX) / screen.pixelRatio,
      y: (dy * scale + offsetY) / screen.pixelRatio,
    };
  }

  /** 回到主菜单 —— 自动化测试用 */
  showMenuForTest(): void {
    this.showScene('menu');
  }

  /**
   * 自动化用：跳过主菜单直接开局。
   *
   * ⚠️ 这里**不走** host.startNextLevel（那会换 session，自动化脚本手里
   *    的 session 句柄会失效）；语义是「直接开局当前这一关」。
   */
  simulateStartForTest(): void {
    this.audio?.unlock();
    this.session.restart();
    this.showScene('game');
  }

  /**
   * 模拟一次指针事件（**设计稿坐标**）—— 自动化端到端测试用。
   * 走的是和真实触摸完全相同的输入路径。
   */
  simulatePointer(kind: 'down' | 'move' | 'up', designX: number, designY: number): void {
    const screen = this.platform.screen;
    const { scale, offsetX, offsetY } = this.layout();
    const logicalX = (designX * scale + offsetX) / screen.pixelRatio;
    const logicalY = (designY * scale + offsetY) / screen.pixelRatio;
    if (kind === 'down') this.onPointerDown(logicalX, logicalY);
    else if (kind === 'move') this.onPointerMove(logicalX, logicalY);
    else {
      this.dragging = false;
      if (this.levelScroll) {
        this.onLevelSelectUp({ x: designX, y: designY });
        return;
      }
      if (this.session.status === 'stroking') {
        this.session.endStroke();
        this.trail.end();
      }
    }
  }

  // ------------------------------------------------------------------ 选关场景（自动化测试用）

  /** 选关场景的关卡格快照（id / 星级 / 是否解锁 / 矩形） */
  get levelSelectCells(): Array<{ id: string; stars: number; unlocked: boolean; rect: Rect }> {
    if (!this.levelSelectView) return [];
    return this.levelSelectView.cells.map((c) => ({
      id: c.level.id,
      stars: c.stars,
      unlocked: c.unlocked,
      rect: { ...c.rect },
    }));
  }

  /** 某个关卡格的设计稿矩形（自动化点击用；不在选关场景 / 没这一关时返回 null） */
  levelSelectCellRect(levelId: string): Rect | null {
    const cell = this.levelSelectView?.cells.find((c) => c.level.id === levelId);
    return cell ? { ...cell.rect } : null;
  }

  /** 选关场景的滚动偏移（<0 = 往上滚了） */
  get levelSelectScrollY(): number {
    return this.levelSelectView?.content.y ?? 0;
  }

  /** 选关场景当前是否可见 */
  get isLevelSelectVisible(): boolean {
    return this.scene === 'levelselect' && this.levelSelectLayer.visible;
  }

  /** 打开选关场景 —— 自动化测试用 */
  showLevelSelectForTest(): void {
    this.openLevelSelect();
  }
  // ------------------------------------------------------------------ 阶段 2 C2-render：自动化测试钩子

  /** 开指定关卡（自动化测试用；走宿主的 startLevel，与玩家点选关格同一条路） */
  startLevelForTest(levelId: string): boolean {
    const level = this.host.levels.find((l) => l.id === levelId);
    if (!level) return false;
    this.host.startLevel(level);
    return true;
  }

  /** 无尽场景当前是否可见 —— 自动化测试用 */
  get isEndlessVisible(): boolean {
    return this.scene === 'endless' && this.endlessLayer.visible;
  }

  /** 无尽模式是否已解锁 —— 自动化测试用 */
  get endlessUnlocked(): boolean {
    return this.isEndlessUnlocked();
  }

  /** 主菜单「无尽模式」按钮的设计稿矩形 —— 自动化点击用 */
  get endlessMenuRect(): Rect {
    return { ...MENU_ENDLESS_RECT };
  }

  /** 当前生成的那一局的摘要 —— 自动化测试用 */
  get endlessSummary(): {
    id: string;
    name: string;
    seed: number;
    round: number;
    objectCount: number;
    timeLimitSeconds: number | undefined;
    hasHoles: boolean;
    motion: string;
  } | null {
    const state = this.endlessState;
    if (!state) return null;
    const level = state.level;
    return {
      id: level.id,
      name: level.name,
      seed: state.seed,
      round: state.round + 1,
      objectCount: level.objectCount ?? 1,
      timeLimitSeconds: level.timeLimitSeconds,
      hasHoles: (level.shape.holes?.length ?? 0) > 0,
      motion: level.motion?.type ?? 'none',
    };
  }

  /** 无尽场景里三个按钮的设计稿矩形 —— 自动化点击用 */
  endlessButtonRects(): { start: Rect; reroll: Rect; back: Rect } | null {
    if (!this.endlessView) return null;
    return {
      start: { ...this.endlessView.startRect },
      reroll: { ...this.endlessView.rerollRect },
      back: { ...this.endlessView.backRect },
    };
  }

  /** 限时 HUD 的当前文字（剩余秒数）—— 自动化测试用 */
  get hudTimerText(): string {
    return this.timerText?.text ?? '';
  }

  /** 上一次失败的原因（'cut' / 'timeout'）—— 自动化测试用 */
  get lastFailureReason(): string {
    return this.lastFailReason;
  }

  /** 上一刀的每个物体的判定结果（双切关的失败明细）—— 自动化测试用 */
  get lastObjectResults(): Array<{ index: number; ratio: number; hit: boolean }> | null {
    if (!this.lastCutObjects) return null;
    return this.lastCutObjects.map((o) => ({ index: o.index, ratio: o.ratio, hit: o.hit }));
  }

  // ------------------------------------------------------------------ 阶段 2 C3：自动化测试钩子

  /** 主菜单「成就」按钮的设计稿矩形 —— 自动化点击用 */
  get achievementsMenuRect(): Rect {
    return { ...MENU_ACHIEVEMENTS_RECT };
  }

  /** 成就场景当前是否可见 —— 自动化测试用 */
  get isAchievementsVisible(): boolean {
    return this.scene === 'achievements' && this.achievementsLayer.visible;
  }

  /** 成就面板的汇总（「3 / 8」）—— 自动化测试用 */
  get achievementsSummary(): string | null {
    return this.achievementsView?.summary ?? null;
  }

  /** 成就面板展示出来的文字（名称 / 描述 / 状态行）—— 自动化断言用 */
  get achievementsLines(): string[] {
    return this.achievementsView?.lines ?? [];
  }

  /** 成就场景「← 返回主菜单」的设计稿矩形 —— 自动化点击用 */
  get achievementsBackRect(): Rect | null {
    return this.achievementsView ? { ...this.achievementsView.backRect } : null;
  }

  /** 打开成就面板 —— 自动化测试用（走玩家同一条路：主菜单入口） */
  showAchievementsForTest(): void {
    this.openAchievements();
  }

  /** 当前模式的完美连击数 —— 自动化测试用 */
  get comboCount(): number {
    return this.currentCombo();
  }

  /** 本局最险一刀的差距（分享卡带高光信息用；null = 没有险刀） */
  get highlightDiffThisRun(): number | null {
    return this.lastHighlightDiff;
  }

  /** 连击 HUD 的当前文字（空 = 没显示）—— 自动化测试用 */
  get hudComboText(): string {
    return this.comboHudText?.visible ? this.comboHudText.text : '';
  }

  /** 最近一次 perfect-cut（levelId + 当时的连击数）—— 自动化测试用 */
  get lastPerfectCut(): { levelId: string; combo: number } | null {
    return this.lastPerfectCutAt;
  }

  /** 最近一次成就解锁 toast 的成就名 —— 自动化测试用 */
  get lastAchievementToastName(): string | null {
    return this.lastToastName;
  }

  /** 最近一次高光横幅文案 —— 自动化测试用 */
  get lastHighlightBanner(): string | null {
    return this.lastHighlightBannerText;
  }

  /** 本局是否带着连击奖励刀开局（+1 刀）—— 自动化测试用 */
  get hasComboKnifeBonus(): boolean {
    return this.session.knives.initial > this.session.levelConfig.initialKnives;
  }

  // ------------------------------------------------------------------ 阶段 2 贴图挂点线：自动化测试钩子

  /** 贴图预载是否结束（成功或失败都算结束 —— 游戏不等它） */
  get texturesReady(): boolean {
    return this.textures.ready;
  }

  /** 贴图加载状态（清单条目数 / 成功 / 失败 / 清单有没有拉到） */
  get textureStatus(): TextureStatus {
    return this.textures.stats;
  }

  /** 每个物体当前的显示模式（'sprite' = 贴图位图 / 'color' = 纯色 + emoji） */
  get objectTextureModes(): Array<'sprite' | 'color'> {
    return this.objectViews.map((v) => (v.textured ? 'sprite' : 'color'));
  }

  /** 每个物体命中的清单键（null = 没命中 → 纯色模式） */
  get objectTextureKeys(): Array<string | null> {
    return this.objectViews.map((v) => v.textureBinding?.key ?? null);
  }
}