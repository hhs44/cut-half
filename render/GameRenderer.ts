/**
 * PixiJS v8 渲染层。
 *
 * 原则（DESIGN 第四节「逻辑层与渲染层分离」）：
 *   - **渲染层不写任何判定逻辑**：比例、命中与否、刀数、道具可用性一律来自 `core/`；
 *   - 渲染层只做三件事：画、把玩家的手势翻译成 core 的调用、订阅 core 的事件更新画面；
 *   - 触摸用平台层的原始坐标自己命中测试 —— 不依赖 Pixi 的事件系统
 *     （Pixi v8 的 EventSystem 依赖 `document`，tt 容器里没有）。
 */

import { Container, Graphics, Text, WebGLRenderer } from 'pixi.js';
import {
  CLEAR_COPY,
  DESIGN_HEIGHT,
  DESIGN_WIDTH,
  GameConfig,
  ITEM_IDS,
  ITEM_META,
  Theme,
  emotionForRatio,
  type GameSession,
  type ItemId,
} from '../core';
import type { Platform } from '../platform/types';
import { Tweener } from './tweener';
import { hitTest, makeButton, makeCard, makeText, type ButtonHandle, type Rect } from './widgets';

const TOP_BAR_Y = 64;
const RATIO_Y = 196;
const CUT_BUTTON_RECT: Rect = { x: 190, y: 1130, w: 340, h: 112 };

const FAIL_CARD: Rect = { x: 60, y: 250, w: 600, h: 810 };
const CLEAR_CARD: Rect = { x: 60, y: 370, w: 600, h: 470 };
const OVER_CARD: Rect = { x: 60, y: 330, w: 600, h: 570 };

type PanelKind = 'none' | 'fail' | 'clear' | 'gameover';

interface HitTarget {
  rect: Rect;
  onTap: () => void;
  enabled: () => boolean;
}

export class GameRenderer {
  private readonly platform: Platform;
  private readonly session: GameSession;
  private readonly renderer: WebGLRenderer;
  private readonly stage = new Container();
  private readonly tweener = new Tweener();

  // 场景节点
  private readonly shapeLayer = new Container();
  private readonly originalShape = new Container();
  private readonly cutLineLayer = new Container();
  private readonly panelLayer = new Container();
  private readonly flashLayer = new Container();

  private levelNameText!: Text;
  private knivesText!: Text;
  private ratioText!: Text;
  private ratioBadge!: Text;
  private ratioBadgeBg!: Graphics;
  private cutLineBar!: Graphics;
  private cutButton!: ButtonHandle;
  private guideText!: Text;

  private panel: PanelKind = 'none';
  private readonly hitTargets: HitTarget[] = [];
  private itemButtons: Partial<Record<ItemId, ButtonHandle>> = {};
  private itemLabels: Partial<Record<ItemId, Text>> = {};
  private countdownText: Text | null = null;
  private countdownPill: Graphics | null = null;
  private failRatioText: Text | null = null;
  private failEmotionText: Text | null = null;
  private failKnivesText: Text | null = null;

  private dragging = false;
  private rafId = 0;
  private watchdogId: number | null = null;
  private lastFrame = 0;
  private countdownTimer: number | null = null;
  private guideTimer: number | null = null;
  private guideDragged = false;
  private destroyed = false;

  private constructor(platform: Platform, session: GameSession, renderer: WebGLRenderer) {
    this.platform = platform;
    this.session = session;
    this.renderer = renderer;
  }

  /** 创建渲染器（异步：WebGL 初始化） */
  static async create(
    platform: Platform,
    session: GameSession,
    options: { manageImports?: boolean } = {},
  ): Promise<GameRenderer> {
    // 顺序很重要：先拿到「上屏 canvas」，再让 Pixi 创建任何离屏 canvas
    const canvas = platform.createCanvas();
    const screen = platform.screen;
    const canvasW = Math.round(screen.width * screen.pixelRatio);
    const canvasH = Math.round(screen.height * screen.pixelRatio);

    if (typeof canvas.getContext !== 'function') {
      throw new Error(
        `平台层返回的 canvas 不支持 getContext（kind=${platform.kind}）—— 无法创建 WebGL 渲染器`,
      );
    }

    const initOptions = {
      canvas: canvas as unknown as HTMLCanvasElement,
      width: canvasW,
      height: canvasH,
      resolution: 1,
      antialias: true,
      autoDensity: false,
      background: session.levelConfig.background,
      // manageImports:false → 跳过 Pixi 的「运行期环境自动探测」。
      // 那条路径靠动态 import 加载环境扩展，是 dev 与 build 唯一的结构性差异，
      // 也是「本地好好的、构建产物起不来」这类问题的温床
      //（阶段 0 的 gh-pages P0）。入口文件已经静态 import 了对应的环境包。
      ...(options.manageImports === false ? { manageImports: false } : {}),
    };

    const renderer = new WebGLRenderer();
    try {
      await renderer.init(initOptions);
    } catch (firstError) {
      // 兜底：环境扩展（browserAll 等）没加载全时，初始化会以各种姿势失败。
      // 系统注册表在主 barrel 里是静态注册的，所以关掉 import 管理再试一次。
      if (initOptions.manageImports === false) throw firstError;
      console.warn('[GameRenderer] 渲染器初始化失败，跳过扩展导入重试一次：', firstError);
      try {
        renderer.destroy(true);
      } catch {
        /* 忽略销毁失败 */
      }
      const retry = new WebGLRenderer();
      await retry.init({ ...initOptions, manageImports: false });
      return finish(retry);
    }
    return finish(renderer);

    function finish(r: WebGLRenderer): GameRenderer {
      // 我们用自己的触摸处理（平台层回调），Pixi 的 EventSystem 在 tt 容器里
      // 会对着没有 style 对象的 canvas 写 cursor 而崩 —— 直接关掉。
      // （浏览器里也不需要它。）
      try {
        (r.events as unknown as { setTargetElement: (el: unknown) => void }).setTargetElement(null);
      } catch {
        /* 某些渲染器没有 events，忽略 */
      }

      const view = new GameRenderer(platform, session, r);
      view.build();
      view.bindSession();
      view.bindInput();
      view.relayout();
      view.start();
      return view;
    }
  }

  // ------------------------------------------------------------------ 构建

  private build(): void {
    this.stage.addChild(this.shapeLayer, this.cutLineLayer, this.flashLayer, this.panelLayer);
    this.shapeLayer.addChild(this.originalShape);

    // 顶部栏：关卡名 + 剩余刀数
    this.levelNameText = makeText(this.session.levelConfig.name, {
      fontSize: 30,
      color: Theme.colors.textDark,
      bold: true,
      align: 'left',
    });
    this.levelNameText.anchor.set(0, 0.5);
    this.levelNameText.x = 40;
    this.levelNameText.y = TOP_BAR_Y;
    this.stage.addChild(this.levelNameText);

    this.knivesText = makeText('', {
      fontSize: 30,
      color: Theme.colors.textDark,
      bold: true,
      align: 'right',
    });
    this.knivesText.anchor.set(1, 0.5);
    this.knivesText.x = DESIGN_WIDTH - 40;
    this.knivesText.y = TOP_BAR_Y;
    this.stage.addChild(this.knivesText);

    // 实时百分比（PRD 2.2 拖动时实时显示）
    this.ratioText = makeText('100%', {
      fontSize: 76,
      color: Theme.colors.primary,
      bold: true,
      strokeColor: 0xffffff,
      strokeWidth: 6,
    });
    this.ratioText.x = DESIGN_WIDTH / 2;
    this.ratioText.y = RATIO_Y;
    this.stage.addChild(this.ratioText);

    // 首次进入关卡的引导语（PRD 6.5）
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
    this.stage.addChild(this.guideText);

    this.buildShape();
    this.buildCutLine();
    this.buildCutButton();
    this.refreshAll();

    // 3 秒后自动消失
    this.guideTimer = this.platform.setTimeout(() => {
      this.guideTimer = null;
      this.guideText.visible = false;
    }, 3000);
  }

  private buildShape(): void {
    this.originalShape.removeChildren();
    const shape = this.session.levelConfig.shape;

    const g = new Graphics();
    g.roundRect(shape.x, shape.y, shape.width, shape.height, shape.cornerRadius ?? 24);
    g.fill({ color: shape.color });
    g.roundRect(shape.x, shape.y, shape.width, shape.height, shape.cornerRadius ?? 24);
    g.stroke({ width: 2, color: 0x000000, alpha: 0.12 });
    this.originalShape.addChild(g);

    // 可切区提示：顶部 / 底部边缘微高亮（PRD 2.2）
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
  }

  /** 切割线只创建一次，之后只改位置（避免拖动时反复重建 Text） */
  private buildCutLine(): void {
    this.cutLineLayer.removeChildren();
    const shape = this.session.levelConfig.shape;
    const left = shape.x - 24;
    const right = shape.x + shape.width + 24;
    const w = right - left;
    const t = Theme.sizes.cutLineThickness;

    this.cutLineBar = new Graphics();
    // 发光（最宽、白、半透明）
    this.cutLineBar.rect(left, -t, w, t * 2).fill({ color: Theme.colors.cutLine, alpha: 0.25 });
    // 1px 半透明黑色描边（保证浅色物体上也看得见）
    this.cutLineBar.rect(left, -t - 1, w, t * 2 + 2).fill({ color: Theme.colors.cutLineShadow, alpha: 0.3 });
    // 主体亮白线 3-4px
    this.cutLineBar.rect(left, -t / 2, w, t).fill({ color: Theme.colors.cutLine, alpha: 1 });
    // 中心高亮 1px
    this.cutLineBar.rect(left, -0.5, w, 1).fill({ color: 0xffffff, alpha: 1 });
    this.cutLineBar.y = this.session.cutY;
    this.cutLineLayer.addChild(this.cutLineBar);

    this.ratioBadgeBg = new Graphics();
    this.ratioBadgeBg.roundRect(right - 96, -26, 96, 52, 26).fill({
      color: Theme.colors.primary,
      alpha: 0.95,
    });
    this.ratioBadgeBg.y = this.session.cutY;
    this.cutLineLayer.addChild(this.ratioBadgeBg);

    this.ratioBadge = makeText(`${this.session.ratio}%`, { fontSize: 28, color: 0xffffff, bold: true });
    this.ratioBadge.x = right - 48;
    this.ratioBadge.y = this.session.cutY;
    this.cutLineLayer.addChild(this.ratioBadge);
  }

  private buildCutButton(): void {
    this.cutButton = makeButton({
      label: GameConfig.copy.cut,
      rect: CUT_BUTTON_RECT,
      color: Theme.colors.primary,
      fontSize: 46,
      onTap: () => this.onCutPressed(),
    });
    this.stage.addChild(this.cutButton.container);
  }

  // ------------------------------------------------------------------ 事件

  private bindSession(): void {
    const e = this.session.events;

    e.on('game:cutline-changed', () => this.refreshCutLine());
    e.on('game:cut-started', ({ ratio }) => this.playCutAnimation(ratio));
    e.on('game:cut-result', ({ ratio, success }) => {
      this.showResult(ratio, success);
      this.guideText.visible = false;
      this.refreshAll();
    });
    e.on('game:level-cleared', () => this.openPanel('clear'));
    e.on('game:failed', () => {
      this.openPanel('fail');
      this.startCountdownTimer();
    });
    e.on('game:game-over', () => this.openPanel('gameover'));
    e.on('game:restarted', () => this.restartScene());
    e.on('item:availability', (a) => this.refreshItems(a));
    e.on('item:countdown-tick', ({ remaining }) => this.refreshCountdown(remaining));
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
    });
    this.platform.onResize(() => this.relayout());
  }

  // ------------------------------------------------------------------ 输入

  /** 逻辑像素 → 设计稿坐标 */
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
    const { x, y } = this.toDesign(clientX, clientY);

    if (this.panel !== 'none') {
      for (const target of this.hitTargets) {
        if (target.enabled() && hitTest(target.rect, x, y)) {
          target.onTap();
          return;
        }
      }
      return;
    }

    // 切按钮
    if (hitTest(CUT_BUTTON_RECT, x, y)) {
      this.onCutPressed();
      return;
    }

    // 切割线拖动
    if (this.session.status !== 'playing') return;
    const shape = this.session.levelConfig.shape;
    const band = Theme.sizes.cutLineGrabBand / 2;
    const onLine = Math.abs(y - this.session.cutY) <= band;
    const inX = x >= shape.x - 40 && x <= shape.x + shape.width + 40;
    if (onLine && inX) {
      this.dragging = true;
      this.onGuideDragged();
      this.session.setCutY(y);
    }
  }

  private onPointerMove(clientX: number, clientY: number): void {
    if (!this.dragging) return;
    const { y } = this.toDesign(clientX, clientY);
    this.session.setCutY(y);
  }

  /** 第一次拖动时，引导语从「切到中间试试～」变成「拖动到这里试试」（PRD 6.5） */
  private onGuideDragged(): void {
    if (this.guideDragged) return;
    this.guideDragged = true;
    this.guideText.text = GameConfig.guide.dragging;
  }

  private onCutPressed(): void {
    if (this.session.status !== 'playing') return;
    this.session.requestCut();
  }

  // ------------------------------------------------------------------ 动画

  private playCutAnimation(ratio: number): void {
    void ratio;
    const shape = this.session.levelConfig.shape;
    const cutY = this.session.cutY;

    // 刀光划过（0.2s）
    const flash = new Graphics();
    flash.rect(shape.x - 40, cutY - 6, shape.width + 80, 12).fill({ color: 0xffffff, alpha: 1 });
    flash.rect(shape.x - 40, cutY - 18, shape.width + 80, 36).fill({ color: 0xffffff, alpha: 0.25 });
    flash.pivot.x = shape.x + shape.width / 2;
    this.flashLayer.addChild(flash);

    this.tweener.add(
      Theme.sizes.knifeFlashDuration,
      (p) => {
        flash.scale.x = 0.15 + p * 0.85;
        flash.alpha = 1 - p * 0.5;
      },
      () => {
        this.flashLayer.removeChild(flash);
        flash.destroy();
        this.startFall(cutY);
      },
    );
  }

  /** 物体从切割线分离，下方部分受重力掉落（0.5s） */
  private startFall(cutY: number): void {
    const shape = this.session.levelConfig.shape;
    const topH = Math.max(0, cutY - shape.y);
    const bottomH = Math.max(0, shape.y + shape.height - cutY);

    const drawPiece = (y: number, h: number, color: number): Graphics => {
      const g = new Graphics();
      g.roundRect(shape.x, y, shape.width, h, shape.cornerRadius ?? 24).fill({ color });
      g.roundRect(shape.x, y, shape.width, h, shape.cornerRadius ?? 24).stroke({
        width: 2,
        color: 0x000000,
        alpha: 0.12,
      });
      return g;
    };

    const topPiece = drawPiece(shape.y, topH, shape.color);
    const bottomPiece = drawPiece(cutY, bottomH, shape.color);
    this.shapeLayer.addChild(topPiece, bottomPiece);
    this.originalShape.visible = false;

    // emoji 归到较大的那一块。
    // 注意：**不能把 Text 挂到 Graphics 上**（Pixi v8 里 Graphics 不允许有子节点），
    // 所以 emoji 是 shapeLayer 的兄弟节点，掉落时手动同步 y。
    let emoji: Text | null = null;
    let emojiBaseY = 0;
    if (shape.emoji) {
      const toBottom = bottomH >= topH;
      emoji = makeText(shape.emoji, { fontSize: Math.round(shape.height * 0.42) });
      emojiBaseY = (toBottom ? cutY : shape.y) + (toBottom ? bottomH : topH) / 2;
      emoji.x = shape.x + shape.width / 2;
      emoji.y = emojiBaseY;
      this.shapeLayer.addChild(emoji);
    }

    const g = Theme.sizes.fallGravity;
    this.tweener.add(Theme.sizes.fallDuration, (p) => {
      const t = p * Theme.sizes.fallDuration;
      const fall = 0.5 * g * t * t;
      bottomPiece.y = fall;
      if (emoji && emojiBaseY > cutY) emoji.y = emojiBaseY + fall;
      if (p > 0.5) {
        bottomPiece.alpha = 1 - (p - 0.5) / 0.5;
        if (emoji && emojiBaseY > cutY) emoji.alpha = bottomPiece.alpha;
      }
    }, () => {
      this.shapeLayer.removeChild(topPiece, bottomPiece);
      if (emoji) this.shapeLayer.removeChild(emoji);
      topPiece.destroy();
      bottomPiece.destroy();
      emoji?.destroy();
      this.originalShape.visible = true;
      // 动画结束 → 正式判定（PRD 2.3：判定时机在掉落动画结束后）
      this.session.commitCut();
    });
  }

  // ------------------------------------------------------------------ 面板

  private openPanel(kind: PanelKind): void {
    this.closePanel();
    this.panel = kind;
    this.panelLayer.visible = true;
    if (kind === 'fail') this.buildFailPanel();
    else if (kind === 'clear') this.buildClearPanel();
    else if (kind === 'gameover') this.buildGameOverPanel();
    this.refreshAll();
  }

  private closePanel(): void {
    this.panel = 'none';
    this.cutButton.container.visible = true;
    this.panelLayer.visible = false;
    this.panelLayer.removeChildren();
    this.hitTargets.length = 0;
    this.itemButtons = {};
    this.itemLabels = {};
    this.countdownText = null;
    this.countdownPill = null;
    this.failRatioText = null;
    this.failEmotionText = null;
    this.failKnivesText = null;
  }

  private addButton(button: ButtonHandle, onTap: () => void): void {
    this.panelLayer.addChild(button.container);
    this.hitTargets.push({ rect: button.rect, onTap, enabled: () => button.container.visible });
  }

  private buildFailPanel(): void {
    const card = makeCard(FAIL_CARD);
    this.panelLayer.addChild(card);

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
    this.failEmotionText = makeText(emotion.label, {
      fontSize: 32,
      color: emotion.color,
      bold: true,
    });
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

    // 道具栏：↩️ 撤销 / 🔪 再切一刀
    const itemY = FAIL_CARD.y + 348;
    const undoButton = makeButton({
      label: '↩️',
      rect: { x: 236, y: itemY, w: 104, h: 104 },
      color: Theme.colors.secondary,
      fontSize: 48,
      radius: 26,
      onTap: () => this.onItemPressed('undo'),
    });
    const recutButton = makeButton({
      label: '🔪',
      rect: { x: 380, y: itemY, w: 104, h: 104 },
      color: Theme.colors.accent,
      fontSize: 48,
      radius: 26,
      onTap: () => this.onItemPressed('recut'),
    });
    this.addButton(undoButton, () => this.onItemPressed('undo'));
    this.addButton(recutButton, () => this.onItemPressed('recut'));
    this.itemButtons = { undo: undoButton, recut: recutButton };

    const undoLabel = makeText(ITEM_META[ITEM_IDS.UNDO].label, {
      fontSize: 22,
      color: Theme.colors.textMuted,
    });
    undoLabel.x = 288;
    undoLabel.y = itemY + 128;
    const recutLabel = makeText(ITEM_META[ITEM_IDS.RECUT].label, {
      fontSize: 22,
      color: Theme.colors.textMuted,
    });
    recutLabel.x = 432;
    recutLabel.y = itemY + 128;
    this.panelLayer.addChild(undoLabel, recutLabel);
    this.itemLabels = { undo: undoLabel, recut: recutLabel };

    // 倒计时胶囊
    this.countdownPill = new Graphics();
    this.countdownPill
      .roundRect(DESIGN_WIDTH / 2 - 140, FAIL_CARD.y + 530, 280, 64, 32)
      .fill({ color: Theme.colors.primary, alpha: 0.9 });
    this.countdownText = makeText('⏱ 剩余 3 秒', { fontSize: 28, color: 0xffffff, bold: true });
    this.countdownText.x = DESIGN_WIDTH / 2;
    this.countdownText.y = FAIL_CARD.y + 562;
    this.panelLayer.addChild(this.countdownPill, this.countdownText);

    // 再切一刀
    const again = makeButton({
      label: GameConfig.copy.again,
      rect: { x: 170, y: FAIL_CARD.y + 600, w: 380, h: 96 },
      color: Theme.colors.primary,
      fontSize: 38,
      onTap: () => this.session.continuePlaying(),
    });
    this.addButton(again, () => this.session.continuePlaying());

    // 重新开始
    const restart = makeButton({
      label: GameConfig.copy.restart,
      rect: { x: 170, y: FAIL_CARD.y + 712, w: 380, h: 78 },
      color: Theme.colors.textMuted,
      fontSize: 32,
      onTap: () => this.session.restart(),
    });
    this.addButton(restart, () => this.session.restart());
  }

  private buildClearPanel(): void {
    const card = makeCard(CLEAR_CARD);
    this.panelLayer.addChild(card);

    const title = makeText(CLEAR_COPY.title, {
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

    const remain = makeText(`剩 3 ${CLEAR_COPY.remainSuffix}`, {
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
      onTap: () => this.session.restart(),
    });
    this.addButton(again, () => this.session.restart());
  }

  private buildGameOverPanel(): void {
    const card = makeCard(OVER_CARD);
    this.panelLayer.addChild(card);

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

    const ratio = makeText('47%', {
      fontSize: 76,
      color: Theme.colors.primary,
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
      label: '再来一局',
      rect: { x: 170, y: OVER_CARD.y + 390, w: 380, h: 96 },
      color: Theme.colors.primary,
      fontSize: 40,
      onTap: () => this.session.restart(),
    });
    this.addButton(again, () => this.session.restart());

    const ad = makeButton({
      label: GameConfig.copy.adRetry,
      rect: { x: 170, y: OVER_CARD.y + 496, w: 380, h: 78 },
      color: Theme.colors.accent,
      fontSize: 30,
      onTap: () => this.onRewardedAdPressed(),
    });
    this.addButton(ad, () => this.onRewardedAdPressed());
  }

  // ------------------------------------------------------------------ 刷新

  private refreshAll(): void {
    this.knivesText.text = `刀 ${this.session.knives.remaining}/${this.session.knives.cap}`;
    this.refreshCutLine();
    this.cutButton.setEnabled(this.session.status === 'playing');
    this.cutButton.container.visible = this.panel === 'none';
    if (this.failRatioText) {
      this.failRatioText.text = `${this.session.lastRatio}%`;
    }
    if (this.failKnivesText) {
      this.failKnivesText.text = `${GameConfig.copy.failRemain}${this.session.knives.remaining}/${this.session.knives.cap}`;
    }
  }

  private refreshCutLine(): void {
    const ratio = this.session.ratio;
    this.ratioText.text = `${ratio}%`;
    this.ratioBadge.text = `${ratio}%`;
    this.cutLineBar.y = this.session.cutY;
    this.ratioBadgeBg.y = this.session.cutY;
    this.ratioBadge.y = this.session.cutY;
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
    this.countdownText.text = `⏱ 剩余 ${remaining} 秒`;
  }

  private showResult(ratio: number, success: boolean): void {
    const color = success ? Theme.emotion.close : emotionForRatio(ratio).color;
    this.ratioText.text = `${ratio}%`;
    this.ratioText.style.fill = color;
    if (this.failRatioText) {
      this.failRatioText.text = `${ratio}%`;
      this.failRatioText.style.fill = color;
    }
    if (this.failEmotionText) {
      this.failEmotionText.text = success ? '完美！' : '差一点，再来一次';
      this.failEmotionText.style.fill = color;
    }
  }

  private onItemPressed(item: ItemId): void {
    // 真实实现（M5）：tt.createRewardedVideoAd → show → onClose(isEnded) → useItem('recut')
    // 阶段 0 spike 没有 AppID，浏览器原型里直接模拟「看完广告」
    this.session.useItem(item);
  }

  private onRewardedAdPressed(): void {
    // 阶段 0：没有 AppID，激励视频不可用 —— 明确提示，不假装成功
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

  private restartScene(): void {
    this.closePanel();
    this.tweener.clear();
    this.flashLayer.removeChildren();
    this.originalShape.visible = true;
    this.buildShape();
    this.refreshCutLine();
    this.ratioText.style.fill = Theme.colors.primary;
    this.refreshAll();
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

  /**
   * 主循环。
   *
   * 用 `requestAnimationFrame` 驱动，但**带一个定时器看门狗**：
   * 某些容器 / 无头环境里 rAF 存在却不回调（实测：无头 Chrome 里 rAF 一帧都不跑），
   * 那时游戏会卡在「动画永远不结束」的状态 —— 看门狗保证画面和动画仍然推进。
   */
  private start(): void {
    this.lastFrame = this.platform.now();
    let generation = 0;
    let pending = false;

    const frame = (): void => {
      pending = false;
      if (this.destroyed) return;
      const now = this.platform.now();
      const dt = Math.min(0.1, Math.max(0, (now - this.lastFrame) / 1000));
      this.lastFrame = now;
      this.tweener.update(dt);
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
    if (this.guideTimer !== null) {
      this.platform.clearTimeout(this.guideTimer);
      this.guideTimer = null;
    }
    this.platform.cancelAnimationFrame(this.rafId);
    if (this.watchdogId !== null) {
      this.platform.clearTimeout(this.watchdogId);
      this.watchdogId = null;
    }
    this.tweener.clear();
    this.renderer.destroy(true);
  }

  /**
   * 叠加一层自定义内容（spike 用：把 tt API 实测结果显示在画面上）。
   * 坐标同样是设计稿坐标系（720×1280）。
   */
  addOverlay(container: Container): void {
    this.stage.addChild(container);
  }

  /**
   * 模拟一次指针事件（**设计稿坐标**）—— 供自动化端到端测试使用。
   *
   * 走的是和真实触摸完全相同的那条路径（命中测试 → 拖动 / 点按钮），
   * 所以它能验证「渲染层的输入处理 + core 的判定」整条链路。
   */
  simulatePointer(kind: 'down' | 'move' | 'up', designX: number, designY: number): void {
    const screen = this.platform.screen;
    const { scale, offsetX, offsetY } = this.layout();
    const logicalX = (designX * scale + offsetX) / screen.pixelRatio;
    const logicalY = (designY * scale + offsetY) / screen.pixelRatio;
    if (kind === 'down') this.onPointerDown(logicalX, logicalY);
    else if (kind === 'move') this.onPointerMove(logicalX, logicalY);
    else this.dragging = false;
  }
}
