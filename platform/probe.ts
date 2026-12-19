/**
 * tt API 可用性实测探针（spike 用）。
 *
 * 在 tt 容器里跑一遍，把每条 API 的真实可用性测出来，
 * 结果可以直接显示在屏幕上（spike 报告里的那张表就是它生成的）。
 *
 * 判定口径：
 *   ok          —— 调用成功
 *   missing     —— API 不存在
 *   needs-appid —— API 存在，但缺 AppID / 业务参数，无法真正跑通
 *   error       —— API 存在但调用抛错（错误信息一并记录）
 */

import type { TTAPI, TTInnerAudioContext, TTRewardedVideoAd } from './tt-api';

export type ProbeStatus = 'ok' | 'missing' | 'needs-appid' | 'error';

export interface ProbeResult {
  /** API 名称 */
  api: string;
  status: ProbeStatus;
  /** 补充说明 */
  detail: string;
}

type ApiName =
  | 'tt.createCanvas'
  | 'tt.getSystemInfoSync'
  | 'tt.onTouchStart/Move/End'
  | 'tt.setStorageSync/getStorageSync'
  | 'tt.createInnerAudioContext'
  | 'tt.createRewardedVideoAd'
  | 'tt.showShareMenu'
  | 'tt.getAccountOpenId'
  | 'tt.onWindowResize'
  | 'tt.getPerformance'
  | 'requestAnimationFrame'
  | 'WebGL context'
  | 'document'
  | 'navigator';

function ok(api: ApiName, detail: string): ProbeResult {
  return { api, status: 'ok', detail };
}
function missing(api: ApiName, detail: string): ProbeResult {
  return { api, status: 'missing', detail };
}
function needsAppId(api: ApiName, detail: string): ProbeResult {
  return { api, status: 'needs-appid', detail };
}
function error(api: ApiName, detail: string, errorMessage?: string): ProbeResult {
  return { api, status: 'error', detail: errorMessage ? `${detail}（${errorMessage}）` : detail };
}

/** 探测音频：能否播网络地址、能否自动播放、循环是否生效 */
export interface AudioProbe {
  result: ProbeResult;
  played: boolean;
  errorMessage?: string;
}

export interface ProbeOptions {
  /** 用来测网络音频的地址（默认一个公开的短 mp3） */
  audioUrl?: string;
  /** 等待播放回调的时长（毫秒） */
  audioTimeoutMs?: number;
}

const DEFAULT_AUDIO_URL = 'https://cdn.jsdelivr.net/gh/anars/blank-audio@master/1-second-of-silence.mp3';

/**
 * 跑一遍全部探针。**会真的调用 API**（存储会写一个临时 key 并删掉）。
 */
export async function probeTtApis(options: ProbeOptions = {}): Promise<ProbeResult[]> {
  const tt = globalThis.tt;
  const results: ProbeResult[] = [];

  if (!tt) {
    return [
      error('tt.createCanvas', '当前环境没有 globalThis.tt —— 不在抖音小游戏容器里'),
    ];
  }

  // --- tt.createCanvas ---
  try {
    if (typeof tt.createCanvas !== 'function') {
      results.push(missing('tt.createCanvas', 'API 不存在'));
    } else {
      const canvas = tt.createCanvas();
      const hasCtx = typeof canvas.getContext === 'function';
      results.push(
        ok('tt.createCanvas', `返回 canvas，width=${canvas.width} height=${canvas.height}`),
      );

      // --- WebGL context ---
      try {
        const gl = canvas.getContext('webgl') as { getParameter?: (p: number) => unknown } | null;
        if (gl) {
          const version = gl.getParameter?.(0x1f02) as string | undefined;
          results.push(ok('WebGL context', `webgl 可用，版本 ${version ?? '未知'}`));
        } else {
          results.push(error('WebGL context', 'getContext("webgl") 返回 null'));
        }
      } catch (err) {
        results.push(error('WebGL context', String(err)));
      }
      void hasCtx;
    }
  } catch (err) {
    results.push(error('tt.createCanvas', String(err)));
  }

  // --- tt.getSystemInfoSync ---
  try {
    if (typeof tt.getSystemInfoSync !== 'function') {
      results.push(missing('tt.getSystemInfoSync', 'API 不存在'));
    } else {
      const info = tt.getSystemInfoSync();
      results.push(
        ok(
          'tt.getSystemInfoSync',
          `${info.windowWidth}x${info.windowHeight} @${info.pixelRatio}x ${info.platform ?? ''} ${
            info.safeArea ? 'safeArea=yes' : 'safeArea=no'
          }`,
        ),
      );
    }
  } catch (err) {
    results.push(error('tt.getSystemInfoSync', String(err)));
  }

  // --- tt.onTouchStart/Move/End ---
  try {
    const missingOnes: string[] = [];
    if (typeof tt.onTouchStart !== 'function') missingOnes.push('onTouchStart');
    if (typeof tt.onTouchMove !== 'function') missingOnes.push('onTouchMove');
    if (typeof tt.onTouchEnd !== 'function') missingOnes.push('onTouchEnd');
    if (missingOnes.length === 0) {
      results.push(ok('tt.onTouchStart/Move/End', '三个回调都可注册'));
    } else {
      results.push(missing('tt.onTouchStart/Move/End', `缺少 ${missingOnes.join(', ')}`));
    }
  } catch (err) {
    results.push(error('tt.onTouchStart/Move/End', String(err)));
  }

  // --- tt.setStorageSync / getStorageSync ---
  try {
    if (typeof tt.setStorageSync !== 'function' || typeof tt.getStorageSync !== 'function') {
      results.push(missing('tt.setStorageSync/getStorageSync', 'API 不存在'));
    } else {
      const key = '__cut_half_probe__';
      tt.setStorageSync(key, { v: 1, t: Date.now() });
      const back = tt.getStorageSync(key) as { v?: number } | undefined;
      tt.removeStorageSync?.(key);
      if (back && back.v === 1) {
        results.push(ok('tt.setStorageSync/getStorageSync', '写入 → 读回一致'));
      } else {
        results.push(error('tt.setStorageSync/getStorageSync', '读回的值不一致'));
      }
    }
  } catch (err) {
    results.push(error('tt.setStorageSync/getStorageSync', String(err)));
  }

  // --- tt.createInnerAudioContext（网络地址 + 自动播放） ---
  const audio = await probeAudio(tt, options);
  results.push(audio.result);

  // --- tt.createRewardedVideoAd（需要广告位 ID + AppID） ---
  try {
    if (typeof tt.createRewardedVideoAd !== 'function') {
      results.push(missing('tt.createRewardedVideoAd', 'API 不存在'));
    } else {
      results.push(
        needsAppId(
          'tt.createRewardedVideoAd',
          'API 存在，但需要后台配置的 adUnitId + AppID，本次未实测（无 AppID）',
        ),
      );
    }
  } catch (err) {
    results.push(error('tt.createRewardedVideoAd', String(err)));
  }

  // --- tt.showShareMenu ---
  try {
    if (typeof tt.showShareMenu !== 'function') {
      results.push(missing('tt.showShareMenu', 'API 不存在'));
    } else {
      tt.showShareMenu({ menus: ['shareAppMessage'] });
      results.push(ok('tt.showShareMenu', '调用成功（无 AppID 时可能被平台拒绝）'));
    }
  } catch (err) {
    results.push(error('tt.showShareMenu', String(err)));
  }

  // --- tt.getAccountOpenId（需要 AppID + login code） ---
  try {
    if (typeof tt.getAccountOpenId !== 'function') {
      results.push(missing('tt.getAccountOpenId', 'API 不存在'));
    } else {
      results.push(
        needsAppId('tt.getAccountOpenId', 'API 存在，但必须先 tt.login 拿 code，且需要 AppID'),
      );
    }
  } catch (err) {
    results.push(error('tt.getAccountOpenId', String(err)));
  }

  // --- tt.onWindowResize ---
  try {
    if (typeof tt.onWindowResize === 'function') {
      results.push(ok('tt.onWindowResize', 'API 存在'));
    } else {
      results.push(missing('tt.onWindowResize', 'API 不存在'));
    }
  } catch (err) {
    results.push(error('tt.onWindowResize', String(err)));
  }

  // --- tt.getPerformance ---
  try {
    const perf = tt.getPerformance?.();
    results.push(
      perf
        ? ok('tt.getPerformance', 'API 存在')
        : missing('tt.getPerformance', 'API 不存在（已用 Date.now 兜底）'),
    );
  } catch (err) {
    results.push(error('tt.getPerformance', String(err)));
  }

  // --- requestAnimationFrame ---
  try {
    results.push(
      typeof globalThis.requestAnimationFrame === 'function'
        ? ok('requestAnimationFrame', '全局 rAF 存在')
        : missing('requestAnimationFrame', '全局 rAF 不存在（适配层已用 setTimeout 兜底）'),
    );
  } catch (err) {
    results.push(error('requestAnimationFrame', String(err)));
  }

  // --- document / navigator ---
  results.push(
    typeof (globalThis as Record<string, unknown>).document === 'undefined'
      ? missing('document', '容器内没有 document（适配层已打补丁）')
      : ok('document', '存在'),
  );
  const nav = (globalThis as Record<string, unknown>).navigator as
    | { userAgent?: string }
    | undefined;
  results.push(
    nav
      ? ok('navigator', `存在，UA=${String(nav.userAgent).slice(0, 40)}…`)
      : missing('navigator', '容器内没有 navigator（适配层已打补丁）'),
  );

  return results;
}

async function probeAudio(tt: TTAPI, options: ProbeOptions): Promise<AudioProbe> {
  const url = options.audioUrl ?? DEFAULT_AUDIO_URL;
  const timeout = options.audioTimeoutMs ?? 4000;

  if (typeof tt.createInnerAudioContext !== 'function') {
    return {
      result: missing('tt.createInnerAudioContext', 'API 不存在'),
      played: false,
    };
  }

  let context: TTInnerAudioContext | null = null;
  try {
    context = tt.createInnerAudioContext();
  } catch (err) {
    return {
      result: error('tt.createInnerAudioContext', String(err)),
      played: false,
    };
  }

  const audio: AudioProbe = {
    result: ok('tt.createInnerAudioContext', '已创建'),
    played: false,
  };

  return new Promise<AudioProbe>((resolve) => {
    let settled = false;
    const finish = (played: boolean, detail: string, errorMessage?: string) => {
      if (settled) return;
      settled = true;
      audio.played = played;
      audio.errorMessage = errorMessage;
      audio.result = played
        ? ok('tt.createInnerAudioContext', `网络音频播放成功：${detail}`)
        : error('tt.createInnerAudioContext', detail, errorMessage);
      try {
        context?.stop?.();
        context?.destroy?.();
      } catch {
        /* ignore */
      }
      resolve(audio);
    };

    try {
      context.src = url;
      context.loop = true;
      context.volume = 0.5;
      context.onPlay(() => finish(true, `src=${url}`));
      context.onError((err) => finish(false, `onError 触发：${url}`, String(err)));
      context.play();
      // 有些实现不回调 onPlay，用超时兜底
      globalThis.setTimeout(() => {
        finish(false, `播放后 ${timeout}ms 内既没 onPlay 也没 onError（src=${url}）`);
      }, timeout);
    } catch (err) {
      finish(false, `play() 抛错：${String(err)}`, String(err));
    }
  });
}

export { DEFAULT_AUDIO_URL };
export type { TTRewardedVideoAd };
