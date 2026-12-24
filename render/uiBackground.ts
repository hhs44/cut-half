/**
 * 场景背景（阶段 2 · UI 改造线）
 *
 * 官方驳回第一条：「主界面 / 选关 / 核心游玩界面大面积**纯色空底**」。
 *
 * 本文件把「一块纯色矩形」换成**三层**：
 *
 *   1. **底色渐变** —— 三档暖色渐变（上亮 → 中 → 下沉），色相在切物题材的暖色域里；
 *   2. **程序化纹理** —— 代码画的光斑 + 细颗粒（出厂就有，不依赖任何素材）；
 *   3. **可插拔材质层** —— 美术官的位图（`assets/ui/<slot>.png`），
 *      拉不到 / 404 / 容器不支持位图 → **静默降级**回前两层。
 *
 * 换素材只改 `UiTheme.material.slots` + 换 PNG —— 渲染代码不认任何文件名。
 */

import { Assets, Container, FillGradient, Graphics, Sprite, Texture, TilingSprite } from 'pixi.js';
import { DESIGN_HEIGHT, DESIGN_WIDTH } from '../core';
import { UiTheme } from './uiTheme';
import { lighten, mixColor, threeStopGradient } from './uiPaint';
import { resolveAssetUrl } from './textures';

/** 场景名（对应 `UiTheme.scene` 的渐变组） */
export type SceneBackground = 'menu' | 'levelselect' | 'game' | 'endless' | 'achievements';

/* ------------------------------------------------------------------ 程序化纹理 */

/** 确定性伪随机（同样的种子 → 同样的纹理，每次启动画面一致） */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 程序化纹理：顶部光斑 + 几团「果汁色晕」+ 细颗粒。
 *
 * 全是 Graphics 画出来的（无素材、无第三方资源），低端机也是几十个图元。
 */
function drawProceduralTexture(g: Graphics, tint: number, strength: number): void {
  if (strength <= 0) return;
  const rnd = mulberry32(0x5eed);
  const alpha = Math.max(0, Math.min(1, strength));

  // 顶部柔光（自上而下的光）
  g.ellipse(DESIGN_WIDTH / 2, -60, DESIGN_WIDTH * 0.85, 520);
  g.fill({ color: 0xffffff, alpha: 0.22 * alpha });

  // 果汁色晕（暖色大色块，打散大面积纯色）
  const blobs = [
    { x: 0.18, y: 0.22, r: 0.34, c: UiTheme.color.brandSoft },
    { x: 0.84, y: 0.34, r: 0.28, c: UiTheme.color.honeySoft },
    { x: 0.28, y: 0.78, r: 0.3, c: UiTheme.color.honey },
    { x: 0.9, y: 0.86, r: 0.24, c: UiTheme.color.brandSoft },
    { x: 0.55, y: 0.55, r: 0.2, c: 0xffffff },
  ];
  for (const b of blobs) {
    g.ellipse(b.x * DESIGN_WIDTH, b.y * DESIGN_HEIGHT, b.r * DESIGN_WIDTH, b.r * DESIGN_WIDTH * 0.86);
    g.fill({ color: b.c, alpha: 0.16 * alpha });
  }

  // 细颗粒（很小很淡，制造「纸纹 / 果肉」的质感）
  for (let i = 0; i < 130; i += 1) {
    const x = rnd() * DESIGN_WIDTH;
    const y = rnd() * DESIGN_HEIGHT;
    const r = 1.5 + rnd() * 3.5;
    g.circle(x, y, r);
    g.fill({ color: tint, alpha: 0.05 * alpha });
  }
}

/* ------------------------------------------------------------------ 渐变 */

/** 场景的底色渐变（三档） */
export function sceneStops(scene: SceneBackground, baseColor?: number): number[] {
  if (scene === 'game' && baseColor !== undefined) {
    // 游戏场景的底色由**关卡背景色**派生（章节主题色），
    // 但整体往暖色域拉 —— 官方要求「色调统一，不要冷色科技风」。
    return [
      mixColor(lighten(baseColor, 0.5), UiTheme.color.honeySoft, 0.32),
      mixColor(baseColor, UiTheme.color.honeySoft, 0.12),
      mixColor(baseColor, UiTheme.color.brand, 0.1),
    ];
  }
  const cfg = UiTheme.scene[scene];
  return [cfg.stops[0], cfg.stops[1], cfg.stops[2]];
}

/** 三档渐变对象（`textureSpace: 'local'` → 与形状尺寸无关，可复用） */
function stopsGradient(stops: number[]): FillGradient {
  return threeStopGradient(stops);
}

/* ------------------------------------------------------------------ 材质层 */

/** 材质槽 → 贴图（只有加载成功的才有） */
const materialTextures = new Map<string, Texture>();

/** 单个材质的加载超时（毫秒） */
const MATERIAL_TIMEOUT_MS = 6000;

/**
 * 拉全部 UI 材质（**永不抛错**）。
 *
 * 失败 / 超时 / 容器不支持位图 → 该槽位缺席 → 背景只剩「渐变 + 程序化纹理」。
 */
export async function loadUiMaterials(): Promise<Map<string, Texture>> {
  const slots = UiTheme.material.slots;
  const base = UiTheme.material.base;
  await Promise.all(
    Object.entries(slots).map(async ([slot, def]) => {
      const url = resolveAssetUrl(`${base}${def.file}`);
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        const loading = Assets.load<Texture>(url)
          .then((t) => t ?? null)
          .catch(() => null);
        const timeout = new Promise<null>((r) => {
          timer = setTimeout(() => r(null), MATERIAL_TIMEOUT_MS);
        });
        const texture = await Promise.race([loading, timeout]);
        if (texture && 'width' in texture) materialTextures.set(slot, texture as Texture);
      } catch {
        /* 拉不到就缺席 —— 静默降级 */
      } finally {
        if (timer !== null) clearTimeout(timer);
      }
    }),
  );
  // 材质到位 → 给所有已建的背景补挂上（之前建的场景也在内）
  applyLoadedMaterials();
  return materialTextures;
}

/** 某个槽位的材质贴图（没有 → null） */
export function uiMaterialFor(slot: string): Texture | null {
  return materialTextures.get(slot) ?? null;
}

/**
 * 面板底纹层（美术官的 panel.png，平铺）。
 *
 * 材质缺席 → 返回 null（面板只有渐变底 + 描边，不报错）。
 */
export function panelTextureNode(): TilingSprite | null {
  const texture = uiMaterialFor('panel');
  if (!texture) return null;
  const def = UiTheme.material.slots.panel;
  const tiled = new TilingSprite({ texture, width: DESIGN_WIDTH, height: DESIGN_HEIGHT });
  const k = texture.width > 0 ? def.w / texture.width : 1;
  tiled.tileScale.set(k);
  tiled.alpha = UiTheme.panel.textureAlpha;
  return tiled;
}

/**
 * 已建的背景（按槽位登记）。
 *
 * 材质是**异步**加载的，而场景（选关 / 无尽 / 成就）是**按需**建的 ——
 * 有些场景在材质到位之后才建，有些在之前建。
 *
 * 这里登记所有已建的背景，材质到位后统一补挂一次：
 * 「之前建的」补上，「之后建的」在 `buildBackground` 里直接挂上。
 */
const backgroundsBySlot = new Map<string, Set<(slot: string | null) => void>>();

/** 材质到位后，把所有已建的背景补挂上材质层 */
function applyLoadedMaterials(): void {
  for (const [slot, setters] of backgroundsBySlot) {
    if (!materialTextures.has(slot)) continue;
    for (const setter of setters) setter(slot);
  }
}

/* ------------------------------------------------------------------ 背景容器 */

/** 背景容器的句柄 */
export interface BackgroundView {
  /** 容器（加到场景层的最底下） */
  container: Container;
  /** 换材质（素材到位后调一次；传 null = 退回纯渐变 + 程序化纹理） */
  setMaterial(slot: string | null): void;
  /** 换底色（游戏场景换关时调；重画渐变 + 程序化纹理） */
  setBaseColor(color: number): void;
  /** 底色（画布清屏色用；与画面底端一致，黑边不突兀） */
  baseColor: number;
}

/**
 * 建一个场景背景。
 *
 * @param scene     场景名（决定默认渐变）
 * @param baseColor 覆盖底色（游戏场景传关卡背景色）
 * @param slot      材质槽名（null = 不挂材质层）
 */
export function buildBackground(
  scene: SceneBackground,
  baseColor?: number,
  slot: string | null = scene,
): BackgroundView {
  const container = new Container();
  const bg = new Graphics();
  const grainLayer = new Graphics();
  container.addChild(bg, grainLayer);

  let stops = sceneStops(scene, baseColor);

  const repaint = (): void => {
    bg.clear();
    bg.rect(0, 0, DESIGN_WIDTH, DESIGN_HEIGHT);
    bg.fill(stopsGradient(stops));
    grainLayer.clear();
    drawProceduralTexture(grainLayer, stops[2], UiTheme.scene[scene].grain);
  };
  repaint();

  // 3) 材质层（素材到位才有）
  let materialNode: Sprite | TilingSprite | null = null;
  const setMaterial = (nextSlot: string | null): void => {
    if (materialNode) {
      container.removeChild(materialNode);
      materialNode.destroy();
      materialNode = null;
    }
    if (!nextSlot) return;
    const texture = uiMaterialFor(nextSlot);
    if (!texture) return;
    const def = UiTheme.material.slots[nextSlot];
    if (def && def.mode === 'tile') {
      // 平铺：把贴图缩到槽位声明的尺寸再铺满全屏
      const tiled = new TilingSprite({
        texture,
        width: DESIGN_WIDTH,
        height: DESIGN_HEIGHT,
      });
      const k = texture.width > 0 ? def.w / texture.width : 1;
      tiled.tileScale.set(k);
      materialNode = tiled;
    } else {
      const sprite = new Sprite(texture);
      const scale = Math.max(
        DESIGN_WIDTH / (texture.width || 1),
        DESIGN_HEIGHT / (texture.height || 1),
      );
      sprite.anchor.set(0.5);
      sprite.x = DESIGN_WIDTH / 2;
      sprite.y = DESIGN_HEIGHT / 2;
      sprite.scale.set(scale);
      materialNode = sprite;
    }
    materialNode.alpha = UiTheme.material.alpha;
    container.addChild(materialNode);
  };
  setMaterial(slot);

  // 登记到槽位表：材质到位后（`loadUiMaterials`）统一补挂
  if (slot) {
    let setters = backgroundsBySlot.get(slot);
    if (!setters) {
      setters = new Set();
      backgroundsBySlot.set(slot, setters);
    }
    setters.add(setMaterial);
  }

  return {
    container,
    setMaterial,
    setBaseColor(color: number) {
      stops = sceneStops(scene, color);
      repaint();
    },
    get baseColor(): number {
      return stops[2];
    },
  };
}
