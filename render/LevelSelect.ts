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
import { makeText, type Rect } from './widgets';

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
  emoji: string;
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

/**
 * 构建选关场景。
 *
 * @param levels   全部关卡（顺序 = 关卡地图顺序）
 * @param chapters 大关元数据（名称 / emoji / 主题色）
 * @param progress 当前进度（core 的 ProgressStore）
 */
export function buildLevelSelect(
  levels: LevelConfig[],
  chapters: ChapterConfig[],
  progress: ProgressStore,
): LevelSelectView {
  const root = new Container();
  const content = new Container();

  // 背景（米白；章节主题色用在章节头上）
  const bg = new Graphics();
  bg.rect(0, 0, DESIGN_WIDTH, DESIGN_HEIGHT).fill({ color: 0xfff8f0 });
  root.addChild(bg);

  // ---- 顶栏：返回 / 标题 / 总星数 ----
  const backRect: Rect = { x: 36, y: 40, w: 132, h: 72 };
  const backBg = new Graphics();
  backBg.roundRect(backRect.x, backRect.y, backRect.w, backRect.h, 24).fill({ color: 0xffffff, alpha: 0.9 });
  backBg.roundRect(backRect.x, backRect.y, backRect.w, backRect.h, 24).stroke({ width: 3, color: 0xff7f50, alpha: 0.3 });
  root.addChild(backBg);
  const backLabel = makeText('← 返回', { fontSize: 28, color: 0x4a3728, bold: true });
  backLabel.x = backRect.x + backRect.w / 2;
  backLabel.y = backRect.y + backRect.h / 2;
  root.addChild(backLabel);

  const title = makeText('选关', { fontSize: 44, color: 0xff7f50, bold: true });
  title.x = DESIGN_WIDTH / 2;
  title.y = 76;
  root.addChild(title);

  const starsText = makeText('', { fontSize: 28, color: 0x9b8b7d, bold: true, align: 'right' });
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
      emoji: meta?.emoji ?? '📦',
      unlocked,
      stars: chapterStars,
      maxStars: chapterLevels.length * 3,
      levels: chapterLevels,
    };
    blocks.push(block);

    // 章节头：emoji + 名称（主题色）+ 星数小计 + 锁定标
    const accent = meta?.background ?? 0xfff8f0;
    const headerBg = new Graphics();
    headerBg.roundRect(PAD_X, y, DESIGN_WIDTH - PAD_X * 2, HEADER_H - 14, 18).fill({
      color: accent,
      alpha: unlocked ? 0.85 : 0.35,
    });
    content.addChild(headerBg);

    const emoji = makeText(block.emoji, { fontSize: 32 });
    emoji.anchor.set(0, 0.5);
    emoji.x = PAD_X + 18;
    emoji.y = y + (HEADER_H - 14) / 2;
    content.addChild(emoji);

    const nameText = makeText(block.name, {
      fontSize: 30,
      color: unlocked ? 0x4a3728 : 0x9b8b7d,
      bold: true,
      align: 'left',
    });
    nameText.anchor.set(0, 0.5);
    nameText.x = PAD_X + 62;
    nameText.y = y + (HEADER_H - 14) / 2;
    content.addChild(nameText);

    const subtotal = makeText(
      unlocked ? `★ ${chapterStars} / ${block.maxStars}` : '🔒 通关上一章解锁',
      { fontSize: 24, color: unlocked ? 0x9b8b7d : 0x9b8b7d, bold: true, align: 'right' },
    );
    subtotal.anchor.set(1, 0.5);
    subtotal.x = DESIGN_WIDTH - PAD_X - 18;
    subtotal.y = y + (HEADER_H - 14) / 2;
    content.addChild(subtotal);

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

      const cellBg = new Graphics();
      cellBg.roundRect(rect.x, rect.y, rect.w, rect.h, 22).fill({
        color: isUnlocked ? 0xffffff : 0xe8e2da,
        alpha: isUnlocked ? 0.96 : 0.7,
      });
      cellBg.roundRect(rect.x, rect.y, rect.w, rect.h, 22).stroke({
        width: 3,
        color: isUnlocked ? 0xff7f50 : 0xbdb3a8,
        alpha: isUnlocked ? 0.35 : 0.25,
      });
      content.addChild(cellBg);

      const num = makeText(String(i + 1), {
        fontSize: 48,
        color: isUnlocked ? 0x4a3728 : 0xbdb3a8,
        bold: true,
      });
      num.x = rect.x + rect.w / 2;
      num.y = rect.y + (isUnlocked ? 48 : 44);
      content.addChild(num);

      if (isUnlocked) {
        const stars = makeText(starBar(lp.stars), { fontSize: 28, color: 0xffd700, bold: true });
        stars.x = rect.x + rect.w / 2;
        stars.y = rect.y + 102;
        content.addChild(stars);

        // 最佳成绩：已通关（差 0%）显示「已通关」，没通关显示「差 X%」（重玩目标）
        const best = makeText(
          lp.bestDiffPct === null ? '' : lp.bestDiffPct === 0 ? '已通关' : `差 ${lp.bestDiffPct}%`,
          { fontSize: 21, color: 0x9b8b7d },
        );
        best.x = rect.x + rect.w / 2;
        best.y = rect.y + 138;
        content.addChild(best);
      } else {
        const lock = makeText('🔒', { fontSize: 42 });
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
  const footer = makeText('通关上一章全部小关 → 解锁下一章', { fontSize: 24, color: 0x9b8b7d });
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
