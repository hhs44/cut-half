/**
 * 手感参数中心（阶段 2 B 线：手感打磨）—— 渲染层所有「手感」可调参数的唯一入口。
 *
 * 分工边界（DESIGN「逻辑层与渲染层分离」）：
 *   - 这里只放**表现层**参数（刀光 / 抖动 / 粒子 / 庆祝 / 音效分档 / 连败文案阈值）；
 *   - 玩法数值（50% 判定、刀数上限、倒计时秒数等）在 core/ 与 data/levels.json，不许混进来；
 *   - 界面文案本体在 data/game.json 的 copy 表（含连败安慰文案）。
 *
 * 调手感只改这个文件；GameRendererOptions.fxQuality 可在运行期整体降级（低端机）。
 */

export type FxQuality = 'high' | 'low';

export const FEEL = {
  /** 刀光拖尾（render/BladeTrail.ts 消费） */
  trail: {
    /** 轨迹点存活时长 ms（数值大 = 拖得更长） */
    lifetime: 260,
    /** 最大宽度（设计稿 px） */
    maxWidth: 15,
    /** 光晕层宽度倍数 */
    glowScale: 3.4,
    /** 最多保留多少个轨迹点（性能上限） */
    maxPoints: 96,
    /** 参考速度（px/ms）：挥到这个速度算「全力」，宽度/亮度吃到满加成 */
    speedRef: 1.6,
    /** 全力挥刀时宽度的额外加成（0.35 = 比慢速宽 35%） */
    speedWidthBoost: 0.35,
    /** 全力挥刀时亮度的额外加成（0.5 = 亮 50%，整体封顶 1） */
    speedGlowBoost: 0.5,
    /** 收刀残像存活时长 ms（比轨迹本体活得久 → 抬手后留一道淡影） */
    ghostLifetime: 430,
    /** 残像相对主轨迹的透明度 */
    ghostAlpha: 0.38,
    /** 残像向外扩散比例（1.04 = 淡出时整体外扩 4%，制造「余韵散开」） */
    ghostSpread: 1.04,
  },

  /** 切开瞬间：果冻抖动（render/GameRenderer.ts playSplitAnimation 消费） */
  juice: {
    /** 果冻抖动时长 s（必须 ≤ 掉落动画时长，否则会被清理截断） */
    wobbleDuration: 0.45,
    /** 抖动起始振幅（两半物体的 scale 偏差比例，0.14 = 最大压缩 14%） */
    wobbleAmplitude: 0.14,
    /** 抖动频率 Hz（越大越「Q 弹」） */
    wobbleFrequency: 15,
    /** 抖动衰减系数（越大停得越快） */
    wobbleDecay: 7,
  },

  /** 切开瞬间：爆汁粒子（render/fx.ts JuiceBurst 消费） */
  particles: {
    /** 高配粒子总数上限（沿切割线一圈炸开） */
    limitHigh: 30,
    /** 低配粒子总数上限（fxQuality:'low' 或连续掉帧自动降级后生效） */
    limitLow: 12,
    /** 粒子寿命下/上限 s */
    lifeMin: 0.35,
    lifeMax: 0.85,
    /** 粒子初速下/上限（设计稿 px/s） */
    speedMin: 120,
    speedMax: 430,
    /** 粒子重力（设计稿 px/s²） */
    gravity: 1500,
    /** 粒子直径下/上限 px */
    sizeMin: 3,
    sizeMax: 9,
    /** 单帧耗时超过该 ms 记 1 次慢帧（自动降级用） */
    slowFrameMs: 50,
    /** 连续慢帧达到该数 → 自动降级到低配（一次性，不回升） */
    slowFrameLimit: 30,
  },

  /** 通关庆祝（首刀即中强化，render/GameRenderer.ts buildClearPanel 消费） */
  celebration: {
    /** 彩带数量（高/低配） */
    confettiHigh: 64,
    confettiLow: 26,
    /** 彩带飘落时长 s */
    confettiDuration: 2.4,
    /** 通关标题弹入的峰值缩放（easeOutBack 过冲） */
    titleBounceScale: 1.22,
    /** 首刀即中白闪时长 s */
    flashDuration: 0.35,
    /** 是否只有首刀即中才放彩带（false = 每次通关都放） */
    confettiFirstCutOnly: true,
  },

  /** 音效分档（文件名约定见 render/audio.ts；音色由 scripts/gen-audio.mjs 合成） */
  audio: {
    /**
     * knife 音选档边界：|比例 - 50| 落进的档位（越小越接近 50%，音调越高）。
     * d ≤ 3 → t4（最高），d ≤ 6 → t3，d ≤ 12 → t2，d ≤ 20 → t1，其余 t0。
     */
    knifeTierEdges: [3, 6, 12, 20],
    /**
     * perfect 音按剩余刀数选档（首刀即中 = 剩满刀 → 最华丽）：
     * 剩 3 刀 → t2，剩 2 刀 → t1，其余 → t0。
     */
    perfectTierByKnives: [0, 0, 1, 2] as const,
  },

  /** 连败保护文案档位（文案本体在 data/game.json copy.failComfort1/2/3） */
  streak: {
    /** 连续失败 ≥2 用第 1 档安慰文案，≥4 第 2 档，≥6 第 3 档；更低用原 failHint */
    tiers: [2, 4, 6],
  },

  /** mock 激励视频广告层（GameOver「看广告 + 再来一局」） */
  ad: {
    /** 假广告倒计时秒数（倒计时走完才发「再来一局」奖励） */
    countdownSeconds: 3,
  },
} as const;
