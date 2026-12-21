/**
 * 成就面板（阶段 2 C3 · ADR-0004 §四）—— 主菜单「成就」入口进去的场景。
 *
 * ## 这一层只画，不算
 *
 * 成就**定义**在 `data/achievements.json`，**判定**在 `core/achievements.ts`
 * 的纯函数（aggregateStats + evaluateAchievements）；本文件只把
 * 「定义 + 解锁状态 + 进度」画成列表。数据全部由 GameRenderer 从 host
 * （LevelApp.getAchievements）取好后传进来 —— 这里不碰存储、不碰 session。
 *
 * 列表形态：8 行（icon + 名称 + 条件描述 + 状态行），
 * 已解锁亮色 + 解锁日期，未解锁灰显 + 计数型进度（x / goal）。
 */

import { Container, Graphics } from 'pixi.js';
import { DESIGN_HEIGHT, DESIGN_WIDTH } from '../core';
import { makeButton, makeText, type Rect } from './widgets';

/** 面板需要的全部信息（渲染层从 core 取好后传进来） */
export interface AchievementRow {
  id: string;
  name: string;
  /** 条件描述（未解锁时给玩家看） */
  description: string;
  icon: string;
  unlocked: boolean;
  /** 解锁时间戳（ms epoch；未解锁 null） */
  unlockedAt: number | null;
  /** 计数型进度（如 「35 / 100」）；flag 型 / 不适用为 null */
  progress: string | null;
}

/** 成就场景的视图产物 */
export interface AchievementsView {
  root: Container;
  /** 「← 返回主菜单」 */
  backRect: Rect;
  /** 展示出来的文字（自动化断言用） */
  lines: string[];
  /** 顶部汇总（如 「3 / 8」） */
  summary: string;
}

const HEADER_Y = 150;
const ROW_TOP = 262;
const ROW_H = 112;
const BACK_RECT: Rect = { x: 170, y: 1180, w: 380, h: 64 };

/** 解锁时间戳 → 「2026/12/22」 */
function formatDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

/** 构建成就场景（rows 顺序 = data 里的定义顺序） */
export function buildAchievementsView(rows: readonly AchievementRow[]): AchievementsView {
  const root = new Container();
  const lines: string[] = [];

  const bg = new Graphics();
  bg.rect(0, 0, DESIGN_WIDTH, DESIGN_HEIGHT).fill({ color: 0xfff8f0 });
  root.addChild(bg);

  const unlockedCount = rows.filter((r) => r.unlocked).length;
  const summary = `${unlockedCount} / ${rows.length}`;

  const title = makeText('成就', { fontSize: 60, color: 0xff7f50, bold: true });
  title.x = DESIGN_WIDTH / 2;
  title.y = HEADER_Y;
  root.addChild(title);

  const summaryText = makeText(`已解锁 ${summary}`, {
    fontSize: 26,
    color: 0x9b8b7d,
    bold: true,
  });
  summaryText.x = DESIGN_WIDTH / 2;
  summaryText.y = HEADER_Y + 58;
  root.addChild(summaryText);
  lines.push(`已解锁 ${summary}`);

  rows.forEach((row, i) => {
    const y = ROW_TOP + i * ROW_H;
    const card = new Graphics();
    card
      .roundRect(60, y, DESIGN_WIDTH - 120, ROW_H - 12, 20)
      .fill({ color: row.unlocked ? 0xffffff : 0xf3ede4, alpha: row.unlocked ? 0.96 : 0.8 })
      .stroke({ width: row.unlocked ? 2 : 1, color: row.unlocked ? 0xffd700 : 0xded5c8 });
    root.addChild(card);

    const icon = makeText(row.unlocked ? row.icon : '🔒', {
      fontSize: 44,
      color: 0x4a3728,
      alpha: row.unlocked ? 1 : 0.55,
    });
    icon.anchor.set(0.5, 0.5);
    icon.x = 118;
    icon.y = y + (ROW_H - 12) / 2;
    if (!row.unlocked) icon.alpha = 0.55;
    root.addChild(icon);

    const name = makeText(row.name, {
      fontSize: 30,
      color: row.unlocked ? 0x4a3728 : 0x9b8b7d,
      bold: true,
    });
    name.anchor.set(0, 0.5);
    name.x = 172;
    name.y = y + 30;
    root.addChild(name);
    lines.push(row.name);

    const desc = makeText(row.description, {
      fontSize: 22,
      color: row.unlocked ? 0x6b5a48 : 0x9b8b7d,
      wordWrapWidth: DESIGN_WIDTH - 320,
    });
    desc.anchor.set(0, 0.5);
    desc.x = 172;
    desc.y = y + 64;
    root.addChild(desc);
    lines.push(row.description);

    // 状态行（右侧）：已解锁 + 日期 / 进度 / 未解锁
    const status = row.unlocked
      ? `✓ ${formatDate(row.unlockedAt ?? Date.now())}`
      : (row.progress ?? '未解锁');
    const statusText = makeText(status, {
      fontSize: 22,
      color: row.unlocked ? 0x2e8b57 : 0xb0a695,
      bold: row.unlocked,
    });
    statusText.anchor.set(1, 0.5);
    statusText.x = DESIGN_WIDTH - 88;
    statusText.y = y + 30;
    root.addChild(statusText);
    lines.push(status);
  });

  const back = makeButton({
    label: '← 返回主菜单',
    rect: BACK_RECT,
    color: 0xfff8f0,
    fontSize: 26,
    radius: 18,
    textColor: 0x4a3728,
  });
  root.addChild(back.container);

  return { root, backRect: BACK_RECT, lines, summary };
}
