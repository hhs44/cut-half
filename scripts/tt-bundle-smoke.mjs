/**
 * 抖音小游戏包「代码侧」冒烟测试。
 *
 * 目的：在**没有抖音开发者工具 / 真机**的机器上，验证打包产物 `dist-tt/game.js`
 * 至少能完成「模块求值 + 平台适配层调用」这两步 —— 这两步正是 PixiJS v8
 * 在 tt 容器里最容易炸的地方（模块顶层读 `navigator` / `document`）。
 *
 * 用法：node scripts/tt-bundle-smoke.mjs
 *
 * 说明：Node 里没有 GPU，WebGL context 一定创建不出来 —— 脚本会**如实报告**
 * 「卡在第几步」，而不是假装成功。真机结论见 docs/spike/tt-container-report.md。
 */

import { readFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const bundle = 'dist-tt/game.js';
if (!existsSync(bundle)) {
  console.error(`[tt-smoke] 找不到 ${bundle} —— 先运行 npm run build:tt`);
  process.exit(1);
}

const calls = [];
const record = (name) => calls.push(name);

/** 假的 2D context —— 够 Pixi 做文字测量就行 */
function make2dContext() {
  return {
    canvas: null,
    font: '',
    textBaseline: 'alphabetic',
    textAlign: 'left',
    measureText: (text) => ({ width: String(text).length * 12, actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 3 }),
    fillText() {},
    strokeText() {},
    clearRect() {},
    fillRect() {},
    getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h * 4)), width: w, height: h }),
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h * 4)), width: w, height: h }),
    putImageData() {},
    save() {},
    restore() {},
    scale() {},
    translate() {},
    rotate() {},
    setTransform() {},
    drawImage() {},
    getLineDash: () => [],
    setLineDash() {},
  };
}

function makeCanvas(tag) {
  const canvas = {
    width: 375,
    height: 812,
    getContext(id) {
      record(`getContext:${id}#${tag}`);
      if (id === '2d') return make2dContext();
      // WebGL：Node 里没有 GPU —— 返回 null，让 Pixi 自己报错（这正是我们要观察的失败点）
      return null;
    },
    addEventListener() {},
    removeEventListener() {},
  };
  return canvas;
}

let canvasCount = 0;
const fakeTt = {
  createCanvas() {
    canvasCount += 1;
    record(`createCanvas#${canvasCount}`);
    return makeCanvas(String(canvasCount));
  },
  getSystemInfoSync() {
    record('getSystemInfoSync');
    return {
      windowWidth: 375,
      windowHeight: 812,
      pixelRatio: 3,
      platform: 'ios',
      safeArea: { top: 44, bottom: 34, left: 0, right: 0, width: 375, height: 734 },
    };
  },
  onTouchStart() {
    record('onTouchStart');
  },
  onTouchMove() {
    record('onTouchMove');
  },
  onTouchEnd() {
    record('onTouchEnd');
  },
  setStorageSync() {
    record('setStorageSync');
  },
  getStorageSync() {
    record('getStorageSync');
    return { v: 1 };
  },
  removeStorageSync() {
    record('removeStorageSync');
  },
  createInnerAudioContext() {
    record('createInnerAudioContext');
    const ctx = {
      src: '',
      loop: false,
      volume: 1,
      autoplay: false,
      play() {
        record('audio.play');
      },
      stop() {},
      pause() {},
      onPlay() {},
      onPause() {},
      onStop() {},
      onEnded() {},
      onError(cb) {
        record('audio.onError');
        cb(new Error('node 环境没有网络'));
      },
      destroy() {},
    };
    return ctx;
  },
  createRewardedVideoAd() {
    record('createRewardedVideoAd');
    return { load: async () => undefined, show: async () => undefined, onClose() {}, onError() {} };
  },
  showShareMenu() {
    record('showShareMenu');
  },
  getAccountOpenId() {
    record('getAccountOpenId');
  },
};

globalThis.tt = fakeTt;

// 容器里没有这些 —— 看看 bundle 自己会不会处理
delete globalThis.document;
delete globalThis.navigator;

const source = readFileSync(bundle, 'utf8');
console.log(`[tt-smoke] bundle 大小：${source.length} 字节`);

let failure = null;
try {
  await import(pathToFileURL(bundle).href);
  console.log('[tt-smoke] 模块求值：✅ 没有抛错');
} catch (err) {
  failure = err;
  console.log(`[tt-smoke] 模块求值：❌ 抛错 —— ${err?.message ?? err}`);
}

// 异步启动（boot 是 async）里发生的错误会变成 unhandledRejection
const unhandled = [];
process.on('unhandledRejection', (err) => unhandled.push(err));

await new Promise((r) => setTimeout(r, 1500));

console.log('\n[tt-smoke] tt API 调用序列：');
for (const c of calls) console.log(`  - ${c}`);

const sawCreateCanvas = calls.some((c) => c.startsWith('createCanvas'));
const sawSystemInfo = calls.includes('getSystemInfoSync');
const sawWebgl = calls.some((c) => c.startsWith('getContext:webgl'));

console.log('\n[tt-smoke] 结论：');
console.log(`  上屏 canvas 已创建（tt.createCanvas 首次调用）: ${sawCreateCanvas ? '✅' : '❌'}`);
console.log(`  屏幕尺寸已读取（tt.getSystemInfoSync）: ${sawSystemInfo ? '✅' : '❌'}`);
console.log(`  已尝试创建 WebGL context: ${sawWebgl ? '✅' : '❌'}`);

const report = {
  bundleBytes: source.length,
  moduleEvaluated: !failure,
  moduleError: failure ? String(failure?.message ?? failure) : null,
  unhandled: unhandled.map((e) => String(e?.message ?? e)),
  calls,
  sawCreateCanvas,
  sawSystemInfo,
  sawWebgl,
};
console.log('\n[tt-smoke] JSON：');
console.log(JSON.stringify(report, null, 2));

if (failure || unhandled.length > 0) {
  process.exitCode = 1;
}
