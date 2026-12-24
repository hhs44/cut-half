/**
 * UI 设计令牌（阶段 2 · UI 改造线）
 *
 * ## 这份文件是界面层的**唯一**数值来源
 *
 * TapTap 美术驳回里跟代码有关的三条，本文件就是它们的落点：
 *
 *   1. 「主界面与结算界面仍是通用扁平按钮模板」
 *      → `UiTheme.button` 三级层次（primary / secondary / ghost）+ 三态
 *        （normal / pressed / disabled），全游戏只有这一套按钮皮肤；
 *   2. 「顶栏信息 / 底部小字 / 主标题拉不开设计主次」
 *      → `UiTheme.type` 字号族 + `UiTheme.text` 语义角色（role），
 *        角色决定字号 / 字重 / 明度 / 描边，界面代码只写 role，不写裸数字；
 *   3. 「结算界面部分次要按钮对比度过低难辨认」
 *      → 每个文字角色 / 按钮配色都在 `render/__tests__/uiTheme.test.ts` 里
 *        断言 WCAG 对比度（正文 ≥ 4.5:1，大字 ≥ 3:1），改坏了测试会红。
 *
 * ## 与 `core/theme.ts` 的关系
 *
 * `core/theme.ts` 是**玩法层**主题（切割线 / 判定色 / 掉落重力），core 与 render 共用；
 * 本文件是**界面层**主题，只给 render 用。两边不互相 import（core 不认识 UI 令牌），
 * 避免把界面装饰漏进判定侧。
 *
 * core 的情绪色（`Theme.emotion`）是**判定语义**的颜色，不保证在奶白面板上的
 * 对比度（黄色在奶白底上只有 1.35:1，看不清）。界面层用 `UiTheme.emotionInk`
 * 把四档情绪映射到**满足对比度的墨色**，core 一行不改。
 *
 * ## 给美术官的对齐口径
 *
 * 美术素材（背景材质 / 面板底纹 / 按钮贴图）按本文件的**色板**与**槽位表**出图：
 *   - 色板：`UiTheme.color`（全部是 0xRRGGBB，无透明度，透明度在 `UiTheme.alpha`）；
 *   - 槽位：`UiTheme.material.slots`（文件名 / 尺寸 / 锚点 / 平铺方式）；
 *   - 按钮三级：`UiTheme.button` 的 fill 上下渐变 + 描边色 + 文字色。
 * 素材到位后**只改 `UiTheme.material`**，别处不认任何路径。
 */

import type { EmotionTier } from '../core/emotion';

/* ------------------------------------------------------------------ 类型 */

/** 按钮的三个层次（成套游戏化框架的核心） */
export type ButtonVariant = 'primary' | 'secondary' | 'ghost';

/** 文字的语义角色 —— 界面代码写 role，不写裸字号 */
export type TextRole =
  /** 主界面主标题 */
  | 'display'
  /** 面板标题（通关 / 失败 / GameOver / 设置） */
  | 'title'
  /** 按钮文字（大） */
  | 'headline'
  /** 按钮文字（小） */
  | 'button'
  /** 关键数字大字（比例） */
  | 'metric'
  /** 关键数字（次级：星级数字 / 刀数） */
  | 'metricSm'
  /** 顶栏信息（关卡名） */
  | 'hud'
  /** 顶栏数字（刀数 —— 等宽，数字变化不跳） */
  | 'hudNum'
  /** 正文 */
  | 'body'
  /** 次要正文（说明句） */
  | 'bodySm'
  /** 小标签（按钮下的小字 / 章节名） */
  | 'label'
  /** 底部小字 */
  | 'caption'
  /** 极小字（提示行） */
  | 'micro';

/** 动态提示的优先级 —— 同一时刻只有一个「主提示」 */
export type OverlayPriority = 'critical' | 'high' | 'medium' | 'low';

/* ------------------------------------------------------------------ 令牌 */

export const UiTheme = {
  /* ---------------------------------------------------------- 色板 */

  color: {
    /* 品牌（切物题材：蜜橙 + 琥珀 + 奶白 + 可可） */
    /** 蜜橙 —— 主操作色（填充 / 装饰，不当浅底上的字色） */
    brand: 0xff7a3d,
    /** 深橘 —— 描边 / 阴影 / 深色装饰 */
    brandDeep: 0xd2541b,
    /** 浅橘 —— 高光 / 渐变上端 */
    brandSoft: 0xffc178,
    /**
     * 深橘墨 —— **大字在浅底上的字色**（主标题 / 面板标题 / 关键数字）。
     *
     * `brand`（0xff7a3d）在奶白面板上只有 2.49:1，当字色看不清；
     * `brandInk`（0x7a2e08）是同色相压暗后的墨色 —— 在**真实合成底色**
     * （渐变 + 程序化纹理 + 背景材质位图）上 ≥ 4.58:1，奶白面板上 ≥ 6.66:1。
     */
    brandInk: 0x7a2e08,
    /** 琥珀 —— 次强调 / 奖励 */
    honey: 0xffb020,
    /** 浅琥珀 —— 渐变上端 */
    honeySoft: 0xffd873,
    /** 奶白 —— 面板底 */
    cream: 0xfffaf2,
    /** 奶白暗 —— 凹陷面 / 分隔 */
    creamDeep: 0xf6e6d2,
    /** 可可棕 —— 主文字 / 按钮上的深色字 */
    cocoa: 0x4a2408,
    /** 可可棕浅 —— 幽灵按钮文字 / 次要文字 */
    cocoaSoft: 0x603c1c,
    /**
     * 成功 / 解锁（深叶绿）。
     *
     * 奶白底上 ≈ 7.6:1，真实合成底色上 ≈ 4.73:1 —— 正文级达标。
     */
    leaf: 0x134e29,
    /** 危险 / 失败（深莓红；大字级达标，真实合成底色上 ≈ 3.80:1） */
    berry: 0x9e2019,
    /**
     * 星 / 金（**填充 / 描边**用；当文字必须用 `starInk`）。
     *
     * 金在奶白底上只有 1.36:1 —— 官方驳回点名的「金色字看不清」。
     */
    star: 0xffd54a,
    /**
     * 深金墨 —— **星标当文字用**（★ 星级 / 成就卡的星边）。
     *
     * 同色相压暗后的深金：奶白底上 ≈ 8.15:1，真实合成底色上 ≈ 4.79:1。
     */
    starInk: 0x5a3e00,
    /** 通用描边（次级按钮 / 面板） */
    outline: 0x7f4c1e,
    /** 幽灵按钮描边 */
    outlineSoft: 0x6f4019,
    /** 遮罩（面板背后的压暗层） */
    scrim: 0x2b1b10,
    /** 纯白（高光 / 极亮描边） */
    white: 0xffffff,
  },

  /* ---------------------------------------------------------- 文字色（明暗层级） */

  text: {
    /**
     * 正文主色（奶白底上 ≈ 14:1，真实合成底色上 ≈ 7.06:1）。
     */
    primary: 0x3a2412,
    /**
     * 次要文字（奶白底上 ≈ 9.1:1，真实合成底色上 ≈ 5.36:1，**达标**）。
     */
    secondary: 0x4e3725,
    /**
     * 底部小字 / 三级文字（奶白底上 ≈ 8.0:1，真实合成底色上 ≈ 4.70:1，**达标**）。
     */
    tertiary: 0x574026,
    /** 深色底上的文字 */
    onDark: 0xfff8ee,
    /** 亮色底上的深色字（按钮上） */
    onBrand: 0x4a2408,
  },

  /* ---------------------------------------------------------- 字号族 */

  /**
   * 字号族 —— **两级阶梯**：
   *
   *   文字阶梯：display 92 > title 60 > headline 40 > button 32 > body 30
   *             > hud 28 > bodySm 26 > label 24 > caption 22 > micro 20
   *   数字阶梯：metric 84 > metricSm 64（关键数字自成一级，比任何文字都重）
   *
   * 字重也分档：800（display / title / headline）→ 700（button / hud / label）
   * → 600（body / bodySm）→ 500（caption / micro）。
   *
   * `tracking` 是字间距（px）：大字收紧一点更紧凑，小字放开一点更透气。
   */
  type: {
    display: { size: 92, weight: '800', lineHeight: 104, tracking: -1 },
    title: { size: 60, weight: '800', lineHeight: 68, tracking: 0 },
    headline: { size: 40, weight: '800', lineHeight: 48, tracking: 0 },
    button: { size: 32, weight: '700', lineHeight: 40, tracking: 1 },
    metric: { size: 84, weight: '800', lineHeight: 92, tracking: -1 },
    metricSm: { size: 64, weight: '800', lineHeight: 72, tracking: -1 },
    hud: { size: 28, weight: '700', lineHeight: 34, tracking: 0 },
    hudNum: { size: 28, weight: '700', lineHeight: 34, tracking: 0 },
    body: { size: 30, weight: '600', lineHeight: 40, tracking: 0 },
    bodySm: { size: 26, weight: '600', lineHeight: 34, tracking: 0 },
    label: { size: 24, weight: '700', lineHeight: 32, tracking: 1 },
    caption: { size: 22, weight: '500', lineHeight: 30, tracking: 1 },
    micro: { size: 20, weight: '500', lineHeight: 28, tracking: 1 },
  },

  /* ---------------------------------------------------------- 字体 */

  font: {
    /** 正文字族（系统字族，不引第三方字体文件） */
    family: '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, -apple-system, sans-serif',
    /**
     * 数字字族（**等宽**）—— 比例 / 刀数 / 星级用这一套，
     * 数字从 9 跳到 10 时宽度不变，HUD 不抖。
     */
    numeric: '"SF Mono", "Roboto Mono", "DejaVu Sans Mono", ui-monospace, monospace',
  },

  /* ---------------------------------------------------------- 圆角 / 描边 / 阴影 */

  radius: {
    /** 主按钮 */
    buttonPrimary: 30,
    /** 次按钮 */
    buttonSecondary: 24,
    /** 幽灵按钮 / 小胶囊 */
    buttonGhost: 20,
    /** 面板卡 */
    panel: 32,
    /** 小卡片（关卡格 / 章节头） */
    card: 22,
    /** 药丸 / 胶囊 */
    pill: 999,
  },

  stroke: {
    /** 按钮外描边 */
    button: 3,
    /** 面板描边 */
    panel: 3,
    /** 细描边（关卡格 / 分隔线） */
    thin: 2,
    /** 文字描边（浅底上保证可读） */
    text: 5,
    /** 大字描边 */
    textStrong: 8,
  },

  shadow: {
    /** 按钮投影颜色 */
    button: 0x8a3e12,
    /** 按钮投影透明度 */
    buttonAlpha: 0.32,
    /** 按钮投影纵向偏移 */
    buttonOffsetY: 6,
    /** 按钮投影柔化 */
    buttonBlur: 10,
    /** 面板投影颜色 */
    panel: 0x6b3a18,
    /** 面板投影透明度 */
    panelAlpha: 0.22,
    /** 面板投影纵向偏移 */
    panelOffsetY: 10,
    /** 面板投影柔化 */
    panelBlur: 18,
    /** 文字投影颜色 */
    text: 0x7a3a12,
  },

  /* ---------------------------------------------------------- 按钮三级层次 */

  /**
   * 三级按钮 = 三层信息层级（官方驳回：「补齐按钮层次」）：
   *
   * | 层次      | 用在哪                       | 填充              | 描边       | 文字        |
   * |-----------|------------------------------|-------------------|------------|-------------|
   * | primary   | 开始游戏 / 再来一局 / 再切一刀 | 蜜橙渐变 + 高光带  | 可可棕深描边 | 可可棕      |
   * | secondary | 设置 / 选关 / 看广告 / 下一关  | 奶白渐变 + 高光带  | 深橘描边    | 深棕        |
   * | ghost     | ← 主菜单 / 返回 / 复制战绩     | 透明（只有描边）   | 深棕描边    | 可可棕浅    |
   *
   * 描边为什么不用白色：白描边压在奶白面板上只有 1.04:1（等于没有），
   * 压在浅橘填充上也只有 1.60:1 —— 按钮边界看不见，就是官方说的「通用扁平模板」。
   * 深色描边让三级按钮各有轮廓，层次才立得住。
   *
   * 文字色都验过 WCAG（见 `render/__tests__/uiTheme.test.ts` 与
   * `render/__tests__/uiContrast.real.test.ts`）——
   * 官方点名的「次要按钮对比度过低」在这一层被**写进测试**兜住。
   */
  button: {
    primary: {
      fillTop: 0xffc178,
      fillBottom: 0xff8b3d,
      border: 0x5e2405,
      borderWidth: 3,
      text: 0x4a2408,
      shadow: 0x8a3e12,
      shadowAlpha: 0.32,
      shadowOffsetY: 6,
      shadowBlur: 10,
      /** 顶部高光带（做出「果冻按钮」的体积感） */
      glossAlpha: 0.3,
      radius: 30,
    },
    secondary: {
      fillTop: 0xfff3e0,
      fillBottom: 0xffdcb4,
      /** 深橘描边 —— 与奶白填充 ≥ 5.46:1，边界看得见 */
      border: 0x7f4c1e,
      borderWidth: 3,
      text: 0x4a2408,
      shadow: 0xc08a4e,
      shadowAlpha: 0.24,
      shadowOffsetY: 5,
      shadowBlur: 8,
      glossAlpha: 0.4,
      radius: 24,
    },
    ghost: {
      fillTop: 0x000000,
      fillBottom: 0x000000,
      /** 幽灵按钮不填充（只有描边） */
      fillAlpha: 0,
      /** 深棕描边 —— 压在奶白面板上 ≥ 8.34:1 */
      border: 0x6f4019,
      borderWidth: 3,
      text: 0x603c1c,
      shadow: 0x000000,
      shadowAlpha: 0,
      shadowOffsetY: 0,
      shadowBlur: 0,
      glossAlpha: 0,
      radius: 20,
    },
  },

  /** 按钮三态的相对参数（pressed = 按下，disabled = 不可用） */
  buttonState: {
    /** 按下：整体压暗的混合比例 */
    pressedDarken: 0.12,
    /** 按下：投影收缩（按钮「陷下去」） */
    pressedShadowScale: 0.4,
    /** 按下：文字下移（跟着按钮一起陷） */
    pressedLabelDy: 3,
    /** 不可用：填充透明度 */
    disabledFillAlpha: 0.42,
    /**
     * 不可用：文字透明度。
     *
     * 0.5 太淡（实测在「半透明填充 + 页面底」上只有 2.5:1，看不清）→
     * 取 0.7 后仍有 ≈ 4.2:1（禁用态也要看得见，只是发沉）。
     */
    disabledTextAlpha: 0.7,
    /** 不可用：描边透明度 */
    disabledStrokeAlpha: 0.35,
  },

  /* ---------------------------------------------------------- 面板 */

  panel: {
    /** 面板底色（奶白） */
    fillTop: 0xfffaf2,
    fillBottom: 0xffeedb,
    /** 面板描边 */
    border: 0xa86c2e,
    borderWidth: 3,
    /** 面板顶部高光带 */
    glossAlpha: 0.55,
    /** 面板不透明度 */
    alpha: 0.98,
    /** 面板底纹材质层不透明度（美术官的 panel.png，平铺） */
    textureAlpha: 0.16,
  },

  /* ---------------------------------------------------------- 场景底色（渐变） */

  /**
   * 各场景的底色渐变（**不再是纯色空底**）。
   *
   * 三档渐变（顶 / 中 / 底）+ 一层程序化纹理 + 一层可插拔材质位图。
   * 色相全部在「食物切开」的暖色域里 —— 不引入冷色科技风。
   */
  scene: {
    menu: {
      stops: [0xfff6e8, 0xffe6cc, 0xffd3ac],
      /** 程序化纹理的强度（0 = 关） */
      grain: 0.5,
    },
    levelselect: {
      stops: [0xfff8ec, 0xffe9d2, 0xffd8b6],
      grain: 0.45,
    },
    game: {
      /** 游戏场景的底色由**关卡背景色**派生（见 `render/uiBackground.ts`） */
      stops: [0xfffaf0, 0xfff0dd, 0xffe6cd],
      grain: 0.4,
    },
    endless: {
      stops: [0xfff4e0, 0xffe2bd, 0xf6d3a6],
      grain: 0.5,
    },
    achievements: {
      stops: [0xfff7ea, 0xffe7cd, 0xffd6b2],
      grain: 0.45,
    },
    /** 结算面板后面那层压暗 */
    scrim: 0x2b1b10,
    scrimAlpha: 0.42,
  },

  /* ---------------------------------------------------------- 动态提示层 */

  /**
   * 动态提示（连击 / +1 刀 / 成就 toast / 比例大字 / 限时 HUD）的**安全区与优先级**。
   *
   * - `slots` 是**互不重叠**的固定条带：同一条带里同一时刻只有一条提示；
   * - `priority` 决定抢位规则：**同一时刻只有一个主提示**，低优先级排队等位；
   * - 面板打开时 `critical` 以外的提示自动让位（不压结算面板的文字）；
   * - 上下边界会叠加设备安全区（刘海 / 底部横条），见 `render/uiOverlay.ts`。
   */
  overlay: {
    /** 优先级数值（大的抢位） */
    priority: {
      critical: 3,
      high: 2,
      medium: 1,
      low: 0,
    } as Record<OverlayPriority, number>,
    /** 条带（设计稿坐标；y 是中心线） */
    slots: {
      /** 提示条（成就 toast / 菜单提示）—— 同一时刻只有一条 */
      toast: 196,
      /** 大字条（险刀横幅） */
      hero: 300,
      /** 底部条（避开底部横条） */
      bottom: 1150,
    },
    /** toast 药丸尺寸 */
    toastWidth: 600,
    /** toast 药丸高度 */
    toastHeight: 84,
    /** toast 圆角 */
    toastRadius: 42,
    /** 面板打开时，是否允许主提示压在面板之上（险刀横幅要 —— 它是结算的一部分） */
    allowOverPanel: ['critical'] as OverlayPriority[],
  },

  /* ---------------------------------------------------------- 材质槽（给美术官） */

  /**
   * 背景材质槽：**可插拔**。
   *
   * - 槽位文件放在 `public/assets/ui/<slot>.png`（运行时地址 `assets/ui/<slot>.png`）；
   * - 拉不到 / 404 / 容器不支持位图 → **静默降级**为「渐变 + 程序化纹理」（出厂行为）；
   * - 换素材只改这个表 + 换 PNG，渲染代码不认任何文件名。
   */
  material: {
    /** 运行时目录（相对页面根） */
    base: 'assets/ui/',
    /** 材质层不透明度（留一点底色渐变透上来 → 色调统一，素材不会喧宾夺主） */
    alpha: 0.85,
    slots: {
      menu: { file: 'menu.png', w: 720, h: 1280, mode: 'cover' },
      levelselect: { file: 'levelselect.png', w: 720, h: 1280, mode: 'cover' },
      game: { file: 'game.png', w: 720, h: 1280, mode: 'cover' },
      endless: { file: 'endless.png', w: 720, h: 1280, mode: 'cover' },
      achievements: { file: 'achievements.png', w: 720, h: 1280, mode: 'cover' },
      panel: { file: 'panel.png', w: 256, h: 256, mode: 'tile' },
    } as Record<string, { file: string; w: number; h: number; mode: 'cover' | 'tile' }>,
  },

  /* ---------------------------------------------------------- 情绪色 → 界面墨色 */

  /**
   * core 的四档情绪色 → **界面层可读的墨色**。
   *
   * core 的颜色是判定语义色（黄 / 橙 / 红 / 深红），在奶白面板上
   * 黄色只有 1.35:1 —— 直接拿来当字色等于看不清（官方驳回点名的那类问题）。
   * 这里保持**同样的色相顺序**（黄→橙→红→深红），只压暗到 ≥ 3:1。
   *
   * 明度仍然**逐级递减**（黄最浅 → 深红最沉 = 「越切歪越重」）。
   */
  emotionInk: {
    close: 0x7a5200,
    near: 0x8f3508,
    far: 0x8e1b1b,
    wayOff: 0x7a1614,
  } as Record<EmotionTier, number>,
} as const;

/* ------------------------------------------------------------------ 便捷取值 */

/**
 * 文字角色 → 默认颜色。
 *
 * 界面代码写 `role: 'bodySm'` 就能拿到「次要正文」那一档的明度，
 * 不用在每个调用点重复写「哪一档文字该用哪个颜色」——
 * **主次层级由令牌表统一说了算**。
 */
export const UiTextColor: Record<TextRole, number> = {
  display: 0x7a2e08,
  title: 0x7a2e08,
  headline: 0x4a2408,
  button: 0x4a2408,
  metric: 0x7a2e08,
  metricSm: 0x7a2e08,
  hud: 0x3a2412,
  hudNum: 0x3a2412,
  body: 0x3a2412,
  bodySm: 0x4e3725,
  label: 0x4e3725,
  caption: 0x574026,
  micro: 0x574026,
};

/** 取某个文字角色的完整样式（字号 / 字重 / 行高 / 字间距） */
export function textStyleOf(role: TextRole): {
  fontSize: number;
  fontWeight: string;
  lineHeight: number;
  letterSpacing: number;
} {
  const t = UiTheme.type[role];
  return {
    fontSize: t.size,
    fontWeight: t.weight,
    lineHeight: t.lineHeight,
    letterSpacing: t.tracking,
  };
}

/** 优先级数值（用于比较） */
export function priorityOf(p: OverlayPriority): number {
  return UiTheme.overlay.priority[p];
}

/**
 * core 的情绪色 → 界面层可读的墨色。
 *
 * core 给的是**判定语义色**（黄 / 橙 / 红 / 深红），直接当字色用看不清
 * （黄色在奶白面板上只有 1.35:1）。这里换成同色相、压暗到 ≥ 3:1 的墨色，
 * **core 一行不改**，情绪分档的语义完全保留。
 */
export function emotionInkOf(tier: EmotionTier): number {
  return UiTheme.emotionInk[tier];
}
