/**
 * 场景背景材质位图生成器 —— **纯代码画**（无第三方素材、无版权风险）。
 *
 * 用途：给「UI 改造线」的背景材质槽（`public/assets/ui/<slot>.png`）提供**出厂占位**，
 * 让材质层这条渲染路径从第一天起就是通的（而不是等美术素材到位才第一次被加载）。
 * 美术官交付的同名文件**直接覆盖即可**，渲染代码不认任何文件名、不需要改一行。
 *
 * 设计口径（与 `render/uiTheme.ts` 的令牌同源，见 `docs/art/ui-material-slots.md`）：
 *   - 暖色低对比纹理，铺在大面积画面上不抢戏（水果贴图才是主角）；
 *   - 压在底色渐变之上、不透明度 0.85，底下还有代码画的程序化光斑 → 必须含蓄；
 *   - **禁止**纯色、明显大图案、人物/文字/logo、水印、第三方素材。
 *
 * 用法：
 *   node scripts/gen-ui-bg.mjs            # 生成到 public/assets/ui/
 *   node scripts/gen-ui-bg.mjs <目录>     # 生成到指定目录
 */

import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');

/* ------------------------------------------------------------------ PNG 编码 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

/** RGBA 像素（宽 w、高 h）→ PNG 文件内容 */
function encodePng(w, h, rgba) {
  const stride = w * 4;
  const raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y += 1) {
    const rowStart = y * stride;
    raw[y * (stride + 1)] = 0; // filter type 0（None）
    for (let i = 0; i < stride; i += 1) {
      raw[y * (stride + 1) + 1 + i] = rgba[rowStart + i];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ------------------------------------------------------------------ 小工具 */

/** 确定性伪随机（同样的 seed → 同样的纹理，每次生成结果一致） */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hexToRgb(hex) {
  const v = hex.replace('#', '');
  return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)];
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function smoothstep(edge0, edge1, x) {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** 量化到 4 级色阶（步长 4），返回 0..255 的整数 */
function quantize(v) {
  const q = Math.round(Math.min(255, Math.max(0, v)) / 4) * 4;
  return Math.min(255, Math.max(0, q));
}

/* ------------------------------------------------------------------ 材质 */

const W = 720;
const H = 1280;

/**
 * 五个场景的材质：同一套暖色纹理家族，只有色温与浓淡的差别。
 * 色值与 `render/uiTheme.ts` 的 `scene.*.stops` 对齐（顶/中/底三档暖色）。
 */
const SCENES = {
  menu: { top: '#fff6e8', mid: '#ffe6cc', bottom: '#ffd3ac', seed: 0x11, grain: 5 },
  levelselect: { top: '#fff8ec', mid: '#ffe9d2', bottom: '#ffd8b6', seed: 0x22, grain: 5 },
  game: { top: '#fffaf0', mid: '#fff0dd', bottom: '#ffe6cd', seed: 0x33, grain: 4 },
  endless: { top: '#fff4e0', mid: '#ffe2bd', bottom: '#f6d3a6', seed: 0x44, grain: 5 },
  achievements: { top: '#fff7ea', mid: '#ffe7cd', bottom: '#ffd6b2', seed: 0x55, grain: 5 },
};

/**
 * 画一张材质：竖向三段渐变 + 大尺度柔和色斑 + 纤维颗粒 + 轻微暗角。
 *
 * **体积是硬约束**：包体红线 20MB，精灵贴图已占 3MB，占位材质必须轻。
 * 所以颗粒按 4×4 块采样（不是逐像素）、每通道量化到 4 级色阶 ——
 * 单张 ~30KB（逐像素版本是 400KB，差一个数量级），
 * 而这张图会被叠在不透明度 0.85 的代码渐变上，色阶差根本看不出来。
 */
function renderScene(def) {
  const rgba = new Uint8Array(W * H * 4);
  const rnd = mulberry32(def.seed);
  const top = hexToRgb(def.top);
  const mid = hexToRgb(def.mid);
  const bottom = hexToRgb(def.bottom);

  // 大尺度色斑（低频，先算一张粗网格再插值）—— 打散「一片纯色」的观感
  const GN = 8;
  const grid = new Float32Array(GN * GN);
  for (let i = 0; i < grid.length; i += 1) grid[i] = rnd();
  const blob = (u, v) => {
    const fx = u * (GN - 1);
    const fy = v * (GN - 1);
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const x1 = Math.min(GN - 1, x0 + 1);
    const y1 = Math.min(GN - 1, y0 + 1);
    const tx = smoothstep(0, 1, fx - x0);
    const ty = smoothstep(0, 1, fy - y0);
    const a = lerp(grid[y0 * GN + x0], grid[y0 * GN + x1], tx);
    const b = lerp(grid[y1 * GN + x0], grid[y1 * GN + x1], tx);
    return lerp(a, b, ty);
  };

  // 4×4 块的颗粒（固定 seed → 可重跑）：块大一点、取值少一点，deflate 才压得动
  const BLOCK = 4;
  const noiseW = Math.ceil(W / BLOCK);
  const noiseH = Math.ceil(H / BLOCK);
  const noise = new Float32Array(noiseW * noiseH);
  const NOISE_VALUES = [-2, 0, 2];
  for (let i = 0; i < noise.length; i += 1) {
    noise[i] = NOISE_VALUES[Math.floor(rnd() * NOISE_VALUES.length)];
  }

  for (let y = 0; y < H; y += 1) {
    const v = y / (H - 1);
    for (let x = 0; x < W; x += 1) {
      const u = x / (W - 1);
      // 三段渐变：顶 → 中 → 底
      let r;
      let g;
      let b;
      if (v < 0.5) {
        const t = smoothstep(0, 0.5, v);
        r = lerp(top[0], mid[0], t);
        g = lerp(top[1], mid[1], t);
        b = lerp(top[2], mid[2], t);
      } else {
        const t = smoothstep(0.5, 1, v);
        r = lerp(mid[0], bottom[0], t);
        g = lerp(mid[1], bottom[1], t);
        b = lerp(mid[2], bottom[2], t);
      }
      // 大尺度色斑：把亮度轻推 ±4 级
      const bl = (blob(u, v) - 0.5) * 8;
      r += bl;
      g += bl;
      b += bl;
      // 纤维颗粒（4×4 块）
      const n = noise[Math.floor(y / BLOCK) * noiseW + Math.floor(x / BLOCK)] * (def.grain / 5);
      r += n;
      g += n;
      b += n;
      // 轻微暗角（边缘压 4%，把注意力收回中间）
      const cx = u - 0.5;
      const cy = v - 0.5;
      const vig = 1 - smoothstep(0.35, 0.75, Math.hypot(cx, cy)) * 0.04;
      const i = (y * W + x) * 4;
      // 量化到 4 级色阶（每通道步长 4）：肉眼无差别，deflate 小一个数量级
      rgba[i] = quantize(r * vig);
      rgba[i + 1] = quantize(g * vig);
      rgba[i + 2] = quantize(b * vig);
      rgba[i + 3] = 255;
    }
  }
  return rgba;
}

/** 面板底纹（256×256 可平铺）：细麻布 —— 一横一竖的织纹 + 颗粒 */
function renderPanelTile() {
  const S = 256;
  const rgba = new Uint8Array(S * S * 4);
  const rnd = mulberry32(0x77);
  const base = hexToRgb('#fff3e0');
  // 颗粒按 4×4 块采样（与场景同一套体积纪律），逐像素噪声会撑爆 PNG
  const BLOCK = 4;
  const noise = new Float32Array(Math.ceil(S / BLOCK) * Math.ceil(S / BLOCK));
  for (let i = 0; i < noise.length; i += 1) noise[i] = (rnd() - 0.5) * 4;
  for (let y = 0; y < S; y += 1) {
    for (let x = 0; x < S; x += 1) {
      const weave =
        Math.sin((x / S) * Math.PI * 2 * 26) * 1.6 + Math.sin((y / S) * Math.PI * 2 * 26) * 1.6;
      const grain = noise[Math.floor(y / BLOCK) * Math.ceil(S / BLOCK) + Math.floor(x / BLOCK)];
      const i = (y * S + x) * 4;
      rgba[i] = quantize(base[0] + weave + grain);
      rgba[i + 1] = quantize(base[1] + weave + grain);
      rgba[i + 2] = quantize(base[2] + weave + grain);
      rgba[i + 3] = 255;
    }
  }
  return { size: S, data: rgba };
}

/* ------------------------------------------------------------------ 生成 */

export function generateUiBackgrounds(outDir = resolve(REPO, 'public/assets/ui')) {
  mkdirSync(outDir, { recursive: true });
  const written = [];
  for (const [name, def] of Object.entries(SCENES)) {
    const png = encodePng(W, H, renderScene(def));
    writeFileSync(resolve(outDir, `${name}.png`), png);
    written.push(`${name}.png`);
    console.log(`[gen-ui-bg] ${name}.png  ${W}×${H}  ${(png.length / 1024).toFixed(1)} KB`);
  }
  const tile = renderPanelTile();
  const tilePng = encodePng(tile.size, tile.size, tile.data);
  writeFileSync(resolve(outDir, 'panel.png'), tilePng);
  written.push('panel.png');
  console.log(`[gen-ui-bg] panel.png  ${tile.size}×${tile.size}  ${(tilePng.length / 1024).toFixed(1)} KB`);
  console.log('[gen-ui-bg] 全部生成到 ' + outDir + '（纯代码画，出厂占位；美术官同名文件直接覆盖）');
  return written;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const outDir = process.argv[2] && !process.argv[2].startsWith('-') ? process.argv[2] : undefined;
  generateUiBackgrounds(outDir ? resolve(REPO, outDir) : undefined);
}
