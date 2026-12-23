/**
 * 贴图挂点的单测（阶段 2 贴图挂点线）
 *
 * 覆盖的是**纯逻辑**那一层：清单解析、形状 id 的优先级、缺文件时的降级。
 * 渲染（贴图精灵 / 遮罩）由 e2e 的 TEX 段验（真实指针 + 真实构建产物）。
 */

import { describe, expect, it } from 'vitest';
import {
  parseTextureManifest,
  parseTextureSpec,
  resolveTextureKey,
  textureKeyCandidates,
  TextureStore,
} from '../textures';
import { fitScale } from '../shapeDraw';
import texturesJson from '../../data/textures.json';
import type { ShapeConfig } from '../../core';

const rectShape: ShapeConfig = {
  type: 'rect',
  x: 0,
  y: 0,
  width: 100,
  height: 50,
  color: 0xff7f50,
  emoji: '🍊',
};

const circleShape: ShapeConfig = {
  type: 'circle',
  x: 0,
  y: 0,
  width: 80,
  height: 80,
  color: 0x98fb98,
};

describe('贴图清单解析', () => {
  it('清单为空 / 不是对象 → 空清单（全部走现有纯色模式）', () => {
    for (const raw of [null, undefined, 42, 'x', [], { textures: 'nope' }]) {
      const parsed = parseTextureManifest(raw);
      expect(parsed.textures.size).toBe(0);
      expect(parsed.atlases.size).toBe(0);
    }
  });

  it('条目支持对象与字符串两种写法', () => {
    const parsed = parseTextureManifest({
      textures: {
        'shape:circle': { file: 'lemon.png', scale: 1.5, fit: 'contain' },
        'emoji:🍊': 'orange.png',
      },
    });
    expect(parsed.textures.size).toBe(2);
    expect(parsed.textures.get('shape:circle')).toEqual({
      file: 'lemon.png',
      scale: 1.5,
      fit: 'contain',
    });
    expect(parsed.textures.get('emoji:🍊')).toEqual({ file: 'orange.png' });
  });

  it('写坏的条目被丢掉（一个错条目不该拖垮整个清单）', () => {
    const parsed = parseTextureManifest({
      textures: {
        good: { file: 'a.png' },
        noTarget: { fit: 'cover' },
        badFrame: { atlas: 'x' },
        notObject: 7,
      },
    });
    expect([...parsed.textures.keys()]).toEqual(['good']);
  });

  it('图集：一张图 + 若干帧（帧矩形写错就整份图集作废）', () => {
    const parsed = parseTextureManifest({
      atlases: {
        fruits: {
          sheet: 'fruits.png',
          frames: { orange: { x: 0, y: 0, w: 128, h: 128 } },
        },
        broken: { sheet: 'b.png', frames: { a: { x: 0, y: 0 } } },
      },
    });
    expect(parsed.atlases.size).toBe(1);
    const atlas = parsed.atlases.get('fruits');
    expect(atlas?.sheet).toBe('fruits.png');
    expect(atlas?.frames.get('orange')?.width).toBe(128);
  });

  it('规格解析：scale / fit 只接受合法值', () => {
    expect(parseTextureSpec({ file: 'a.png', scale: 0 })).toEqual({ file: 'a.png' });
    expect(parseTextureSpec({ file: 'a.png', scale: -1 })).toEqual({ file: 'a.png' });
    expect(parseTextureSpec({ file: 'a.png', fit: 'nope' })).toEqual({ file: 'a.png' });
    expect(parseTextureSpec({ atlas: 'a', frame: 'f' })).toEqual({ atlas: 'a', frame: 'f' });
    expect(parseTextureSpec({})).toBeNull();
    expect(parseTextureSpec(null)).toBeNull();
  });

  it('出厂清单（data/textures.json）能解析（美术素材到位后这里会非空）', () => {
    const parsed = parseTextureManifest(texturesJson);
    expect(parsed).toBeTruthy();
    expect(typeof parsed.base).toBe('string');
  });
});

describe('形状 id 的优先级', () => {
  it('先具体后通用：level#序号 → level → emoji → shape 类型 → 兜底', () => {
    expect(textureKeyCandidates('mvp-rect-01', rectShape, 0)).toEqual([
      'level:mvp-rect-01#0',
      'level:mvp-rect-01',
      'emoji:🍊',
      'shape:rect',
      '*',
    ]);
  });

  it('没有 emoji 的形状跳过 emoji 那一档', () => {
    expect(textureKeyCandidates('lv', circleShape, 1)).toEqual([
      'level:lv#1',
      'level:lv',
      'shape:circle',
      '*',
    ]);
  });

  it('命中的是清单里存在的第一个候选键', () => {
    const manifest = parseTextureManifest({
      textures: { 'shape:rect': { file: 'generic.png' }, 'emoji:🍊': { file: 'orange.png' } },
    });
    expect(resolveTextureKey(manifest, 'mvp-rect-01', rectShape, 0)).toBe('emoji:🍊');
    expect(resolveTextureKey(manifest, 'other', circleShape, 0)).toBeNull();
  });

  it('关卡专属的键优先于语义键', () => {
    const manifest = parseTextureManifest({
      textures: {
        'emoji:🍊': { file: 'orange.png' },
        'level:mvp-rect-01': { file: 'level-one.png' },
      },
    });
    expect(resolveTextureKey(manifest, 'mvp-rect-01', rectShape, 0)).toBe('level:mvp-rect-01');
  });
});

describe('降级纪律', () => {
  it('清单为空 → 没有任何物体拿得到贴图（走纯色 + emoji）', () => {
    const store = new TextureStore();
    store.setManifest(parseTextureManifest({}), true);
    expect(store.bindingFor('mvp-rect-01', rectShape, 0)).toBeNull();
  });

  it('清单有条目但贴图没加载成功 → 同样拿不到贴图（不崩、不白屏）', () => {
    const store = new TextureStore();
    store.setManifest(
      parseTextureManifest({ textures: { 'emoji:🍊': { file: 'no-such-file.png' } } }),
      true,
    );
    // 没有预载（= 加载失败）→ 没有绑定
    expect(store.bindingFor('mvp-rect-01', rectShape, 0)).toBeNull();
    expect(store.stats.loaded).toBe(0);
  });
});

describe('贴图与形状的贴合', () => {
  const texture = { width: 128, height: 128 } as never;

  it('cover：铺满形状包围盒（长边对齐）', () => {
    // 盒子 200×100，贴图 128×128 → cover 取 max(200/128, 100/128)
    expect(fitScale(texture, { x: 0, y: 0, width: 200, height: 100 }, 'cover', 1)).toBeCloseTo(
      200 / 128,
      6,
    );
  });

  it('contain：完整放进形状包围盒（短边对齐）', () => {
    expect(fitScale(texture, { x: 0, y: 0, width: 200, height: 100 }, 'contain', 1)).toBeCloseTo(
      100 / 128,
      6,
    );
  });

  it('额外缩放系数生效', () => {
    expect(fitScale(texture, { x: 0, y: 0, width: 128, height: 128 }, 'cover', 2)).toBeCloseTo(2, 6);
  });
});
