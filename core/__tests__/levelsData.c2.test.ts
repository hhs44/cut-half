/**
 * ADR-0004 C2：40 关数据（5 大关 × 8 小关）+ 逐关可解性验证。
 *
 * 与 C1 的 levelsData.test.ts 分工：
 *   - C1 文件守「C1 的 20 关一个字节都没变」；
 *   - 本文件守「C2 扩到 40 关：结构 / 机制编排 / 洞的几何 / 逐关可解」。
 *
 * 可解性口径：**对称轴那一刀必须严格 === 50**（不放宽误差）。
 * 多物体关卡要求**同一条直线**同时把所有物体切到 50%。
 */

import { describe, expect, it } from 'vitest';
import { parseLevels, parseLevelsFile } from '../levels';
import { evaluateStrokeOnObjects, type StrokeEvaluation } from '../CutValidator';
import { contoursArea2, shapeContours, transformContours, type ShapeContours } from '../contours';
import { polygonBBox } from '../geometry';
import { motionTransformAt } from '../shapes';
import type { LevelConfig } from '../types';
import levelsJson from '../../data/levels.json';
import schemaJson from '../../data/levels.schema.json';

const file = parseLevelsFile(levelsJson);
const levels = file.levels;

function swipe(x1: number, y1: number, x2: number, y2: number, steps = 24) {
  const out: Array<{ x: number; y: number; t: number }> = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    out.push({
      x: Math.round(x1 + (x2 - x1) * t),
      y: Math.round(y1 + (y2 - y1) * t),
      t: i * 16,
    });
  }
  return out;
}

/** 关卡在时刻 t 的所有物体的轮廓（外环 + 洞），已应用各自机制变换 */
function contoursAt(level: LevelConfig, timeMs: number): ShapeContours[] {
  return [level.shape, ...(level.extraShapes ?? [])].map((cfg) => {
    const base = shapeContours(cfg);
    const motion = cfg.motion ?? level.motion;
    if (!motion) return base;
    const tr = motionTransformAt(motion, timeMs);
    const box = polygonBBox(base.outer);
    return transformContours(base, box, tr);
  });
}

/** 一刀是否把所有物体都切到严格 50% */
function allHit(result: StrokeEvaluation): boolean {
  return result.kind === 'cut' && result.hit && result.objects!.every((o) => o.hit);
}

/**
 * 关卡在时刻 t 是否可解：沿包围盒并集的**竖直中轴**或**水平中轴**切，
 * 所有物体都恰好 50%。
 */
function solvableAt(level: LevelConfig, timeMs: number): boolean {
  const contours = contoursAt(level, timeMs);
  const box = contours.map((c) => polygonBBox(c.outer));
  const minX = Math.min(...box.map((b) => b.x));
  const maxX = Math.max(...box.map((b) => b.x + b.width));
  const minY = Math.min(...box.map((b) => b.y));
  const maxY = Math.max(...box.map((b) => b.y + b.height));
  const cx = Math.round((minX + maxX) / 2);
  const cy = Math.round((minY + maxY) / 2);

  const vertical = evaluateStrokeOnObjects(
    swipe(cx, minY - 300, cx, maxY + 300),
    contours,
  );
  const horizontal = evaluateStrokeOnObjects(
    swipe(minX - 300, cy, maxX + 300, cy),
    contours,
  );
  return allHit(vertical) || allHit(horizontal);
}

describe('levels.json —— C2：40 关 / 5 大关 × 8 小关', () => {
  it('40 关、5 个大关、每大关 8 小关', () => {
    expect(levels).toHaveLength(40);
    expect(file.chapters?.map((c) => c.chapter)).toEqual([1, 2, 3, 4, 5]);
    for (let chapter = 1; chapter <= 5; chapter += 1) {
      expect(levels.filter((l) => l.chapter === chapter)).toHaveLength(8);
    }
  });

  it('C1 的 20 关 id 全部保留、顺序不变（进度数据不能断）', () => {
    const c1 = [
      'mvp-rect-01', 'mvp-rect-02', 'mvp-rect-03',
      'ch1-04-square', 'ch1-05-circle', 'ch1-06-triangle', 'ch1-07-trapezoid', 'ch1-08-triangle-down',
      'ch2-01-pentagon', 'ch2-02-hexagon', 'ch2-03-heart', 'ch2-04-crescent',
      'ch2-05-float-square', 'ch2-06-float-circle', 'ch2-07-float-heart', 'ch2-08-float-crescent',
      'ch3-01-rotate-square', 'ch3-02-rotate-pentagon', 'ch3-03-rotate-hexagon', 'ch3-04-rotate-crescent',
    ];
    expect(levels.slice(0, 20).map((l) => l.id)).toEqual(c1);
    // id 全局唯一
    expect(new Set(levels.map((l) => l.id)).size).toBe(40);
  });

  it('形状库覆盖：12 种形状类型全部出现（镂空 = 带洞的圆 / 方）', () => {
    const types = new Set(levels.map((l) => l.shape.type));
    for (const t of [
      'rect', 'square', 'circle', 'triangle', 'trapezoid', 'pentagon', 'hexagon',
      'heart', 'crescent', 'dumbbell', 'gourd', 'notch',
    ]) {
      expect(types.has(t as never), `形状库应覆盖 ${t}`).toBe(true);
    }
    // 凹形三兄弟（哑铃 / 葫芦 / 凹槽）在大关 3 正式登场
    const ch3 = levels.filter((l) => l.chapter === 3).map((l) => l.shape.type);
    expect(ch3).toContain('dumbbell');
    expect(ch3).toContain('gourd');
    expect(ch3).toContain('notch');
  });

  it('机制编排：大关 4 = 镂空 + 每刀限时 5 秒；大关 5 = 一刀双切', () => {
    const ch4 = levels.filter((l) => l.chapter === 4);
    for (const l of ch4) {
      expect(l.shape.holes?.length ?? 0, `${l.id} 应是镂空形状`).toBeGreaterThan(0);
      expect(l.timeLimitSeconds, `${l.id} 应有每刀限时`).toBe(5);
    }
    const ch5 = levels.filter((l) => l.chapter === 5);
    for (const l of ch5) {
      expect(l.objectCount, `${l.id} 应是双切关卡`).toBe(2);
      expect(l.extraShapes).toHaveLength(1);
      expect(l.objectCount).toBe(1 + (l.extraShapes?.length ?? 0));
    }
    // 大关 1-3 不带限时 / 多物体（C1 行为照旧）
    for (const l of levels.filter((x) => (x.chapter ?? 1) <= 3)) {
      expect(l.timeLimitSeconds).toBeUndefined();
      expect(l.extraShapes).toBeUndefined();
    }
  });

  it('洞的几何：内轮廓在外部、内部、互不相交；净面积 = 外环 − 内环', () => {
    for (const l of levels) {
      for (const cfg of [l.shape, ...(l.extraShapes ?? [])]) {
        const holes = cfg.holes ?? [];
        if (holes.length === 0) continue;
        const contours = shapeContours(cfg);
        expect(contours.holes).toHaveLength(holes.length);
        // 净面积 = 外环 − 内环（整数）
        const outer2 = contours.outer.reduce((s, p, i) => {
          const q = contours.outer[(i + 1) % contours.outer.length];
          return s + p.x * q.y - q.x * p.y;
        }, 0);
        const holes2 = contours.holes.reduce(
          (s, h) => s + Math.abs(h.reduce((acc, p, i) => {
            const q = h[(i + 1) % h.length];
            return acc + p.x * q.y - q.x * p.y;
          }, 0)),
          0,
        );
        expect(Math.abs(outer2) - holes2).toBe(contoursArea2(contours));
        expect(contoursArea2(contours)).toBeGreaterThan(0);
        // 洞的绕向与外环相反（渲染层 nonzero 填充下即挖空）
        for (const h of contours.holes) {
          const area2 = h.reduce((s, p, i) => {
            const q = h[(i + 1) % h.length];
            return s + p.x * q.y - q.x * p.y;
          }, 0);
          expect(area2).toBeLessThan(0);
        }
      }
    }
  });
});

describe('levels.ts —— C2 新字段的解析校验', () => {
  const baseLevel = {
    id: 'x',
    name: 'x',
    initialKnives: 3,
    countdownSeconds: 3,
    targetRatio: 50,
    background: 0,
    shape: { type: 'square', x: 200, y: 320, width: 320, height: 320, color: 1 },
  };

  function withLevel(mutate: (l: Record<string, unknown>) => void): unknown {
    const l = JSON.parse(JSON.stringify(baseLevel)) as Record<string, unknown>;
    mutate(l);
    return { levels: [l] };
  }

  it('接受合法的洞（同心、在内部）', () => {
    expect(() =>
      parseLevels(
        withLevel((l) => {
          (l.shape as Record<string, unknown>).holes = [
            { type: 'rect', x: 280, y: 400, width: 160, height: 160 },
          ];
        }),
      ),
    ).not.toThrow();
  });

  it('拒绝洞跑到外轮廓外面', () => {
    expect(() =>
      parseLevels(
        withLevel((l) => {
          (l.shape as Record<string, unknown>).holes = [
            { type: 'rect', x: 480, y: 400, width: 160, height: 160 },
          ];
        }),
      ),
    ).toThrow();
  });

  it('拒绝洞与外轮廓的边相交（骑在外边上）', () => {
    expect(() =>
      parseLevels(
        withLevel((l) => {
          (l.shape as Record<string, unknown>).holes = [
            { type: 'rect', x: 200, y: 400, width: 160, height: 160 },
          ];
        }),
      ),
    ).toThrow();
  });

  it('拒绝两个互相重叠的洞', () => {
    expect(() =>
      parseLevels(
        withLevel((l) => {
          (l.shape as Record<string, unknown>).holes = [
            { type: 'rect', x: 260, y: 400, width: 160, height: 160 },
            { type: 'rect', x: 300, y: 400, width: 160, height: 160 },
          ];
        }),
      ),
    ).toThrow();
  });

  it('拒绝未知洞类型 / 非简单多边形洞', () => {
    expect(() =>
      parseLevels(
        withLevel((l) => {
          (l.shape as Record<string, unknown>).holes = [{ type: 'blob', x: 280, y: 400, width: 40, height: 40 }];
        }),
      ),
    ).toThrow();
    expect(() =>
      parseLevels(
        withLevel((l) => {
          (l.shape as Record<string, unknown>).holes = [
            {
              type: 'polygon', x: 280, y: 400, width: 160, height: 160,
              vertices: [{ x: 280, y: 400 }, { x: 440, y: 400 }, { x: 440, y: 560 }, { x: 280, y: 560 }],
            },
          ];
        }),
      ),
    ).not.toThrow();
    expect(() =>
      parseLevels(
        withLevel((l) => {
          (l.shape as Record<string, unknown>).holes = [
            {
              type: 'polygon', x: 280, y: 400, width: 160, height: 160,
              vertices: [{ x: 280, y: 400 }, { x: 440, y: 560 }, { x: 440, y: 400 }, { x: 280, y: 560 }],
            },
          ];
        }),
      ),
    ).toThrow();
  });

  it('接受合法的 timeLimitSeconds；拒绝越界值', () => {
    expect(() => parseLevels(withLevel((l) => { l.timeLimitSeconds = 5; }))).not.toThrow();
    expect(() => parseLevels(withLevel((l) => { l.timeLimitSeconds = 0; }))).toThrow();
    expect(() => parseLevels(withLevel((l) => { l.timeLimitSeconds = -3; }))).toThrow();
    expect(() => parseLevels(withLevel((l) => { l.timeLimitSeconds = 999; }))).toThrow();
  });

  it('多物体：objectCount 必须与 extraShapes 对得上', () => {
    expect(() =>
      parseLevels(
        withLevel((l) => {
          l.objectCount = 2;
          l.extraShapes = [{ type: 'square', x: 400, y: 320, width: 200, height: 200, color: 1 }];
        }),
      ),
    ).not.toThrow();
    expect(() =>
      parseLevels(
        withLevel((l) => {
          l.objectCount = 3;
          l.extraShapes = [{ type: 'square', x: 400, y: 320, width: 200, height: 200, color: 1 }];
        }),
      ),
    ).toThrow();
    expect(() => parseLevels(withLevel((l) => { l.objectCount = 2; }))).toThrow();
    expect(() => parseLevels(withLevel((l) => { l.extraShapes = []; }))).toThrow();
  });

  it('接受 deform 机制；拒绝越界的缩放振幅', () => {
    expect(() =>
      parseLevels(withLevel((l) => { l.motion = { type: 'deform', scaleX: 0.2, scaleY: 0.1, periodMs: 2000 }; })),
    ).not.toThrow();
    expect(() =>
      parseLevels(withLevel((l) => { l.motion = { type: 'deform', scaleX: 0.9, scaleY: 0.1, periodMs: 2000 }; })),
    ).toThrow();
    expect(() =>
      parseLevels(withLevel((l) => { l.motion = { type: 'deform', scaleX: 0.2, scaleY: 0.1, periodMs: 100 }; })),
    ).toThrow();
  });

  it('形状级机制（覆盖关卡级）', () => {
    const parsed = parseLevels(
      withLevel((l) => {
        (l.shape as Record<string, unknown>).motion = { type: 'float', amplitude: 10, periodMs: 1000 };
      }),
    );
    expect(parsed[0].shape.motion?.type).toBe('float');
  });
});

describe('levels.schema.json —— 与数据同步（C2 新增：洞 / 限时 / 多物体 / 变形）', () => {
  const schema = schemaJson as unknown as {
    properties: { levels: { items: { properties: Record<string, unknown> }; maxItems: number } };
    $defs: {
      shape: { oneOf: Array<{ properties: Record<string, unknown> }> };
      holes: { items: { properties: Record<string, unknown> } };
      motion: { oneOf: Array<{ properties: Record<string, unknown> }> };
    };
  };

  it('schema 声明的容量 = 40 关 / 5 大关', () => {
    expect(schema.properties.levels.maxItems).toBe(40);
  });

  it('每一关用到的字段都在 schema 的白名单里', () => {
    const allowed = new Set(Object.keys(schema.properties.levels.items.properties));
    for (const level of levels) {
      for (const key of Object.keys(level as unknown as Record<string, unknown>)) {
        expect(allowed.has(key), `关卡字段 ${key} 不在 schema 白名单里`).toBe(true);
      }
    }
  });

  it('每个形状用到的字段都在对应变体的白名单里', () => {
    for (const level of levels) {
      for (const cfg of [level.shape, ...(level.extraShapes ?? [])]) {
        const variant = schema.$defs.shape.oneOf.find((v) => {
          const t = (v.properties as { type?: { const?: string } }).type;
          return t?.const === cfg.type;
        });
        expect(variant, `shape.type=${cfg.type} 应在 schema 里有对应变体`).toBeTruthy();
        const allowed = new Set(Object.keys(variant!.properties));
        for (const key of Object.keys(cfg as unknown as Record<string, unknown>)) {
          expect(allowed.has(key), `形状字段 ${key} 不在 schema 白名单里`).toBe(true);
        }
        // 洞的字段也在白名单里
        for (const hole of cfg.holes ?? []) {
          const holeAllowed = new Set(Object.keys(schema.$defs.holes.items.properties));
          for (const key of Object.keys(hole as unknown as Record<string, unknown>)) {
            expect(holeAllowed.has(key), `洞字段 ${key} 不在 schema 白名单里`).toBe(true);
          }
        }
      }
    }
  });

  it('机制类型都在 schema 里（含 deform）', () => {
    const types = new Set(
      schema.$defs.motion.oneOf.map((v) => (v.properties as { type: { const: string } }).type.const),
    );
    expect(types.has('float')).toBe(true);
    expect(types.has('rotate')).toBe(true);
    expect(types.has('deform')).toBe(true);
    for (const level of levels) {
      if (!level.motion) continue;
      expect(types.has(level.motion.type), `机制 ${level.motion.type} 应在 schema 里`).toBe(true);
    }
  });
});

describe('levels.json —— C2：逐关可解（对称轴那一刀严格 === 50）', () => {
  it('全部 40 关在初始相位都可解', () => {
    for (const level of levels) {
      expect(solvableAt(level, 0), `${level.id} 应可用对称轴一刀命中`).toBe(true);
    }
  });

  it('浮动关卡：浮动到最低点（t=T/4）仍可解', () => {
    for (const level of levels.filter((l) => l.motion?.type === 'float')) {
      const t = (level.motion as { periodMs: number }).periodMs / 4;
      expect(solvableAt(level, t), `${level.id} 浮动到最低点应可解`).toBe(true);
    }
  });

  it('旋转关卡：转满一圈回到初始姿态仍可解', () => {
    for (const level of levels.filter((l) => l.motion?.type === 'rotate')) {
      const speed = (level.motion as { speedDegPerSec: number }).speedDegPerSec;
      const t = (360 / speed) * 1000;
      expect(solvableAt(level, t), `${level.id} 转满一圈应回到可命中姿态`).toBe(true);
    }
  });

  it('变形关卡：变形的最大幅度相位仍可解', () => {
    for (const level of levels.filter((l) => l.motion?.type === 'deform')) {
      const t = (level.motion as { periodMs: number }).periodMs / 4;
      expect(solvableAt(level, t), `${level.id} 变形到最大幅度应可解`).toBe(true);
    }
  });

  it('双切关卡：同一条直线同时把所有物体切到 50%（不是各切各的）', () => {
    for (const level of levels.filter((l) => (l.extraShapes?.length ?? 0) > 0)) {
      const contours = contoursAt(level, 0);
      const box = contours.map((c) => polygonBBox(c.outer));
      const minX = Math.min(...box.map((b) => b.x));
      const maxX = Math.max(...box.map((b) => b.x + b.width));
      const minY = Math.min(...box.map((b) => b.y));
      const maxY = Math.max(...box.map((b) => b.y + b.height));
      const cx = Math.round((minX + maxX) / 2);
      const cy = Math.round((minY + maxY) / 2);
      const vertical = evaluateStrokeOnObjects(swipe(cx, minY - 300, cx, maxY + 300), contours);
      const horizontal = evaluateStrokeOnObjects(swipe(minX - 300, cy, maxX + 300, cy), contours);
      expect(
        allHit(vertical) || allHit(horizontal),
        `${level.id} 应能用一条直线同时切中所有物体`,
      ).toBe(true);
    }
  });
});
