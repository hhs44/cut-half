/**
 * 渲染层的小控件（纯 PixiJS v8 API）。
 *
 * 阶段 2 · UI 改造线：**所有颜色 / 字号 / 圆角 / 描边 / 投影都来自
 * `render/uiTheme.ts`**，这里不写颜色字面量 —— 官方驳回里「通用扁平按钮模板」
 * 「次要按钮对比度过低」这两条，就是靠这一层统一掉的。
 *
 * ## 按钮的成套结构
 *
 *   层次（三级）：primary / secondary / ghost —— `UiTheme.button`
 *   状态（三态）：normal / pressed / disabled —— `UiTheme.buttonState`
 *
 * 按钮的**矩形与命中区永远等于传入的 `rect`**：
 * 自动化 e2e 断言的是按钮矩形与坐标（开始游戏 360,812 等），
 * 换皮只改画法，不动几何。
 */

import { Container, Graphics, Text, TextStyle } from 'pixi.js';
import { Theme } from '../core/theme';
import { UiTextColor, UiTheme, type ButtonVariant, type TextRole } from './uiTheme';
import { darken, drawShadow, glossyGradient } from './uiPaint';
import { panelTextureNode } from './uiBackground';

export interface TextOptions {
  fontSize?: number;
  color?: number;
  bold?: boolean;
  align?: 'left' | 'center' | 'right';
  alpha?: number;
  /** 描边（浅色背景上保证可读） */
  strokeColor?: number;
  strokeWidth?: number;
  wordWrapWidth?: number;
  lineHeight?: number;
  /**
   * 文字角色 —— 给定后由令牌表决定字号 / 字重 / 行高 / 默认颜色。
   * 显式传 `fontSize` / `color` 仍然优先（少数地方需要情绪色覆盖）。
   */
  role?: TextRole;
  /** 用等宽字族（数字类：比例 / 刀数 / 星级，避免数字变化时宽度跳动） */
  numeric?: boolean;
  /** 字间距（标题用一点点负字距更紧凑） */
  letterSpacing?: number;
  /** 文字投影（标题的体积感） */
  dropShadow?: { color: number; alpha: number; distance: number; blur: number };
}

export function makeText(content: string, options: TextOptions = {}): Text {
  const role = options.role;
  const roleType = role ? UiTheme.type[role] : null;
  const numeric = options.numeric ?? false;

  // 字间距：role 定的（标题收紧一点更紧凑，小字放开一点更透气），显式传值优先
  const tracking = options.letterSpacing ?? roleType?.tracking;

  const style = new TextStyle({
    fontFamily: numeric ? UiTheme.font.numeric : UiTheme.font.family,
    fontSize: options.fontSize ?? roleType?.size ?? 32,
    fontWeight: options.bold ? '700' : (roleType?.weight ?? '500'),
    fill: options.color ?? (role ? UiTextColor[role] : Theme.colors.textDark),
    align: options.align ?? 'center',
    ...(options.strokeColor !== undefined
      ? { stroke: { color: options.strokeColor, width: options.strokeWidth ?? 4, join: 'round' as const } }
      : {}),
    ...(options.wordWrapWidth ? { wordWrap: true, wordWrapWidth: options.wordWrapWidth } : {}),
    ...(options.lineHeight ?? roleType?.lineHeight
      ? { lineHeight: options.lineHeight ?? roleType?.lineHeight }
      : {}),
    ...(tracking !== undefined ? { letterSpacing: tracking } : {}),
    ...(options.dropShadow
      ? {
          dropShadow: {
            color: options.dropShadow.color,
            alpha: options.dropShadow.alpha,
            distance: options.dropShadow.distance,
            blur: options.dropShadow.blur,
            angle: Math.PI / 2,
          },
        }
      : {}),
  });
  const text = new Text({ text: content, style });
  text.anchor.set(0.5);
  if (options.alpha !== undefined) text.alpha = options.alpha;
  return text;
}

/** 设计稿坐标的矩形 */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function hitTest(rect: Rect, x: number, y: number): boolean {
  return x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h;
}

export interface ButtonOptions {
  label: string;
  /** 设计稿坐标的按钮矩形（**命中区 = 这块矩形，不许改**） */
  rect: Rect;
  /** 三级层次（默认 primary） */
  variant?: ButtonVariant;
  fontSize?: number;
  radius?: number;
  /** 左侧图标（emoji） */
  icon?: string;
  /** 初始是否禁用 */
  disabled?: boolean;
}

export interface ButtonHandle {
  container: Container;
  rect: Rect;
  setEnabled(enabled: boolean): void;
  setLabel(label: string): void;
  /** 按下态（视觉反馈；不影响命中区） */
  setPressed(pressed: boolean): void;
  /** 按钮层次（自动化断言用） */
  readonly variant: ButtonVariant;
}

/** 一套按钮的皮肤（由 variant 决定） */
interface ButtonSkin {
  fillTop: number;
  fillBottom: number;
  fillAlpha: number;
  border: number;
  borderWidth: number;
  text: number;
  shadow: number;
  shadowAlpha: number;
  shadowOffsetY: number;
  shadowBlur: number;
  glossAlpha: number;
  radius: number;
}

function skinOf(variant: ButtonVariant): ButtonSkin {
  const t = UiTheme.button[variant];
  return {
    fillTop: t.fillTop,
    fillBottom: t.fillBottom,
    fillAlpha: 'fillAlpha' in t ? (t.fillAlpha as number) : 1,
    border: t.border,
    borderWidth: t.borderWidth,
    text: t.text,
    shadow: t.shadow,
    shadowAlpha: t.shadowAlpha,
    shadowOffsetY: t.shadowOffsetY,
    shadowBlur: t.shadowBlur,
    glossAlpha: t.glossAlpha,
    radius: t.radius,
  };
}

/**
 * 一个圆角按钮（**成套游戏化**：三级层次 × 三态）。
 *
 * 画法（从下往上）：投影 → 渐变体 → 描边 → 文字。
 * 按下时整体下沉 2px、压暗 12%、投影收缩（视觉上「按进去」）。
 */
export function makeButton(options: ButtonOptions): ButtonHandle {
  const { rect } = options;
  const variant: ButtonVariant = options.variant ?? 'primary';
  const skin = skinOf(variant);
  const fillTop = skin.fillTop;
  const fillBottom = skin.fillBottom;
  const textColor = skin.text;
  const radius = options.radius ?? skin.radius;

  const container = new Container();
  const bg = new Graphics();

  let enabled = options.disabled !== true;
  let pressed = false;

  const redraw = (): void => {
    bg.clear();
    const pressK = pressed && enabled ? 1 : 0;
    const top = pressK ? darken(fillTop, UiTheme.buttonState.pressedDarken) : fillTop;
    const bottom = pressK ? darken(fillBottom, UiTheme.buttonState.pressedDarken) : fillBottom;
    const dy = pressK ? 2 : 0;
    const alpha = enabled ? 1 : UiTheme.buttonState.disabledFillAlpha;

    if (skin.shadowAlpha > 0) {
      const shadowScale = pressK ? UiTheme.buttonState.pressedShadowScale : 1;
      drawShadow(
        bg,
        rect.x,
        rect.y,
        rect.w,
        rect.h,
        radius,
        skin.shadow,
        skin.shadowAlpha * alpha * shadowScale,
        skin.shadowOffsetY * shadowScale,
        skin.shadowBlur,
      );
    }

    if (skin.fillAlpha > 0) {
      bg.roundRect(rect.x, rect.y + dy, rect.w, rect.h, radius);
      bg.fill(glossyGradient(top, bottom, skin.glossAlpha));
    }

    bg.roundRect(rect.x, rect.y + dy, rect.w, rect.h, radius);
    bg.stroke({
      width: skin.borderWidth,
      color: pressK ? darken(skin.border, 0.1) : skin.border,
      alpha: enabled ? 1 : UiTheme.buttonState.disabledStrokeAlpha,
    });
  };

  redraw();
  container.addChild(bg);

  const label = makeText(options.icon ? `${options.icon} ${options.label}` : options.label, {
    fontSize: options.fontSize ?? UiTheme.type.button.size,
    color: textColor,
    bold: true,
    role: 'button',
  });
  label.x = rect.x + rect.w / 2;
  label.y = rect.y + rect.h / 2;
  container.addChild(label);

  const handle: ButtonHandle = {
    container,
    rect,
    variant,
    setEnabled(next: boolean) {
      enabled = next;
      redraw();
      label.alpha = next ? 1 : UiTheme.buttonState.disabledTextAlpha;
    },
    setLabel(next: string) {
      label.text = options.icon ? `${options.icon} ${next}` : next;
    },
    setPressed(next: boolean) {
      pressed = next;
      redraw();
      label.y = rect.y + rect.h / 2 + (next ? UiTheme.buttonState.pressedLabelDy : 0);
    },
  };
  return handle;
}

/**
 * 一张圆角卡片（面板底）。
 *
 * 用 `render/uiPaint.ts` 的统一画法：投影 + 渐变 + 描边 —— 四个界面共用同一张皮。
 */
export function makeCard(
  rect: Rect,
  opts: {
    fillTop?: number;
    fillBottom?: number;
    border?: number;
    radius?: number;
    alpha?: number;
    shadow?: boolean;
  } = {},
): Graphics {
  const g = new Graphics();
  const radius = opts.radius ?? UiTheme.radius.panel;
  const fillTop = opts.fillTop ?? UiTheme.panel.fillTop;
  const fillBottom = opts.fillBottom ?? UiTheme.panel.fillBottom;
  const border = opts.border ?? UiTheme.panel.border;

  if (opts.shadow !== false) {
    drawShadow(
      g,
      rect.x,
      rect.y,
      rect.w,
      rect.h,
      radius,
      UiTheme.shadow.panel,
      UiTheme.shadow.panelAlpha,
      UiTheme.shadow.panelOffsetY,
      UiTheme.shadow.panelBlur,
    );
  }
  g.roundRect(rect.x, rect.y, rect.w, rect.h, radius);
  g.fill(glossyGradient(fillTop, fillBottom, UiTheme.panel.glossAlpha));
  g.roundRect(rect.x, rect.y, rect.w, rect.h, radius);
  g.stroke({ width: UiTheme.panel.borderWidth, color: border, alpha: opts.alpha ?? UiTheme.panel.alpha });
  return g;
}

/**
 * 面板底纹层（美术官的 panel.png，平铺）。
 *
 * 素材缺席（还没加载完 / 拉不到）→ 返回 null，面板就只有渐变底 + 描边，不报错。
 * 底纹是**低对比**的纹理，压在奶白底上只留一点质感，不影响文字对比度
 * （对比度实测见 `scripts/check-ui-contrast.mjs` 的「panel」一项）。
 */
export function panelTextureLayer(rect: Rect, radius = UiTheme.radius.panel): Container | null {
  const tiled = panelTextureNode();
  if (!tiled) return null;
  const container = new Container();
  // 底纹只画在面板的圆角矩形里（不溢出到面板外）
  const mask = new Graphics();
  mask.roundRect(rect.x, rect.y, rect.w, rect.h, radius);
  mask.fill({ color: 0xffffff });
  tiled.mask = mask;
  container.addChild(tiled, mask);
  return container;
}

/** 数字转成 0xRRGGBB 整数（配置里可能写成字符串） */
export function toColorNumber(value: number | string, fallback: number): number {
  if (typeof value === 'number') return value;
  const parsed = Number.parseInt(String(value).replace('#', ''), 16);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * 锁定标：Graphics 画的小锁。
 *
 * 不用 🔒 emoji —— emoji 锁梁是灰蓝色（与「统一暖色、禁冷色」口径冲突），
 * 而且 emoji 走系统字体渲染，各平台字形不一致。
 *
 * 中心在 (0, 0)，锁身 12×10，可 scale 放大。
 */
export function makeLockBadge(): Container {
  const c = new Container();
  const g = new Graphics();
  g.roundRect(-6, -1, 12, 10, 2.5).fill({ color: UiTheme.color.cocoaSoft, alpha: 0.9 });
  g.arc(0, -1, 4.5, Math.PI, 0).stroke({ width: 2.2, color: UiTheme.color.cocoaSoft });
  c.addChild(g);
  return c;
}

/** 半透明色（给药丸 / 底衬用） */

