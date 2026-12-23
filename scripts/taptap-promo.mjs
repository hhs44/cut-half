/**
 * 宣传图（promo）排版方案 —— 横版 1920×1080 / 方形 1440×1440。
 *
 * 设计目标（对着 TapTap 内容机审 2026-12-23 的驳回意见逐条解）：
 *   1. **画面上只允许出现游戏名「切得刚刚好」这 5 个字** —— 不带任何 HUD 文案
 *      （「小披萨」「刀 3/3」）、不带口号/卖点/操作说明。
 *   2. **不直接复用未排版的实机截图** —— 主体从真实渲染帧里「抠出来」去底，
 *      再重新构图；背景是重新设计的渐变 + 切割面色块 + 碎屑 + 刀光。
 *   3. **标题做艺术化设计** —— 「切得刚刚好」沿刀口切成上下两片、错位、
 *      双色渐变 + 描边 + 投影，中间一道亮刀口。
 *
 * 主体像素**全部来自真实游戏渲染**（scripts/taptap-materials.mjs 取的帧），
 * 这里只负责裁切坐标 / 去底 / 图层顺序 / 标题装饰。
 */

/** 系统中文字体（无头 Chrome 里渲染，macOS 走 PingFang SC） */
export const TITLE_FONT = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';

/** 宣传图里允许出现的唯一文字（硬红线：游戏名以外一律不放） */
export const PROMO_TITLE = '切得刚刚好';

/**
 * 真实帧 1440×2560 里的「安全区」—— **必须避开 HUD**。
 *
 * 1440×2560 是设计坐标 720×1280 的 2 倍像素：
 *   · y < 200  ：顶部 HUD（「小披萨」标题居中 + 「刀 3/3」右上角）
 *   · y > 2500 ：底部提示行（「挥刀划过物体…」）
 * 主体（披萨 + 粒子）在 y ≈ 700..1510 之间。
 */
export const HUD_SAFE_REGION = { sx: 0, sy: 260, sw: 1440, sh: 2160 };

/**
 * 「那一刀」在源图（1440×2560）坐标系里的直线。
 *
 * 来源：取帧脚本的挥刀手势 —— 设计坐标 (60,760) → (660,330)，
 * 换算到 2x 源图像素是 (120,1520) → (1320,660)。
 * 宣传图里的切缝、标题刀口、刀光都沿这条真实切割方向走。
 */
export const CUT_LINE = { x0: 120, y0: 1520, x1: 1320, y1: 660 };

/* --------------------------------------------------------------- 几何 */

/**
 * 半平面裁剪多边形：沿方向 dir 过点 P 切开。
 * @param {boolean} up true = 保留「线上方」的一半，false = 保留下方
 */
export function halfPlane(P, dir, up, big = 4000) {
  const dx = Math.cos(dir);
  const dy = Math.sin(dir);
  // 指向「屏幕上方」的法线（屏幕坐标 y 向下）
  const nx = Math.sin(dir);
  const ny = -Math.cos(dir);
  const s = up ? 1 : -1;
  return [
    [P[0] - dx * big, P[1] - dy * big],
    [P[0] + dx * big, P[1] + dy * big],
    [P[0] + dx * big + nx * s * big, P[1] + dy * big + ny * s * big],
    [P[0] - dx * big + nx * s * big, P[1] - dy * big + ny * s * big],
  ];
}

/**
 * 锥形刀光带：沿二次贝塞尔生成一条两端收细的带子（真实游戏的刀光就是这个形态）。
 * @returns {{points: number[][], closed: true}} 可直接喂给 compose 的 path 图层
 */
export function bladeBand({ x0, y0, cx, cy, x1, y1, wMax, steps = 44 }) {
  const pts = [];
  const norm = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    const x = mt * mt * x0 + 2 * mt * t * cx + t * t * x1;
    const y = mt * mt * y0 + 2 * mt * t * cy + t * t * y1;
    const dx = 2 * mt * (cx - x0) + 2 * t * (x1 - cx);
    const dy = 2 * mt * (cy - y0) + 2 * t * (y1 - cy);
    const len = Math.hypot(dx, dy) || 1;
    pts.push([x, y]);
    norm.push([-dy / len, dx / len]);
  }
  const upper = [];
  const lower = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const w = (wMax * Math.sin(Math.PI * Math.pow(t, 0.7)) ** 0.9) / 2;
    upper.push([pts[i][0] + norm[i][0] * w, pts[i][1] + norm[i][1] * w]);
    lower.push([pts[i][0] - norm[i][0] * w, pts[i][1] - norm[i][1] * w]);
  }
  return { points: [...upper, ...lower.reverse()], closed: true };
}

/** 背景碎屑（披萨碎 / 星点）—— 给纯渐变底加质感层次 */
export function crumbs(w, h, seed = 1, n = 34) {
  let s = seed;
  const rnd = () => {
    s = (s * 9301 + 49297) % 233280;
    return s / 233280;
  };
  const out = [];
  for (let i = 0; i < n; i++) {
    const r = 4 + rnd() * 15;
    out.push({
      shape: 'circle',
      x: Math.round(rnd() * w),
      y: Math.round(rnd() * h),
      w: Math.round(r * 2),
      h: Math.round(r * 2),
      fill: i % 3 === 0 ? 'rgba(255,208,96,0.17)' : 'rgba(255,140,60,0.11)',
    });
  }
  return out;
}

/**
 * 斜切色带 —— 用贯穿画面的斜切带把背景切分层（呼应「切一半」）。
 * @param {number} w 画布宽
 * @param {number} yIntercept 斜切带与画布左边缘的交点
 * @param {number} slope 斜率（y 随 x 下降的比例）
 */
export function cutBands(w, yIntercept, slope, opts = {}) {
  const { thickness = 170, accent = true } = opts;
  const yAt = (x) => yIntercept - slope * x;
  const right = w + 200;
  const left = -200;
  const band = (off, wid, fill) => ({
    shape: 'polygon',
    points: [
      [left, yAt(left) + off],
      [right, yAt(right) + off],
      [right, yAt(right) + off + wid],
      [left, yAt(left) + off + wid],
    ],
    fill,
  });
  const out = [band(0, thickness, 'rgba(255,255,255,0.055)')];
  if (accent) {
    out.push(band(thickness - 26, 26, 'rgba(255,190,95,0.20)'));
    out.push(band(thickness + 60, 96, 'rgba(255,255,255,0.05)'));
  }
  return out;
}

/* --------------------------------------------------------------- 主体 */

/**
 * 把去底后的主体按目标框等比缩放摆好（保持原比例，不拉伸）。
 * @returns {{dx,dy,dw,dh,scale}} 画布上的实际位置
 */
export function placeSubject(bbox, box) {
  const scale = Math.min(box.w / bbox.w, box.h / bbox.h);
  const dw = bbox.w * scale;
  const dh = bbox.h * scale;
  return {
    dx: box.x + (box.w - dw) / 2,
    dy: box.y + (box.h - dh) / 2,
    dw,
    dh,
    scale,
  };
}

/**
 * 把源图坐标系里的点映射到画布坐标（含主体的旋转与平移）。
 */
export function mapPoint(sx, syFull, { bbox, place, rotate, region }) {
  const sxReg = sx - region.sx;
  const syReg = syFull - region.sy;
  let x = place.dx + (sxReg - bbox.x) * place.scale;
  let y = place.dy + (syReg - bbox.y) * place.scale;
  if (rotate) {
    const cx = place.dx + place.dw / 2;
    const cy = place.dy + place.dh / 2;
    const rx = x - cx;
    const ry = y - cy;
    x = cx + rx * Math.cos(rotate) - ry * Math.sin(rotate);
    y = cy + rx * Math.sin(rotate) + ry * Math.cos(rotate);
  }
  return [x, y];
}

/* --------------------------------------------------------------- 标题 */

/**
 * 标题「切得刚刚好」艺术化：
 *   · 沿刀口方向切成上下两片，**两片错位**（切开的错版感）
 *   · 上片奶油金 / 下片珊瑚橙，竖向渐变
 *   · 深褐描边 + 落影托底
 *   · 两片之间留一道暗切缝 + 一道亮刀锋
 *
 * @returns {Array<object>} compose 的图层数组
 */
export function titleLayers({
  x,
  y,
  size,
  tracking = 12,
  align = 'left',
  angle = -0.05,
  gap = 13,
  color = PROMO_TITLE,
}) {
  const font = `900 ${size}px ${TITLE_FONT}`;
  // 刀口穿过字身偏上的位置
  const P = [x, y - size * 0.42];
  // 切带方向（沿刀口）与法线（指向屏幕上方）
  const dirv = [Math.cos(angle), Math.sin(angle)];
  const nrm = [Math.sin(angle), -Math.cos(angle)];
  // 标题实际跨度（5 个字 + 4 段字距）
  const titleW = size * 5 + tracking * 4;
  const seamFrom = align === 'center' ? x - titleW / 2 : align === 'right' ? x - titleW : x;
  const seamTo = seamFrom + titleW;
  // 切带在「沿刀口方向」坐标系里的起止（相对 P）
  const tOf = (px) => (px - P[0]) / Math.cos(angle);
  const at = (t, s) => [P[0] + dirv[0] * t + nrm[0] * s, P[1] + dirv[1] * t + nrm[1] * s];
  const tFrom = tOf(seamFrom) - size * 0.22;
  const tTo = tOf(seamTo) + size * 0.22;
  const layers = [];

  // 切缝：整条缝用深色填出「被切开」的暗部
  layers.push({
    path: {
      points: [at(tFrom, -gap), at(tTo, -gap), at(tTo, gap), at(tFrom, gap)],
      closed: true,
      fill: 'rgba(18,4,8,0.55)',
    },
  });

  // 落影托底（把字从背景里「托」起来）
  layers.push({
    text: color,
    x: x + 5,
    y: y + 13,
    align,
    tracking,
    font,
    color: 'rgba(16,3,8,0.9)',
    shadow: { color: 'rgba(0,0,0,0.62)', blur: 34, x: 0, y: 16 },
  });

  // 下片（深橙 → 红）：沿法线下移 gap，被裁在刀口之下
  layers.push({
    text: color,
    x: x - nrm[0] * gap,
    y: y - nrm[1] * gap,
    align,
    tracking,
    font,
    gradient: {
      type: 'linear',
      x0: 0,
      y0: y - size * 0.9,
      x1: 0,
      y1: y + 8,
      stops: [
        [0, '#FFA02A'],
        [0.5, '#FF6A15'],
        [1, '#C41A08'],
      ],
    },
    stroke: 'rgba(46,8,4,0.95)',
    strokeWidth: 9,
    clip: { points: halfPlane(P, angle, false) },
  });

  // 上片（奶油金）：沿法线上移 gap，被裁在刀口之上
  layers.push({
    text: color,
    x: x + nrm[0] * gap,
    y: y + nrm[1] * gap,
    align,
    tracking,
    font,
    gradient: {
      type: 'linear',
      x0: 0,
      y0: y - size * 0.95,
      x1: 0,
      y1: y,
      stops: [
        [0, '#FFFBEC'],
        [0.45, '#FFE49A'],
        [1, '#FFB93C'],
      ],
    },
    stroke: 'rgba(46,8,4,0.95)',
    strokeWidth: 9,
    clip: { points: halfPlane(P, angle, true) },
  });

  // 刀锋：一道细亮线压在切缝中央
  layers.push({
    path: {
      points: [at(tFrom, 0), at(tTo, 0)],
      stroke: 'rgba(255,252,240,0.95)',
      lineWidth: 4,
      lineCap: 'butt',
    },
  });

  return layers;
}

/* --------------------------------------------------------------- 构图 */

/**
 * 主体 + 刀光 + 标题 —— 横版与方形共用。
 *
 * @param {object} subject 去底后的主体 {dataUrl, bbox}
 * @param {object} opts
 *   box        主体在画布上的目标框 {x,y,w,h}
 *   rotate     主体旋转（rad）
 *   split      主体沿真实切割线「掰开」：{gapPx, offsetPx} —— 上下两片错开
 *   streak     刀光：{from, to, coreFrom, coreTo, wMax, coreW}
 *   title      标题参数
 *   accent     标题下方的装饰横线 {x, y, w}
 */
function subjectScene(subject, { box, rotate, split, streak, title, accent, tail }) {
  const { dataUrl, bbox } = subject;
  const place = placeSubject(bbox, box);
  const ctxMap = { bbox, place, rotate, region: HUD_SAFE_REGION };
  const seamA = mapPoint(CUT_LINE.x0, CUT_LINE.y0, ctxMap);
  const seamB = mapPoint(CUT_LINE.x1, CUT_LINE.y1, ctxMap);
  const dir = [seamB[0] - seamA[0], seamB[1] - seamA[1]];
  const len = Math.hypot(dir[0], dir[1]) || 1;
  const u = [dir[0] / len, dir[1] / len];
  const nrm = [u[1], -u[0]]; // 指向切线「上方」的法线
  const along = (t) => [seamA[0] + u[0] * t, seamA[1] + u[1] * t];

  // 主体切缝在画布上的半平面（用于把主体掰成两片）
  const cutP = mapPoint(
    (CUT_LINE.x0 + CUT_LINE.x1) / 2,
    (CUT_LINE.y0 + CUT_LINE.y1) / 2,
    ctxMap,
  );
  const cutAngle = Math.atan2(u[1], u[0]);

  const layers = [];

  // 宽的暖色光带（走在主体**后面**，别把主体冲淡）
  layers.push({
    path: {
      ...bladeBand({
        x0: streak.from[0],
        y0: streak.from[1],
        cx: (streak.from[0] + streak.to[0]) / 2,
        cy: (streak.from[1] + streak.to[1]) / 2 - 40,
        x1: streak.to[0],
        y1: streak.to[1],
        wMax: streak.wMax,
      }),
      fillGradient: {
        type: 'linear',
        x0: streak.from[0],
        y0: streak.from[1],
        x1: streak.to[0],
        y1: streak.to[1],
        stops: [
          [0, 'rgba(255,190,110,0)'],
          [0.4, 'rgba(255,205,130,0.14)'],
          [1, 'rgba(255,235,190,0.32)'],
        ],
      },
      composite: 'lighter',
    },
  });

  // 主体 —— 沿真实切割线掰成上下两片，各自错开（切开的动势）
  const piece = (up, shift) => ({
    image: dataUrl,
    sx: bbox.x,
    sy: bbox.y,
    sw: bbox.w,
    sh: bbox.h,
    dx: place.dx + nrm[0] * shift,
    dy: place.dy + nrm[1] * shift,
    dw: place.dw,
    dh: place.dh,
    rotate,
    clip: { points: halfPlane(cutP, cutAngle, up) },
    shadow: { color: 'rgba(255,110,30,0.45)', blur: 90, x: 0, y: 20 },
  });
  if (split && split.offsetPx) {
    layers.push(piece(false, split.offsetPx));
    layers.push(piece(true, -split.offsetPx));
  } else {
    layers.push({
      image: dataUrl,
      sx: bbox.x,
      sy: bbox.y,
      sw: bbox.w,
      sh: bbox.h,
      dx: place.dx,
      dy: place.dy,
      dw: place.dw,
      dh: place.dh,
      rotate,
      shadow: { color: 'rgba(255,110,30,0.45)', blur: 90, x: 0, y: 20 },
    });
  }

  // 细的亮核（压在主体上 —— 这就是「刀锋」）
  layers.push({
    path: {
      ...bladeBand({
        x0: streak.coreFrom[0],
        y0: streak.coreFrom[1],
        cx: (streak.coreFrom[0] + streak.coreTo[0]) / 2,
        cy: (streak.coreFrom[1] + streak.coreTo[1]) / 2 - 30,
        x1: streak.coreTo[0],
        y1: streak.coreTo[1],
        wMax: streak.coreW,
      }),
      fill: 'rgba(255,248,228,0.9)',
      composite: 'lighter',
    },
  });

  // 沿真实切割线的余光点
  for (const [t, r] of tail) {
    const [x, y] = along(t);
    layers.push({
      shape: 'circle',
      x,
      y,
      w: r * 2,
      h: r * 2,
      fill: 'rgba(255,240,200,0.55)',
      composite: 'lighter',
    });
  }

  // 标题装饰横线
  layers.push({
    shape: 'polygon',
    points: [
      [accent.x, accent.y],
      [accent.x + accent.w, accent.y],
      [accent.x + accent.w, accent.y + 7],
      [accent.x, accent.y + 7],
    ],
    fill: 'rgba(255,201,77,0.55)',
  });

  // 标题（画面上唯一的文字）
  layers.push(...titleLayers(title));
  return layers;
}

/**
 * 横版 1920×1080 的图层方案。
 * @param {object} subject 去底后的主体 {dataUrl, bbox}
 */
export function bannerLayers(subject, opts = {}) {
  return [
    // 底：暖橙 → 深酒红的大斜向渐变
    {
      gradient: {
        type: 'linear',
        x0: 0,
        y0: 0,
        x1: 1500,
        y1: 1080,
        stops: [
          [0, '#3E1136'],
          [0.42, '#6A2110'],
          [0.72, '#4A120E'],
          [1, '#180812'],
        ],
      },
    },
    // 右后侧暖光
    {
      gradient: {
        type: 'radial',
        x0: 1420,
        y0: 360,
        r0: 20,
        x1: 1420,
        y1: 360,
        r1: 900,
        stops: [
          [0, 'rgba(255,160,60,0.55)'],
          [0.4, 'rgba(255,90,30,0.20)'],
          [1, 'rgba(255,90,30,0)'],
        ],
      },
    },
    // 左后侧冷紫光（冷暖对比拉开层次）
    {
      gradient: {
        type: 'radial',
        x0: 260,
        y0: 260,
        r0: 20,
        x1: 260,
        y1: 260,
        r1: 760,
        stops: [
          [0, 'rgba(126,42,150,0.40)'],
          [1, 'rgba(126,42,150,0)'],
        ],
      },
    },
    // 标题区下方的暖光（让左下角不是一片死色）
    {
      gradient: {
        type: 'radial',
        x0: 620,
        y0: 980,
        r0: 20,
        x1: 620,
        y1: 980,
        r1: 820,
        stops: [
          [0, 'rgba(255,120,50,0.28)'],
          [1, 'rgba(255,120,50,0)'],
        ],
      },
    },
    // 斜切色带（背景层次）
    ...cutBands(1920, 700, 0.36),
    ...crumbs(1920, 1080, 7, 38),
    // 主体 + 刀光 + 标题
    ...subjectScene(subject, {
      box: opts.box ?? { x: 990, y: 20, w: 930, h: 1020 },
      rotate: opts.rotate ?? -0.06,
      split: { offsetPx: opts.splitOffsetPx ?? 26 },
      streak: {
        from: [820, 1040],
        to: [1960, 20],
        coreFrom: [1180, 790],
        coreTo: [1950, 30],
        wMax: 190,
        coreW: 24,
      },
      tail: [
        [-40, 7],
        [70, 5],
        [190, 8],
        [300, 5],
        [430, 6],
      ],
      accent: { x: 136, y: 664, w: 1034 },
      title: { x: 140, y: 610, size: 162, tracking: 14, angle: -0.06, gap: 13 },
    }),
  ];
}

/**
 * 方形 1440×1440 的图层方案。
 * @param {object} subject 去底后的主体 {dataUrl, bbox}
 */
export function squareLayers(subject, opts = {}) {
  return [
    // 底：中心暖光 → 深酒红
    {
      gradient: {
        type: 'radial',
        x0: 720,
        y0: 540,
        r0: 30,
        x1: 720,
        y1: 580,
        r1: 1080,
        stops: [
          [0, '#9A3A16'],
          [0.4, '#57180E'],
          [0.75, '#2E0C12'],
          [1, '#150712'],
        ],
      },
    },
    {
      gradient: {
        type: 'radial',
        x0: 720,
        y0: 540,
        r0: 30,
        x1: 720,
        y1: 580,
        r1: 580,
        stops: [
          [0, 'rgba(255,175,80,0.32)'],
          [1, 'rgba(255,150,60,0)'],
        ],
      },
    },
    // 斜切色带
    ...cutBands(1440, 1020, 0.62),
    ...crumbs(1440, 1440, 13, 44),
    // 主体 + 刀光 + 标题
    ...subjectScene(subject, {
      box: opts.box ?? { x: 170, y: 10, w: 1100, h: 1020 },
      rotate: opts.rotate ?? -0.06,
      split: { offsetPx: opts.splitOffsetPx ?? 24 },
      streak: {
        from: [260, 1010],
        to: [1400, -30],
        coreFrom: [480, 810],
        coreTo: [1390, -25],
        wMax: 200,
        coreW: 26,
      },
      tail: [
        [-30, 8],
        [90, 6],
        [210, 9],
        [330, 6],
        [460, 7],
      ],
      accent: { x: 430, y: 1178, w: 580 },
      title: { x: 720, y: 1320, size: 138, tracking: 16, align: 'center', angle: -0.05, gap: 11 },
    }),
  ];
}
