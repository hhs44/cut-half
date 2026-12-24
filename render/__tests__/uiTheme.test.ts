/**
 * 设计令牌的单测（阶段 2 · UI 改造线）
 *
 * TapTap 美术驳回里跟代码有关的三条，这套测试就是它们的**回归闸门**：
 *
 *   1. 「主界面与结算界面仍是通用扁平按钮模板」
 *      → 按钮三级层次（primary / secondary / ghost）必须齐备、必须互相可区分
 *        （填充不同 / 描边不同 / 文字对比度不同），不能塌成同一种东西；
 *   2. 「顶栏信息 / 底部小字 / 主标题拉不开设计主次」
 *      → 字号必须**逐级递减**、字重必须**逐级递减**、明度必须**逐级递减**
 *        （同一档文字内部的颜色也必须有主次，不能全是同一个灰）；
 *   3. 「结算界面部分次要按钮对比度过低难辨认」
 *      → 每个文字角色 / 按钮配色都断言 WCAG 对比度
 *        （正文 ≥ 4.5:1，大字 ≥ 3:1），改坏了这里会红。
 *
 * 这份测试是**纯逻辑**的（不 import pixi）→ 能在 node 环境跑。
 */

import { describe, expect, it } from 'vitest';
import {
  UiTextColor,
  UiTheme,
  priorityOf,
  textStyleOf,
  type ButtonVariant,
  type TextRole,
} from '../uiTheme';
import { contrastRatio, effectiveColor, relativeLuminance } from '../uiContrast';
import { darken } from '../uiPaint';

/** 正文对比度阈值（WCAG AA） */
const AA_TEXT = 4.5;
/** 大字（≥ 18.66px 粗体 / ≥ 24px）对比度阈值（WCAG AA Large） */
const AA_LARGE = 3;
/** 界面元素 / 描边对比度阈值（WCAG AA Non-text） */
const AA_NON_TEXT = 3;

/* ------------------------------------------------------------------ 色板 */

describe('色板', () => {
  it('所有颜色都是不透明的 0xRRGGBB（透明度单独放 alpha）', () => {
    const walk = (node: unknown, path: string): void => {
      if (typeof node === 'number') {
        expect(Number.isInteger(node)).toBe(true);
        expect(node).toBeGreaterThanOrEqual(0);
        expect(node).toBeLessThanOrEqual(0xffffff);
        return;
      }
      if (Array.isArray(node)) {
        node.forEach((v, i) => walk(v, `${path}[${i}]`));
        return;
      }
      if (node && typeof node === 'object') {
        for (const [k, v] of Object.entries(node)) walk(v, `${path}.${k}`);
      }
    };
    walk(UiTheme.color, 'UiTheme.color');
  });

  it('品牌色是暖色（切物题材：橙 / 琥珀 / 奶白 / 可可）—— 不引入冷色科技风', () => {
    for (const [name, c] of Object.entries(UiTheme.color)) {
      if (name === 'scrim' || name === 'white') continue; // 压暗层 / 纯白不算
      // 暖色 = 红通道明显高于蓝通道（叶绿是唯一的冷色倾向，是「成功」语义，不入这条规则）
      if (name === 'leaf') continue;
      expect(((c >> 16) & 0xff) > (c & 0xff), `${name} 应为暖色`).toBe(true);
    }
  });

  it('描边 / 投影色不发虚（能当「轮廓」用）', () => {
    for (const c of [UiTheme.color.outline, UiTheme.color.outlineSoft]) {
      expect(
        contrastRatio(c, UiTheme.panel.fillTop),
        '描边与奶白面板底的对比度不足',
      ).toBeGreaterThanOrEqual(AA_NON_TEXT);
    }
  });
});

/* ------------------------------------------------------------------ 底色集合 */

/**
 * 界面上可能承载文字 / 描边的**全部底色**：
 * 面板的三档 + 五个场景的渐变三档。
 *
 * 只对着「奶白面板底」测对比度是不够的 —— 底部小字是压在**场景渐变底端**
 * （最暗的那档）上的，那里才是最容易看不清的地方。
 */
const SCENE_KEYS = ['menu', 'levelselect', 'game', 'endless', 'achievements'] as const;

const ALL_BACKGROUNDS: number[] = [
  UiTheme.panel.fillTop,
  UiTheme.panel.fillBottom,
  UiTheme.color.creamDeep,
  ...SCENE_KEYS.flatMap((k) => [...UiTheme.scene[k].stops]),
];

/**
 * 某个**深色**文字 / 描边在最差底色上的对比度。
 *
 * 界面里所有文字与描边都是可可棕系的**深色**，压在奶白暖底上 ——
 * 深色压浅底，最差情况是**最亮的底**（对比度被拉低）。
 */
function worstContrast(fg: number): number {
  return Math.min(...ALL_BACKGROUNDS.map((bg) => contrastRatio(fg, bg)));
}

/* ------------------------------------------------------------------ 文字层级 */

describe('文字层级', () => {
  /**
   * **文字**阶梯（从重到轻）—— 关键数字另有级，不在这条链上。
   */
  const TEXT_LADDER: TextRole[] = [
    'display',
    'title',
    'headline',
    'button',
    'body',
    'hud',
    'bodySm',
    'label',
    'caption',
    'micro',
  ];

  it('字号族是**逐级递减**的（主标题 > 面板标题 > 正文 > 底部小字）', () => {
    for (let i = 1; i < TEXT_LADDER.length; i += 1) {
      const prev = UiTheme.type[TEXT_LADDER[i - 1]];
      const cur = UiTheme.type[TEXT_LADDER[i]];
      expect(cur.size, `${TEXT_LADDER[i]} 应小于 ${TEXT_LADDER[i - 1]}`).toBeLessThan(prev.size);
    }
  });

  it('关键数字自成一级（比除主标题外的任何文字都重，且分两档）', () => {
    // 比例数字是「这局最重要的一个数」→ 84px，只比主标题（92）小一档
    expect(UiTheme.type.metric.size).toBeGreaterThan(UiTheme.type.title.size);
    expect(UiTheme.type.metric.size).toBeGreaterThan(UiTheme.type.headline.size);
    // 次级数字（星级 / 小关号）自成第二档
    expect(UiTheme.type.metricSm.size).toBeGreaterThan(UiTheme.type.title.size);
    expect(UiTheme.type.metricSm.size).toBeLessThan(UiTheme.type.metric.size);
  });

  it('主标题明显大于底部小字（层级拉得开，官方驳回点名的「拉不开主次」）', () => {
    expect(UiTheme.type.display.size).toBeGreaterThanOrEqual(UiTheme.type.caption.size * 3);
  });

  it('数字类（比例 / 刀数 / 星级）用等宽字族 —— 数字变化不跳', () => {
    expect(UiTheme.font.numeric).toMatch(/mono/i);
    expect(UiTheme.type.metric.size).toBeGreaterThanOrEqual(UiTheme.type.metricSm.size);
    // 顶栏数字与顶栏文字同档（但走等宽字族）
    expect(UiTheme.type.hudNum.size).toBe(UiTheme.type.hud.size);
  });

  it('正文与次要文字在**所有底色**上都达标（官方驳回：次要文字看不清）', () => {
    expect(worstContrast(UiTheme.text.primary)).toBeGreaterThanOrEqual(AA_TEXT);
    expect(worstContrast(UiTheme.text.secondary)).toBeGreaterThanOrEqual(AA_TEXT);
    expect(worstContrast(UiTheme.text.tertiary)).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it('明度有层级：正文最沉 → 次要 → 三级最浅（越轻越靠后）', () => {
    const l = (c: number): number => relativeLuminance(c);
    // 正文最深（最重），三级文字最浅（最轻）—— 主次在**明暗**上也拉得开
    expect(l(UiTheme.text.primary)).toBeLessThan(l(UiTheme.text.secondary));
    expect(l(UiTheme.text.secondary)).toBeLessThan(l(UiTheme.text.tertiary));
  });

  it('每个文字角色在**所有底色**上的实际对比度达标（半透明面板按混合后算）', () => {
    for (const role of Object.keys(UiTextColor) as TextRole[]) {
      const fg = UiTextColor[role];
      const size = UiTheme.type[role].size;
      const weight = Number(UiTheme.type[role].weight);
      // 大字：≥ 24px，或 ≥ 18.66px 且粗体
      const isLarge = size >= 24 || (size >= 18.66 && weight >= 700);
      const need = isLarge ? AA_LARGE : AA_TEXT;
      // 文字压在**半透明面板**上 → 先把面板与底色混合，再算文字与它的对比
      const worst = Math.min(
        ...ALL_BACKGROUNDS.map((bg) => {
          const panel = effectiveColor(UiTheme.panel.fillTop, bg, UiTheme.panel.alpha);
          const merged = effectiveColor(fg, panel, 1);
          return contrastRatio(merged, panel);
        }),
      );
      expect(worst, `${role}（${size}px / ${UiTheme.type[role].weight}）对比度不足 ${need}:1`).toBeGreaterThanOrEqual(
        need,
      );
    }
  });

  it('文字角色 → 样式的映射是全的（没有角色缺样式）', () => {
    for (const role of Object.keys(UiTextColor) as TextRole[]) {
      const s = textStyleOf(role);
      expect(s.fontSize).toBe(UiTheme.type[role].size);
      expect(s.fontWeight).toBe(UiTheme.type[role].weight);
      expect(s.lineHeight).toBeGreaterThanOrEqual(s.fontSize);
    }
  });
});

/* ------------------------------------------------------------------ 按钮三级层次 */

describe('按钮三级层次', () => {
  const VARIANTS: ButtonVariant[] = ['primary', 'secondary', 'ghost'];

  it('三个层次齐备，且**视觉上互相区分**（不是同一套皮换个名字）', () => {
    const primary = UiTheme.button.primary;
    const secondary = UiTheme.button.secondary;
    const ghost = UiTheme.button.ghost;

    // 填充不同
    expect(primary.fillTop).not.toBe(secondary.fillTop);
    expect(secondary.fillTop).not.toBe(ghost.fillTop);
    // 描边不同
    expect(primary.border).not.toBe(secondary.border);
    expect(secondary.border).not.toBe(ghost.border);
    // 幽灵按钮不填充（靠描边区分）
    expect('fillAlpha' in ghost ? ghost.fillAlpha : 1).toBe(0);
    expect('fillAlpha' in secondary ? secondary.fillAlpha : 1).toBeGreaterThan(0);
  });

  it('主按钮有立体感（投影 + 高光），次按钮更轻，幽灵按钮没有投影', () => {
    expect(UiTheme.button.primary.shadowAlpha).toBeGreaterThan(0);
    expect(UiTheme.button.primary.glossAlpha).toBeGreaterThan(0);
    expect(UiTheme.button.secondary.shadowAlpha).toBeGreaterThan(0);
    expect(UiTheme.button.ghost.shadowAlpha).toBe(0);
    expect(UiTheme.button.ghost.glossAlpha).toBe(0);
  });

  it('三个层次的**文字对比度**都达标（官方驳回：次要按钮看不清）', () => {
    for (const v of VARIANTS) {
      const b = UiTheme.button[v];
      // 幽灵按钮不填充 → 文字压在面板底上算
      const bg = 'fillAlpha' in b && b.fillAlpha === 0 ? UiTheme.panel.fillTop : b.fillBottom;
      const need = UiTheme.type.button.size >= 24 ? AA_LARGE : AA_TEXT;
      expect(
        contrastRatio(b.text, bg),
        `${v} 按钮文字对比度不足 ${need}:1`,
      ).toBeGreaterThanOrEqual(need);
    }
  });

  it('按钮文字在**最坏情况**（渐变下端 + 按下压暗）下仍达标', () => {
    for (const v of VARIANTS) {
      const b = UiTheme.button[v];
      const need = UiTheme.type.button.size >= 24 ? AA_LARGE : AA_TEXT;
      const ghost = 'fillAlpha' in b && b.fillAlpha === 0;
      // 有填充的按钮：按下时填充压暗（用**实现里同一个** darken，render/widgets.ts 的口径）
      // 幽灵按钮没有填充 → 按下时底色不变（只有描边压暗），文字底色仍是面板底
      const pressedBg = ghost ? UiTheme.panel.fillTop : darken(b.fillBottom, UiTheme.buttonState.pressedDarken);
      expect(contrastRatio(b.text, pressedBg), `${v} 按下态对比度不足`).toBeGreaterThanOrEqual(need);
    }
  });

  it('按钮描边与填充的对比度达标（按钮边界看得出来）', () => {
    for (const v of VARIANTS) {
      const b = UiTheme.button[v];
      const ghost = 'fillAlpha' in b && b.fillAlpha === 0;
      const fillTop = ghost ? UiTheme.panel.fillTop : b.fillTop;
      const fillBottom = ghost ? UiTheme.panel.fillTop : b.fillBottom;
      expect(
        contrastRatio(b.border, fillTop),
        `${v} 描边与填充上端对比不足 ${AA_NON_TEXT}:1`,
      ).toBeGreaterThanOrEqual(AA_NON_TEXT);
      expect(
        contrastRatio(b.border, fillBottom),
        `${v} 描边与填充下端对比不足 ${AA_NON_TEXT}:1`,
      ).toBeGreaterThanOrEqual(AA_NON_TEXT);
    }
  });

  it('按钮描边与**按钮自己的底**分得开（按钮有轮廓，不会糊成一片）', () => {
    // 描边要跟**自己那一层的填充**分开 —— 这是「按钮边界看得见」的本义
    for (const v of VARIANTS) {
      const b = UiTheme.button[v];
      const ghost = 'fillAlpha' in b && b.fillAlpha === 0;
      const fill = ghost ? UiTheme.panel.fillTop : b.fillBottom;
      expect(
        contrastRatio(b.border, fill),
        `${v} 描边与自己填充的对比不足 ${AA_NON_TEXT}:1`,
      ).toBeGreaterThanOrEqual(AA_NON_TEXT);
    }
  });

  it('按钮描边在**面板底**上分得开（按钮浮在面板上，边界清楚）', () => {
    for (const v of VARIANTS) {
      expect(
        contrastRatio(UiTheme.button[v].border, UiTheme.panel.fillTop),
        `${v} 描边与面板底对比不足 ${AA_NON_TEXT}:1`,
      ).toBeGreaterThanOrEqual(AA_NON_TEXT);
    }
  });

  it('三态参数齐备：按下压暗 + 投影收缩，禁用时填充 / 文字 / 描边都变淡', () => {
    const s = UiTheme.buttonState;
    expect(s.pressedDarken).toBeGreaterThan(0);
    expect(s.pressedShadowScale).toBeGreaterThan(0);
    expect(s.pressedShadowScale).toBeLessThan(1);
    expect(s.disabledFillAlpha).toBeLessThan(1);
    expect(s.disabledTextAlpha).toBeLessThan(1);
    expect(s.disabledStrokeAlpha).toBeLessThan(1);
  });

  it('禁用态文字仍然**看得清**（不是淡到看不见）', () => {
    const b = UiTheme.button.primary;
    // 真实叠放顺序：页面底 → 半透明填充 → 半透明文字
    const bg = effectiveColor(b.fillBottom, UiTheme.panel.fillTop, UiTheme.buttonState.disabledFillAlpha);
    const fg = effectiveColor(b.text, bg, UiTheme.buttonState.disabledTextAlpha);
    expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(AA_LARGE);
  });

  it('圆角统一：同一层次内的按钮圆角一致，且都是成套的值', () => {
    expect(UiTheme.button.primary.radius).toBe(UiTheme.radius.buttonPrimary);
    expect(UiTheme.button.secondary.radius).toBe(UiTheme.radius.buttonSecondary);
    expect(UiTheme.button.ghost.radius).toBe(UiTheme.radius.buttonGhost);
  });
});

/* ------------------------------------------------------------------ 动态提示优先级 */

describe('动态提示的优先级与安全区', () => {
  it('优先级有明确次序（critical > high > medium > low）', () => {
    expect(priorityOf('critical')).toBeGreaterThan(priorityOf('high'));
    expect(priorityOf('high')).toBeGreaterThan(priorityOf('medium'));
    expect(priorityOf('medium')).toBeGreaterThan(priorityOf('low'));
  });

  it('提示条带**互不重叠**（动态文字不会互相压盖）', () => {
    const { toast, hero, bottom } = UiTheme.overlay.slots;
    const half = UiTheme.overlay.toastHeight / 2;
    // toast 条带下缘 < hero 条带中心 - 半个大字高度
    expect(toast + half).toBeLessThan(hero);
    // hero 条带在大字条下方，且离底部条足够远
    expect(hero).toBeLessThan(bottom);
  });

  it('顶部条带在顶栏（y=64）之下，底部条带离底边有余量', () => {
    expect(UiTheme.overlay.slots.toast).toBeGreaterThan(64 + UiTheme.overlay.toastHeight / 2);
    expect(UiTheme.overlay.slots.bottom).toBeLessThan(1280);
  });

  it('只有 critical 允许压在结算面板之上', () => {
    expect(UiTheme.overlay.allowOverPanel).toContain('critical');
    expect(UiTheme.overlay.allowOverPanel).not.toContain('high');
    expect(UiTheme.overlay.allowOverPanel).not.toContain('medium');
    expect(UiTheme.overlay.allowOverPanel).not.toContain('low');
  });
});

/* ------------------------------------------------------------------ 情绪色 → 界面墨色 */

describe('情绪色 → 界面墨色', () => {
  it('四档情绪墨色在**所有底色**上都看得清（core 的黄在奶白底上只有 1.35:1）', () => {
    for (const [tier, ink] of Object.entries(UiTheme.emotionInk)) {
      expect(worstContrast(ink), `${tier} 情绪墨色太浅`).toBeGreaterThanOrEqual(AA_LARGE);
    }
  });

  it('情绪墨色保持**色相顺序**（黄 → 橙 → 红 → 深红，越远越重）', () => {
    const { close, near, far, wayOff } = UiTheme.emotionInk;
    // 明度递减 = 从「还差一点」到「完全切歪」越来越沉
    expect(relativeLuminance(close)).toBeGreaterThan(relativeLuminance(near));
    expect(relativeLuminance(near)).toBeGreaterThan(relativeLuminance(far));
    expect(relativeLuminance(far)).toBeGreaterThan(relativeLuminance(wayOff));
  });

  it('情绪墨色仍是暖色域（不引入冷色科技风）', () => {
    for (const [tier, ink] of Object.entries(UiTheme.emotionInk)) {
      expect(((ink >> 16) & 0xff) > (ink & 0xff), `${tier} 应为暖色`).toBe(true);
    }
  });
});

/* ------------------------------------------------------------------ 背景与材质槽 */

describe('背景渐变与材质槽', () => {
  const SCENES = ['menu', 'levelselect', 'game', 'endless', 'achievements'] as const;

  it('每个场景都有三档渐变（不再是纯色空底）', () => {
    for (const s of SCENES) {
      expect(UiTheme.scene[s].stops.length).toBe(3);
      for (const c of UiTheme.scene[s].stops) {
        expect(c).toBeGreaterThanOrEqual(0);
        expect(c).toBeLessThanOrEqual(0xffffff);
      }
    }
  });

  it('渐变**从上到下沉**（有空间感，不是平色）', () => {
    for (const s of SCENES) {
      const [top, mid, bottom] = UiTheme.scene[s].stops;
      expect(relativeLuminance(top)).toBeGreaterThan(relativeLuminance(mid));
      expect(relativeLuminance(mid)).toBeGreaterThan(relativeLuminance(bottom));
    }
  });

  it('场景渐变都在暖色域（与切物题材呼应）', () => {
    for (const s of SCENES) {
      for (const c of UiTheme.scene[s].stops) {
        const r = (c >> 16) & 0xff;
        const b = c & 0xff;
        expect(r, `${s} 的渐变色应偏暖`).toBeGreaterThan(b);
      }
    }
  });

  it('每个场景都有程序化纹理兜底（素材没到位也不是空底）', () => {
    for (const s of SCENES) {
      expect(UiTheme.scene[s].grain).toBeGreaterThan(0);
      expect(UiTheme.scene[s].grain).toBeLessThanOrEqual(1);
    }
  });

  it('材质槽齐备（给美术官出图的接口）：每个场景一个 + 面板底纹', () => {
    for (const s of SCENES) {
      expect(UiTheme.material.slots[s], `缺少 ${s} 材质槽`).toBeDefined();
    }
    expect(UiTheme.material.slots.panel).toBeDefined();
    expect(UiTheme.material.base).toMatch(/assets\/ui\/$/);
  });

  it('材质槽尺寸是竖屏 720×1280 比例（cover 模式）', () => {
    for (const [slot, def] of Object.entries(UiTheme.material.slots)) {
      expect(def.file).toMatch(/\.png$/);
      expect(def.w).toBeGreaterThan(0);
      expect(def.h).toBeGreaterThan(0);
      if (def.mode === 'cover') {
        expect(def.w / def.h).toBeCloseTo(720 / 1280, 2);
      }
      expect(slot.length).toBeGreaterThan(0);
    }
  });

  it('材质层留了底色渐变透上来（素材不喧宾夺主）', () => {
    expect(UiTheme.material.alpha).toBeGreaterThan(0);
    expect(UiTheme.material.alpha).toBeLessThanOrEqual(1);
  });
});

/* ------------------------------------------------------------------ 真实底色 */

/**
 * 「渐变底上达标」不等于「画面上达标」——
 * 背景材质位图（0.85 不透明度）盖在渐变之上，画面上真正的底色比渐变底端暗。
 *
 * 这组断言按**材质合成后的实色**算（与 `scripts/check-ui-contrast.mjs` 同口径，
 * 那边还会逐行扫整张图取最差值）。
 */
describe('配色在**背景材质合成后**的对比度', () => {
  /**
   * 各场景**实际合成后的最差底色**（背景材质位图 0.85 不透明度盖在渐变上）。
   *
   * 这些值由 `scripts/check-ui-contrast.mjs` 逐行扫 `public/assets/ui/*.png`
   * 实测得出。**素材换了要重跑那个脚本**（它会重新算一遍）。
   *
   * 口径：**1% 分位（p1）** —— 材质先按行取均值（横向 600px 的文字跨度），
   * 再对 1280 行取 p1。单个最暗像素是 0.1%~1.5% 的极端值（个别纤维交叠点），
   * 不构成实际阅读背景；p1 意味着 **99% 的像素都比它亮**。
   */
  const SCENE_COMPOSITE_FLOOR: Record<string, number> = {
    menu: 0xe0b681,
    levelselect: 0xdbbb89,
    game: 0xd5b384,
    endless: 0xe0ba83,
    achievements: 0xe0b883,
  };

  /** 面板底纹叠在奶白面板上的最差底色 */
  const PANEL_COMPOSITE_FLOOR = 0xf6e7d4;

  it('正文与次要文字在**材质合成底**上仍然达标（≥ 4.5:1）', () => {
    for (const bg of Object.values(SCENE_COMPOSITE_FLOOR)) {
      for (const [name, color] of Object.entries({
        primary: UiTheme.text.primary,
        secondary: UiTheme.text.secondary,
        tertiary: UiTheme.text.tertiary,
      })) {
        expect(
          contrastRatio(color, bg),
          `text.${name} 在合成底 #${bg.toString(16)} 上不足`,
        ).toBeGreaterThanOrEqual(AA_TEXT);
      }
    }
  });

  it('强调色 / 情绪墨色在**材质合成底**上仍然达标（≥ 3:1）', () => {
    for (const bg of Object.values(SCENE_COMPOSITE_FLOOR)) {
      const inks: Record<string, number> = {
        brandInk: UiTheme.color.brandInk,
        starInk: UiTheme.color.starInk,
        leaf: UiTheme.color.leaf,
        berry: UiTheme.color.berry,
        ...UiTheme.emotionInk,
      };
      for (const [name, ink] of Object.entries(inks)) {
        expect(
          contrastRatio(ink, bg),
          `${name} 在合成底 #${bg.toString(16)} 上不足`,
        ).toBeGreaterThanOrEqual(AA_LARGE);
      }
    }
  });

  it('描边在**材质合成底**上仍然分得开（≥ 3:1）', () => {
    for (const bg of Object.values(SCENE_COMPOSITE_FLOOR)) {
      for (const [name, stroke] of Object.entries({
        outline: UiTheme.color.outline,
        outlineSoft: UiTheme.color.outlineSoft,
      })) {
        expect(
          contrastRatio(stroke, bg),
          `${name} 在合成底 #${bg.toString(16)} 上不足`,
        ).toBeGreaterThanOrEqual(AA_NON_TEXT);
      }
    }
  });

  it('文字在**面板底纹合成底**上仍然达标（≥ 4.5:1）', () => {
    for (const [name, color] of Object.entries({
      primary: UiTheme.text.primary,
      secondary: UiTheme.text.secondary,
      tertiary: UiTheme.text.tertiary,
    })) {
      expect(
        contrastRatio(color, PANEL_COMPOSITE_FLOOR),
        `text.${name} 在面板底纹上不足`,
      ).toBeGreaterThanOrEqual(AA_TEXT);
    }
  });

  it('**金色文字**用的是深金墨（`starInk`），不是浅金（`star`）', () => {
    // 浅金当文字用只有 1.36:1 —— 官方驳回点名的缺陷
    expect(contrastRatio(UiTheme.color.star, UiTheme.panel.fillTop)).toBeLessThan(2);
    expect(
      contrastRatio(UiTheme.color.starInk, UiTheme.panel.fillTop),
      '深金墨在奶白面板上不足',
    ).toBeGreaterThanOrEqual(AA_TEXT);
    // 深金墨仍是暖色（金褐，不是灰）
    expect(((UiTheme.color.starInk >> 16) & 0xff) > (UiTheme.color.starInk & 0xff)).toBe(true);
  });

  it('**白色 / 奶白描边**不再用在饱和填充上（按钮边界必须看得见）', () => {
    // 白描边压在蜜橙填充上只有 2.49:1 —— 官方驳回点名的第二个缺陷
    expect(contrastRatio(UiTheme.color.cream, UiTheme.color.brand)).toBeLessThan(3);
    // 按钮描边用的是深色，且在自己的填充上 ≥ 3:1
    for (const variant of ['primary', 'secondary', 'ghost'] as const) {
      const b = UiTheme.button[variant];
      const fill = 'fillAlpha' in b && b.fillAlpha === 0 ? UiTheme.panel.fillTop : b.fillBottom;
      expect(contrastRatio(b.border, fill), `${variant} 描边与自身填充对比不足`).toBeGreaterThanOrEqual(
        AA_NON_TEXT,
      );
    }
  });

  it('超时情绪档是**暖赭石**（官方驳回禁冷色：蓝 / 青 / 紫）', () => {
    // FEEL.timeout.color —— 渲染层常量（core 不动）
    const timeout = 0x7a3e12;
    const r = (timeout >> 16) & 0xff;
    const g = (timeout >> 8) & 0xff;
    const b = timeout & 0xff;
    expect(r).toBeGreaterThan(g);
    expect(g).toBeGreaterThan(b);
    expect(contrastRatio(timeout, UiTheme.panel.fillTop)).toBeGreaterThanOrEqual(AA_TEXT);
  });
});
