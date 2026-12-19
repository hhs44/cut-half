/**
 * 渲染层的小控件（纯 PixiJS v8 API）。
 *
 * 所有颜色 / 字号都来自 `core/theme.ts`，这里不写颜色字面量。
 */

import { Container, Graphics, Text, TextStyle } from 'pixi.js';
import { Theme } from '../core/theme';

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
}

export function makeText(content: string, options: TextOptions = {}): Text {
  const style = new TextStyle({
    fontFamily: Theme.fonts.family,
    fontSize: options.fontSize ?? 32,
    fontWeight: options.bold ? '700' : '500',
    fill: options.color ?? Theme.colors.textDark,
    align: options.align ?? 'center',
    ...(options.strokeColor !== undefined
      ? { stroke: { color: options.strokeColor, width: options.strokeWidth ?? 4, join: 'round' as const } }
      : {}),
    ...(options.wordWrapWidth ? { wordWrap: true, wordWrapWidth: options.wordWrapWidth } : {}),
    ...(options.lineHeight ? { lineHeight: options.lineHeight } : {}),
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
  /** 设计稿坐标的按钮矩形 */
  rect: Rect;
  color?: number;
  textColor?: number;
  fontSize?: number;
  radius?: number;
  /** 左侧图标（emoji） */
  icon?: string;
  onTap: () => void;
}

export interface ButtonHandle {
  container: Container;
  rect: Rect;
  setEnabled(enabled: boolean): void;
  setLabel(label: string): void;
}

/** 一个圆角按钮（纯色扁平 + 可选 emoji 图标） */
export function makeButton(options: ButtonOptions): ButtonHandle {
  const { rect } = options;
  const color = options.color ?? Theme.colors.primary;
  const radius = options.radius ?? Theme.sizes.buttonRadius;

  const container = new Container();
  const bg = new Graphics();

  const redraw = (enabled: boolean) => {
    bg.clear();
    bg.roundRect(rect.x, rect.y, rect.w, rect.h, radius);
    bg.fill({ color, alpha: enabled ? 1 : 0.35 });
    bg.roundRect(rect.x, rect.y, rect.w, rect.h, radius);
    bg.stroke({ width: 3, color: 0xffffff, alpha: enabled ? 0.65 : 0.2 });
  };
  redraw(true);
  container.addChild(bg);

  const label = makeText(options.label, {
    fontSize: options.fontSize ?? 40,
    color: options.textColor ?? 0xffffff,
    bold: true,
  });
  label.x = rect.x + rect.w / 2;
  label.y = rect.y + rect.h / 2;
  container.addChild(label);

  const handle: ButtonHandle = {
    container,
    rect,
    setEnabled(enabled: boolean) {
      redraw(enabled);
      label.alpha = enabled ? 1 : 0.45;
    },
    setLabel(next: string) {
      label.text = next;
    },
  };
  return handle;
}

/** 一张圆角卡片（面板底） */
export function makeCard(rect: Rect, color = Theme.colors.panel, radius = Theme.sizes.cardRadius): Graphics {
  const g = new Graphics();
  g.roundRect(rect.x, rect.y, rect.w, rect.h, radius);
  g.fill({ color, alpha: 0.97 });
  g.roundRect(rect.x, rect.y, rect.w, rect.h, radius);
  g.stroke({ width: 3, color: Theme.colors.primary, alpha: 0.25 });
  return g;
}

/** 数字转成 0xRRGGBB 整数（配置里可能写成字符串） */
export function toColorNumber(value: number | string, fallback: number): number {
  if (typeof value === 'number') return value;
  const parsed = Number.parseInt(String(value).replace('#', ''), 16);
  return Number.isFinite(parsed) ? parsed : fallback;
}
