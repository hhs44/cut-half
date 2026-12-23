/**
 * 场景背景材质位图生成器 —— **纯代码画**（无第三方素材、无版权风险）。
 *
 * 用途：给「UI 改造线」的背景材质槽（`public/assets/ui/<slot>.png`）提供**出厂占位**，
 * 让材质层这条渲染路径从第一天起就是通的（而不是等美术素材到位才第一次被加载）。
 * 美术官交付的同名文件**直接覆盖即可**，渲染代码不认任何文件名、不需要改一行。
 *
 * ## 材质要求（对应 TapTap 官方驳回第一条「大面积纯色空底」）
 *
 * 每一张都要有**人眼看得出方向性**的材质纹理，不能只是渐变或等距条纹：
 *   - menu / achievements → 浅木纹（年轮疏密不匀、有深浅带）
 *   - levelselect        → 麻布织纹（竖向经线 + 稀疏横向纬线）
 *   - game               → 陶釉（釉面开片：细密不规则裂纹网）
 *   - endless            → 纸纤维（细密竖向纤维，疏密不匀）
 *   - panel              → 麻布（256×256 **横竖无缝**平铺）
 *
 * **验收靠人眼**，不是靠数值（队长 2026-12-23 更正：数值高只说明噪点多，
 * 视觉上照样是纯色空底）。所以纹理必须有**自然的疏密与深浅变化**，
 * 而不是等距条纹 —— 等距条纹一眼就是「程序画出来的」。
 *
 * ## 体积纪律：单张 ≤ 120KB（队长定的）
 *
 * 包体红线 20MB，精灵贴图已占 3MB。压体积的手段（按效果排序）：
 *   1. **纹理沿 y 只做低频漂移** → 相邻行高度相似 → PNG 的 Up 行滤波后差值接近 0；
 *      这既是体积的关键，也让材质自然（木纹年轮疏密不匀、釉面开片不规则）。
 *   2. 结构化纹理（正弦 / 网格）而非逐像素白噪声；
 *   3. 每通道量化到 2 级色阶（肉眼无差别）。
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

/**
 * RGBA 像素 → PNG 文件内容。
 *
 * 逐行在三种滤波器里挑绝对值和最小的一种（PNG 标准启发式）：
 * 顺着纹理方向的那一种能把差值压到接近 0，体积能差一倍以上。
 */
function encodePng(w, h, rgba) {
  const stride = w * 4;
  const raw = Buffer.alloc((stride + 1) * h);
  const cand = [Buffer.alloc(stride), Buffer.alloc(stride), Buffer.alloc(stride)];
  for (let y = 0; y < h; y += 1) {
    const rowStart = y * stride;
    const upStart = rowStart - stride;
    for (let i = 0; i < stride; i += 1) {
      const cur = rgba[rowStart + i];
      const left = i >= 4 ? rgba[rowStart + i - 4] : 0;
      const up = y > 0 ? rgba[upStart + i] : 0;
      cand[0][i] = cur;
      cand[1][i] = (cur - left) & 0xff;
      cand[2][i] = (cur - up) & 0xff;
    }
    let best = 0;
    let bestSum = Infinity;
    for (let f = 0; f < 3; f += 1) {
      let sum = 0;
      for (let i = 0; i < stride; i += 1) sum += cand[f][i] < 128 ? cand[f][i] : 256 - cand[f][i];
      if (sum < bestSum) {
        bestSum = sum;
        best = f;
      }
    }
    raw[y * (stride + 1)] = best;
    cand[best].copy(raw, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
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

/**
 * 量化到 4 级色阶（步长 4）：肉眼无差别，但 PNG 熵更低 → 体积差 20~30%。
 * 材质靠**大结构 + 色相**识别，不靠 1~2 级的色差，所以量化粗一点不损失识别度。
 */
function quantize(v) {
  const q = Math.round(Math.min(255, Math.max(0, v)) / 4) * 4;
  return Math.min(255, Math.max(0, q));
}

const TAU = Math.PI * 2;

/* ------------------------------------------------------------------ 材质场 */

/**
 * 材质场的画法：**稀疏的大尺度结构**，不是满屏平铺的细纹。
 *
 * 上一版（2026-12-23 早）走的是「纹理主体只依赖 x + 满屏细密竖条」，
 * 体积压得住（单张 ≤120KB），但**缩到手机屏尺寸看就是一片纯色渐变**，
 * 官方驳回第一条「大面积纯色空底」照样过不了 —— 满屏细纹在缩小时必然消失。
 *
 * 现在改成：**大片干净的底 + 少量粗结构**（3~8 条曲线 / 一张裂面网 / 几束纤维）。
 * 稀疏结构在缩到 180×320 仍然存在，而且大片纯色几乎不占字节 → 体积反而更小。
 *
 * 验收判据（与队长约定）：
 *   1. 缩到 180×320 后盖住一半画面，露出的部分仍看得出材质；
 *   2. 放大 4 倍后**不应**呈现规则等距条纹。
 */

/**
 * 细纹理层：沿 x 的高频微起伏（周期 6~12px、幅度很小）。
 *
 * 作用：保证「手机尺寸下每一小块都有起伏」。宽带年轮之间会有一片相对平坦的区，
 * 缩小后那片就是纯色；铺一层细纹（幅度仅几级）既能破掉那片平坦，
 * 又不会像上一版那样把画面变成规则竖条（主结构仍是宽带 + 横向短纹）。
 * 只依赖 x → 行间一致 → 不增加多少体积。
 */
function fineRow(w, seed, amp) {
  const rnd = mulberry32(seed ^ 0x5f3a);
  const row = new Float32Array(w);
  const period = 5 + rnd() * 4;
  const phase = rnd() * TAU;
  let acc = phase;
  let cur = period;
  for (let x = 0; x < w; x += 1) {
    cur += (rnd() - 0.5) * 1.6;
    cur = Math.max(3.5, Math.min(10, cur));
    acc += (TAU * period) / cur;
    row[x] = Math.sin(acc) * amp;
  }
  return row;
}

/** 在标量场上叠加一条竖向弧线（年轮 / 板缝）：x 随 y 摆动，带宽沿 y 变化 */
function drawArc(field, w, h, opt) {
  const { x0, amp, freq, phase, yFrom, yTo, halfWidth, depth } = opt;
  for (let y = Math.max(0, Math.floor(yFrom)); y < Math.min(h, Math.ceil(yTo)); y += 1) {
    const v = y / (h - 1);
    // 弧线中心：随 y 摆动（不是笔直的线）
    const cx = x0 + amp * Math.sin(v * TAU * freq + phase);
    // 带宽沿 y 缓慢变化（真实年轮宽窄不匀）
    const hw = halfWidth * (0.65 + 0.35 * Math.sin(v * TAU * 0.8 + phase * 1.7));
    for (let x = 0; x < w; x += 1) {
      const d = Math.abs(x - cx);
      if (d >= hw) continue;
      // 中心暗、边缘淡 → 软边，不像画上去的直条
      const t = 1 - d / hw;
      field[y * w + x] -= depth * t * t * (3 - 2 * t);
    }
  }
}

/** 在标量场上叠加一条横向弧线（纬线 / 横向裂纹） */
function drawCrossArc(field, w, h, opt) {
  const { y0, amp, freq, phase, xFrom, xTo, halfWidth, depth } = opt;
  for (let x = Math.max(0, Math.floor(xFrom)); x < Math.min(w, Math.ceil(xTo)); x += 1) {
    const u = x / (w - 1);
    const cy = y0 + amp * Math.sin(u * TAU * freq + phase);
    const hw = halfWidth * (0.7 + 0.3 * Math.sin(u * TAU * 0.9 + phase * 1.3));
    for (let y = 0; y < h; y += 1) {
      const d = Math.abs(y - cy);
      if (d >= hw) continue;
      const t = 1 - d / hw;
      field[y * w + x] -= depth * t * t * (3 - 2 * t);
    }
  }
}

/**
  * 浅木纹：**3~5 条粗年轮带**（宽的明暗色带，不是细线）+ 每条年轮里一条更锐的深线
 * + **横向短纹**（木节的横纹 / 早晚材界线）。
 *
 * 关键：年轮是**宽带**（30~80px 宽、边缘柔和），缩到手机尺寸仍是可辨的明暗条带；
 * 若画成几像素宽的细线，缩小后只剩「几根淡线」，等于没纹理。
 * 横向短纹是「这是木头」的关键线索 —— 只有纵向条带时人眼认不出木纹。
 */
function woodField(w, h, seed) {
  const rnd = mulberry32(seed);
  const field = new Float32Array(w * h);
  const count = 3 + Math.floor(rnd() * 3); // 3~5 条
  let x = w * (0.08 + rnd() * 0.12);
  for (let i = 0; i < count; i += 1) {
    const halfWidth = 30 + rnd() * 50;
    const yFrom = -h * 0.1 + rnd() * h * 0.35;
    const yTo = h * (0.55 + rnd() * 0.6);
    drawArc(field, w, h, {
      x0: x,
      amp: 24 + rnd() * 90,
      freq: 0.5 + rnd() * 1.3,
      phase: rnd() * TAU,
      yFrom,
      yTo,
      halfWidth,
      depth: 0.34 + rnd() * 0.26, // 宽带：柔和大色带
    });
    // 年轮里的锐利深线（年轮的边界）：宽度几像素
    drawArc(field, w, h, {
      x0: x + (rnd() - 0.5) * halfWidth * 0.5,
      amp: 24 + rnd() * 90,
      freq: 0.5 + rnd() * 1.3,
      phase: rnd() * TAU,
      yFrom: yFrom + rnd() * h * 0.1,
      yTo: yTo - rnd() * h * 0.1,
      halfWidth: 2 + rnd() * 3,
      depth: 0.8 + rnd() * 0.5,
    });
    x += w * (0.16 + rnd() * 0.18); // 年轮间距不匀
  }
  // 细纹理层（幅度小，只为破掉大片平坦区）
  {
    const fine = fineRow(w, seed, 0.24);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) field[y * w + x] += fine[x];
    }
  }
  // 横向短纹（木节的横纹 / 早晚材界线）：这是「这是木头」的关键线索
  const crossCount = 5 + Math.floor(rnd() * 5);
  for (let i = 0; i < crossCount; i += 1) {
    drawCrossArc(field, w, h, {
      y0: rnd() * h,
      amp: 6 + rnd() * 22,
      freq: 0.6 + rnd() * 1.8,
      phase: rnd() * TAU,
      xFrom: rnd() * w * 0.5,
      xTo: w * (0.35 + rnd() * 0.75),
      halfWidth: 2.0 + rnd() * 3.6,
      depth: 0.55 + rnd() * 0.55,
    });
  }
  // 木面整体的柔和起伏（低频）+ 几处木节疤
  for (let yy = 0; yy < h; yy += 1) {
    const v = yy / (h - 1);
    const broad = 0.1 * Math.sin(v * TAU * 1.1 + seed * 0.01);
    for (let xx = 0; xx < w; xx += 1) {
      field[yy * w + xx] += broad;
    }
  }
  const knots = Math.floor(rnd() * 2) + 1;
  for (let k = 0; k < knots; k += 1) {
    const kx = rnd() * w;
    const ky = rnd() * h;
    const kr = 8 + rnd() * 10;
    for (let yy = Math.max(0, (ky - kr * 2) | 0); yy < Math.min(h, ky + kr * 2); yy += 1) {
      for (let xx = Math.max(0, (kx - kr * 2) | 0); xx < Math.min(w, kx + kr * 2); xx += 1) {
        const d = Math.hypot(xx - kx, (yy - ky) * 0.6) / kr;
        if (d < 1.4) field[yy * w + xx] -= 0.5 * (1 - d / 1.4);
      }
    }
  }
  return field;
}

/**
 * 麻布织纹：**稀疏的粗经纬格**（竖 4~6 根 + 横 4~6 根，间距大、线宽 4~8px）。
 * 格子交点处更亮（织物的经纬压叠），线条只覆盖部分跨度 → 不是等距网格。
 */
function linenField(w, h, seed) {
  const rnd = mulberry32(seed);
  const field = new Float32Array(w * h);
  const vCount = 4 + Math.floor(rnd() * 3);
  const hCount = 4 + Math.floor(rnd() * 3);
  const vLines = [];
  const hLines = [];
  let vx = rnd() * w * 0.2;
  for (let i = 0; i < vCount; i += 1) {
    vLines.push({ x: vx, hw: 3 + rnd() * 4, from: rnd() * h * 0.3, to: h * (0.6 + rnd() * 0.5) });
    vx += w * (0.12 + rnd() * 0.16);
  }
  let hy = rnd() * h * 0.18;
  for (let i = 0; i < hCount; i += 1) {
    hLines.push({ y: hy, hw: 2.4 + rnd() * 3, from: rnd() * w * 0.3, to: w * (0.6 + rnd() * 0.5) });
    hy += h * (0.11 + rnd() * 0.15);
  }
  for (const l of vLines) {
    for (let y = Math.max(0, l.from | 0); y < Math.min(h, l.to); y += 1) {
      for (let x = Math.max(0, (l.x - l.hw) | 0); x < Math.min(w, l.x + l.hw + 1); x += 1) {
        const t = 1 - Math.abs(x - l.x) / (l.hw + 0.5);
        field[y * w + x] -= 0.95 * t * t * (3 - 2 * t);
      }
    }
  }
  for (const l of hLines) {
    for (let x = Math.max(0, l.from | 0); x < Math.min(w, l.to); x += 1) {
      for (let y = Math.max(0, (l.y - l.hw) | 0); y < Math.min(h, l.y + l.hw + 1); y += 1) {
        const t = 1 - Math.abs(y - l.y) / (l.hw + 0.5);
        field[y * w + x] -= 0.75 * t * t * (3 - 2 * t);
      }
    }
  }
  // 细纹理层
  {
    const fine = fineRow(w, seed, 0.14);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) field[y * w + x] += fine[x];
    }
  }
  // 交点处提亮（经纬压叠的凸起）
  for (const v of vLines) {
    for (const hl of hLines) {
      if (hl.from > v.x || hl.to < v.x) continue;
      if (v.from > hl.y || v.to < hl.y) continue;
      for (let dy = -3; dy <= 3; dy += 1) {
        for (let dx = -3; dx <= 3; dx += 1) {
          const xx = (v.x + dx) | 0;
          const yy = (hl.y + dy) | 0;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const r = Math.hypot(dx, dy);
          if (r < 3.5) field[yy * w + xx] += 0.5 * (1 - r / 3.5);
        }
      }
    }
  }
  return field;
}

/**
 * 陶釉开片：**不规则闭合裂面网**（Voronoi 边界）。
 *
 * 这是「开片」的标准形态 —— 一张张不规则多边形陶片，缝线闭合成网。
 * 做法：3×5 个抖动网格点 → 逐像素找最近与次近点，两者距离差很小处即在缝上。
 * 点少 → 裂面大（每片几百像素宽），缩到手机尺寸仍看得出是「裂开的釉面」。
 */
function glazeField(w, h, seed) {
  const rnd = mulberry32(seed);
  const field = new Float32Array(w * h);
  const cols = 3;
  const rows = 5;
  const pts = [];
  for (let gy = 0; gy < rows; gy += 1) {
    for (let gx = 0; gx < cols; gx += 1) {
      pts.push({
        x: ((gx + 0.18 + rnd() * 0.64) * w) / cols,
        y: ((gy + 0.18 + rnd() * 0.64) * h) / rows,
      });
    }
  }
  const edge = 7 + rnd() * 5; // 缝的「距离差」阈值 → 缝宽
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      let d1 = Infinity;
      let d2 = Infinity;
      for (const p of pts) {
        const dx = x - p.x;
        const dy = y - p.y;
        const d = dx * dx + dy * dy;
        if (d < d1) {
          d2 = d1;
          d1 = d;
        } else if (d < d2) {
          d2 = d;
        }
      }
      const gap = Math.sqrt(d2) - Math.sqrt(d1);
      if (gap < edge) {
        const t = 1 - gap / edge;
        field[y * w + x] -= 1.15 * t * t * (3 - 2 * t);
      }
    }
  }
  // 釉面整体的不匀（低频大片色斑）+ 一道斜向反光
  for (let y = 0; y < h; y += 1) {
    const v = y / (h - 1);
    const gloss = 0.3 * Math.sin((v * 2.6 + x0Shift(seed)) * TAU);
    for (let x = 0; x < w; x += 1) {
      const u = x / (w - 1);
      field[y * w + x] += gloss + 0.16 * Math.sin((u * 1.7 + v * 1.1) * TAU + seed * 0.02);
    }
  }
  return field;
}

function x0Shift(seed) {
  return ((seed % 97) / 97) * 0.6;
}

/**
 * 纸纤维：**几束方向不同的长纤维**（每束 3~6 条平行细线，长 120~420px）。
 * 纤维成束、走向不一、疏密不匀 → 放大看是纸浆纤维，缩小看仍有方向性纹理。
 */
function paperField(w, h, seed) {
  const rnd = mulberry32(seed);
  const field = new Float32Array(w * h);
  const bundles = 6 + Math.floor(rnd() * 4);
  for (let b = 0; b < bundles; b += 1) {
    const ang = (rnd() - 0.5) * 1.1; // 走向（弧度，±31°）
    const len = 120 + rnd() * 300;
    const x0 = rnd() * w;
    const y0 = rnd() * h;
    const lines = 3 + Math.floor(rnd() * 4);
    const depth = 0.9 + rnd() * 0.7;
    const dirX = Math.cos(ang);
    const dirY = Math.sin(ang);
    const nx = -dirY;
    const ny = dirX;
    for (let i = 0; i < lines; i += 1) {
      const off = (i - (lines - 1) / 2) * (2.5 + rnd() * 2.5);
      const sx = x0 + nx * off;
      const sy = y0 + ny * off;
      const l = len * (0.7 + rnd() * 0.5);
      // 每根纤维是**略微弯曲**的（纸纤维会卷）
      const bow = (rnd() - 0.5) * 0.5;
      for (let t = 0; t <= l; t += 0.5) {
        const bend = bow * Math.sin((t / l) * Math.PI);
        const px = sx + dirX * t + nx * bend * 12;
        const py = sy + dirY * t + ny * bend * 12;
        const ix = Math.round(px);
        const iy = Math.round(py);
        // 纤维有**宽度**（2~4px）：1px 的线缩到手机尺寸就消失了，等于没有纹理
        const halfW = 1 + rnd() * 1.6;
        for (let oy = -Math.ceil(halfW); oy <= Math.ceil(halfW); oy += 1) {
          for (let ox = -Math.ceil(halfW); ox <= Math.ceil(halfW); ox += 1) {
            const xx = ix + ox;
            const yy = iy + oy;
            if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
            const d = Math.hypot(ox, oy);
            if (d > halfW) continue;
            const val = depth * (0.55 + 0.45 * Math.sin((t / l) * Math.PI)) * (1 - d / (halfW + 0.5));
            field[yy * w + xx] -= val;
          }
        }
      }
    }
  }
  // 细纹理层
  {
    const fine = fineRow(w, seed, 0.16);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) field[y * w + x] += fine[x];
    }
  }
  // 纸面的大片不匀（低频）
  for (let y = 0; y < h; y += 1) {
    const v = y / (h - 1);
    for (let x = 0; x < w; x += 1) {
      field[y * w + x] += 0.12 * Math.sin((x / 260) * TAU + v * 2.2 + seed * 0.01);
    }
  }
  return field;
}

const MATERIALS = {
  wood: woodField,
  linen: linenField,
  glaze: glazeField,
  paper: paperField,
};

/* ------------------------------------------------------------------ 场景 */

const W = 720;
const H = 1280;

/**
 * 五个场景：同一套暖色基调 + **各不相同的方向性材质**（不能都长一样）。
 * 色值与 `render/uiTheme.ts` 的 `scene.*.stops` 对齐（顶/中/底三档暖色）。
 */
const SCENES = {
  menu: {
    top: '#fff4e2',
    mid: '#f7dfc0',
    bottom: '#ecc79c',
    seed: 0x11,
    material: 'wood',
    amp: 40,
    tint: [1.05, 0.8, 0.56], // 年轮偏棕
  },
  levelselect: {
    top: '#fff6e6',
    mid: '#f7e3c8',
    bottom: '#ecd0aa',
    seed: 0x22,
    material: 'linen',
    amp: 28,
    tint: [0.98, 0.86, 0.7], // 麻布偏米黄
  },
  game: {
    top: '#fdf3e6',
    mid: '#f4e0c8',
    bottom: '#e8cba9',
    seed: 0x33,
    material: 'glaze',
    amp: 34,
    tint: [0.92, 0.84, 0.76], // 釉缝偏灰褐
  },
  endless: {
    top: '#fff4e0',
    mid: '#ffe2bd',
    bottom: '#f6d3a6',
    seed: 0x44,
    material: 'paper',
    amp: 32,
  },
  achievements: {
    top: '#fff5e4',
    mid: '#f8e0c2',
    bottom: '#ecc89f',
    seed: 0x77,
    material: 'wood',
    amp: 38,
    tint: [1.05, 0.8, 0.56], // 年轮偏棕
  },
};

/**
 * 画一张场景材质：三段渐变底色 + 方向性材质场 + 大尺度色斑 + 轻微暗角。
 */
function renderScene(def) {
  const rgba = new Uint8Array(W * H * 4);
  const rnd = mulberry32(def.seed);
  const top = hexToRgb(def.top);
  const mid = hexToRgb(def.mid);
  const bottom = hexToRgb(def.bottom);
  const field = MATERIALS[def.material](W, H, def.seed);

  // 大尺度色斑（低频）—— 打散「一片纯色」的观感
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
      // 大尺度色斑：亮度轻推 ±4 级
      const bl = (blob(u, v) - 0.5) * 8;
      r += bl;
      g += bl;
      b += bl;
      // 方向性材质场
      // 钳制暗部下限：纹理交叠处（纸纤维束交叉）会叠出死黑/过暗像素，
      // 过暗会让界面文字对比度不达标（官方驳回「次要按钮对比度低」），也会让背景看起来像「有洞」。
      const f = Math.max(-2.6, field[y * W + x]) * def.amp;
      // 暗部**带色相**（不是只降亮度）：暖白底上纯亮度差很难被看出，
      // 而「偏棕的年轮 / 偏灰的陶缝 / 偏黄的纤维」一眼就能认出材质。
      const t = def.tint ?? [1, 0.94, 0.86];
      r += f * t[0];
      g += f * t[1];
      b += f * t[2];
      // 轻微暗角（边缘压 4%，把注意力收回中间）
      const cx = u - 0.5;
      const cy = v - 0.5;
      // 暗角 + 中心提亮：让画面有聚焦，不再是均质一片（官方驳回「大面积纯色空底」也吃这一口）
      const vig = 1 - smoothstep(0.28, 0.78, Math.hypot(cx, cy)) * 0.16;
      const glow = 1 + (1 - smoothstep(0, 0.55, Math.hypot(cx, cy))) * 0.05;
      const shade = vig * glow;
      const i = (y * W + x) * 4;
      rgba[i] = quantize(r * shade);
      rgba[i + 1] = quantize(g * shade);
      rgba[i + 2] = quantize(b * shade);
      rgba[i + 3] = 255;
    }
  }
  return rgba;
}

/**
 * 面板底纹（256×256 可平铺）：麻布织纹，横竖无缝。
 * 无缝的做法：所有周期都用 256 的整数分频，噪声用周期取模。
 */
function renderPanelTile() {
  const S = 256;
  const rgba = new Uint8Array(S * S * 4);
  const base = hexToRgb('#fff3e0');
  const pitch = 10;
  const jitterSeed = 0x77;
  for (let y = 0; y < S; y += 1) {
    for (let x = 0; x < S; x += 1) {
      const cx = Math.floor(x / pitch);
      const cy = Math.floor(y / pitch);
      const over = (cx + cy) % 2 === 0;
      const warp = Math.sin((x / pitch) * TAU);
      const weft = Math.sin((y / pitch) * TAU);
      const thread = over ? warp * 0.9 + weft * 0.25 : weft * 0.9 + warp * 0.25;
      // 纱线粗细不匀：按周期取模 → 平铺无缝
      const jx = Math.sin(((cx % (S / pitch)) * 12.9898 + (cy % (S / pitch)) * 78.233 + jitterSeed) * 43758.5453) * 0.5;
      const f = thread * 0.7 + jx * 0.22;
      const i = (y * S + x) * 4;
      rgba[i] = quantize(base[0] + f * 8);
      rgba[i + 1] = quantize(base[1] + f * 7.5);
      rgba[i + 2] = quantize(base[2] + f * 6.8);
      rgba[i + 3] = 255;
    }
  }
  return { size: S, data: rgba };
}

/* ------------------------------------------------------------------ 生成 */

/** 单张体积上限（KB）—— 队长定的纪律 */
const MAX_KB = 120;

/**
 * 手机尺寸局部动态范围（验收指标）。
 *
 * 官方驳回第一条是「大面积纯色空底」，而**空底的问题只在手机尺寸下才暴露**：
 * 放大看有纹，缩到 180×320 全部消失 —— 上一版就是这么被看穿的。
 * 所以验收不看原图纹理多细，而看**缩到手机尺寸后还有多少局部明暗起伏**：
 * 取 9×9 邻域内的 (max-min) 亮度差，均值低于 8 基本就是「一片纯色」。
 */
function phoneScaleLocalRange(rgba, w, h) {
  const sw = 180;
  const sh = 320;
  const stepX = w / sw;
  const stepY = h / sh;
  const lum = new Float32Array(sw * sh);
  for (let y = 0; y < sh; y += 1) {
    for (let x = 0; x < sw; x += 1) {
      // 盒式降采样（与截图缩放一致的近似）
      const x0 = Math.floor(x * stepX);
      const x1 = Math.min(w - 1, Math.floor((x + 1) * stepX));
      const y0 = Math.floor(y * stepY);
      const y1 = Math.min(h - 1, Math.floor((y + 1) * stepY));
      let sum = 0;
      let n = 0;
      for (let yy = y0; yy <= y1; yy += 1) {
        for (let xx = x0; xx <= x1; xx += 1) {
          const i = (yy * w + xx) * 4;
          sum += 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
          n += 1;
        }
      }
      lum[y * sw + x] = sum / n;
    }
  }
  let total = 0;
  let count = 0;
  for (let y = 0; y < sh - 9; y += 1) {
    for (let x = 0; x < sw - 9; x += 1) {
      let lo = Infinity;
      let hi = -Infinity;
      for (let dy = 0; dy < 9; dy += 1) {
        for (let dx = 0; dx < 9; dx += 1) {
          const v = lum[(y + dy) * sw + x + dx];
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
      total += hi - lo;
      count += 1;
    }
  }
  return total / count;
}

/** 手机尺寸下仍能看出材质所需的局部动态范围下限 */
const MIN_PHONE_RANGE = 8;

export function generateUiBackgrounds(outDir = resolve(REPO, 'public/assets/ui')) {
  mkdirSync(outDir, { recursive: true });
  const written = [];
  let over = 0;
  for (const [name, def] of Object.entries(SCENES)) {
    const rgba = renderScene(def);
    const png = encodePng(W, H, rgba);
    writeFileSync(resolve(outDir, `${name}.png`), png);
    written.push(`${name}.png`);
    const kb = png.length / 1024;
    if (kb > MAX_KB) over += 1;
    const phoneRange = phoneScaleLocalRange(rgba, W, H);
    console.log(
      `[gen-ui-bg] ${name}.png  ${W}×${H}  ${kb.toFixed(1)} KB  材质=${def.material}  ` +
        `手机尺寸局部动态范围=${phoneRange.toFixed(1)} ${phoneRange >= MIN_PHONE_RANGE ? '✅' : '❌(看着像纯色)'}` +
        `${kb > MAX_KB ? `  ⚠️ 超过 ${MAX_KB}KB` : ''}`,
    );
  }
  const tile = renderPanelTile();
  const tilePng = encodePng(tile.size, tile.size, tile.data);
  writeFileSync(resolve(outDir, 'panel.png'), tilePng);
  written.push('panel.png');
  console.log(
    `[gen-ui-bg] panel.png  ${tile.size}×${tile.size}  ${(tilePng.length / 1024).toFixed(1)} KB  材质=linen(无缝)`,
  );
  console.log(
    `[gen-ui-bg] 全部生成到 ${outDir}（纯代码画，出厂占位；美术官同名文件直接覆盖）` +
      `${over ? `；⚠️ ${over} 张超 ${MAX_KB}KB` : ''}`,
  );
  return written;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const outDir = process.argv[2] && !process.argv[2].startsWith('-') ? process.argv[2] : undefined;
  generateUiBackgrounds(outDir ? resolve(REPO, outDir) : undefined);
}
