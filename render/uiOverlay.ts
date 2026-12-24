/**
 * 动态提示层（阶段 2 · UI 改造线）
 *
 * 官方驳回：「**连击等动态提示文字易遮挡**」。
 *
 * 这条不能靠「大家都小心点」解决 —— 得有一个**统一的提示层**：
 *
 * ## 规则（全部在这里，界面代码不自己判断）
 *
 *   1. **分区**：动态提示只能出现在三条**互不重叠**的固定条带里
 *      （提示条 / 大字条 / 底部条），条带之外的地方不给动态文字；
 *   2. **同带唯一**：同一条带**同一时刻只有一条**提示；
 *   3. **优先级抢占**：新提示的优先级更高 → 抢位（旧的被收起）；
 *      优先级相同或更低 → **排队**，等位置空了再上；
 *   4. **面板让位**：结算面板打开时，不允许压在面板上的提示自动让位
 *      （险刀横幅是结算的一部分，例外）；
 *   5. **安全区**：顶部条带避开刘海，底部条带避开底部横条
 *      （安全区来自 `platform.screen.safeArea`，换算到设计稿坐标）。
 *
 * 顶栏 / 按钮 / 结算面板这些**固定布局**按设计稿坐标不动
 * （自动化 e2e 断言的就是它们的矩形），安全区只作用在这一层。
 */

import { Container } from 'pixi.js';
import { DESIGN_HEIGHT, DESIGN_WIDTH } from '../core';
import { UiTheme, type OverlayPriority } from './uiTheme';
import type { Rect } from './widgets';

/** 提示条带 */
export type OverlaySlot = 'toast' | 'hero' | 'bottom';

/** 一条提示的申请 */
export interface OverlayItemSpec {
  /** 唯一 key（同一个 key 重复 push = 替换） */
  key: string;
  /** 落在哪条带 */
  slot: OverlaySlot;
  /** 优先级（大的抢位） */
  priority: OverlayPriority;
  /** 造节点（**被排队时不会造** —— 省一次布局） */
  create: () => Container;
  /** 允许压在结算面板之上（默认不允许） */
  overPanel?: boolean;
  /** 被收起 / 被挤掉时的清理（停 tween、销毁节点） */
  onDismiss?: () => void;
}

/** 层里的一条提示 */
interface OverlayEntry {
  spec: OverlayItemSpec;
  node: Container;
}

/** 条带基础位置（设计稿坐标，中心线） */
const SLOT_BASE: Record<OverlaySlot, number> = {
  toast: UiTheme.overlay.slots.toast,
  hero: UiTheme.overlay.slots.hero,
  bottom: UiTheme.overlay.slots.bottom,
};

export class OverlayManager {
  /** 提示层容器（加在场景层的最上面） */
  readonly container = new Container();

  /** 当前在显示的提示 */
  private readonly entries = new Map<string, OverlayEntry>();
  /** 排队中的提示（等位置） */
  private pending: OverlayItemSpec[] = [];

  /** 安全区（设计稿坐标：距顶 / 距底） */
  private safeTop = 0;
  private safeBottom = 0;
  /** 结算面板是否打开 */
  private panelOpen = false;

  /** 安全区（设计稿坐标） */
  setSafeArea(top: number, bottom: number): void {
    this.safeTop = Math.max(0, top);
    this.safeBottom = Math.max(0, bottom);
    this.relayout();
  }

  /** 结算面板开 / 关 → 不允许压面板的提示让位 */
  setPanelOpen(open: boolean): void {
    this.panelOpen = open;
    this.refreshVisibility();
  }

  /** 某条带当前的中心 y（已叠加安全区） */
  slotY(slot: OverlaySlot): number {
    const base = SLOT_BASE[slot];
    if (slot === 'toast') {
      // 顶部条带：整体下移到刘海之下
      return Math.max(base, this.safeTop + UiTheme.overlay.toastHeight + 26);
    }
    if (slot === 'bottom') {
      // 底部条带：整体上移到横条之上
      return Math.min(base, DESIGN_HEIGHT - this.safeBottom - 70);
    }
    return base;
  }

  /** 某条带的矩形（提示药丸用） */
  slotRect(slot: OverlaySlot, width = UiTheme.overlay.toastWidth): Rect {
    const h = UiTheme.overlay.toastHeight;
    return { x: DESIGN_WIDTH / 2 - width / 2, y: this.slotY(slot) - h / 2, w: width, h };
  }

  /** 某条带现在是谁占着（null = 空） */
  occupant(slot: OverlaySlot): string | null {
    for (const [key, entry] of this.entries) {
      if (entry.spec.slot === slot) return key;
    }
    return null;
  }

  /** 某条提示当前是否真的可见 */
  isVisible(key: string): boolean {
    const entry = this.entries.get(key);
    return !!entry && entry.node.visible;
  }

  /** 某条提示的节点（没挂上 / 还在排队 → null） */
  nodeFor(key: string): Container | null {
    return this.entries.get(key)?.node ?? null;
  }

  /**
   * 申请一条提示。
   *
   * - 条带空 → 直接上；
   * - 条带上有**更低**优先级的 → 抢位（旧的走 `onDismiss` 收起）；
   * - 否则 → **排队**（等位置空了自动上）。
   */
  push(spec: OverlayItemSpec): void {
    // 同一个 key 重复申请 = 替换
    if (this.entries.has(spec.key)) {
      this.dismiss(spec.key);
    }
    const holder = this.occupant(spec.slot);
    if (holder) {
      const current = this.entries.get(holder);
      if (!current) {
        this.entries.delete(holder);
      } else if (priorityOf(spec.priority) <= priorityOf(current.spec.priority)) {
        // 同级或更低 → 排队
        this.pending.push(spec);
        return;
      } else {
        // 更高优先级 → 抢位
        this.evict(holder);
      }
    }
    this.mount(spec);
  }

  /** 收起一条提示（到期 / 点击关闭 / 被挤掉） */
  dismiss(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) {
      this.pending = this.pending.filter((p) => p.key !== key);
      return;
    }
    this.entries.delete(key);
    this.container.removeChild(entry.node);
    entry.node.destroy({ children: true });
    entry.spec.onDismiss?.();
    this.pump();
  }

  /** 全清（换场景 / 换关时） */
  clear(): void {
    for (const key of [...this.entries.keys()]) this.dismiss(key);
    this.pending = [];
  }

  /* ------------------------------------------------------------ 内部 */

  /** 抢位时把旧提示挤走 */
  private evict(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.container.removeChild(entry.node);
    entry.node.destroy({ children: true });
    entry.spec.onDismiss?.();
  }

  /** 真正挂上去 */
  private mount(spec: OverlayItemSpec): void {
    const node = spec.create();
    node.x = DESIGN_WIDTH / 2;
    node.y = this.slotY(spec.slot);
    this.entries.set(spec.key, { spec, node });
    this.container.addChild(node);
    this.refreshVisibility();
  }

  /** 条带空出来时，把排队里优先级最高的补上去 */
  private pump(): void {
    let guard = this.pending.length;
    while (guard > 0) {
      guard -= 1;
      const freeSlot = (['toast', 'hero', 'bottom'] as OverlaySlot[]).find(
        (s) => this.occupant(s) === null,
      );
      if (!freeSlot) return;
      let bestIndex = -1;
      let bestPriority = -1;
      this.pending.forEach((p, i) => {
        if (p.slot !== freeSlot) return;
        const pr = priorityOf(p.priority);
        if (pr > bestPriority) {
          bestPriority = pr;
          bestIndex = i;
        }
      });
      if (bestIndex < 0) return;
      const [spec] = this.pending.splice(bestIndex, 1);
      this.mount(spec);
    }
  }

  /** 面板开合 → 该藏的藏起来 */
  private refreshVisibility(): void {
    for (const entry of this.entries.values()) {
      const allowed = !this.panelOpen || entry.spec.overPanel === true;
      entry.node.visible = allowed;
    }
  }

  /** 安全区变了 → 重排（条带位置可能挪了） */
  private relayout(): void {
    for (const entry of this.entries.values()) {
      entry.node.x = DESIGN_WIDTH / 2;
      entry.node.y = this.slotY(entry.spec.slot);
    }
  }
}

/** 优先级数值 */
function priorityOf(p: OverlayPriority): number {
  return UiTheme.overlay.priority[p];
}
