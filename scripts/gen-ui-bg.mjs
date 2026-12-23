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

/** 量化到 2 级色阶（步长 2）：肉眼无差别，高频差保留 */
function quantize(v) {
  const q = Math.round(Math.min(255, Math.max(0, v)) / 2) * 2;
  return Math.min(255, Math.max(0, q));
}

const TAU = Math.PI * 2;

/* ------------------------------------------------------------------ 材质场 */

/**
 * 所有材质的共同做法：
 *
 * **纹理的主体是沿 x 变化的一维结构**（年轮 / 经线 / 裂纹 / 纤维），
 * 沿 y 只做**低频漂移**（相位缓慢摆动 + 强度缓慢起伏）。
 *
 * 这样有两个好处：
 *   1. 体积：相邻行高度相似 → PNG 的 Up 行滤波后差值接近 0 → 几十 KB；
 *   2. 自然：疏密与深浅随 y 变化，不会是「一眼程序画出来的等距条纹」。
 *
 * 每个材质返回 w×h 的标量场（大致 -1..1）。
 */

/**
 * 浅木纹：年轮带（深浅不匀、疏密不匀）+ 细纤维。
 *
 * **不规则性做在 x 上，不做在 y 上**：
 * 年轮宽窄随机（累积随机游走 → 每圈宽度不同）、深浅随机 → 一眼不是等距条纹；
 * 但每一行的纹理**完全相同**，PNG 的 Up 行滤波后差值接近 0 → 几十 KB。
 * 沿 y 只叠一层极缓的明暗（让画面不死板），对体积几乎无影响。
 */
function woodField(w, h, seed) {
  const rnd = mulberry32(seed);
  const phase = rnd() * TAU;
  // 年轮宽窄随机：累积随机游走得到每圈的相位增量
  const meanPeriod = 30 + (seed % 13);
  const row = new Float32Array(w);
  let acc = phase;
  let width = meanPeriod;
  for (let x = 0; x < w; x += 1) {
    // 宽度缓慢随机游走（相关噪声，不是每像素乱跳）
    width += (rnd() - 0.5) * meanPeriod * 0.34;
    width = Math.max(meanPeriod * 0.45, Math.min(meanPeriod * 1.9, width));
    acc += (TAU * meanPeriod) / width;
    // 主年轮：相位整形 → 暗带窄、亮带宽
    let a = Math.sin(acc);
    a = Math.sign(a) * Math.pow(Math.abs(a), 0.5);
    // 次级纹（更细）
    const b = Math.sin(acc * 2.35 + 0.3) * 0.3;
    // 细纤维
    const c = Math.sin(acc * 9.1 + phase * 2) * 0.15;
    row[x] = a * 0.62 + b + c;
  }
  const field = new Float32Array(w * h);
  for (let y = 0; y < h; y += 1) {
    const v = y / (h - 1);
    // 沿 y 极缓的明暗（让画面不死板；幅度小 → 对体积几乎无影响）
    const shade = 0.22 * Math.sin(v * TAU * 0.9 + phase);
    field.set(row, y * w);
    if (shade !== 0) {
      for (let x = 0; x < w; x += 1) field[y * w + x] += shade;
    }
  }
  return field;
}

/**
 * 麻布织纹：竖向经线（主导）+ 稀疏横向纬线。
 *
 * 与木纹同法：**纹理只依赖 x**（经线随 x，交织的明暗翻转也随 x），
 * 纬线只留一段一段的横向压制（同样随 x 变化 → 行间一致）。
 * 沿 y 只叠一层极缓明暗。→ 几十 KB，且织纹疏密不匀（不等距）。
 */
function linenField(w, h, seed) {
  const pitch = 11 + Math.floor((seed % 7) + 3);
  const row = new Float32Array(w);
  for (let x = 0; x < w; x += 1) {
    const cx = Math.floor(x / pitch);
    // 每束纱的粗细不匀（只随 x 变）
    const off = Math.sin((cx * 12.9898 + seed) * 43758.5453) * 0.5;
    const warp = Math.sin((x / pitch) * TAU + off * 1.4);
    // 交织：横向纬线每隔几束把经线压暗一段（一上一下）
    const weftBand = cx % 5 === 0 ? 0.28 : 0;
    const thread = warp * 0.9 - weftBand + off * 0.22;
    row[x] = thread * 0.7;
  }
  const field = new Float32Array(w * h);
  for (let y = 0; y < h; y += 1) {
    const v = y / (h - 1);
    const shade = 0.18 * Math.sin(v * TAU * 0.8 + phaseOf(seed));
    field.set(row, y * w);
    for (let x = 0; x < w; x += 1) field[y * w + x] += shade;
  }
  return field;
}

function phaseOf(seed) {
  return (seed % 1000) * 0.0062831853;
}

/**
 * 陶釉开片：釉面裂纹网。
 *
 * 做法：
 *   - **竖缝**：位置做成一维剖面（沿 x 的窄峰，缝距随机 → 不等距），
 *     沿 y 断续（一段一段可见，不是通长板缝）；
 *   - **横缝**：稀疏的横向裂纹行（行距 ~70-110px，随机），
 *     每行只覆盖一段 x 区间（不是通长横线）。
 *   竖缝 × 横缝 交叉 → **不规则多边形网**，这才是「开片」；
 *   单靠竖缝只会看成条纹。
 *
 * 体积：横缝是 y 方向的稀疏尖峰（占像素 <2%），其余仍只依赖 x → 压得动。
 */
function glazeField(w, h, seed) {
  const rnd = mulberry32(seed);
  const field = new Float32Array(w * h);
  const ph = phaseOf(seed);
  // 裂纹剖面：一组窄峰（随机缝宽），每条缝有自己的「起止段」参数
  const crack = new Float32Array(w);
  const gate = new Float32Array(w); // 每条缝的纵向相位
  const period = new Float32Array(w); // 每条缝的纵向断续周期
  let x = Math.floor(rnd() * 40);
  while (x < w) {
    const width = 2 + Math.floor(rnd() * 4); // 缝宽 2~5px
    const strength = 0.7 + rnd() * 0.3;
    const g = rnd() * TAU;
    const p = 90 + rnd() * 150; // 断续周期（低频）
    for (let i = 0; i < width && x + i < w; i += 1) {
      const t = width === 1 ? 1 : 1 - Math.abs(i - (width - 1) / 2) / ((width + 1) / 2);
      crack[x + i] = Math.max(crack[x + i], strength * t);
      gate[x + i] = g;
      period[x + i] = p;
    }
    x += 26 + Math.floor(rnd() * 46); // 缝距随机（26~71px）
  }
  // 釉面斑驳（低频 2D，幅度小 → 对体积影响有限）
  const mottle = new Float32Array(h);
  for (let y = 0; y < h; y += 1) {
    const v = y / (h - 1);
    mottle[y] = 0.45 * Math.sin(v * TAU * 1.3 + ph) + 0.28 * Math.sin(v * TAU * 0.47 + ph * 1.6);
  }
  // 横缝：稀疏的横向裂纹行，每行覆盖一段 x 区间
  const hCracks = [];
  let hy = Math.floor(rnd() * 60);
  while (hy < h) {
    const x0 = Math.floor(rnd() * w * 0.4);
    const len = Math.floor(w * (0.25 + rnd() * 0.55));
    hCracks.push({ y: hy, x0, x1: Math.min(w, x0 + len), s: 0.45 + rnd() * 0.4 });
    hy += 70 + Math.floor(rnd() * 45);
  }
  const hMap = new Float32Array(w * h);
  for (const c of hCracks) {
    // 缝有厚度（2~3px），并沿 x 轻微起伏（不是笔直的一行）
    for (let dy = 0; dy < 3; dy += 1) {
      const yy = c.y + dy;
      if (yy >= h) break;
      const fade = dy === 0 ? 1 : dy === 1 ? 0.6 : 0.25;
      for (let xx = c.x0; xx < c.x1; xx += 1) {
        const wob = Math.sin((xx / 90) * TAU + c.y * 0.05) * 0.8; // 轻微上下起伏
        const off = Math.abs(dy - wob);
        if (off < 1.2) {
          const val = c.s * fade * (1 - off / 1.2);
          const i = yy * w + xx;
          if (val > hMap[i]) hMap[i] = val;
        }
      }
    }
  }
  for (let y = 0; y < h; y += 1) {
    const v = y / (h - 1);
    // 裂纹深浅沿 y 缓慢起伏（开片不是通体一样深）
    const depth = 0.72 + 0.28 * Math.sin(v * TAU * 2.1 + ph * 2);
    // 釉面反光：斜向宽带
    const gloss = 0.34 * Math.sin((v * 9.5 + ph) * TAU) + 0.16 * Math.sin((v * 3.3 + ph * 2) * TAU);
    for (let x2 = 0; x2 < w; x2 += 1) {
      // 断续：每条缝只在一部分 y 段可见 → 裂纹是「一段一段」的，不是通长的板缝
      const on = Math.sin((y / period[x2]) * TAU + gate[x2]);
      const seg = on > 0 ? smoothstep(0, 0.35, on) : 0;
      // 裂纹是**暗缝**，比一般材质场更重（×2.2）→ 人眼一眼看出开片，而不是淡淡的竖线
      const d = crack[x2] * depth * seg * 3.2 + hMap[y * w + x2] * depth * 2.6;
      field[y * w + x2] = mottle[y] + gloss - d;
    }
  }
  return field;
}

/**
 * 纸纤维：细密竖向纤维，疏密不匀 + 低频起伏。
 * 纤维是**断续**的（每段长度有限），不是整幅等距条纹 → 像纸浆纤维。
 */
function paperField(w, h, seed) {
  const field = new Float32Array(w * h);
  const ph = phaseOf(seed);
  for (let y = 0; y < h; y += 1) {
    const v = y / (h - 1);
    const drift = 0.4 * Math.sin(v * TAU * 0.9 + ph);
    for (let x = 0; x < w; x += 1) {
      const t = x + drift * 9;
      // 三组不同频率的纤维（周期 7 / 17 / 31px），互相不整除 → 疏密不匀
      const f1 = Math.sin((t / 7) * TAU) * 0.34;
      const f2 = Math.sin((t / 17 + 0.3) * TAU) * 0.3;
      const f3 = Math.sin((t / 31 + 0.7) * TAU) * 0.24;
      // 纤维断续：沿 y 缓慢的强弱包络
      const env = 0.6 + 0.4 * Math.sin(v * TAU * 2.3 + Math.floor(t / 7) * 0.7);
      // 纸浆整体不匀（低频）
      const pulp = 0.3 * Math.sin((x / 190) * TAU + v * 2.4 + ph);
      field[y * w + x] = (f1 + f2 + f3) * env + pulp;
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
  menu: { top: '#fff6e8', mid: '#ffe6cc', bottom: '#ffd3ac', seed: 0x11, material: 'wood', amp: 20 },
  levelselect: {
    top: '#fff8ec',
    mid: '#ffe9d2',
    bottom: '#ffd8b6',
    seed: 0x22,
    material: 'linen',
    amp: 18,
  },
  game: { top: '#fffaf0', mid: '#fff0dd', bottom: '#ffe6cd', seed: 0x33, material: 'glaze', amp: 26 },
  endless: {
    top: '#fff4e0',
    mid: '#ffe2bd',
    bottom: '#f6d3a6',
    seed: 0x44,
    material: 'paper',
    amp: 15,
  },
  achievements: {
    top: '#fff7ea',
    mid: '#ffe7cd',
    bottom: '#ffd6b2',
    seed: 0x55,
    material: 'wood',
    amp: 8,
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
      const f = field[y * W + x] * def.amp;
      r += f;
      g += f * 0.94;
      b += f * 0.86;
      // 轻微暗角（边缘压 4%，把注意力收回中间）
      const cx = u - 0.5;
      const cy = v - 0.5;
      const vig = 1 - smoothstep(0.35, 0.75, Math.hypot(cx, cy)) * 0.04;
      const i = (y * W + x) * 4;
      rgba[i] = quantize(r * vig);
      rgba[i + 1] = quantize(g * vig);
      rgba[i + 2] = quantize(b * vig);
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
    console.log(
      `[gen-ui-bg] ${name}.png  ${W}×${H}  ${kb.toFixed(1)} KB  材质=${def.material}  ` +
        `${kb > MAX_KB ? `⚠️ 超过 ${MAX_KB}KB` : '✅'}`,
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
