/**
 * PWA 产物生成（构建后一步，`npm run postbuild` 自动跑）。
 *
 * 产出（全部在 dist/ 里，**相对路径**，Pages 子路径与 itch 包根都能用）：
 *   · dist/manifest.webmanifest —— name / start_url:"./" / scope:"./" / standalone /
 *     portrait / 主题色 / 图标清单
 *   · dist/icons/icon-192.png、icon-512.png、icon-maskable-512.png、apple-touch-icon.png
 *     —— **现画的**图标（不是默认 favicon、不做圆角；maskable 版留安全边距）
 *   · dist/sw.js —— Service Worker：版本化缓存 + 旧缓存清理 + HTML network-first
 *   · dist/index.html —— 把 `__SW_VERSION__` 占位符换成**构建版本号**
 *     （SW 注册 URL 带版本号 → 每次发布都是一个新 SW URL → 浏览器必定重装）
 *
 * 版本号 = 全部产物文件内容的 sha256（前 12 位）→ 内容一变版本就变。
 *
 * 用法：node scripts/gen-pwa.mjs [--dist dist]
 */

import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, resolve } from 'node:path';

/* --------------------------------------------------------------- 参数 */

const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const DIST = resolve(process.cwd(), argValue('--dist', 'dist'));

/* ------------------------------------------------------------- 工具 */

const die = (msg) => {
  console.error(`[gen-pwa] ❌ ${msg}`);
  process.exit(1);
};

if (!existsSync(join(DIST, 'index.html'))) die(`${DIST}/index.html 不存在 —— 先 npm run build`);

/** 递归列出目录下的文件（相对路径，POSIX 分隔符） */
function listFiles(dir, base = dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listFiles(full, base));
    else out.push(relative(base, full).split(/[\\/]/).join('/'));
  }
  return out;
}

/* --------------------------------------------------------- 最小 PNG 写 */

/** CRC32（PNG / zip 共用的查表） */
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

/**
 * 写 PNG（8bit / RGB，无 alpha）。
 * @param {number} w
 * @param {number} h
 * @param {Buffer} rgb 长度 = w*h*3
 */
function writePng(w, h, rgb) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: truecolor
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace
  const raw = Buffer.alloc(h * (1 + w * 3));
  for (let y = 0; y < h; y += 1) {
    raw[y * (1 + w * 3)] = 0; // filter: none
    rgb.copy(raw, y * (1 + w * 3) + 1, y * w * 3, (y + 1) * w * 3);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ------------------------------------------------------------- 图标画 */

/** 圆角矩形内部判定（归一化坐标 0..1） */
function inRoundRect(x, y, cx, cy, half, r) {
  const dx = Math.abs(x - cx) - (half - r);
  const dy = Math.abs(y - cy) - (half - r);
  if (dx <= 0 && dy <= 0) return true;
  if (dx > 0 && dy > 0) return false;
  const ax = Math.max(dx, 0);
  const ay = Math.max(dy, 0);
  return ax * ax + ay * ay <= r * r;
}

/** 线性渐变取色（顶 → 底） */
function gradient(t, top, bottom) {
  return [
    Math.round(top[0] + (bottom[0] - top[0]) * t),
    Math.round(top[1] + (bottom[1] - top[1]) * t),
    Math.round(top[2] + (bottom[2] - top[2]) * t),
  ];
}

const THEME_TOP = [255, 168, 112]; // #FFA870
const THEME_BOTTOM = [255, 107, 61]; // #FF6B3D
const BLOCK_TOP = [255, 255, 255];
const BLOCK_BOTTOM = [255, 231, 216];

/**
 * 画「切得刚刚好」的图标：一块方糖被一刀斜切开（缺口露出背景）。
 *
 * @param {number} size 边长（像素）
 * @param {number} scale 主体缩放（maskable 版留安全边距用）
 */
function drawIcon(size, scale = 1) {
  const rgb = Buffer.alloc(size * size * 3);
  const SS = 4; // 每像素 4×4 超采样（抗锯齿）
  const cx = 0.5;
  const cy = 0.52;
  const half = 0.3 * scale;
  const radius = 0.085 * scale;
  // 切割线：过中心、角度 -20°（右高左低）
  const angle = (-20 * Math.PI) / 180;
  const nx = -Math.sin(angle); // 法线
  const ny = Math.cos(angle);
  const gap = 0.022 * scale;
  const lowerShift = 0.012 * scale; // 下半块往下挪一点 → 两块分离的错觉

  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let sy = 0; sy < SS; sy += 1) {
        for (let sx = 0; sx < SS; sx += 1) {
          const x = (px + (sx + 0.5) / SS) / size;
          const y = (py + (sy + 0.5) / SS) / size;
          const bg = gradient(y, THEME_TOP, THEME_BOTTOM);
          let c = bg;
          const dist = nx * (x - cx) + ny * (y - cy);
          // 上半块（刀口之上）
          if (dist < -gap && inRoundRect(x, y, cx, cy - lowerShift * 0.4, half, radius)) {
            c = gradient(y, BLOCK_TOP, BLOCK_BOTTOM);
          } else if (
            dist > gap &&
            inRoundRect(x, y, cx, cy + lowerShift, half, radius)
          ) {
            // 下半块：略暗一点（阴影感）
            c = gradient(y, [236, 236, 236], [255, 214, 194]);
          }
          r += c[0];
          g += c[1];
          b += c[2];
        }
      }
      const n = SS * SS;
      const i = (py * size + px) * 3;
      rgb[i] = Math.round(r / n);
      rgb[i + 1] = Math.round(g / n);
      rgb[i + 2] = Math.round(b / n);
    }
  }
  return writePng(size, size, rgb);
}

/* ------------------------------------------------------- 1. 生成图标 */

const ICONS = [
  { file: 'icon-192.png', size: 192, scale: 1 },
  { file: 'icon-512.png', size: 512, scale: 1 },
  // maskable：主体缩到 60%（系统裁成圆形 / 圆角矩形也不切到主体）
  { file: 'icon-maskable-512.png', size: 512, scale: 0.62 },
  // iOS 主屏图标：180×180，不透明（iOS 自己圆角）
  { file: 'apple-touch-icon.png', size: 180, scale: 0.86 },
];

const iconDir = join(DIST, 'icons');
mkdirSync(iconDir, { recursive: true });
for (const icon of ICONS) {
  writeFileSync(join(iconDir, icon.file), drawIcon(icon.size, icon.scale));
}
console.log(`[gen-pwa] 图标 ×${ICONS.length} → dist/icons/`);

/* -------------------------------------------------------- 2. manifest */

const manifest = {
  name: '切得刚刚好',
  short_name: '切得刚刚好',
  description: '一刀切一半，切得刚刚好。',
  lang: 'zh-CN',
  dir: 'ltr',
  id: './',
  // **相对路径**：Pages 子路径（/cut-half/）与 itch 包根都能解析到同一份产物
  start_url: './',
  scope: './',
  display: 'standalone',
  orientation: 'portrait',
  background_color: '#FFF8F0',
  theme_color: '#FF7F50',
  categories: ['games', 'entertainment'],
  icons: [
    {
      src: './icons/icon-192.png',
      sizes: '192x192',
      type: 'image/png',
      purpose: 'any',
    },
    {
      src: './icons/icon-512.png',
      sizes: '512x512',
      type: 'image/png',
      purpose: 'any',
    },
    {
      src: './icons/icon-maskable-512.png',
      sizes: '512x512',
      type: 'image/png',
      purpose: 'maskable',
    },
    {
      src: './icons/apple-touch-icon.png',
      sizes: '180x180',
      type: 'image/png',
      purpose: 'any',
    },
  ],
};
writeFileSync(
  join(DIST, 'manifest.webmanifest'),
  `${JSON.stringify(manifest, null, 2)}\n`,
  'utf8',
);
console.log('[gen-pwa] manifest → dist/manifest.webmanifest');

/* ------------------------------------------------------- 3. 版本号 */

const distFiles = listFiles(DIST)
  .filter((f) => f !== 'sw.js')
  .sort();
const hash = createHash('sha256');
for (const f of distFiles) {
  hash.update(f);
  hash.update(readFileSync(join(DIST, f)));
}
const VERSION = hash.digest('hex').slice(0, 12);
console.log(`[gen-pwa] 构建版本号 = ${VERSION}`);

/* ------------------------------------------------------ 4. Service Worker */

/** 要预缓存的同源静态资源（相对路径） */
const precache = [
  './',
  './index.html',
  './manifest.webmanifest',
  ...ICONS.map((i) => `./icons/${i.file}`),
  ...distFiles
    .filter((f) => f.startsWith('assets/') || f.startsWith('audio/') || f.startsWith('favicon'))
    .map((f) => `./${f}`),
];

const swSource = `/**
 * Service Worker —— 「切得刚刚好」（构建产物 ${VERSION}）
 *
 * 本文件由 scripts/gen-pwa.mjs 生成，**不要手改**。
 *
 * 缓存策略：
 *   · 缓存名带版本号（cut-half-${VERSION}）→ 每次发布都是新缓存；
 *   · activate 时删掉**所有**旧版本缓存 → 旧 chunk / 旧 html 一律不再被用上
 *     （这是「主人手机上卡在旧 bundle」那个坑的正面解法）；
 *   · html（导航请求）走 **network-first**：联网时永远拿新版入口，
 *     拿不到才回落缓存（离线可开）；
 *   · 带哈希名的 assets / audio 走 **cache-first**：命中即用（快 + 离线可用），
 *     未命中再走网络并写回当前版本缓存。
 *
 * 相对路径（./）：Pages 子路径与 itch 包根都能用同一份产物。
 */

const VERSION = '${VERSION}';
const CACHE = 'cut-half-' + VERSION;

const PRECACHE = ${JSON.stringify(precache, null, 2)};

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      // 单个资源失败不至于让整个 SW 装不上（逐个 add，失败就跳过）
      await Promise.all(
        PRECACHE.map(async (url) => {
          try {
            await cache.add(new Request(url, { cache: 'reload' }));
          } catch (err) {
            console.warn('[sw] 预缓存失败：', url, err);
          }
        }),
      );
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // **旧缓存全删**（含旧版本的 html / chunk）
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
      await self.clients.claim();
      // 通知客户端：有新版了（页面在 controllerchange 时自己刷新）
      const clients = await self.clients.matchAll({ type: 'window' });
      for (const client of clients) client.postMessage({ type: 'SW_UPDATED', version: VERSION });
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

const isHtml = (request) =>
  request.mode === 'navigate' ||
  (request.headers.get('accept') || '').includes('text/html');

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // html：network-first（拿不到再回落缓存）
  if (isHtml(request)) {
    event.respondWith(
      (async () => {
        try {
          const fresh = await fetch(request);
          const cache = await caches.open(CACHE);
          cache.put('./index.html', fresh.clone());
          return fresh;
        } catch (err) {
          const cache = await caches.open(CACHE);
          const cached = (await cache.match('./index.html')) || (await cache.match(request));
          if (cached) return cached;
          return new Response('离线且没有缓存', { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' } });
        }
      })(),
    );
    return;
  }

  // 静态资源：cache-first（命中即用，未命中走网络并写回当前版本缓存）
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(request);
      if (hit) return hit;
      try {
        const res = await fetch(request);
        if (res && res.ok && res.type === 'basic') cache.put(request, res.clone());
        return res;
      } catch (err) {
        const fallback = await cache.match(request, { ignoreSearch: true });
        if (fallback) return fallback;
        return new Response('', { status: 504 });
      }
    })(),
  );
});
`;
writeFileSync(join(DIST, 'sw.js'), swSource, 'utf8');
console.log(`[gen-pwa] sw.js → dist/sw.js（缓存名 cut-half-${VERSION}，预缓存 ${precache.length} 项）`);

/* --------------------------------------- 5. index.html：注入版本号 + meta */

const indexPath = join(DIST, 'index.html');
let html = readFileSync(indexPath, 'utf8');
if (!html.includes('__SW_VERSION__')) {
  die('dist/index.html 里找不到 __SW_VERSION__ 占位符（src/index.html 被改过了？）');
}
html = html.replaceAll('__SW_VERSION__', VERSION);
writeFileSync(indexPath, html, 'utf8');
console.log(`[gen-pwa] index.html 已注入版本号 ${VERSION}`);

console.log('[gen-pwa] ✅ 完成');
