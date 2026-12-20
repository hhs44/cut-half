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
  ITEM_IDS,
  ITEM_META,
  Theme,
  emotionForRatio,
  type Emotion,
  type GameSession,
  type ItemId,
  type Pt,
  type StrokeEvaluation,
} from '../core';
import type { Platform } from '../platform/types';
import { Tweener } from './tweener';
import { hitTest, makeButton, makeCard, makeText, type ButtonHandle, type Rect } from './widgets';
import { BladeTrail } from './BladeTrail';
import { AudioManager } from './audio';

const TOP_BAR_Y = 64;
const RESULT_TEXT_Y = 620;

const MENU_START_RECT: Rect = { x: 210, y: 760, w: 300, h: 104 };
const MENU_SETTINGS_RECT: Rect = { x: 210, y: 888, w: 300, h: 84 };

const SETTINGS_CARD: Rect = { x: 110, y: 420, w: 500, h: 440 };
const FAIL_CARD: Rect = { x: 60, y: 250, w: 600, h: 810 };
const CLEAR_CARD: Rect = { x: 60, y: 370, w: 600, h: 470 };
const OVER_CARD: Rect = { x: 60, y: 330, w: 600, h: 570 };

type PanelKind = 'none' | 'fail' | 'clear' | 'gameover' | 'settings';
type SceneKind = 'menu' | 'game';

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
}

export class GameRenderer {
  private readonly platform: Platform;
  private readonly session: GameSession;
  private readonly renderer: WebGLRenderer;
  private readonly stage = new Container();
  private readonly tweener = new Tweener();
  private readonly audio?: AudioManager;
  private readonly onGuideDone?: () => void;

  // 场景与图层
  private readonly menuLayer = new Container();
  private readonly gameLayer = new Container();
  private readonly shapeLayer = new Container();
  private readonly originalShape = new Container();
  private readonly trailLayer = new Container();
  private readonly panelLayer = new Container();

  private readonly trail = new BladeTrail();
  private trailGfx = new Graphics();

  // 菜单
  private menuTitle!: Text;
  private menuSlogan!: Text;
  private startButton!: ButtonHandle;
  private settingsButton!: ButtonHandle;

  // 游戏 HUD
  private levelNameText!: Text;
  private knivesText!: Text;
  private guideText!: Text;
  private resultText!: Text;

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
    this.stage.addChild(this.gameLayer, this.menuLayer);
    this.gameLayer.addChild(this.shapeLayer, this.trailLayer, this.panelLayer);
    this.shapeLayer.addChild(this.originalShape);
    this.trailLayer.addChild(this.trailGfx);

    this.buildMenu();
    this.buildGameHud();
    this.buildShape();
    this.showScene('menu');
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

    // 可切区提示
    const hint = new Graphics();
    hint.rect(shape.x, shape.y, shape.width, 6).fill({ color: 0xffffff, alpha: 0.3 });
    hint.rect(shape.x, shape.y + shape.height - 6, shape.width, 6).fill({ color: 0xffffff, alpha: 0.3 });
    this.originalShape.addChild(hint);
  }

  private buildShape(): void {
    // 保留可切区提示，重建主体
    const shape = this.session.levelConfig.shape;
    this.originalShape.removeChildren();
    const g = new Graphics();
    g.roundRect(shape.x, shape.y, shape.width, shape.height, shape.cornerRadius ?? 24);
    g.fill({ color: shape.color });
    g.roundRect(shape.x, shape.y, shape.width, shape.height, shape.cornerRadius ?? 24);
    g.stroke({ width: 2, color: 0x000000, alpha: 0.12 });
    this.originalShape.addChild(g);

    const hint = new Graphics();
    hint.rect(shape.x, shape.y, shape.width, 6).fill({ color: 0xffffff, alpha: 0.3 });
    hint.rect(shape.x, shape.y + shape.height - 6, shape.width, 6).fill({ color: 0xffffff, alpha: 0.3 });
    this.originalShape.addChild(hint);

    if (shape.emoji) {
      const emoji = makeText(shape.emoji, { fontSize: Math.round(shape.height * 0.42) });
      emoji.x = shape.x + shape.width / 2;
      emoji.y = shape.y + shape.height / 2;
      this.originalShape.addChild(emoji);
    }
    this.originalShape.visible = true;
  }

  // ------------------------------------------------------------------ 事件

  private bindSession(): void {
    const e = this.session.events;

    e.on('game:stroke-ended', ({ result }) => this.onStrokeEnded(result));
    e.on('game:cut-result', ({ ratio, success }) => this.onCutResult(ratio, success));
    e.on('game:level-cleared', () => {
      this.openPanel('clear');
      this.audio?.sfx('perfect');
    });
    e.on('game:failed', () => {
      this.openPanel('fail');
      this.startCountdownTimer();
      this.audio?.sfx('fail');
    });
    e.on('game:game-over', () => this.openPanel('gameover'));
    e.on('game:restarted', () => this.restartScene());
    e.on('game:undo', () => this.restoreObject());
    e.on('item:availability', (a) => this.refreshItems(a));
    e.on('item:countdown-tick', ({ remaining }) => {
      this.refreshCountdown(remaining);
      if (remaining > 0) this.audio?.sfx('tick');
    });
    e.on('item:countdown-expired', ({ outcome }) => this.onCountdownExpired(outcome));
    e.on('item:used', () => {
      this.closePanel();
      this.refreshAll();
    });
  }

  private bindInput(): void {
    this.platform.onTouchStart((x, y) => this.onPointerDown(x, y));
    this.platform.onTouchMove((x, y) => this.onPointerMove(x, y));
    this.platform.onTouchEnd(() => {
      this.dragging = false;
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
      if (!this.guideDone && this.guideShown) {
        this.guideText.text = GameConfig.guide.dragging;
      }
    }
  }

  private onPointerMove(clientX: number, clientY: number): void {
    if (!this.dragging) return;
    const { x, y } = this.toDesign(clientX, clientY);
    this.session.addStrokePoint(x, y);
    this.trail.push(x, y);
  }

  private onStartPressed(): void {
    this.audio?.unlock();
    this.session.restart();
    this.showScene('game');
    this.audio?.startBgm();
  }

  // ------------------------------------------------------------------ 一刀

  private onStrokeEnded(result: StrokeEvaluation): void {
    this.trail.end();

    if (result.kind !== 'cut') {
      // 误触 / 没划到：不出刀（防误触机制）
      return;
    }

    this.audio?.sfx('knife');
    this.playSplitAnimation(result);
  }

  /** 沿拟合直线分离 + 远离重心的一侧掉落 */
  private playSplitAnimation(result: Extract<StrokeEvaluation, { kind: 'cut' }>): void {
    const shape = this.session.levelConfig.shape;
    const { polygonA, polygonB } = result;
    const { falling, staying } = fartherPolygon(polygonA, polygonB, {
      x: shape.x + shape.width / 2,
      y: shape.y + shape.height / 2,
    });

    const drawPiece = (poly: Pt[], color: number, alpha = 1): Graphics => {
      const g = new Graphics();
      if (poly.length < 3) return g;
      g.moveTo(poly[0].x, poly[0].y);
      for (let i = 1; i < poly.length; i += 1) g.lineTo(poly[i].x, poly[i].y);
      g.closePath();
      g.fill({ color, alpha });
      g.stroke({ width: 2, color: 0x000000, alpha: 0.12 });
      return g;
    };

    const stayingPiece = drawPiece(staying, shape.color);
    const fallingPiece = drawPiece(falling, shape.color);
    this.shapeLayer.addChild(stayingPiece, fallingPiece);
    this.originalShape.visible = false;

    // emoji 归到较大的一块
    const area = (p: Pt[]) =>
      Math.abs(
        p.reduce((s, q, i) => {
          const r = p[(i + 1) % p.length];
          return s + q.x * r.y - r.x * q.y;
        }, 0),
      );
    let emoji: Text | null = null;
    let emojiBase = { x: 0, y: 0 };
    if (shape.emoji) {
      const toFalling = area(falling) >= area(staying);
      const host = toFalling ? falling : staying;
      if (host.length >= 3) {
        const cx = host.reduce((s, p) => s + p.x, 0) / host.length;
        const cy = host.reduce((s, p) => s + p.y, 0) / host.length;
        emoji = makeText(shape.emoji, { fontSize: Math.round(shape.height * 0.42) });
        emojiBase = { x: cx, y: cy };
        emoji.x = cx;
        emoji.y = cy;
        this.shapeLayer.addChild(emoji);
        if (!toFalling) (emoji as Text & { _stays?: boolean })._stays = true;
      }
    }

    // 掉落方向：远离重心的法向 + 重力
    const gravity = Theme.sizes.fallGravity;
    const awayX = fallingPiece.x;
    void awayX;
    const fallDx = (() => {
      const fc = falling.reduce((s, p) => s + p.x, 0) / Math.max(1, falling.length);
      const sc = staying.reduce((s, p) => s + p.x, 0) / Math.max(1, staying.length);
      return fc - sc;
    })();
    const fallDy = (() => {
      const fc = falling.reduce((s, p) => s + p.y, 0) / Math.max(1, falling.length);
      const sc = staying.reduce((s, p) => s + p.y, 0) / Math.max(1, staying.length);
      return fc - sc;
    })();
    const horizontalBias = Math.max(-1, Math.min(1, fallDx / Math.max(1, Math.abs(fallDx) + Math.abs(fallDy))));
    const verticalSign = fallDy >= 0 ? 1 : -1;

    this.tweener.add(Theme.sizes.fallDuration, (p) => {
      const t = p * Theme.sizes.fallDuration;
      const fall = 0.5 * gravity * t * t * verticalSign;
      const drift = horizontalBias * 120 * p;
      fallingPiece.x = drift;
      fallingPiece.y = fall;
      fallingPiece.rotation = horizontalBias * 0.9 * p;
      if (emoji && !(emoji as Text & { _stays?: boolean })._stays) {
        emoji.x = emojiBase.x + drift;
        emoji.y = emojiBase.y + fall;
      }
      if (p > 0.45) fallingPiece.alpha = 1 - (p - 0.45) / 0.55;
      if (p > 0.45 && emoji && !(emoji as Text & { _stays?: boolean })._stays) {
        emoji.alpha = fallingPiece.alpha;
      }
    }, () => {
      this.shapeLayer.removeChildren();
      this.shapeLayer.addChild(this.originalShape);
      this.originalShape.visible = false;
      // 动画结束 → 正式判定（PRD 2.2：判定时机在掉落动画结束后）
      this.session.commitCut();
    });
  }

  private onCutResult(ratio: number, success: boolean): void {
    const emotion: Emotion = success
      ? { tier: 'close', label: GameConfig.copy.clearTitle, color: Theme.emotion.close, distance: 0 }
      : emotionForRatio(ratio);
    this.resultText.text = `${ratio}%`;
    this.resultText.style.fill = emotion.color;
    this.resultText.visible = true;
    this.resultText.alpha = 1;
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

  private restoreObject(): void {
    this.tweener.clear();
    this.shapeLayer.removeChildren();
    this.shapeLayer.addChild(this.originalShape);
    this.originalShape.visible = true;
  }

  // ------------------------------------------------------------------ 场景

  private showScene(scene: SceneKind): void {
    this.scene = scene;
    this.menuLayer.visible = scene === 'menu';
    this.gameLayer.visible = scene === 'game';
    if (scene === 'menu') {
      this.closePanel();
      this.trail.clear();
    } else {
      this.closePanel();
      this.buildShape();
      this.refreshAll();
      this.refreshGuide();
    }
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

  private restartScene(): void {
    this.closePanel();
    this.tweener.clear();
    this.restoreObject();
    this.trail.clear();
    this.refreshAll();
    this.refreshGuide();
  }

  // ------------------------------------------------------------------ 面板

  private openPanel(kind: PanelKind): void {
    this.closePanel();
    this.panel = kind;
    this.panelLayer.visible = true;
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
  private addMenuButton(button: ButtonHandle, onTap: () => void): void {
    this.menuLayer.addChild(button.container);
    this.menuTargets.push({ rect: button.rect, onTap, enabled: () => button.container.visible });
  }

  private buildFailPanel(): void {
    this.panelLayer.addChild(makeCard(FAIL_CARD));

    this.failRatioText = makeText('50%', {
      fontSize: 84,
      color: emotionForRatio(this.session.lastRatio).color,
      bold: true,
      strokeColor: 0xffffff,
      strokeWidth: 6,
    });
    this.failRatioText.x = DESIGN_WIDTH / 2;
    this.failRatioText.y = FAIL_CARD.y + 120;
    this.panelLayer.addChild(this.failRatioText);

    const emotion = emotionForRatio(this.session.lastRatio);
    this.failEmotionText = makeText(emotion.label, { fontSize: 32, color: emotion.color, bold: true });
    this.failEmotionText.x = DESIGN_WIDTH / 2;
    this.failEmotionText.y = FAIL_CARD.y + 200;
    this.panelLayer.addChild(this.failEmotionText);

    const hint = makeText(GameConfig.copy.failHint, { fontSize: 26, color: Theme.colors.textMuted });
    hint.x = DESIGN_WIDTH / 2;
    hint.y = FAIL_CARD.y + 260;
    this.panelLayer.addChild(hint);

    this.failKnivesText = makeText(`${GameConfig.copy.failRemain}3/3`, {
      fontSize: 28,
      color: Theme.colors.textDark,
    });
    this.failKnivesText.x = DESIGN_WIDTH / 2;
    this.failKnivesText.y = FAIL_CARD.y + 305;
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

    const title = makeText(GameConfig.copy.clearTitle, {
      fontSize: 68,
      color: Theme.colors.accent,
      bold: true,
      strokeColor: 0xffffff,
      strokeWidth: 6,
    });
    title.x = DESIGN_WIDTH / 2;
    title.y = CLEAR_CARD.y + 110;
    this.panelLayer.addChild(title);

    const ratio = makeText('50%', {
      fontSize: 88,
      color: Theme.colors.primary,
      bold: true,
      strokeColor: 0xffffff,
      strokeWidth: 6,
    });
    ratio.x = DESIGN_WIDTH / 2;
    ratio.y = CLEAR_CARD.y + 220;
    this.panelLayer.addChild(ratio);

    const remain = makeText(`剩 ${this.session.knives.remaining} ${GameConfig.copy.clearRemain}`, {
      fontSize: 30,
      color: Theme.colors.textDark,
    });
    remain.x = DESIGN_WIDTH / 2;
    remain.y = CLEAR_CARD.y + 300;
    this.panelLayer.addChild(remain);

    const again = makeButton({
      label: GameConfig.copy.playAgain,
      rect: { x: 170, y: CLEAR_CARD.y + 350, w: 380, h: 96 },
      color: Theme.colors.primary,
      fontSize: 40,
    });
    this.addButton(again, () => this.session.restart());

    const backMenu = makeButton({
      label: '← 主菜单',
      rect: { x: 170, y: CLEAR_CARD.y + 456, w: 380, h: 60 },
      color: Theme.colors.background,
      fontSize: 24,
      radius: 20,
    });
    this.addButton(backMenu, () => this.showScene('menu'));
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

    const msg = makeText('差一点了，再来！', { fontSize: 30, color: Theme.colors.textDark });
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

  private onRewardedAdPressed(): void {
    // 阶段 1：没有 AppID，激励视频不可用 —— 明确提示，不假装成功
    if (this.failKnivesText) this.failKnivesText.text = '激励视频需要 AppID（未验证）';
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

  /** 自动化用：跳过主菜单直接开局 */
  simulateStartForTest(): void {
    this.onStartPressed();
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
      if (this.session.status === 'stroking') {
        this.session.endStroke();
        this.trail.end();
      }
    }
  }
}
