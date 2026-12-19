/**
 * 关卡 / 形状数据：JSON 配置驱动（PRD 5.3 / 8.2）
 *
 * 逻辑层不写死任何关卡数值 —— 全部来自 JSON。
 * 这里只做「解析 + 校验」，把脏数据挡在外面。
 */

import type { LevelConfig, LevelsFile, RectShapeConfig } from './types';

function fail(message: string): never {
  throw new Error(`关卡配置非法: ${message}`);
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * 颜色支持两种写法：数字（0xRRGGBB）或字符串（"#RRGGBB"）。
 * JSON 里用十六进制字符串更不容易写错。
 */
export function parseColor(value: unknown, field: string): number {
  if (isFiniteNumber(value)) {
    if (value < 0 || value > 0xffffff) fail(`${field} 颜色值超出 0x000000~0xFFFFFF`);
    return Math.floor(value);
  }
  if (typeof value === 'string') {
    const hex = value.trim().replace(/^#/, '');
    if (/^[0-9a-fA-F]{6}$/.test(hex)) return Number.parseInt(hex, 16);
    if (/^[0-9a-fA-F]{3}$/.test(hex)) {
      const [r, g, b] = hex.split('');
      return Number.parseInt(`${r}${r}${g}${g}${b}${b}`, 16);
    }
  }
  fail(`${field} 不是合法颜色值（用 0xRRGGBB 或 "#RRGGBB"）`);
}

function parseShape(raw: unknown, index: number): RectShapeConfig {
  if (typeof raw !== 'object' || raw === null) fail(`levels[${index}].shape 不是对象`);
  const s = raw as Record<string, unknown>;

  if (s.type !== 'rect') fail(`levels[${index}].shape.type 目前只支持 "rect"，收到 ${String(s.type)}`);

  const x = s.x;
  const y = s.y;
  const width = s.width;
  const height = s.height;

  if (!isFiniteNumber(x)) fail(`levels[${index}].shape.x 不是有限数字`);
  if (!isFiniteNumber(y)) fail(`levels[${index}].shape.y 不是有限数字`);
  if (!isFiniteNumber(width) || width <= 0) fail(`levels[${index}].shape.width 必须 > 0`);
  if (!isFiniteNumber(height) || height <= 0) fail(`levels[${index}].shape.height 必须 > 0`);

  const color = parseColor(s.color, `levels[${index}].shape.color`);

  const cornerRadius = s.cornerRadius === undefined ? 24 : s.cornerRadius;
  if (!isFiniteNumber(cornerRadius) || cornerRadius < 0) {
    fail(`levels[${index}].shape.cornerRadius 不是合法数字`);
  }

  const emoji = s.emoji;
  if (emoji !== undefined && typeof emoji !== 'string') {
    fail(`levels[${index}].shape.emoji 必须是字符串`);
  }

  return {
    type: 'rect',
    x,
    y,
    width,
    height,
    color,
    cornerRadius,
    ...(emoji === undefined ? {} : { emoji }),
  };
}

function parseLevel(raw: unknown, index: number): LevelConfig {
  if (typeof raw !== 'object' || raw === null) fail(`levels[${index}] 不是对象`);
  const l = raw as Record<string, unknown>;

  if (typeof l.id !== 'string' || l.id.length === 0) fail(`levels[${index}].id 缺失`);
  if (typeof l.name !== 'string' || l.name.length === 0) fail(`levels[${index}].name 缺失`);

  const initialKnives = l.initialKnives;
  if (!isFiniteNumber(initialKnives) || initialKnives < 1) {
    fail(`levels[${index}].initialKnives 必须是 ≥1 的数字`);
  }

  const countdownSeconds = l.countdownSeconds;
  if (!isFiniteNumber(countdownSeconds) || countdownSeconds < 0) {
    fail(`levels[${index}].countdownSeconds 必须 ≥0`);
  }

  const targetRatio = l.targetRatio === undefined ? 50 : l.targetRatio;
  if (!isFiniteNumber(targetRatio) || targetRatio <= 0 || targetRatio > 100) {
    fail(`levels[${index}].targetRatio 必须在 (0,100]`);
  }

  const background = parseColor(l.background, `levels[${index}].background`);

  return {
    id: l.id,
    name: l.name,
    initialKnives: Math.floor(initialKnives),
    countdownSeconds: Math.floor(countdownSeconds),
    targetRatio,
    background,
    shape: parseShape(l.shape, index),
  };
}

/** 解析并校验整份关卡文件 */
export function parseLevels(raw: unknown): LevelConfig[] {
  if (typeof raw !== 'object' || raw === null) fail('关卡文件不是对象');
  const file = raw as Partial<LevelsFile>;
  if (!Array.isArray(file.levels)) fail('levels 字段必须是数组');
  if (file.levels.length === 0) fail('levels 不能为空');
  const levels = file.levels.map(parseLevel);

  const ids = new Set<string>();
  for (const level of levels) {
    if (ids.has(level.id)) fail(`关卡 id 重复: ${level.id}`);
    ids.add(level.id);
  }
  return levels;
}

/** 按 id 找关卡；找不到抛错 */
export function findLevel(levels: LevelConfig[], id: string): LevelConfig {
  const found = levels.find((l) => l.id === id);
  if (!found) fail(`找不到关卡: ${id}`);
  return found;
}

/** 默认关卡（第一个） */
export function defaultLevel(levels: LevelConfig[]): LevelConfig {
  return levels[0];
}
