/**
 * ADR-0004 C2：形状层的「变形」机制（scaleX / scaleY）。
 *
 * 纪律：变形与浮动 / 旋转共用**同一套**变换函数（transformPolygon）与
 * **同一个**时间→变换来源（motionTransformAt）—— 同相位不许另写一套。
 */

import { describe, expect, it } from 'vitest';
import { motionTransformAt, shapePolygon, transformPolygon } from '../shapes';
import type { MotionConfig, ShapeConfig } from '../types';

const BOX = { x: 200, y: 320, width: 320, height: 320 };
const SQUARE: ShapeConfig = { type: 'square', x: 200, y: 320, width: 320, height: 320, color: 1 };

describe('motionTransformAt —— deform（变形）', () => {
  const motion: MotionConfig = { type: 'deform', scaleX: 0.2, scaleY: 0.1, periodMs: 2000 };

  it('t=0：平衡位（缩放 = 1，不变形）', () => {
    const tr = motionTransformAt(motion, 0);
    expect(tr.scaleX).toBe(1);
    expect(tr.scaleY).toBe(1);
    expect(tr.dx).toBe(0);
    expect(tr.dy).toBe(0);
    expect(tr.angleDeg).toBe(0);
  });

  it('t=T/4：横纵同相拉伸到最大（呼吸式脉动）', () => {
    const tr = motionTransformAt(motion, 500);
    expect(tr.scaleX).toBeCloseTo(1.2, 10);
    expect(tr.scaleY).toBeCloseTo(1.1, 10);
  });

  it('t=3T/4：横纵同相压缩到最小', () => {
    const tr = motionTransformAt(motion, 1500);
    expect(tr.scaleX).toBeCloseTo(0.8, 10);
    expect(tr.scaleY).toBeCloseTo(0.9, 10);
  });

  it('t=T/2：回到平衡位（反相）', () => {
    const tr = motionTransformAt(motion, 1000);
    expect(tr.scaleX).toBeCloseTo(1, 10);
    expect(tr.scaleY).toBeCloseTo(1, 10);
  });

  it('phaseMs 生效（相位偏移）', () => {
    const shifted = motionTransformAt({ ...motion, phaseMs: 500 }, 0);
    expect(shifted.scaleX).toBeCloseTo(1.2, 10);
  });

  it('float / rotate 的返回值仍然带 scale = 1（缩放不生效）', () => {
    expect(motionTransformAt({ type: 'float', amplitude: 10, periodMs: 1000 }, 0).scaleX).toBe(1);
    expect(motionTransformAt({ type: 'rotate', speedDegPerSec: 10 }, 0).scaleY).toBe(1);
  });
});

describe('transformPolygon —— 绕包围盒中心缩放', () => {
  it('scaleX = 0.5：方形的左右两半向中心收拢', () => {
    const poly = shapePolygon(SQUARE);
    const out = transformPolygon(poly, BOX, { scaleX: 0.5, scaleY: 1 });
    // 中心 x = 360；左边 200 → 360 - 80 = 280
    expect(out[0].x).toBe(280);
    expect(out[2].x).toBe(440);
    // 纵向不变
    expect(out[0].y).toBe(320);
    expect(out[2].y).toBe(640);
  });

  it('scaleY = 0.5：上下对折', () => {
    const poly = shapePolygon(SQUARE);
    const out = transformPolygon(poly, BOX, { scaleX: 1, scaleY: 0.5 });
    expect(out[0].y).toBe(400);
    expect(out[2].y).toBe(560);
  });

  it('缩放 + 旋转 + 平移：按「先缩放 → 再旋转 → 再平移」的顺序', () => {
    const poly = shapePolygon(SQUARE);
    const out = transformPolygon(poly, BOX, { scaleX: 0.5, scaleY: 0.5, angleDeg: 90, dx: 5, dy: -7 });
    // 缩放后是 160×160 的方块（中心 360,480），旋转 90° 后仍是 160×160，
    // 再平移 (5,-7)
    const xs = out.map((p) => p.x);
    const ys = out.map((p) => p.y);
    expect(Math.min(...xs)).toBe(360 - 80 + 5);
    expect(Math.max(...xs)).toBe(360 + 80 + 5);
    expect(Math.min(...ys)).toBe(480 - 80 - 7);
    expect(Math.max(...ys)).toBe(480 + 80 - 7);
  });

  it('恒等变换的输出与「不传变换」逐顶点一致', () => {
    const poly = shapePolygon(SQUARE);
    const identity = transformPolygon(poly, BOX, { dx: 0, dy: 0, angleDeg: 0, scaleX: 1, scaleY: 1 });
    expect(identity).toEqual(poly.map((p) => ({ ...p })));
  });

  it('纯平移的输出与 C1 的算式逐字节一致（老路径不变）', () => {
    const poly = shapePolygon(SQUARE);
    const out = transformPolygon(poly, BOX, { dx: 10, dy: -24 });
    expect(out).toEqual(poly.map((p) => ({ x: p.x + 10, y: p.y - 24 })));
  });

  it('纯旋转的输出与 C1 的算式逐字节一致（老路径不变）', () => {
    const poly = shapePolygon(SQUARE);
    const a = transformPolygon(poly, BOX, { angleDeg: 90 });
    const b = transformPolygon(poly, BOX, { angleDeg: 90, scaleX: 1, scaleY: 1 });
    expect(a).toEqual(b);
  });
});
