/**
 * 主题常量集中管理（legacy ARCHITECTURE §2 / D005 / D008）
 *
 * 规则：**业务代码里不出现颜色 / 字号 / 圆角字面量**，一律从这里取。
 * 纯数据，无副作用，`core/` 与 `render/` 共用。
 */

export const Theme = {
  colors: {
    /** 主色调 · 橙 */
    primary: 0xff7f50,
    /** 辅助色 · 薄荷绿 */
    secondary: 0x98fb98,
    /** 强调色 · 金黄 */
    accent: 0xffd700,
    /** 背景色 · 米白 */
    background: 0xfff8f0,
    /** 切割线 · 亮白 */
    cutLine: 0xffffff,
    /** 切割线在浅色物体上的描边 · 半透明黑 */
    cutLineShadow: 0x000000,
    /** 卡片底色 */
    card: 0xffffff,
    /** 主文字色 */
    textDark: 0x4a3728,
    /** 次文字色 */
    textMuted: 0x9b8b7d,
    /** 深色面板底 */
    panel: 0xffffff,
  },

  /**
   * 情绪色分档（PRD 6.4 / legacy D008）
   * close → 黄色 · near → 橙色 · far → 红色 · wayOff → 深红
   */
  emotion: {
    close: 0xffd700, // 黄色
    near: 0xff7f50, // 橙色
    far: 0xff6b6b, // 红色
    wayOff: 0xdc143c, // 深红
  },

  sizes: {
    /** 设计稿宽 */
    designWidth: 720,
    /** 设计稿高 */
    designHeight: 1280,
    /** 切割线粗细（PRD 2.2：3-4px） */
    cutLineThickness: 4,
    /** 切割线中心高亮 */
    cutLineHighlight: 1,
    /** 切割线描边宽度 */
    cutLineEdge: 1,
    /** 可拖动判定带宽（设计稿像素） */
    cutLineGrabBand: 64,
    /** 结果大字号下限 / 上限（PRD 2.2：48-72px） */
    resultFontMin: 48,
    resultFontMax: 72,
    /** 刀光动画时长（秒） */
    knifeFlashDuration: 0.2,
    /** 掉落动画时长（秒） */
    fallDuration: 0.5,
    /** 掉落重力（设计稿像素 / 秒²） */
    fallGravity: 2600,
    /** 按钮圆角 */
    buttonRadius: 28,
    /** 卡片圆角 */
    cardRadius: 24,
  },

  fonts: {
    /**
     * 字体族：容器内没有 DOM 字体系统，靠系统默认字体。
     * 这里只给一个通用族名列表，具体渲染由平台决定。
     */
    family: 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif',
  },
} as const;

export type EmotionColorKey = keyof typeof Theme.emotion;
