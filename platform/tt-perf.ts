/**
 * tt 真机性能降级策略（阶段 2 A 线）。
 *
 * 目标 60fps；低端安卓降级为「降分辨率 + 限帧」。两根杠杆都长在平台层：
 *   1. `dprCap` —— 上屏 canvas 的 DPR 上限（降分辨率：canvas 物理尺寸变小、
 *      系统拉伸上屏，填充率直接降档；`screen.pixelRatio` 同步取封顶值，
 *      渲染层的坐标换算天然自洽，不需要 render/ 改一行代码）；
 *   2. `fpsCap` —— 帧率上限（rAF 走降帧调度，低端机从「掉帧抖动」变「稳定低帧率」）。
 *
 * 开关（`TT_PERF_SWITCH`）三个档位：
 *   - `'high'`：**默认**。不降级 —— 与阶段 1 行为完全一致（真机首秀不受未经验证的
 *     自动降级干扰，质检口径也不变）。
 *   - `'low'`：强制降级（真机压测 / 现场排查用）。
 *   - `'auto'`：按 `getSystemInfoSync().benchmarkLevel` 自动判定（安卓 ≤10 视为低端）。
 *
 * 放在 platform/ 而不是 data/game.json 或 core/ 的原因：本 worker 的文件边界
 * （data/game.json 本阶段只动 audio/分享文案 key，core/ 只新增防沉迷模块）；
 * 降级的两根杠杆本身就是环境能力，与玩法配置无关。要挪去 data/game.json
 * 是两行的事（改 `TT_PERF_SWITCH` 的取值来源），留给主程判断。
 */

/** 降级开关档位 */
export type PerfLevel = 'high' | 'auto' | 'low';

/**
 * 全局降级开关。改这里 = 改全量包的行为；`TtPlatform` 构造时读取一次。
 * （测试里用 `new TtPlatform({ perf: 'low' })` 覆盖，不动这个常量。）
 */
export const TT_PERF_SWITCH: PerfLevel = 'high';

/** `benchmarkLevel` 判低端机的阈值（口径参考微信同名字段：<=10 低端；-1 = 未取到） */
export const LOW_END_BENCHMARK_LEVEL = 10;

/** 一档降级参数（0 / 缺省 = 不限制） */
export interface PerfProfile {
  /** DPR 上限：上屏 canvas 的 devicePixelRatio 封顶值（0 = 不封） */
  dprCap: number;
  /** 帧率上限（fps；0 = 不限） */
  fpsCap: number;
  /** 人类可读的判定依据（进日志 / 调试钩子，别拿来当逻辑分支条件） */
  reason: string;
}

export const PERF_HIGH: PerfProfile = { dprCap: 0, fpsCap: 0, reason: '不降级' };
export const PERF_LOW: PerfProfile = { dprCap: 2, fpsCap: 30, reason: '低端降级（DPR≤2 + 30fps）' };

/** resolvePerfProfile 的判定输入（`getSystemInfoSync()` 的子集，方便单测造假） */
export interface PerfSignals {
  platform?: string;
  benchmarkLevel?: number;
}

/**
 * 按开关档位 + 设备信号解出降级参数。纯函数。
 *
 * `auto` 的判定口径：只有**安卓且取到了 benchmarkLevel（>=0）且低于阈值**才降级；
 * iOS 无该字段、取不到（-1）或阈值以上都按 high 走 —— 宁可高配机多耗电，
 * 不让未知设备被误降级。
 */
export function resolvePerfProfile(level: PerfLevel, signals: PerfSignals): PerfProfile {
  if (level === 'low') return { ...PERF_LOW };
  if (level === 'auto') {
    const isAndroid = (signals.platform ?? '').toLowerCase() === 'android';
    const bl = signals.benchmarkLevel;
    if (isAndroid && typeof bl === 'number' && bl >= 0 && bl <= LOW_END_BENCHMARK_LEVEL) {
      return { ...PERF_LOW, reason: `auto：安卓 benchmarkLevel=${bl} ≤ ${LOW_END_BENCHMARK_LEVEL}` };
    }
    return { ...PERF_HIGH, reason: `auto：不满足低端判定（platform=${signals.platform ?? '?'} benchmarkLevel=${bl ?? '无'}）` };
  }
  return { ...PERF_HIGH, reason: `开关=${level}（默认不降级）` };
}
