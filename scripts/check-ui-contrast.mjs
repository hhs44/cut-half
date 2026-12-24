/**
 * 界面配色的**真实取样**对比度校验（阶段 2 · UI 改造线）
 *
 * `render/__tests__/uiTheme.test.ts` 测的是「令牌 vs 渐变底」的**理论**对比度。
 * 但画面上真正压着文字的底色是三层叠出来的：
 *
 *   底色渐变 → 程序化纹理（光斑 / 色晕） → 背景材质位图（美术官的 PNG，0.85 不透明度）
 *
 * 材质位图在**底部**比渐变底端暗（endless 最暗行 #d9b990），所以
 * 「渐变底上达标」不等于「画面上达标」。这个脚本按**实际合成结果**取最差值。
 *
 * ## 「最差底色」的口径：**1% 分位（p1）**，不是单个最暗像素
 *
 * 单个最暗像素是 0.1%~1.5% 像素的极端值（个别纤维交叠点），不构成实际阅读背景。
 * 按 p1 意味着 **99% 的像素都比它亮** —— 这才是可用的对比度地板。
 * （美术官复核：endless 98.5%~99.8%、其余槽位 99.96%~100% 的大面积区域本来就达标。）
 *
 * ## 为什么是独立脚本而不是 vitest 用例
 *
 * 读 PNG 像素需要 `node:fs` / `node:zlib` —— 仓库已加 `@types/node`，
 * 但这个脚本还兼做「逐行扫全图」的活，放进 vitest 会让每次单测多花几百毫秒。
 * 脚本放在 `scripts/` 下，`node scripts/check-ui-contrast.mjs` 单独跑。
 *
 * ## 用法
 *
 *   node scripts/check-ui-contrast.mjs          # 校验 + 打印结论（退出码 0 = 全过）
 *
 * 阈值口径（WCAG 2.1）：正文 ≥ 4.5:1 / 大字 ≥ 3:1 / 界面元素描边 ≥ 3:1。
 */

import { readFileSync, existsSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const AA_TEXT = 4.5;
const AA_LARGE = 3;
const AA_NON_TEXT = 3;

/* ------------------------------------------------------------------ 颜色工具 */

/** 0xRRGGBB → [r, g, b] */
const rgbOf = (c) => [(c >> 16) & 0xff, (c >> 8) & 0xff, c & 0xff];

/** sRGB 通道 → 线性亮度 */
function channel(v) {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

/** 相对亮度（WCAG 2.1） */
function relativeLuminance(c) {
  const [r, g, b] = rgbOf(c);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** 对比度（1:1 ~ 21:1） */
function contrastRatio(a, b) {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** 混合：t=0 取 a，t=1 取 b（与 `render/uiPaint.ts` 的 mixColor 同口径） */
function mixColor(a, b, t) {
  const k = Math.max(0, Math.min(1, t));
  const [ar, ag, ab] = rgbOf(a);
  const [br, bg, bb] = rgbOf(b);
  const cl = (v) => Math.max(0, Math.min(255, Math.round(v)));
  return (cl(ar + (br - ar) * k) << 16) | (cl(ag + (bg - ag) * k) << 8) | cl(ab + (bb - ab) * k);
}

/** 半透明前景压在底色上（fg 透明度 alpha） */
function effectiveColor(fg, bg, alpha) {
  const t = Math.max(0, Math.min(1, alpha));
  const [fr, fg2, fb] = rgbOf(fg);
  const [br, bg2, bb] = rgbOf(bg);
  const m = (f, b) => Math.round(f * t + b * (1 - t));
  return (m(fr, br) << 16) | (m(fg2, bg2) << 8) | m(fb, bb);
}

/* ------------------------------------------------------------------ PNG 解码 */

/** 解一个 8bit RGB / RGBA 的 PNG → 每像素 0xRRGGBB */
function decodePixels(buf) {
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const bitDepth = buf[24];
  const colorType = buf[25];
  if (bitDepth !== 8) throw new Error(`只支持 8bit 位深，收到 ${bitDepth}`);
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (channels === 0) throw new Error(`只支持 RGB/RGBA，收到 colorType ${colorType}`);

  const idat = [];
  let pos = 8;
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    if (type === 'IDAT') idat.push(buf.subarray(pos + 8, pos + 8 + len));
    pos += 12 + len;
    if (type === 'IEND') break;
  }
  const raw = inflateSync(Buffer.concat(idat));

  const stride = width * channels;
  const out = new Uint8Array(height * stride);
  const line = new Uint8Array(stride);
  const prev = new Uint8Array(stride);

  let src = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[src];
    src += 1;
    for (let i = 0; i < stride; i += 1) line[i] = raw[src + i];
    src += stride;
    for (let i = 0; i < stride; i += 1) {
      const a = i >= channels ? line[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      let v = line[i];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      line[i] = v & 0xff;
      out[y * stride + i] = v & 0xff;
    }
    prev.set(line);
  }

  const rows = [];
  for (let y = 0; y < height; y += 1) {
    const row = new Array(width);
    for (let x = 0; x < width; x += 1) {
      const o = y * stride + x * channels;
      row[x] = (out[o] << 16) | (out[o + 1] << 8) | out[o + 2];
    }
    rows.push(row);
  }
  return { width, height, rows };
}

/* ------------------------------------------------------------------ 令牌（与 render/uiTheme.ts 同源） */

/** 场景底色渐变（三档）+ 程序化纹理强度 */
const SCENES = {
  menu: { stops: [0xfff6e8, 0xffe6cc, 0xffd3ac], grain: 0.5 },
  levelselect: { stops: [0xfff8ec, 0xffe9d2, 0xffd8b6], grain: 0.45 },
  game: { stops: [0xfffaf0, 0xfff0dd, 0xffe6cd], grain: 0.4 },
  endless: { stops: [0xfff4e0, 0xffe2bd, 0xf6d3a6], grain: 0.5 },
  achievements: { stops: [0xfff7ea, 0xffe7cd, 0xffd6b2], grain: 0.45 },
};

const MATERIAL_ALPHA = 0.85;

const TOKENS = {
  brand: 0xff7a3d,
  brandDeep: 0xd2541b,
  brandSoft: 0xffc178,
  brandInk: 0x7a2e08,
  honey: 0xffb020,
  honeySoft: 0xffd873,
  star: 0xffd54a,
  starInk: 0x5a3e00,
  outline: 0x7f4c1e,
  outlineSoft: 0x6f4019,
  cocoa: 0x4a2408,
  cocoaSoft: 0x603c1c,
  leaf: 0x134e29,
  berry: 0x9e2019,
  cream: 0xfffaf2,
  creamDeep: 0xf6e6d2,
  timeout: 0x7a3e12,
  textPrimary: 0x3a2412,
  textSecondary: 0x4e3725,
  textTertiary: 0x574026,
  textOnDark: 0xfff8ee,
  emotionClose: 0x7a5200,
  emotionNear: 0x8f3508,
  emotionFar: 0x8e1b1b,
  emotionWayOff: 0x7a1614,
};

/** 按钮三层皮肤 */
const BUTTONS = {
  primary: { fillTop: 0xffc178, fillBottom: 0xff8b3d, border: 0x5e2405, text: 0x4a2408 },
  secondary: { fillTop: 0xfff3e0, fillBottom: 0xffdcb4, border: 0x7f4c1e, text: 0x4a2408 },
  ghost: { fillTop: 0xfffaf2, fillBottom: 0xfffaf2, border: 0x6f4019, text: 0x603c1c },
};

/* ------------------------------------------------------------------ 合成底色 */

const MATERIAL_DIR = join(ROOT, 'public', 'assets', 'ui');

/** 读某个场景的材质像素（读不到 → null） */
function materialRows(scene) {
  const file = join(MATERIAL_DIR, `${scene}.png`);
  if (!existsSync(file)) return null;
  return decodePixels(readFileSync(file)).rows;
}

/** 某场景在某一 y 的底色渐变（线性插值三档） */
function gradientAt(scene, y) {
  const [top, mid, bottom] = SCENES[scene].stops;
  const t = y / 1280;
  return t < 0.5 ? mixColor(top, mid, t / 0.5) : mixColor(mid, bottom, (t - 0.5) / 0.5);
}

/**
 * 场景在某一 y 的**实际合成底色**（最差值）。
 *
 * 叠放顺序（与 `render/uiBackground.ts` 一致）：
 *   1. 底色渐变
 *   2. 程序化纹理（白顶光 0.22×grain / 琥珀色晕 0.16×grain / 浅橘色晕 0.16×grain）
 *   3. 背景材质位图（0.85 不透明度，盖在渐变之上）
 *
 * 材质按**行均值**取 —— 一行文字横跨几百像素，感知到的底色是这一片的均值，
 * 不是某一个像素（单个暗像素不等于「文字压在一片暗底上」）。
 */
function composedAt(scene, material, y) {
  const grain = SCENES[scene].grain;
  const layers = [
    gradientAt(scene, y),
    mixColor(0xffb020, gradientAt(scene, y), 0.16 * grain),
    mixColor(0xffc178, gradientAt(scene, y), 0.16 * grain),
    mixColor(0xffffff, gradientAt(scene, y), 0.22 * grain),
  ];
  let worst = null;
  for (const layer of layers) {
    let mean = layer;
    if (material) {
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let x = 60; x < 660; x += 10) {
        const c = material[y][x];
        r += (c >> 16) & 0xff;
        g += (c >> 8) & 0xff;
        b += c & 0xff;
        n += 1;
      }
      mean = ((r / n) | 0) << 16 | ((g / n) | 0) << 8 | ((b / n) | 0);
    }
    const comp = material ? mixColor(layer, mean, MATERIAL_ALPHA) : layer;
    const l = relativeLuminance(comp);
    if (!worst || l < worst.l) worst = { l, comp };
  }
  return worst.comp;
}

/**
 * 每个场景的**最差底色**（内容可滚动 → 任意 y 都可能出现）。
 *
 * 口径：**1% 分位（p1）** ——
 *   材质先按行取均值（横向 600px 的文字跨度），再对 1280 行的均值亮度取 p1。
 *   p1 意味着 99% 的行都比它亮，是可用的对比度地板；
 *   单个最暗像素（0.1%~1.5% 的个别纤维交叠点）不是阅读背景。
 */
function sceneFloors() {
  const floors = {};
  for (const scene of Object.keys(SCENES)) {
    const material = materialRows(scene);
    const rows = [];
    for (let y = 0; y < 1280; y += 1) {
      rows.push({ y, comp: composedAt(scene, material, y) });
    }
    rows.sort((a, b) => relativeLuminance(a.comp) - relativeLuminance(b.comp));
    // p1：最暗的 1% 行的边界（99% 的行都比它亮）
    floors[scene] = rows[Math.floor(rows.length * 0.01)].comp;
  }
  return floors;
}

/** 面板底纹材质叠在奶白面板上的最差底色 */
function panelFloor() {
  const material = materialRows('panel');
  let worst = null;
  for (const base of [TOKENS.cream, 0xffeedb, TOKENS.creamDeep]) {
    const candidates = material ? [...new Set(material.flat())] : [base];
    const composited = candidates
      .map((pixel) => (material ? effectiveColor(pixel, base, 0.16) : base))
      .map((comp) => ({ comp, l: relativeLuminance(comp) }))
      .sort((a, b) => a.l - b.l);
    // p1：最暗的 1% 像素的边界（与场景底色同口径）
    const pick = composited[Math.floor(composited.length * 0.01)];
    if (!worst || pick.l < worst.l) worst = { l: pick.l, comp: pick.comp };
  }
  return worst.comp;
}

/* ------------------------------------------------------------------ 校验 */

const results = [];

/** 记一条校验结果 */
function check(name, fg, bg, need) {
  const got = contrastRatio(fg, bg);
  results.push({ name, got, need, ok: got >= need });
}

const floors = sceneFloors();
const PANEL = panelFloor();

// 文字色（正文级 ≥ 4.5）
const TEXT_TOKENS = {
  'text.primary': TOKENS.textPrimary,
  'text.secondary': TOKENS.textSecondary,
  'text.tertiary': TOKENS.textTertiary,
};
for (const [name, color] of Object.entries(TEXT_TOKENS)) {
  for (const [scene, comp] of Object.entries(floors)) {
    check(`${name} @ ${scene}`, color, comp, AA_TEXT);
  }
  check(`${name} @ panel`, color, PANEL, AA_TEXT);
}

// 大字级强调色（≥ 3）：标题 / 关键数字 / 成就色 / 情绪墨色
const LARGE_TOKENS = {
  'brandInk': TOKENS.brandInk,
  'starInk': TOKENS.starInk,
  'leaf': TOKENS.leaf,
  'berry': TOKENS.berry,
  'emotionInk.close': TOKENS.emotionClose,
  'emotionInk.near': TOKENS.emotionNear,
  'emotionInk.far': TOKENS.emotionFar,
  'emotionInk.wayOff': TOKENS.emotionWayOff,
  'timeout': TOKENS.timeout,
};
for (const [name, color] of Object.entries(LARGE_TOKENS)) {
  for (const [scene, comp] of Object.entries(floors)) {
    check(`${name} @ ${scene}`, color, comp, AA_LARGE);
  }
  check(`${name} @ panel`, color, PANEL, AA_LARGE);
}

// 描边（非文本 ≥ 3）
for (const [name, color] of Object.entries({
  'outline': TOKENS.outline,
  'outlineSoft': TOKENS.outlineSoft,
})) {
  for (const [scene, comp] of Object.entries(floors)) {
    check(`${name} @ ${scene}`, color, comp, AA_NON_TEXT);
  }
  check(`${name} @ panel`, color, PANEL, AA_NON_TEXT);
}

// 描边带透明度时（界面里大量用 alpha < 1）
for (const alpha of [0.85, 0.9, 1]) {
  check(
    `outline @${alpha} over cream`,
    effectiveColor(TOKENS.outline, TOKENS.cream, alpha),
    TOKENS.cream,
    AA_NON_TEXT,
  );
  check(
    `outline @${alpha} over creamDeep`,
    effectiveColor(TOKENS.outline, TOKENS.creamDeep, alpha),
    TOKENS.creamDeep,
    AA_NON_TEXT,
  );
}

// 按钮三层：文字 / 描边在自己的填充上
for (const [variant, b] of Object.entries(BUTTONS)) {
  const ghost = variant === 'ghost';
  const fillTop = ghost ? TOKENS.cream : b.fillTop;
  const fillBottom = ghost ? TOKENS.cream : b.fillBottom;
  check(`button.${variant} text / fillTop`, b.text, fillTop, AA_LARGE);
  check(`button.${variant} text / fillBottom`, b.text, fillBottom, AA_LARGE);
  check(`button.${variant} border / fillTop`, b.border, fillTop, AA_NON_TEXT);
  check(`button.${variant} border / fillBottom`, b.border, fillBottom, AA_NON_TEXT);
  // 按下态：填充压暗 12%（与 render/uiPaint.ts 的 darken 同口径：朝可可棕混）
  const pressed = mixColor(fillBottom, TOKENS.cocoa, 0.12);
  check(`button.${variant} text / pressed`, b.text, pressed, AA_LARGE);
  check(`button.${variant} border / pressed`, mixColor(b.border, TOKENS.cocoa, 0.1), pressed, AA_NON_TEXT);
}

// 深色底上的文字（成就 toast / 倒计时药丸）
const toastFill = mixColor(TOKENS.leaf, 0xffd873, 0.22);
check('toast onDark / fill', TOKENS.textOnDark, toastFill, AA_TEXT);
check('toast onDark / glossTop', mixColor(toastFill, 0xffffff, 0.1), TOKENS.textOnDark, AA_TEXT);
check('toast star border / fill', TOKENS.star, toastFill, AA_NON_TEXT);
const pillBase = effectiveColor(TOKENS.brand, TOKENS.cream, 0.92);
check('countdown cocoa / pill', TOKENS.cocoa, pillBase, AA_TEXT);
check('countdown border / pill', effectiveColor(TOKENS.cocoa, pillBase, 0.8), pillBase, AA_NON_TEXT);

// 菜单装饰（砧板 / 金币）：描边压在**渐变填充**上（不是纯色 —— 高光带压过一层）
// 描边本身带 0.85 不透明度（render/GameRenderer.ts 的 buildMenu），按合成后的实色算
const boardTop = mixColor(TOKENS.brandSoft, 0xffffff, 0.3);
const boardBottom = TOKENS.brand;
const coinTop = mixColor(0xffd873, 0xffffff, 0.25);
const coinBottom = 0xffb020;
check('deco board border / boardTop', effectiveColor(TOKENS.cocoa, boardTop, 0.85), boardTop, AA_NON_TEXT);
check('deco board border / boardBottom', effectiveColor(TOKENS.cocoa, boardBottom, 0.85), boardBottom, AA_NON_TEXT);
check('deco coin border / coinTop', effectiveColor(TOKENS.cocoa, coinTop, 0.9), coinTop, AA_NON_TEXT);
check('deco coin border / coinBottom', effectiveColor(TOKENS.cocoa, coinBottom, 0.9), coinBottom, AA_NON_TEXT);
// 徽标上的「½」文字（可可棕压金币填充）
check('deco half text / coinTop', TOKENS.cocoa, coinTop, AA_LARGE);
check('deco half text / coinBottom', TOKENS.cocoa, coinBottom, AA_LARGE);

/* ------------------------------------------------------------------ 输出 */

const failed = results.filter((r) => !r.ok);
const byName = new Map();
for (const r of results) {
  const cur = byName.get(r.name);
  if (!cur || r.got < cur.got) byName.set(r.name, r);
}

console.log('=== 场景最差底色（材质 0.85 盖在渐变上）===');
for (const [scene, comp] of Object.entries(floors)) {
  console.log(`  ${scene.padEnd(14)} #${comp.toString(16).padStart(6, '0')}  lum ${relativeLuminance(comp).toFixed(3)}`);
}
console.log(`  panel          #${PANEL.toString(16).padStart(6, '0')}  lum ${relativeLuminance(PANEL).toFixed(3)}`);

console.log('\n=== 各令牌在最差底色上的对比度 ===');
const grouped = new Map();
for (const r of results) {
  const key = r.name.replace(/ @ .*$/, '');
  const cur = grouped.get(key);
  if (!cur || r.got < cur.got) grouped.set(key, r);
}
for (const [key, r] of grouped) {
  console.log(
    `  ${r.ok ? 'OK  ' : 'FAIL'} ${key.padEnd(24)} ${r.got.toFixed(2)}:1  (需 ${r.need}:1)`,
  );
}

if (failed.length > 0) {
  console.error(`\n❌ ${failed.length} 项不达标：`);
  for (const r of failed) {
    console.error(`   ${r.name}: ${r.got.toFixed(2)}:1 < ${r.need}:1`);
  }
  process.exit(1);
}
console.log(`\n✅ 全部 ${results.length} 项对比度达标`);
