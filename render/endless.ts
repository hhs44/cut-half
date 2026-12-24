/**
 * 无尽模式界面（阶段 2 C2-render · ADR-0004 §五）
 *
 * ## 这一层只画，不算
 *
 * 关卡**怎么生成**是 core 的事（`core/endless.ts` 的 `generateEndlessLevel`：
 * 从已解锁形状集随机抽形状 + 随机机制 + 种子可重放 + 可解性是构造保证）；
 * 纪录**怎么记**也是 core 的事（`core/progress.ts` 的 `recordEndlessRun`）。
 * 本文件只把「当前这一局 + 最佳纪录 + 三个按钮」画出来，
 * 并把点击意图交给渲染层（`GameRenderer`）。
 *
 * ## 界面内容（任务口径）
 *
 *   - 当前生成的那一局：局数 / 种子 / 形状与机制摘要；
 *   - 最佳「差多少 %」纪录（来自 core 的无尽进度）；
 *   - 累计出刀数；
 *   - 三个按钮：开始这一局（同 seed 重玩）/ 换一局（新 seed）/ ← 返回主菜单。
 */

import { Container, Text } from 'pixi.js';
import { DESIGN_HEIGHT, DESIGN_WIDTH, type LevelConfig } from '../core';
import { makeButton, makeCard, makeText, type ButtonHandle, type Rect } from './widgets';
import { UiTheme } from './uiTheme';
import { buildBackground } from './uiBackground';

/** 形状类型 → 中文名（界面文案用；形状库本身在 core） */
const SHAPE_NAMES: Record<string, string> = {
  rect: '矩形',
  square: '正方形',
  circle: '圆形',
  triangle: '三角形',
  trapezoid: '梯形',
  pentagon: '五边形',
  hexagon: '六边形',
  heart: '心形',
  crescent: '月牙',
  dumbbell: '哑铃',
  gourd: '葫芦',
  notch: '凹槽形',
  polygon: '多边形',
};

const MOTION_NAMES: Record<string, string> = {
  float: '浮动',
  rotate: '旋转',
  deform: '变形',
};

/** 形状配置 → 中文名 */
export function shapeNameOf(shape: LevelConfig['shape']): string {
  return SHAPE_NAMES[shape.type] ?? shape.type;
}

/** 关卡的一句话摘要（形状 × 个数 / 镂空 / 机制 / 限时） */
export function describeLevel(level: LevelConfig): string {
  const count = level.objectCount ?? 1;
  const parts: string[] = [];
  parts.push(count > 1 ? `${shapeNameOf(level.shape)} × ${count}` : shapeNameOf(level.shape));
  if ((level.shape.holes?.length ?? 0) > 0) parts.push('镂空');
  const motion = level.motion;
  if (motion) parts.push(MOTION_NAMES[motion.type] ?? motion.type);
  if (level.timeLimitSeconds) parts.push(`每刀限时 ${level.timeLimitSeconds} 秒`);
  return parts.join(' · ');
}

/** 无尽界面需要的全部信息（由渲染层从 core 取好后传进来） */
export interface EndlessInfo {
  /** 第几局（1 起） */
  round: number;
  /** 本局的随机种子（同种子 → 同一关） */
  seed: number;
  /** 当前生成的那一局 */
  level: LevelConfig;
  /** 最佳「差多少 %」（null = 还没出过刀） */
  bestDiffPct: number | null;
  /** 取得最佳成绩那一刀的实际比例 */
  bestRatio: number | null;
  /** 累计出刀数 */
  cuts: number;
}

/** 无尽场景的视图产物 */
export interface EndlessView {
  root: Container;
  /** 「开始这一局」（同 seed 重玩） */
  startRect: Rect;
  /** 「换一局」（新 seed） */
  rerollRect: Rect;
  /** 「← 返回主菜单」 */
  backRect: Rect;
  /** 展示出来的文字（自动化断言用） */
  lines: string[];
  /** 三个按钮（按下反馈用：按下时进入 pressed 态） */
  buttons: ButtonHandle[];
}

const CARD: Rect = { x: 80, y: 300, w: 560, h: 560 };

/** 构建无尽场景 */
export function buildEndlessView(info: EndlessInfo): EndlessView {
  const root = new Container();
  const lines: string[] = [];

  // 背景：**渐变 + 程序化纹理 + 可插拔材质层**
  root.addChild(buildBackground('endless', undefined, 'endless').container);

  const title = makeText('无尽模式', {
    role: 'title',
    fontSize: 64,
    color: UiTheme.color.brandDeep,
    bold: true,
    strokeColor: UiTheme.color.cream,
    strokeWidth: 8,
  });
  title.x = DESIGN_WIDTH / 2;
  title.y = 170;
  root.addChild(title);

  const subtitle = makeText('随机形状 · 随机机制 · 不计星数 · 不解锁', {
    role: 'caption',
    color: UiTheme.text.tertiary,
  });
  subtitle.x = DESIGN_WIDTH / 2;
  subtitle.y = 236;
  root.addChild(subtitle);

  root.addChild(makeCard(CARD));

  const rowY = CARD.y + 76;
  const addLine = (text: string, dy: number, fontSize = 28, color: number = UiTheme.text.primary): Text => {
    const t = makeText(text, { fontSize, color, bold: false, wordWrapWidth: CARD.w - 80 });
    t.x = DESIGN_WIDTH / 2;
    t.y = rowY + dy;
    root.addChild(t);
    lines.push(text);
    return t;
  };

  // 层次：局数（重）→ 关键成绩（中）→ 种子 / 累计（小、浅）
  addLine(`第 ${info.round} 局`, 0, 34, UiTheme.color.brandDeep);
  addLine(`种子 ${info.seed}`, 56, 24, UiTheme.text.tertiary);
  addLine(`本局：${describeLevel(info.level)}`, 112, 26, UiTheme.text.primary);
  addLine(
    info.bestDiffPct === null
      ? '最佳成绩：还没有纪录'
      : `最佳成绩：差 ${info.bestDiffPct}%`,
    178,
    28,
    info.bestDiffPct === null ? UiTheme.text.tertiary : UiTheme.color.brandDeep,
  );
  addLine(`累计出刀：${info.cuts} 次`, 232, 24, UiTheme.text.tertiary);

  const startRect: Rect = { x: 170, y: CARD.y + 300, w: 380, h: 96 };
  const rerollRect: Rect = { x: 170, y: CARD.y + 412, w: 380, h: 76 };
  const backRect: Rect = { x: 170, y: CARD.y + 500, w: 380, h: 56 };

  const start = makeButton({
    label: '开始这一局',
    rect: startRect,
    variant: 'primary',
    fontSize: 38,
  });
  const reroll = makeButton({
    label: '换一局（新种子）',
    rect: rerollRect,
    variant: 'secondary',
    fontSize: 28,
  });
  const back = makeButton({
    label: '← 返回主菜单',
    rect: backRect,
    variant: 'ghost',
    fontSize: 24,
    radius: 18,
  });
  root.addChild(start.container, reroll.container, back.container);

  const footer = makeText('无尽只记「最佳差多少 %」，不影响关卡星级与解锁', {
    role: 'caption',
    color: UiTheme.text.tertiary,
  });
  footer.x = DESIGN_WIDTH / 2;
  footer.y = CARD.y + CARD.h + 60;
  root.addChild(footer);

  return { root, startRect, rerollRect, backRect, lines, buttons: [start, reroll, back] };
}

/** 无尽界面的高度（画背景用；本文件目前只需要 DESIGN_HEIGHT 的引用） */
export const ENDLESS_VIEW_HEIGHT = DESIGN_HEIGHT;
