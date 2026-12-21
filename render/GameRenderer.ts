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
  pointInPolygon,
  polygonBBox,
  polygonCenter,
  polygonComponents,
  starsForClear,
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
  type ShapeTransform,
  type StrokeEvaluation,
} from '../core';
import type { Platform } from '../platform/types';
import { Tweener } from './tweener';
import { hitTest, makeButton, makeCard, makeText, type ButtonHandle, type Rect } from './widgets';
import { BladeTrail } from './BladeTrail';
import { AudioManager } from './audio';
import { FEEL, type FxQuality } from './feel';
import { Confetti, JuiceBurst } from './fx';
import {
  buildLevelSelect,
  hitLevelCell,
  LEVELSELECT_VIEWPORT,
  type LevelSelectView,
} from './LevelSelect';
import { buildEndlessView, type EndlessView } from './endless';
import { HintStore } from './hints';
import { LevelApp, type LevelHost } from './levelHost';
import levelsJson from '../data/levels.json';

export type { LevelHost };

/**
 * data/game.json copy 表的阶段 2 扩展键（连败安慰 / 首刀即中 / mock 广告）。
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
};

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

/** 多边形顶点 → Pixi 的 flat 数组 */
function flatPoints(poly: readonly Pt[]): number[] {
  const out: number[] = [];
  for (const p of poly) out.push(p.x, p.y);
  return out;
}

/**
 * 洞是否**严格**落在轮廓内部（顶点都在里面，且不落在外环的任一条边上）。
 *
 * 为什么要判：Pixi 的 `cut()`（真挖空）要求洞完全在形状内部；
 * 而「被切线劈开的洞」有一瓣正好压在切割线（= 外环的边界）上，
 * 那种洞用 `cut()` 会三角化失败 —— 那种情况改用「背景色填洞」（视觉等价）。
 */
function holeFitsInside(outer: readonly Pt[], hole: readonly Pt[]): boolean {
  if (hole.length < 3) return false;
  for (const p of hole) {
    if (!pointInPolygon(p, outer)) return false;
    for (let i = 0; i < outer.length; i += 1) {
      const a = outer[i];
      const b = outer[(i + 1) % outer.length];
      const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
      if (cross !== 0) continue;
      if (p.x < Math.min(a.x, b.x) || p.x > Math.max(a.x, b.x)) continue;
      if (p.y < Math.min(a.y, b.y) || p.y > Math.max(a.y, b.y)) continue;
      return false;
    }
  }
  return true;
}

/**
 * 画「外环 + 若干洞」（ADR-0004 C2：镂空形状）。
 *
 * ## 洞怎么挖（**不是** nonzero 缠绕）
 *
 * PixiJS v8 的 `Graphics.poly()` **不做 nonzero 缠绕**：
 * 同一个 `fill()` 里的多个 poly 是**各自独立**的图元，会被填成同色 ——
 * 想挖空必须用 Pixi 自己的 `cut()`（官方挖洞 API）：
 *
 * ```
 * g.poly(外环) → g.fill(颜色) → g.poly(洞) → g.cut()
 * ```
 *
 * `cut()` 要求洞**完全在形状内部**：
 *   - 未切开的形状：core 保证洞严格在内部（`core/levels.ts` 解析期校验：
 *     洞不与外环相交）→ 直接真挖空；
 *   - 被切线劈开的洞：有一瓣压在切割线上（= 外环边界）→ `cut()` 会三角化失败，
 *     改用「用背景色填洞」—— 背景是纯色，视觉与挖空等价。
 *
 * 洞的**绕向**由 core 保证（与外环相反）；渲染层**不自己 reverse**。
 */
function drawContours(
  g: Graphics,
  outer: readonly Pt[],
  holes: readonly (readonly Pt[])[],
  color: number,
  bgColor: number,
): void {
  const outerParts = polygonComponents(outer);
  const outerRings: Pt[][] = outerParts.length > 0 ? outerParts : [outer.slice()];
  const holeRings: Pt[][] = [];
  for (const hole of holes) {
    const parts = polygonComponents(hole);
    const list: Pt[][] = parts.length > 0 ? parts : [hole.slice()];
    for (const ring of list) holeRings.push(ring);
  }

  // 1) 主体填充
  for (const ring of outerRings) {
    if (ring.length < 3) continue;
    g.poly(flatPoints(ring), true);
  }
  g.fill({ color });

  // 2) 洞：能真挖空的用 cut()，挖不动的用背景色填
  //    （外环被拆成多块时 cut() 只会作用在最后一块 —— 那就不 cut）
  const canCut = outerRings.length === 1;
  const cutHoles: Pt[][] = [];
  const fillHoles: Pt[][] = [];
  for (const ring of holeRings) {
    if (ring.length < 3) continue;
    if (canCut && holeFitsInside(outerRings[0], ring)) cutHoles.push(ring);
    else fillHoles.push(ring);
  }
  for (const ring of cutHoles) {
    g.poly(flatPoints(ring), true);
    g.cut();
  }
  for (const ring of fillHoles) {
    g.poly(flatPoints(ring), true);
    g.fill({ color: bgColor });
  }

  // 3) 描边（外环 + 每个洞都描一圈 —— 洞的内边缘有线才看得出「这是个环」）
  for (const ring of outerRings) {
    if (ring.length < 3) continue;
    g.poly(flatPoints(ring), true);
    g.stroke({ width: 2, color: 0x000000, alpha: 0.12 });
  }
  for (const ring of holeRings) {
    if (ring.length < 3) continue;
    g.poly(flatPoints(ring), true);
    g.stroke({ width: 2, color: 0x000000, alpha: 0.12 });
  }
}

const TOP_BAR_Y = 64;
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
/** 主菜单总星数（host 存在时才显示） */
const MENU_STARS_Y = 706;

const SETTINGS_CARD: Rect = { x: 110, y: 420, w: 500, h: 440 };
const FAIL_CARD: Rect = { x: 60, y: 250, w: 600, h: 810 };
/** 通关卡片：向上长高（塞得下星级 + 下一关），下方两个按钮的位置一字未动 */
const CLEAR_CARD: Rect = { x: 60, y: 270, w: 600, h: 620 };
const OVER_CARD: Rect = { x: 60, y: 330, w: 600, h: 570 };

type PanelKind = 'none' | 'fail' | 'clear' | 'gameover' | 'settings';
type SceneKind = 'menu' | 'game' | 'levelselect' | 'endless';

/**
 * 一个物体（形状）的视图（阶段 2 C2-render：一刀双切 = 一局多个物体）。
 *
 * 每个物体有**自己的**多边形、自己的机制变换、自己的 emoji 贴纸；
 * 判定侧对应的是 `session.objects[i]`。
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
}

interface HitTarget {
  rect: Rect;
  onTap: () => void;
  enabled: () => boolean;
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

  // 物体（多边形）
  /** 本局的物体视图（阶段 2 C2-render：一局 1~3 个物体，各画各的） */
  private objectViews: ObjectView[] = [];
  /** 动画时钟（毫秒）—— 机制变换与判定共用它，保证同相位 */
  private motionClockMs = 0;
  /** 最近一次喂给判定的变换（每个物体一份；渲染与判定同源的证明） */
  private lastTransforms: (Required<ShapeTransform> | null)[] = [];
  /** 本局已提交刀数（星级计算用：切了几刀） */
  private runCuts = 0;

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
  /** 主菜单上的一行小提示（当前这一条） */
  private menuToast: Text | null = null;

  // 选关场景
  private levelSelectView: LevelSelectView | null = null;
  /** 选关场景的拖动状态（自己实现滚动：touch-action 是 none） */
  private levelScroll: { startY: number; lastY: number; moved: boolean } | null = null;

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
    if (options.fxQuality === 'low') this.setFxQuality('low');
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
    this.gameLayer.addChild(
      this.shapeLayer,
      this.fxLayer,
      this.trailLayer,
      this.panelLayer,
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

    this.buildMenu();
    this.buildGameHud();
    this.buildShape();
    this.showScene('menu');
    // 调试参数 `?endless=1`：直接进无尽场景（跳过开放条件）
    if (this.endlessDebug) this.openEndless();
  }

  private buildMenu(): void {
    const bg = new Graphics();
    bg.rect(0, 0, DESIGN_WIDTH, DESIGN_HEIGHT).fill({ color: Theme.colors.background });
    this.menuLayer.addChild(bg);

    // 装饰：一整块「水果」+ 右下角的小徽标（不再画旧版的横向切割线）
    const deco = new Graphics();
    const cx = DESIGN_WIDTH / 2;
    const cy = 300;
    deco.roundRect(cx - 130, cy - 90, 260, 180, 36).fill({ color: Theme.colors.primary, alpha: 0.92 });
    deco.circle(cx + 96, cy + 58, 44).fill({ color: Theme.colors.accent, alpha: 0.96 });
    this.menuLayer.addChild(deco);
    const decoEmoji = makeText('🍊', { fontSize: 84 });
    decoEmoji.x = cx;
    decoEmoji.y = cy;
    this.menuLayer.addChild(decoEmoji);
    const decoHalf = makeText('½', { fontSize: 40, color: 0xffffff, bold: true });
    decoHalf.x = cx + 96;
    decoHalf.y = cy + 58;
    this.menuLayer.addChild(decoHalf);

    this.menuTitle = makeText(GameConfig.title, {
      fontSize: 92,
      color: Theme.colors.primary,
      bold: true,
      strokeColor: 0xffffff,
      strokeWidth: 10,
    });
    this.menuTitle.x = cx;
    this.menuTitle.y = 520;
    this.menuLayer.addChild(this.menuTitle);

    this.menuSlogan = makeText(GameConfig.slogan, { fontSize: 34, color: Theme.colors.textDark, bold: true });
    this.menuSlogan.x = cx;
    this.menuSlogan.y = 606;
    this.menuLayer.addChild(this.menuSlogan);

    const subtitle = makeText(GameConfig.subtitle, { fontSize: 24, color: Theme.colors.textMuted });
    subtitle.x = cx;
    subtitle.y = 652;
    this.menuLayer.addChild(subtitle);

    this.startButton = makeButton({
      label: GameConfig.copy.start,
      rect: MENU_START_RECT,
      color: Theme.colors.primary,
      fontSize: 44,
    });
    this.settingsButton = makeButton({
      label: GameConfig.copy.settings,
      rect: MENU_SETTINGS_RECT,
      color: Theme.colors.secondary,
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
      color: Theme.colors.accent,
      fontSize: 36,
      textColor: Theme.colors.textDark,
    });
    this.addMenuButton(this.levelsButton, () => this.openLevelSelect());

    // 「无尽模式」入口（阶段 2 C2-render · ADR-0004 §五）。
    // 位置在「选关」下方 —— 开始游戏 / 选关 / 设置三个按钮的坐标一个字没动。
    // 开放条件：通关全部关卡（没解锁就灰显 + 一句提示）。
    this.endlessButton = makeButton({
      label: '无尽模式',
      rect: MENU_ENDLESS_RECT,
      color: Theme.colors.secondary,
      fontSize: 32,
      textColor: Theme.colors.textDark,
    });
    this.addMenuButton(
      this.endlessButton,
      () => this.onEndlessPressed(),
      () => this.isEndlessUnlocked(),
    );
    this.refreshMenuEndless();

    this.menuStarsText = makeText('', { fontSize: 28, color: Theme.colors.textMuted, bold: true });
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
    button.setLabel(unlocked ? '无尽模式' : '无尽模式 🔒');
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

  /** 主菜单上的一行小提示（淡出后自毁） */
  private showMenuToast(text: string): void {
    this.menuToast?.destroy();
    const toast = makeText(text, {
      fontSize: 26,
      color: Theme.colors.textDark,
      bold: true,
      strokeColor: 0xffffff,
      strokeWidth: 5,
    });
    toast.x = DESIGN_WIDTH / 2;
    toast.y = 130;
    this.menuLayer.addChild(toast);
    this.menuToast = toast;
    this.tweener.add(1.8, (p) => {
      toast.alpha = p < 0.15 ? p / 0.15 : Math.max(0, 1 - (p - 0.15) / 0.85);
    }, () => {
      if (this.menuToast === toast) this.menuToast = null;
      toast.destroy();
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
      { rect: view.startRect, onTap: () => this.startEndlessRound(), enabled: () => true },
      {
        rect: view.rerollRect,
        onTap: () => {
          this.rollEndless();
          this.openEndless();
        },
        enabled: () => true,
      },
      { rect: view.backRect, onTap: () => this.showScene('menu'), enabled: () => true },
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

  private buildGameHud(): void {
    this.levelNameText = makeText(this.session.levelConfig.name, {
      fontSize: 30,
      color: Theme.colors.textDark,
      bold: true,
      align: 'left',
    });
    this.levelNameText.anchor.set(0, 0.5);
    this.levelNameText.x = 40;
    this.levelNameText.y = TOP_BAR_Y;
    this.gameLayer.addChild(this.levelNameText);

    this.knivesText = makeText('', {
      fontSize: 30,
      color: Theme.colors.textDark,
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
    this.timerPill
      .roundRect(TIMER_X - 72, TOP_BAR_Y - 26, 144, 52, 26)
      .fill({ color: 0xffffff, alpha: 0.78 });
    this.gameLayer.addChild(this.timerPill);
    this.timerText = makeText('', {
      fontSize: 28,
      color: FEEL.timer.normalColor,
      bold: true,
    });
    this.timerText.x = TIMER_X;
    this.timerText.y = TOP_BAR_Y;
    this.gameLayer.addChild(this.timerText);

    // 无尽模式的 HUD 小字（普通关卡不显示）
    this.endlessHudText = makeText('', {
      fontSize: 22,
      color: Theme.colors.textMuted,
      bold: true,
      align: 'left',
    });
    this.endlessHudText.anchor.set(0, 0.5);
    this.endlessHudText.x = 40;
    this.endlessHudText.y = TOP_BAR_Y + 32;
    this.endlessHudText.visible = false;
    this.gameLayer.addChild(this.endlessHudText);

    // 引导语（一刀切出一半）
    const shape = this.session.levelConfig.shape;
    this.guideText = makeText(GameConfig.guide.initial, {
      fontSize: 34,
      color: Theme.colors.primary,
      bold: true,
      strokeColor: 0xffffff,
      strokeWidth: 6,
    });
    this.guideText.x = shape.x + shape.width / 2;
    this.guideText.y = shape.y - 46;
    this.guideText.visible = false;
    this.gameLayer.addChild(this.guideText);

    // 结果大字（一刀结束后弹出）
    this.resultText = makeText('', {
      fontSize: 84,
      color: Theme.colors.primary,
      bold: true,
      strokeColor: 0xffffff,
      strokeWidth: 8,
    });
    this.resultText.x = DESIGN_WIDTH / 2;
    this.resultText.y = RESULT_TEXT_Y;
    this.resultText.visible = false;
    this.gameLayer.addChild(this.resultText);
  }

  /**
   * 画一个物体（阶段 2 C2-render：一局 1~3 个物体，各画各的）。
   *
   * **显示 = 判定**：轮廓直接取 `session.cutContours[i]` ——
   * 那是 core 用来判定的**同一份**轮廓（同一份 tr、同一套变换函数、同一套取整口径）。
   * 渲染层不自己算几何。
   */
  private drawObject(view: ObjectView): void {
    const object = this.session.objects[view.index];
    if (!object) return;
    const contours = this.session.cutContours[view.index];
    const g = view.gfx;
    g.clear();
    if (!contours || contours.outer.length < 3) return;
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
   */
  private buildShape(): void {
    // 旧节点先摘下来再销毁（换关 / 重进场景会反复重建，别攒着）
    this.originalShape.removeChildren();
    for (const view of this.objectViews) {
      view.gfx.destroy();
      view.emoji?.destroy();
    }
    this.objectViews = [];

    for (const object of this.session.objects) {
      const container = new Container();
      const gfx = new Graphics();
      container.addChild(gfx);

      const view: ObjectView = {
        index: object.index,
        container,
        gfx,
        emoji: null,
        // 贴纸锚点 = 多边形视觉重心（凹形别掉进缺口里）
        anchor: polygonCenter(object.basePolygon),
        transform: null,
      };
      this.objectViews.push(view);
      this.originalShape.addChild(container);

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
      if (object.config.emoji && object.baseContours.holes.length === 0) {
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
        // 本局出刀数（星级：一刀 3 星 / 两刀 2 星 / 三刀 1 星）
        this.runCuts += 1;
        this.onCutResult(ratio, success, reason);
      }),
      e.on('game:cut-timeout', () => {
        // 每刀限时到点：这一刀没有「实际比例」（core 给的 ratio = 0），
        // 面板必须说「超时」而不是显示 0%。
        this.lastFailReason = 'timeout';
        this.lastCutObjects = null;
      }),
      e.on('game:level-cleared', ({ knivesRemaining }) => {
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
    this.session = session;
    this.motionClockMs = 0;
    this.lastTransforms = [];
    this.lastCutObjects = null;
    this.lastFailReason = 'cut';
    this.runCuts = 0;
    this.bindSession();
    this.applyLevelChrome();
    this.showScene('game');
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
    try {
      this.renderer.background.color = level.background;
    } catch {
      /* 某些环境不支持运行时改背景色：忽略（不影响玩法） */
    }
    this.levelNameText.text = level.name;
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
      if (this.levelScroll) {
        this.onLevelSelectUp(this.toDesign(x, y));
        return;
      }
      if (this.session.status === 'stroking') {
        this.session.endStroke();
        this.trail.end();
      }
    });
    this.platform.onResize(() => this.relayout());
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
      for (const target of this.endlessTargets) {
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
      for (const target of targets) {
        if (target.enabled() && hitTest(target.rect, x, y)) {
          target.onTap();
          return;
        }
      }
      // 在面板/菜单上但没点中按钮 → 吃掉这次指针，不让挥刀穿过去
      return;
    }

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
    const makePieceNode = (contours: ContourHalf, color: number): Container => {
      const node = new Container();
      const g = new Graphics();
      drawContours(g, contours.outer, contours.holes, color, bgColor);
      node.addChild(g);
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

      const stayingNode = makePieceNode(stayingContours, object.config.color);
      const fallingNode = makePieceNode(fallingContours, object.config.color);
      stayers.push(stayingNode);
      fallers.push({
        node: fallingNode,
        base: centroid(fallingContours.outer),
        bias: 0,
        sign: 1,
      });

      // emoji 归到较大的一块，作为该块容器的子节点 —— 自然继承掉落 / 果冻抖动
      // （镂空形状没有贴纸：贴纸会正好落在洞里，把「这是个环」盖没）
      if (object.config.emoji && object.baseContours.holes.length === 0) {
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

    const wob = FEEL.juice;
    const jellyAt = (t: number): number =>
      wob.wobbleAmplitude * Math.exp(-wob.wobbleDecay * t) * Math.sin(Math.PI * 2 * wob.wobbleFrequency * t);

    this.tweener.add(Theme.sizes.fallDuration, (p) => {
      const t = p * Theme.sizes.fallDuration;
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

  /** 清掉切开动画的碎块（保留主体容器） */
  private clearShapePieces(): void {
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

    const emotion: Emotion = success
      ? { tier: 'close', label: GameConfig.copy.clearTitle, color: Theme.emotion.close, distance: 0 }
      : emotionForRatio(ratio);
    this.resultText.text = `${ratio}%`;
    this.resultText.style.fill = emotion.color;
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
  private popIn(text: Text, peak: number, delay = 0): void {
    text.scale.set(0.01);
    this.tweener.add(0.5, (p) => {
      const q = Math.max(0, (p - delay) / (1 - delay));
      const amp = (peak - 1) / 0.1; // easeOutBack 天然过冲 ≈ 0.1，按 peak 放大
      const s = q <= 0 ? 0.01 : Math.max(0.01, 1 + (easeOutBack(q) - 1) * amp);
      text.scale.set(s);
    });
  }

  private restoreObject(): void {
    this.tweener.clear();
    this.clearShapePieces();
    this.originalShape.visible = true;
  }

  // ------------------------------------------------------------------ 场景

  private showScene(scene: SceneKind): void {
    this.scene = scene;
    this.menuLayer.visible = scene === 'menu';
    this.gameLayer.visible = scene === 'game';
    this.levelSelectLayer.visible = scene === 'levelselect';
    this.endlessLayer.visible = scene === 'endless';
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
    } else {
      this.closePanel();
      this.buildShape();
      this.refreshAll();
      this.refreshGuide();
      this.showLevelHints();
    }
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
      fontSize: 24,
      color: Theme.colors.textDark,
      bold: true,
      align: 'center',
      strokeColor: 0xffffff,
      strokeWidth: 6,
      wordWrapWidth: DESIGN_WIDTH - 120,
      lineHeight: 34,
    });
    text.x = centerX;
    text.y = bubbleY;
    bubble.addChild(text);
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
    this.itemButtons = {};
    this.itemLabels = {};
    this.countdownText = null;
    this.countdownPill = null;
    this.failRatioText = null;
    this.failEmotionText = null;
    this.failKnivesText = null;
    this.soundButton = null;
    this.musicButton = null;
  }

  /** 面板里的按钮：加到面板层 + 登记进命中表 */
  private addButton(button: ButtonHandle, onTap: () => void): void {
    this.panelLayer.addChild(button.container);
    this.panelTargets.push({ rect: button.rect, onTap, enabled: () => button.container.visible });
  }

  /** 主菜单里的按钮：加到菜单层 + 登记进命中表（不进这张表 = 点不动） */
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
    });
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
    this.panelLayer.addChild(makeCard(FAIL_CARD));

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
      const title = makeText(FEEL.timeout.title, {
        fontSize: 76,
        color: FEEL.timeout.color,
        bold: true,
        strokeColor: 0xffffff,
        strokeWidth: 6,
      });
      title.x = DESIGN_WIDTH / 2;
      title.y = FAIL_CARD.y + 118;
      this.panelLayer.addChild(title);

      this.failEmotionText = makeText(FEEL.timeout.label, {
        fontSize: 34,
        color: FEEL.timeout.color,
        bold: true,
      });
      this.failEmotionText.x = DESIGN_WIDTH / 2;
      this.failEmotionText.y = FAIL_CARD.y + 196;
      this.panelLayer.addChild(this.failEmotionText);

      // 超时没有「实际比例」（core 给的 ratio = 0）—— 面板上**不出现比例数字**
      this.failRatioText = null;
    } else {
      this.failRatioText = makeText('50%', {
        fontSize: 84,
        color: emotionForRatio(this.session.lastRatio).color,
        bold: true,
        strokeColor: 0xffffff,
        strokeWidth: 6,
      });
      this.failRatioText.x = DESIGN_WIDTH / 2;
      this.failRatioText.y = yRatio;
      this.panelLayer.addChild(this.failRatioText);

      const emotion = emotionForRatio(this.session.lastRatio);
      this.failEmotionText = makeText(emotion.label, { fontSize: 32, color: emotion.color, bold: true });
      this.failEmotionText.x = DESIGN_WIDTH / 2;
      this.failEmotionText.y = yEmotion;
      this.panelLayer.addChild(this.failEmotionText);
    }

    // 双切关：每个物体各偏了多少 —— 一眼看出差在哪个
    if (dual && objects) {
      const detail = makeText(this.describeObjectResults(objects), {
        fontSize: 24,
        color: Theme.colors.textDark,
        bold: true,
        wordWrapWidth: FAIL_CARD.w - 60,
      });
      detail.x = DESIGN_WIDTH / 2;
      detail.y = yDetail;
      this.panelLayer.addChild(detail);
    }

    // 连败保护：连续失败达到档位阈值时，提示换成温和 / 鼓励式文案（见 comfortCopy）
    const hint = makeText(this.comfortCopy() ?? GameConfig.copy.failHint, {
      fontSize: 26,
      color: Theme.colors.textMuted,
    });
    hint.x = DESIGN_WIDTH / 2;
    hint.y = yHint;
    this.panelLayer.addChild(hint);

    this.failKnivesText = makeText(`${GameConfig.copy.failRemain}3/3`, {
      fontSize: 28,
      color: Theme.colors.textDark,
    });
    this.failKnivesText.x = DESIGN_WIDTH / 2;
    this.failKnivesText.y = yKnives;
    this.panelLayer.addChild(this.failKnivesText);

    const itemY = FAIL_CARD.y + 348;
    const undoButton = makeButton({
      label: ITEM_META[ITEM_IDS.UNDO].icon,
      rect: { x: 236, y: itemY, w: 104, h: 104 },
      color: Theme.colors.secondary,
      fontSize: 48,
      radius: 26,
    });
    const recutButton = makeButton({
      label: ITEM_META[ITEM_IDS.RECUT].icon,
      rect: { x: 380, y: itemY, w: 104, h: 104 },
      color: Theme.colors.accent,
      fontSize: 48,
      radius: 26,
    });
    this.addButton(undoButton, () => this.session.useItem('undo'));
    this.addButton(recutButton, () => this.session.useItem('recut'));
    this.itemButtons = { undo: undoButton, recut: recutButton };

    const undoLabel = makeText(ITEM_META[ITEM_IDS.UNDO].label, { fontSize: 22, color: Theme.colors.textMuted });
    undoLabel.x = 288;
    undoLabel.y = itemY + 128;
    const recutLabel = makeText(ITEM_META[ITEM_IDS.RECUT].label, { fontSize: 22, color: Theme.colors.textMuted });
    recutLabel.x = 432;
    recutLabel.y = itemY + 128;
    this.panelLayer.addChild(undoLabel, recutLabel);
    this.itemLabels = { undo: undoLabel, recut: recutLabel };

    this.countdownPill = new Graphics();
    this.countdownPill
      .roundRect(DESIGN_WIDTH / 2 - 140, FAIL_CARD.y + 530, 280, 64, 32)
      .fill({ color: Theme.colors.primary, alpha: 0.9 });
    this.countdownText = makeText('⏱ 3', { fontSize: 28, color: 0xffffff, bold: true });
    this.countdownText.x = DESIGN_WIDTH / 2;
    this.countdownText.y = FAIL_CARD.y + 562;
    this.panelLayer.addChild(this.countdownPill, this.countdownText);

    const again = makeButton({
      label: GameConfig.copy.again,
      rect: { x: 170, y: FAIL_CARD.y + 600, w: 380, h: 96 },
      color: Theme.colors.primary,
      fontSize: 38,
    });
    this.addButton(again, () => this.continueFromFail());

    const restart = makeButton({
      label: GameConfig.copy.restart,
      rect: { x: 170, y: FAIL_CARD.y + 712, w: 380, h: 78 },
      color: Theme.colors.textMuted,
      fontSize: 32,
    });
    this.addButton(restart, () => this.session.restart());

    const backMenu = makeButton({
      label: '← 主菜单',
      rect: { x: 170, y: FAIL_CARD.y + 800, w: 380, h: 60 },
      color: Theme.colors.background,
      fontSize: 24,
      radius: 20,
    });
    this.addButton(backMenu, () => this.showScene('menu'));
  }

  private buildClearPanel(): void {
    this.panelLayer.addChild(makeCard(CLEAR_CARD));

    // 首刀即中（剩满刀）→ 庆祝强化：徽标 + 彩带 + 白闪（参数见 FEEL.celebration）
    const firstCut = this.session.knives.remaining >= this.session.knives.cap;

    const title = makeText(GameConfig.copy.clearTitle, {
      fontSize: 60,
      color: Theme.colors.accent,
      bold: true,
      strokeColor: 0xffffff,
      strokeWidth: 6,
    });
    title.x = DESIGN_WIDTH / 2;
    title.y = 348;
    this.panelLayer.addChild(title);
    this.popIn(title, FEEL.celebration.titleBounceScale);

    if (firstCut) {
      const badge = makeText(Copy.perfectFirstCut, {
        fontSize: 28,
        color: Theme.colors.primary,
        bold: true,
        strokeColor: 0xffffff,
        strokeWidth: 5,
      });
      badge.x = DESIGN_WIDTH / 2;
      badge.y = 400;
      this.panelLayer.addChild(badge);
      this.popIn(badge, 1.35, 0.18);
    }

    // ---- 星级（阶段 2 C1-render）：1~3 星逐颗弹入 ----
    // 星级口径走 core（starsForClear：一刀 3 星 / 两刀 2 星 / 三刀 1 星）
    const stars = starsForClear(this.runCuts, this.session.knives.cap);
    const starY = firstCut ? 466 : 452;
    for (let i = 0; i < 3; i += 1) {
      const earned = i < stars;
      const star = makeText(earned ? '★' : '☆', {
        fontSize: 58,
        color: earned ? Theme.colors.accent : Theme.colors.textMuted,
        bold: true,
        strokeColor: 0xffffff,
        strokeWidth: 4,
      });
      star.x = DESIGN_WIDTH / 2 + (i - 1) * 110;
      star.y = starY;
      this.panelLayer.addChild(star);
      if (earned) this.popIn(star, 1.3, 0.1 + i * 0.12);
      else star.alpha = 0.5;
    }

    const ratio = makeText('50%', {
      fontSize: 76,
      color: Theme.colors.primary,
      bold: true,
      strokeColor: 0xffffff,
      strokeWidth: 6,
    });
    ratio.x = DESIGN_WIDTH / 2;
    ratio.y = 545;
    this.panelLayer.addChild(ratio);
    this.popIn(ratio, 1.12, 0.08);

    // 剩余刀数 + 此前最佳成绩（「差 X%」——重玩目标：把 47% 磨到 50%）
    const last = this.host.getLastClear?.() ?? null;
    const endlessLevel = this.session.levelConfig.id.startsWith('endless-');
    const hintText = endlessLevel
      ? (() => {
          const record = this.host.getEndlessProgress?.();
          const best = record?.bestDiffPct ?? null;
          return best === null
            ? `剩 ${this.session.knives.remaining} ${GameConfig.copy.clearRemain} · 无尽首刀`
            : `剩 ${this.session.knives.remaining} ${GameConfig.copy.clearRemain} · 无尽最佳差 ${best}%`;
        })()
      : (() => {
          const prevBest =
            last && last.levelId === this.session.levelConfig.id ? last.prevBestDiffPct : null;
          return prevBest === null
            ? `剩 ${this.session.knives.remaining} ${GameConfig.copy.clearRemain} · 首次通关`
            : `剩 ${this.session.knives.remaining} ${GameConfig.copy.clearRemain} · 此前最佳差 ${prevBest}%`;
        })();
    const remain = makeText(hintText, {
      fontSize: 26,
      color: Theme.colors.textDark,
    });
    remain.x = DESIGN_WIDTH / 2;
    remain.y = 600;
    this.panelLayer.addChild(remain);

    // ---- 「下一关」/「下一章」/「回选关」（阶段 2 C1-render）----
    const next = this.nextLevelTarget();
    if (next) {
      const nextButton = makeButton({
        label: next.label,
        rect: { x: 170, y: 630, w: 380, h: 80 },
        color: Theme.colors.accent,
        fontSize: 34,
        textColor: Theme.colors.textDark,
      });
      this.addButton(nextButton, () => this.onNextLevelPressed(next));
    }

    const again = makeButton({
      label: GameConfig.copy.playAgain,
      rect: { x: 170, y: 720, w: 380, h: 96 },
      color: Theme.colors.primary,
      fontSize: 40,
    });
    this.addButton(again, () => this.session.restart());

    const backMenu = makeButton({
      label: '← 主菜单',
      rect: { x: 170, y: 826, w: 380, h: 60 },
      color: Theme.colors.background,
      fontSize: 24,
      radius: 20,
    });
    this.addButton(backMenu, () => this.showScene('menu'));

    if (firstCut || !FEEL.celebration.confettiFirstCutOnly) {
      this.confetti.spawn(DESIGN_WIDTH);
      this.flash();
    }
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
    host.startLevel(level);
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
    this.panelLayer.addChild(makeCard(OVER_CARD));

    const title = makeText(GameConfig.copy.gameOver, {
      fontSize: 60,
      color: Theme.emotion.wayOff,
      bold: true,
      strokeColor: 0xffffff,
      strokeWidth: 6,
    });
    title.x = DESIGN_WIDTH / 2;
    title.y = OVER_CARD.y + 100;
    this.panelLayer.addChild(title);

    const ratio = makeText(`${this.session.lastRatio}%`, {
      fontSize: 76,
      color: emotionForRatio(this.session.lastRatio).color,
      bold: true,
      strokeColor: 0xffffff,
      strokeWidth: 6,
    });
    ratio.x = DESIGN_WIDTH / 2;
    ratio.y = OVER_CARD.y + 200;
    this.panelLayer.addChild(ratio);

    // 连败保护：连续失败达到档位阈值时，收尾语换成更温和的安慰文案
    const msg = makeText(this.comfortCopy() ?? '差一点了，再来！', { fontSize: 30, color: Theme.colors.textDark });
    msg.x = DESIGN_WIDTH / 2;
    msg.y = OVER_CARD.y + 280;
    this.panelLayer.addChild(msg);

    const knives = makeText(`${GameConfig.copy.failRemain}0`, {
      fontSize: 26,
      color: Theme.colors.textMuted,
    });
    knives.x = DESIGN_WIDTH / 2;
    knives.y = OVER_CARD.y + 330;
    this.panelLayer.addChild(knives);

    const again = makeButton({
      label: GameConfig.copy.playAgain,
      rect: { x: 170, y: OVER_CARD.y + 390, w: 380, h: 96 },
      color: Theme.colors.primary,
      fontSize: 40,
    });
    this.addButton(again, () => this.session.restart());

    const ad = makeButton({
      label: GameConfig.copy.adRetry,
      rect: { x: 170, y: OVER_CARD.y + 496, w: 380, h: 78 },
      color: Theme.colors.accent,
      fontSize: 30,
    });
    this.addButton(ad, () => this.onRewardedAdPressed());

    const backMenu = makeButton({
      label: '← 主菜单',
      rect: { x: 170, y: OVER_CARD.y + 586, w: 380, h: 60 },
      color: Theme.colors.background,
      fontSize: 24,
      radius: 20,
    });
    this.addButton(backMenu, () => this.showScene('menu'));
  }

  private buildSettingsPanel(): void {
    this.panelLayer.addChild(makeCard(SETTINGS_CARD));

    const title = makeText(GameConfig.copy.settings, {
      fontSize: 46,
      color: Theme.colors.textDark,
      bold: true,
    });
    title.x = DESIGN_WIDTH / 2;
    title.y = SETTINGS_CARD.y + 90;
    this.panelLayer.addChild(title);

    const soundLabel = makeText('音效', { fontSize: 28, color: Theme.colors.textDark });
    soundLabel.anchor.set(0, 0.5);
    soundLabel.x = SETTINGS_CARD.x + 70;
    soundLabel.y = SETTINGS_CARD.y + 190;
    this.panelLayer.addChild(soundLabel);

    const musicLabel = makeText('音乐', { fontSize: 28, color: Theme.colors.textDark });
    musicLabel.anchor.set(0, 0.5);
    musicLabel.x = SETTINGS_CARD.x + 70;
    musicLabel.y = SETTINGS_CARD.y + 290;
    this.panelLayer.addChild(musicLabel);

    this.soundButton = makeButton({
      label: this.audio?.soundEnabled ? GameConfig.copy.soundOn : GameConfig.copy.soundOff,
      rect: { x: SETTINGS_CARD.x + 260, y: SETTINGS_CARD.y + 155, w: 190, h: 70 },
      color: this.audio?.soundEnabled ? Theme.colors.secondary : Theme.colors.textMuted,
      fontSize: 28,
      radius: 20,
    });
    this.musicButton = makeButton({
      label: this.audio?.musicEnabled ? GameConfig.copy.musicOn : GameConfig.copy.musicOff,
      rect: { x: SETTINGS_CARD.x + 260, y: SETTINGS_CARD.y + 255, w: 190, h: 70 },
      color: this.audio?.musicEnabled ? Theme.colors.secondary : Theme.colors.textMuted,
      fontSize: 28,
      radius: 20,
    });
    this.addButton(this.soundButton, () => this.toggleSound());
    this.addButton(this.musicButton, () => this.toggleMusic());

    const back = makeButton({
      label: GameConfig.copy.back,
      rect: { x: 170, y: SETTINGS_CARD.y + 360, w: 380, h: 76 },
      color: Theme.colors.primary,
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
      .fill({ color: Theme.colors.primary, alpha: 0.9 });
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

    const placeholder = makeText(Copy.adPlaceholder, { fontSize: 26, color: Theme.colors.textMuted });
    placeholder.x = DESIGN_WIDTH / 2;
    placeholder.y = 668;
    this.adLayer.addChild(placeholder);

    const countdown = makeText(`${Copy.adPlaying} ${seconds}`, {
      fontSize: 34,
      color: Theme.colors.textDark,
      bold: true,
    });
    countdown.x = DESIGN_WIDTH / 2;
    countdown.y = 736;
    this.adLayer.addChild(countdown);

    const skip = makeButton({
      label: `⏭ ${Copy.adSkip}`,
      rect: { x: 520, y: 100, w: 140, h: 64 },
      color: Theme.colors.textMuted,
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
    text.style.fill = urgent ? FEEL.timer.urgentColor : FEEL.timer.normalColor;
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
}