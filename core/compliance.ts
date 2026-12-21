/**
 * 防沉迷接入位点（阶段 2 A 线，core 新增模块 —— 不碰判定与既有文件）。
 *
 * **这不是真接入**：只把「将来接国家统一实名认证 / 抖音防沉迷 SDK」需要的
 * 判定逻辑与挂点定义清楚，开关默认关（`enabled: false`），线上行为与阶段 1
 * 完全一致。真 SDK 的位置见本文件末尾「接入位点」注释。
 *
 * 规则口径（docs/compliance/抖音小游戏上线资质清单.md 第四节，2026-03-01
 * 起八部门新规）：
 *   - 未成年人仅 周五/周六/周日 + 法定节假日 20:00–21:00 可玩（窗口左闭右开）；
 *   - 未成年人 22:00–次日 8:00 停服（跨午夜窗口）；
 *   - 必须实名，**不得提供游客模式** → 身份未知按未成年人从严处理。
 *
 * 纯逻辑：只吃 `Date` 与配置，不 import 平台 / 渲染 / 网络，全量单测覆盖。
 */

/** 受众（实名认证结果；`unknown` = 未认证 —— 按未成年人从严） */
export type ComplianceAudience = 'adult' | 'minor' | 'unknown';

export interface CompliancePolicy {
  /** 总开关：false = 不启用（当前默认），一切 `check` 直接放行 */
  enabled: boolean;
  /** 未成年人可玩窗口（小时，左闭右开；[20, 21) = 20:00–21:00） */
  minorWindow: { startHour: number; endHour: number };
  /** 未成年人停服窗口（小时；22 → 8 表示 22:00–次日 8:00，跨午夜） */
  curfew: { startHour: number; endHour: number };
  /**
   * 法定节假日（本地时区 `yyyy-mm-dd` 列表）。
   * 节假日表每年由国务院发布 —— 数据归合规资质官维护，代码不内置。
   */
  holidays: string[];
}

/** 默认策略：关闭。真接入时由入口（或后台下发）覆盖。 */
export const DEFAULT_COMPLIANCE_POLICY: CompliancePolicy = {
  enabled: false,
  minorWindow: { startHour: 20, endHour: 21 },
  curfew: { startHour: 22, endHour: 8 },
  holidays: [],
};

export interface ComplianceVerdict {
  allowed: boolean;
  /** 人类可读的判定依据（日志 / 拦截提示用） */
  reason: string;
}

function isoDate(d: Date): string {
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

/** 是否未成年人可玩日：周五 / 周六 / 周日，或配置里的法定节假日 */
export function isMinorPlayDay(d: Date, policy: CompliancePolicy): boolean {
  const day = d.getDay(); // 0=周日 … 5=周五 6=周六
  if (day === 0 || day === 5 || day === 6) return true;
  return policy.holidays.includes(isoDate(d));
}

/** 是否落在未成年人停服窗口（22:00–次日 8:00，跨午夜） */
export function isCurfewTime(d: Date, policy: CompliancePolicy): boolean {
  const h = d.getHours();
  const { startHour, endHour } = policy.curfew;
  return startHour > endHour ? h >= startHour || h < endHour : h >= startHour && h < endHour;
}

/** 是否落在未成年人可玩窗口内（左闭右开：[startHour, endHour)） */
export function isMinorPlayWindow(d: Date, policy: CompliancePolicy): boolean {
  const h = d.getHours();
  return h >= policy.minorWindow.startHour && h < policy.minorWindow.endHour;
}

/**
 * 判定「此刻能不能玩」。纯函数。
 *
 * - 开关关 → 永远放行（当前线上形态）；
 * - 成年人 → 放行；
 * - 未成年人 / 身份未知（从严，无游客模式）→ 可玩日 且 窗口内 且 不在停服期。
 */
export function checkPlayWindow(
  d: Date,
  policy: CompliancePolicy,
  audience: ComplianceAudience,
): ComplianceVerdict {
  if (!policy.enabled) {
    return { allowed: true, reason: '防沉迷未启用（开关默认关）' };
  }
  if (audience === 'adult') {
    return { allowed: true, reason: '已实名：成年人' };
  }
  const who = audience === 'minor' ? '未成年人' : '身份未知（按未成年人从严）';
  if (isCurfewTime(d, policy)) {
    return { allowed: false, reason: `${who}：停服时段（${policy.curfew.startHour}:00–次日${policy.curfew.endHour}:00）` };
  }
  if (!isMinorPlayDay(d, policy)) {
    return { allowed: false, reason: `${who}：今天不是可玩日（周五/周六/周日/法定节假日）` };
  }
  if (!isMinorPlayWindow(d, policy)) {
    return { allowed: false, reason: `${who}：可玩时段 ${policy.minorWindow.startHour}:00–${policy.minorWindow.endHour}:00` };
  }
  return { allowed: true, reason: `${who}：可玩日 + 可玩时段` };
}

export interface ComplianceGate {
  /** 拦截点：入口每次启动 / 回前台时调一次；`allowed: false` 时给出拦截提示 */
  check(now?: Date): ComplianceVerdict;
  /** 当前受众（真接入后由实名 SDK 回填；现在恒为 unknown 的 getter） */
  audience(): ComplianceAudience;
}

/**
 * 造一个防沉迷闸门。**接入位点**：
 *   1. `getAudience` —— 将来在这里接 tt.login → 后端实名认证 → 返回 'adult' | 'minor'；
 *   2. `policy` —— 将来由后台下发（含当年节假日表），不再用代码常量；
 *   3. `check()` 返回 `allowed: false` 时，入口应弹「健康游戏提醒」并停在拦截页。
 * 三个点都在入口（src/main.tt.ts）接，本模块保持零依赖。
 */
export function createComplianceGate(
  policy: CompliancePolicy = DEFAULT_COMPLIANCE_POLICY,
  getAudience: () => ComplianceAudience = () => 'unknown',
): ComplianceGate {
  return {
    check(now?: Date): ComplianceVerdict {
      return checkPlayWindow(now ?? new Date(), policy, getAudience());
    },
    audience(): ComplianceAudience {
      return getAudience();
    },
  };
}
