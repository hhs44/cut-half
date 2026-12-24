/**
 * 选关场景（阶段 2 C1-render · ADR-0004 §一「关卡进程系统」）
 *
 * 职责：把 core 的关卡数据 + 进度画成「按章分组、每关一格」的关卡地图。
 * - **解锁判定一律走 core**（isLevelUnlocked / isChapterUnlocked），本文件不自己写规则；
 * - 星级 / 最佳成绩读 core 的 progress（levelProgress），不另存一份；
 * - 章节主题色取 data/levels.json 的 chapters[].background（数据驱动）。
 *
 * 滚动：内容装进一个可上下平移的容器（content），滚动范围 = 内容高度 − 可视区高度。
 * 页面 touch-action 是 none（平台层统一设的），拖动由渲染层自己做。
 */

import { Container, Graphics, Text } from 'pixi.js';
import {
  DESIGN_HEIGHT,
  DESIGN_WIDTH,
  isChapterUnlocked,
  isLevelUnlocked,
  levelProgress,
  totalStars,
  type ChapterConfig,
  type LevelConfig,
  type ProgressStore,
} from '../core';
import { makeLockBadge, makeText, type Rect } from './widgets';
import { UiTheme } from './uiTheme';
import { buildBackground } from './uiBackground';
import { glossyGradient, mixColor } from './uiPaint';

/** 顶栏高度（返回键 / 标题 / 总星数） */
export const LEVELSELECT_TOP_BAR = 132;
/** 内容可视区（设计稿坐标） */
export const LEVELSELECT_VIEWPORT: Rect = {
  x: 0,
  y: LEVELSELECT_TOP_BAR,
  w: DESIGN_WIDTH,
  h: DESIGN_HEIGHT - LEVELSELECT_TOP_BAR - 24,
};

const PAD_X = 34;
const COLS = 4;
const CELL_W = 148;
const CELL_H = 160;
const GAP_X = 20;
const GAP_Y = 24;
const HEADER_H = 78;
const CHAPTER_GAP = 34;
/** 内容起始 = 顶栏下方（顶栏是固定的，不跟着滚） */
const CONTENT_PAD_TOP = 14;
/** 底部留白：保证最后一章能被滚上来（也是滚动用例的余量） */
const CONTENT_PAD_BOTTOM = 120;

/** 一格关卡 */
export interface LevelCell {
  level: LevelConfig;
  /** 大关内序号（1 起） */
  ordinal: number;
  /** 内容坐标系里的格子矩形 */
  rect: Rect;
  unlocked: boolean;
  /** 已得星数（0~3） */
  stars: number;
  /** 最佳成绩：|比例 − 50|（null = 还没出过刀） */
  bestDiffPct: number | null;
}

/** 一个大关的展示块 */
export interface ChapterBlock {
  chapter: number;
  name: string;
  unlocked: boolean;
  stars: number;
  maxStars: number;
  levels: LevelConfig[];
}

/** 选关场景的视图产物 */
export interface LevelSelectView {
  /** 场景根（背景 + 顶栏 + 可滚动内容） */
  root: Container;
  /** 可滚动内容（章节头 + 关卡格） */
  content: Container;
  /** 返回按钮矩形（顶栏，固定不滚动） */
  backRect: Rect;
  /** 顶栏总星数文本 */
  starsText: Text;
  cells: LevelCell[];
  blocks: ChapterBlock[];
  /** 内容总高度（滚动范围用） */
  contentHeight: number;
}

/** 星条：已得的用 ★，没得的用 ☆ */
function starBar(stars: number): string {
  const earned = Math.max(0, Math.min(3, Math.round(stars)));
  return '★'.repeat(earned) + '☆'.repeat(3 - earned);
}

/** 章节徽章半径（设计坐标） */
const CHAPTER_BADGE_R = 17;

/**
 * 章节徽章：Graphics 画的暖色圆章 + 章节序号。
 *
 * 为什么不用 emoji：原先用 data/levels.json 的 chapters[].emoji（📐 / 🌊 / 🌀 / ⏳），
 * 美术官逐屏复核指出那是**蓝色小三角/旋涡**，与「统一暖色、禁冷色（蓝/青/紫）」口径冲突；
 * 而且 emoji 走系统字体渲染，各平台字形不一致（截图里会忽大忽小）。
 */
function chapterBadge(chapter: number, unlocked: boolean): Container {
  const c = new Container();
  const g = new Graphics();
  g.circle(0, 0, CHAPTER_BADGE_R).fill({
    color: unlocked ? UiTheme.color.honeySoft : UiTheme.color.creamDeep,
    alpha: unlocked ? 0.95 : 0.8,
  });
  // 一道刀痕：呼应「切一半」玩法，也让徽章不是个死板圆点
  g.moveTo(-8, 8).lineTo(8, -8).stroke({ width: 2.5, color: UiTheme.color.outline, alpha: 0.5 });
  g.circle(0, 0, CHAPTER_BADGE_R).stroke({ width: 2.5, color: UiTheme.color.outline, alpha: 0.9 });
  c.addChild(g);

  const num = makeText(String(chapter), {
    role: 'label',
    color: unlocked ? UiTheme.text.primary : UiTheme.text.tertiary,
    bold: true,
  });
  num.anchor.set(0.5);
  num.y = -1;
  c.addChild(num);
  return c;
}

/**
 * 构建选关场景。
 *
 * @param levels   全部关卡（顺序 = 关卡地图顺序）
 * @param chapters 大关元数据（名称 / 主题色）
 * @param progress 当前进度（core 的 ProgressStore）
 */
export function buildLevelSelect(
  levels: LevelConfig[],
  chapters: ChapterConfig[],
  progress: ProgressStore,
): LevelSelectView {
  const root = new Container();
  const content = new Container();

  // 背景：**渐变 + 程序化纹理 + 可插拔材质层**（不再是纯色空底）
  root.addChild(buildBackground('levelselect', undefined, 'levelselect').container);

  // ---- 顶栏：返回 / 标题 / 总星数 ----
  // ⚠️ 返回键的矩形不许动（自动化点击按坐标来）
  const backRect: Rect = { x: 36, y: 40, w: 132, h: 72 };
  const backBg = new Graphics();
  backBg.roundRect(backRect.x, backRect.y, backRect.w, backRect.h, 24);
  backBg.fill(glossyGradient(UiTheme.color.cream, UiTheme.color.creamDeep, 0.25));
  backBg.roundRect(backRect.x, backRect.y, backRect.w, backRect.h, 24);
  backBg.stroke({ width: 3, color: UiTheme.color.outline, alpha: 0.85 });
  root.addChild(backBg);
  const backLabel = makeText('← 返回', {
    role: 'bodySm',
    color: UiTheme.text.primary,
    bold: true,
  });
  backLabel.x = backRect.x + backRect.w / 2;
  backLabel.y = backRect.y + backRect.h / 2;
  root.addChild(backLabel);

  const title = makeText('选关', {
    role: 'title',
    fontSize: 44,
    color: UiTheme.color.brandDeep,
    bold: true,
    strokeColor: UiTheme.color.cream,
    strokeWidth: 6,
  });
  title.x = DESIGN_WIDTH / 2;
  title.y = 76;
  root.addChild(title);

  const starsText = makeText('', {
    role: 'label',
    color: UiTheme.text.secondary,
    bold: true,
    align: 'right',
  });
  starsText.anchor.set(1, 0.5);
  starsText.x = DESIGN_WIDTH - 40;
  starsText.y = 76;
  root.addChild(starsText);

  // ---- 内容：按章分组 ----
  const cells: LevelCell[] = [];
  const blocks: ChapterBlock[] = [];
  const chapterNumbers = [...new Set(levels.map((l) => l.chapter ?? 1))].sort((a, b) => a - b);
  const maxStars = levels.length * 3;

  let y = LEVELSELECT_TOP_BAR + CONTENT_PAD_TOP;

  for (const chapterNo of chapterNumbers) {
    const meta = chapters.find((c) => c.chapter === chapterNo);
    const chapterLevels = levels.filter((l) => (l.chapter ?? 1) === chapterNo);
    const unlocked = isChapterUnlocked(progress, levels, chapterNo);
    const chapterStars = chapterLevels.reduce((s, l) => s + levelProgress(progress, l.id).stars, 0);

    const block: ChapterBlock = {
      chapter: chapterNo,
      name: meta?.name ?? `第 ${chapterNo} 大关`,
      unlocked,
      stars: chapterStars,
      maxStars: chapterLevels.length * 3,
      levels: chapterLevels,
    };
    blocks.push(block);

    // 章节头：暖色徽章 + 名称（主题色）+ 星数小计 + 锁定标
    //
    // 章节图标原来是 data/levels.json 里的 emoji（📐 / 🌊 / 🌀 / ⏳）——
    // 美术官逐屏复核指出那是**蓝色小三角/旋涡**，与「统一暖色、禁冷色」口径冲突，
    // 而且 emoji 是字体渲染，各平台字形不一致。改为 Graphics 画的暖色圆章 + 章节序号。
    //
    // 章节主题色（data/levels.json）保留 —— 但**统一往暖色域拉**，
    // 免得第 2/3 章那种冷色底跟整体的切物基调打架（官方驳回：色调不统一）。
    const accent = mixColor(meta?.background ?? 0xfff8f0, UiTheme.color.honeySoft, 0.28);
    const headerBg = new Graphics();
    headerBg.roundRect(PAD_X, y, DESIGN_WIDTH - PAD_X * 2, HEADER_H - 14, 18);
    headerBg.fill({
      color: unlocked ? accent : mixColor(accent, UiTheme.color.creamDeep, 0.6),
      alpha: unlocked ? 0.9 : 0.6,
    });
    headerBg.roundRect(PAD_X, y, DESIGN_WIDTH - PAD_X * 2, HEADER_H - 14, 18);
    headerBg.stroke({ width: 2, color: UiTheme.color.outlineSoft, alpha: unlocked ? 0.85 : 0.7 });
    content.addChild(headerBg);

    // 章节徽章：暖色圆章 + 章节序号（Graphics 绘制，不用 emoji）
    const badge = chapterBadge(chapterNo, unlocked);
    badge.x = PAD_X + 35;
    badge.y = y + (HEADER_H - 14) / 2;
    content.addChild(badge);

    const nameText = makeText(block.name, {
      role: 'body',
      color: unlocked ? UiTheme.text.primary : UiTheme.text.tertiary,
      bold: true,
      align: 'left',
    });
    nameText.anchor.set(0, 0.5);
    nameText.x = PAD_X + 62;
    nameText.y = y + (HEADER_H - 14) / 2;
    content.addChild(nameText);

    const subtotal = makeText(
      unlocked ? `★ ${chapterStars} / ${block.maxStars}` : '通关上一章解锁',
      {
        role: 'caption',
        color: UiTheme.text.secondary,
        bold: true,
        align: 'right',
      },
    );
    subtotal.anchor.set(1, 0.5);
    subtotal.x = DESIGN_WIDTH - PAD_X - 18;
    subtotal.y = y + (HEADER_H - 14) / 2;
    content.addChild(subtotal);

    // 锁定标：Graphics 画的小锁（原来用 🔒 emoji，字体渲染不可控）
    if (!unlocked) {
      const lock = makeLockBadge();
      lock.x = subtotal.x - subtotal.width - 16;
      lock.y = subtotal.y;
      content.addChild(lock);
    }

    y += HEADER_H;

    // 关卡格（4 列）
    chapterLevels.forEach((level, i) => {
      const col = i % COLS;
      const row = Math.floor(i / COLS);
      const x = PAD_X + col * (CELL_W + GAP_X);
      const cellY = y + row * (CELL_H + GAP_Y);
      const rect: Rect = { x, y: cellY, w: CELL_W, h: CELL_H };
      const isUnlocked = isLevelUnlocked(progress, levels, level.id);
      const lp = levelProgress(progress, level.id);

      // 关卡格：奶白渐变卡 + 描边（解锁态更亮，锁定态压暗）
      const cellBg = new Graphics();
      cellBg.roundRect(rect.x, rect.y, rect.w, rect.h, 22);
      if (isUnlocked) cellBg.fill(glossyGradient(UiTheme.color.cream, UiTheme.color.creamDeep, 0.3));
      else cellBg.fill({ color: UiTheme.color.creamDeep, alpha: 0.75 });
      cellBg.roundRect(rect.x, rect.y, rect.w, rect.h, 22).stroke({
        width: 3,
        // 锁定格也要有可见描边（creamDeep 描边压在 creamDeep 填充上 = 1.00:1）
        color: isUnlocked ? UiTheme.color.outline : UiTheme.color.outlineSoft,
        alpha: isUnlocked ? 0.9 : 0.85,
      });
      content.addChild(cellBg);

      const num = makeText(String(i + 1), {
        role: 'metricSm',
        fontSize: 48,
        color: isUnlocked ? UiTheme.text.primary : UiTheme.text.tertiary,
        bold: true,
        numeric: true,
      });
      num.x = rect.x + rect.w / 2;
      num.y = rect.y + (isUnlocked ? 48 : 44);
      content.addChild(num);

      if (isUnlocked) {
        const stars = makeText(starBar(lp.stars), {
          fontSize: 28,
          // 星标当**文字**用 → 深金墨（金色本身在奶白底上只有 1.36:1）
          color: UiTheme.color.starInk,
          bold: true,
        });
        stars.x = rect.x + rect.w / 2;
        stars.y = rect.y + 102;
        content.addChild(stars);

        // 最佳成绩：已通关（差 0%）显示「已通关」，没通关显示「差 X%」（重玩目标）
        const best = makeText(
          lp.bestDiffPct === null ? '' : lp.bestDiffPct === 0 ? '已通关' : `差 ${lp.bestDiffPct}%`,
          { role: 'micro', color: UiTheme.text.tertiary },
        );
        best.x = rect.x + rect.w / 2;
        best.y = rect.y + 138;
        content.addChild(best);
      } else {
        // 锁定格：Graphics 小锁（🔒 emoji 的锁梁是灰蓝色，冷色；emoji 字形也各平台不一）
        const lock = makeLockBadge();
        lock.scale.set(1.7);
        lock.x = rect.x + rect.w / 2;
        lock.y = rect.y + 102;
        content.addChild(lock);
      }

      cells.push({
        level,
        ordinal: i + 1,
        rect,
        unlocked: isUnlocked,
        stars: lp.stars,
        bestDiffPct: lp.bestDiffPct,
      });
    });

    const rows = Math.ceil(chapterLevels.length / COLS);
    y += rows * CELL_H + (rows - 1) * GAP_Y + CHAPTER_GAP;
  }

  // 底部提示：解锁链说明（顺带把最后一章顶上来一点，滚动更自然）
  const footer = makeText('通关上一章全部小关 → 解锁下一章', {
    role: 'caption',
    color: UiTheme.text.tertiary,
  });
  footer.x = DESIGN_WIDTH / 2;
  footer.y = y - CHAPTER_GAP + 40;
  content.addChild(footer);

  y = y - CHAPTER_GAP + 80 + CONTENT_PAD_BOTTOM;
  // 可滚动高度 = 内容底 − 顶栏底（顶栏固定不滚）
  const contentHeight = Math.max(y - LEVELSELECT_TOP_BAR, LEVELSELECT_VIEWPORT.h);

  starsText.text = `★ ${totalStars(progress)} / ${maxStars}`;

  root.addChild(content);

  return { root, content, backRect, starsText, cells, blocks, contentHeight };
}

/** 内容坐标 → 屏幕（内容容器）坐标换算后的命中测试 */
export function hitLevelCell(view: LevelSelectView, x: number, y: number): LevelCell | null {
  const contentY = y - view.content.y;
  for (const cell of view.cells) {
    const r = cell.rect;
    if (x >= r.x && x <= r.x + r.w && contentY >= r.y && contentY <= r.y + r.h) return cell;
  }
  return null;
}
