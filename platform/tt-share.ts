/**
 * tt 分享卡（阶段 2 A 线）：`tt.showShareMenu` + `tt.onShareAppMessage`。
 *
 * 只做「右上角菜单里能分享出一张挑衅式战绩卡」，**不做游戏内分享按钮**
 * （规格明确：不需要）。
 *
 * 文案口径（data/game.json 的 `share` 段，单一事实来源）：
 *   - template：`我切到了 {ratio}%，你能切到 50% 吗？`（{ratio} = 本局最接近
 *     50% 的一刀，四舍五入取整）
 *   - fallback：本局还没切出过有效一刀时用（进游戏前 / 全是误触时）
 *
 * 平台层职责边界：只包 tt API 与文案替换，**不订阅 core 事件** ——
 * 「本局最佳」由入口（src/main.tt.ts）算好，用 getter 注入。
 */

/** 分享卡内容的来源（入口注入；getter 惰性求值，每次分享取当下值） */
export interface ShareCardSource {
  /** 模板，含 `{ratio}` 占位符（data/game.json 的 share.template） */
  template: string;
  /** 本局还没有有效一刀时的兜底文案（data/game.json 的 share.fallback） */
  fallback: string;
  /** （阶段 2 C3，可选）连击 ≥2 时的模板，含 `{combo}` / `{ratio}`（share.comboTemplate） */
  comboTemplate?: string;
  /** （阶段 2 C3，可选）本局出过「差 ≤ 阈值」险刀时的模板，含 `{diff}`（share.nearMissTemplate） */
  nearMissTemplate?: string;
  /** 本局（自 restart 起）最接近 50% 的一刀，0–100；没有则 null */
  bestRatioPercent(): number | null;
  /** （阶段 2 C3，可选）当前完美连击数（<2 时走常规模板） */
  comboCount?(): number | null;
  /** （阶段 2 C3，可选）本局最险一刀与 50% 的差距（百分点；null = 没有险刀） */
  nearMissDiff?(): number | null;
}

export interface ShareMenuHandle {
  /** 容器两个 API 都在且注册成功才算装上 */
  installed: boolean;
  /** 卸载回调的集合（tt 没有 offShareAppMenu 的官方面，这里只收回注入的 getter） */
  dispose(): void;
}

/**
 * 组装分享标题。纯函数，导出供单测。
 *
 * 优先级（阶段 2 C3 起，data/game.json 的 share 段为单一事实来源）：
 *   1. 本局还没切出过有效一刀 → fallback；
 *   2. 本局出过「差 ≤ 阈值」的险刀（高光时刻）→ nearMissTemplate（挑衅向）；
 *   3. 完美连击 ≥2 → comboTemplate（战绩带连击数）；
 *   4. 常规 → template。
 * 兼容：老调用只给 template / fallback / bestRatioPercent 时行为逐字节不变。
 */
export function formatShareTitle(source: ShareCardSource): string {
  const best = source.bestRatioPercent();
  if (typeof best !== 'number' || !Number.isFinite(best)) return source.fallback;
  const rounded = Math.round(best);

  const nearMiss = source.nearMissDiff?.() ?? null;
  // 险刀模板只在**还没切中**的局里用（best 已是 50 = 通关了，
  // 那时候分享「差 1% 你行你上」就不对了 —— 走连击 / 常规模板）。
  if (
    rounded !== 50 &&
    nearMiss !== null &&
    Number.isFinite(nearMiss) &&
    nearMiss > 0 &&
    source.nearMissTemplate
  ) {
    return source.nearMissTemplate.replaceAll('{diff}', String(nearMiss));
  }

  const combo = source.comboCount?.() ?? null;
  if (typeof combo === 'number' && combo >= 2 && source.comboTemplate) {
    return source.comboTemplate
      .replaceAll('{combo}', String(combo))
      .replaceAll('{ratio}', String(rounded));
  }

  return source.template.replaceAll('{ratio}', String(rounded));
}

/**
 * 装上「右上角菜单 → 分享」。容器缺 API、调用抛错（如未登录 / 无 AppID）
 * 一律**静默降级**：游戏照常玩，只是菜单里分享不出来 —— 分享永远不阻塞玩法。
 */
export function installTtShareMenu(source: ShareCardSource): ShareMenuHandle {
  const api = globalThis.tt;
  const handle: ShareMenuHandle = { installed: false, dispose: () => undefined };

  if (!api || typeof api.showShareMenu !== 'function' || typeof api.onShareAppMessage !== 'function') {
    console.warn('[cut-half] 分享菜单未装上：容器缺 tt.showShareMenu / tt.onShareAppMessage');
    return handle;
  }

  try {
    api.showShareMenu({});
  } catch (err) {
    console.warn('[cut-half] tt.showShareMenu 失败（分享静默降级）：', err);
    return handle;
  }

  try {
    api.onShareAppMessage(() => ({
      title: formatShareTitle(source),
    }));
  } catch (err) {
    console.warn('[cut-half] tt.onShareAppMessage 注册失败（分享静默降级）：', err);
    return handle;
  }

  handle.installed = true;
  return handle;
}
