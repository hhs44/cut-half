/**
 * 测试贴图生成器 —— **纯代码画的小 PNG**（无第三方素材、无版权风险）。
 *
 * 用途：验证「贴图模式」这条渲染路径（sprite 摆放 + 判定轮廓遮罩 + 两半切开）。
 * 美术素材由**美术 bot**产出（规范见 docs/art/README.md）；
 * 本脚本只生成**测试用**的占位贴图，**不入 git**（.gitignore 忽略 test-*.png）。
 *
 * 用法：
 *   node scripts/gen-textures.mjs                # 生成到 public/textures/（默认）
 *   node scripts/gen-textures.mjs <目录>         # 生成到指定目录
 *   node scripts/gen-textures.mjs --manifest     # 只把 data/textures.json 装进 dist/data/
 *
 * 产物（128×128 RGBA PNG）：
 *   test-orange.png     橙色圆 + 叶子（圆形物体）
 *   test-lemon.png      黄色椭圆（椭圆物体）
 *   test-cucumber.png   绿色长条 + 竖纹（长条物体）
 *   test-grid.png       棋盘格 + 中线（**看两半接缝是否对得上**用）
 *
 * PNG 是自己拼的（IHDR / IDAT / IEND + CRC32），只依赖 node:zlib。
 */

import { deflateSync } from 'node:zlib';
import { mkdirSync, copyFileSync, existsSync, writeFileSync } from 'node:fs';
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

/** 0xRRGGBB → [r, g, b] */
function rgb(hex) {
  return [(hex >> 16) & 0xff, (hex >> 8) & 0xff, hex & 0xff];
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

/** RGBA 像素（Uint8Array，长度 = size*size*4）→ PNG 文件内容 */
function encodePng(size, rgba) {
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * (stride + 1)] = 0; // filter type 0（None）
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(
      raw,
      y * (stride + 1) + 1,
    );
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type = RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ------------------------------------------------------------------ 小画布 */

class Canvas {
  constructor(size) {
    this.size = size;
    this.data = new Uint8ClampedArray(size * size * 4);
  }

  /** 半透明混合一个像素 */
  blend(x, y, [r, g, b], alpha) {
    if (alpha <= 0) return;
    if (x < 0 || y < 0 || x >= this.size || y >= this.size) return;
    const i = (y * this.size + x) * 4;
    const a = Math.min(1, alpha);
    const dstA = this.data[i + 3] / 255;
    const outA = a + dstA * (1 - a);
    if (outA <= 0) {
      this.data[i] = 0;
      this.data[i + 1] = 0;
      this.data[i + 2] = 0;
      this.data[i + 3] = 0;
      return;
    }
    this.data[i] = (r * a + this.data[i] * dstA * (1 - a)) / outA;
    this.data[i + 1] = (g * a + this.data[i + 1] * dstA * (1 - a)) / outA;
    this.data[i + 2] = (b * a + this.data[i + 2] * dstA * (1 - a)) / outA;
    this.data[i + 3] = outA * 255;
  }

  /** 圆（带 1px 抗锯齿边） */
  circle(cx, cy, r, color, alpha = 1) {
    const x0 = Math.max(0, Math.floor(cx - r - 1));
    const x1 = Math.min(this.size - 1, Math.ceil(cx + r + 1));
    const y0 = Math.max(0, Math.floor(cy - r - 1));
    const y1 = Math.min(this.size - 1, Math.ceil(cy + r + 1));
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        const cover = Math.min(1, Math.max(0, r - d + 0.5));
        if (cover > 0) this.blend(x, y, color, cover * alpha);
      }
    }
  }

  /** 椭圆（轴对齐） */
  ellipse(cx, cy, rx, ry, color, alpha = 1) {
    const x0 = Math.max(0, Math.floor(cx - rx - 1));
    const x1 = Math.min(this.size - 1, Math.ceil(cx + rx + 1));
    const y0 = Math.max(0, Math.floor(cy - ry - 1));
    const y1 = Math.min(this.size - 1, Math.ceil(cy + ry + 1));
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const nx = (x + 0.5 - cx) / rx;
        const ny = (y + 0.5 - cy) / ry;
        const d = Math.hypot(nx, ny);
        const cover = Math.min(1, Math.max(0, (1 - d) * Math.min(rx, ry) + 0.5));
        if (cover > 0) this.blend(x, y, color, cover * alpha);
      }
    }
  }

  /** 圆角矩形（半径 0 = 普通矩形；用有向距离算覆盖率，边缘不脏） */
  roundRect(x, y, w, h, radius, color, alpha = 1) {
    const r = Math.min(radius, w / 2, h / 2);
    const cx = x + w / 2;
    const cy = y + h / 2;
    const x0 = Math.max(0, Math.floor(x - 1));
    const x1 = Math.min(this.size - 1, Math.ceil(x + w + 1));
    const y0 = Math.max(0, Math.floor(y - 1));
    const y1 = Math.min(this.size - 1, Math.ceil(y + h + 1));
    for (let py = y0; py <= y1; py += 1) {
      for (let px = x0; px <= x1; px += 1) {
        const qx = Math.abs(px + 0.5 - cx) - (w / 2 - r);
        const qy = Math.abs(py + 0.5 - cy) - (h / 2 - r);
        const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
        const inside = Math.min(Math.max(qx, qy), 0);
        const d = outside + inside - r;
        const cover = Math.min(1, Math.max(0, 0.5 - d));
        if (cover > 0) this.blend(px, py, color, cover * alpha);
      }
    }
  }

  /** 斜纹（测试纹理用的「花纹」） */
  stripes(step, color, alpha, width = 6) {
    for (let y = 0; y < this.size; y += 1) {
      for (let x = 0; x < this.size; x += 1) {
        if ((x + y) % step < width) this.blend(x, y, color, alpha);
      }
    }
  }
}

/* ------------------------------------------------------------------ 贴图 */

/** 橘子：圆 + 顶部叶子 + 高光 */
function drawOrange(size) {
  const c = new Canvas(size);
  const r = size * 0.42;
  const cx = size / 2;
  const cy = size / 2 + size * 0.02;
  // 主体（上下两层做出体积感）
  c.circle(cx, cy, r, rgb(0xf57c00));
  c.circle(cx, cy - r * 0.12, r * 0.82, rgb(0xffa726));
  c.circle(cx - r * 0.3, cy - r * 0.32, r * 0.22, rgb(0xffd180), 0.85);
  // 叶子
  c.ellipse(cx + r * 0.34, cy - r * 0.86, r * 0.34, r * 0.15, rgb(0x43a047));
  c.ellipse(cx - r * 0.28, cy - r * 0.9, r * 0.26, r * 0.12, rgb(0x66bb6a));
  return c;
}

/** 柠檬：椭圆 + 两端小尖 */
function drawLemon(size) {
  const c = new Canvas(size);
  const cx = size / 2;
  const cy = size / 2;
  c.ellipse(cx, cy, size * 0.44, size * 0.3, rgb(0xfbc02d));
  c.ellipse(cx, cy - size * 0.04, size * 0.36, size * 0.22, rgb(0xffd54f));
  c.ellipse(cx - size * 0.12, cy - size * 0.1, size * 0.1, size * 0.06, rgb(0xfff59d), 0.9);
  return c;
}

/** 黄瓜：长条 + 竖纹 */
function drawCucumber(size) {
  const c = new Canvas(size);
  const w = size * 0.34;
  const h = size * 0.84;
  c.roundRect((size - w) / 2, (size - h) / 2, w, h, w * 0.45, rgb(0x33691e));
  c.roundRect((size - w) / 2 + 3, (size - h) / 2 + 3, w - 6, h - 6, w * 0.42, rgb(0x43a047));
  for (let i = 0; i < 6; i += 1) {
    const y = (size - h) / 2 + 10 + (i * (h - 20)) / 5;
    c.roundRect((size - w) / 2 + 6, y, w - 12, 3, 1.5, rgb(0x81c784), 0.8);
  }
  return c;
}

/** 棋盘格 + 中线（看两半接缝用） */
function drawGrid(size) {
  const c = new Canvas(size);
  const cell = size / 8;
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < 8; x += 1) {
      const dark = (x + y) % 2 === 0;
      c.roundRect(x * cell, y * cell, cell, cell, 0, dark ? rgb(0x37474f) : rgb(0xeceff1));
    }
  }
  // 中线（切开时应该正好落在这条线上）
  for (let x = 0; x < size; x += 1) {
    c.blend(x, Math.floor(size / 2), rgb(0xff1744), 0.95);
    c.blend(x, Math.floor(size / 2) + 1, rgb(0xff1744), 0.55);
  }
  return c;
}

/** 生成一组测试贴图到指定目录（返回写出的文件名） */
export function generateTextures(outDir = resolve(REPO, 'public/textures')) {
  mkdirSync(outDir, { recursive: true });
  const size = 128;
  const textures = {
    'test-orange.png': drawOrange(size),
    'test-lemon.png': drawLemon(size),
    'test-cucumber.png': drawCucumber(size),
    'test-grid.png': drawGrid(size),
  };
  const written = [];
  for (const [name, canvas] of Object.entries(textures)) {
    const png = encodePng(canvas.size, canvas.data);
    writeFileSync(resolve(outDir, name), png);
    written.push(name);
    console.log(`[gen-textures] ${name}  ${canvas.size}×${canvas.size}  ${png.length} B`);
  }
  console.log(`[gen-textures] 全部生成到 ${outDir}（纯代码画的测试贴图，不是美术素材）`);
  return written;
}

/** 把清单装进构建产物（dist/data/textures.json）—— 运行时按这个路径拉清单 */
export function installManifest(distDir = resolve(REPO, 'dist')) {
  const src = resolve(REPO, 'data/textures.json');
  const dest = resolve(distDir, 'data/textures.json');
  if (!existsSync(src)) return null;
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(src, dest);
  console.log(`[gen-textures] 清单已装到 ${dest}`);
  return dest;
}

/* ------------------------------------------------------------------ CLI */

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const args = process.argv.slice(2);
  if (args.includes('--manifest')) {
    installManifest();
  } else {
    const outDir = args.find((a) => !a.startsWith('-')) ?? resolve(REPO, 'public/textures');
    generateTextures(resolve(REPO, outDir));
  }
}
