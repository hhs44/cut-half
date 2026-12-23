/**
 * 贴图挂点（阶段 2 · 美术方向变更的准备线）
 *
 * 主人拍板：切割物体要从「纯色卡片 + emoji」换成**实物感贴图**（水果忍者式）。
 * 美术素材由**另一个美术 bot**产出；这条线只做**接口挂点**，不产出任何美术素材。
 *
 * ## 清单格式（`data/textures.json`，数据驱动，渲染层不写死任何形状 id）
 *
 * ```json
 * {
 *   "base": "textures/",                       // 贴图文件的相对目录（相对页面根）
 *   "atlases": {                               // 可选：图集（一张图 + 若干帧）
 *     "fruits": {
 *       "sheet": "fruits.png",
 *       "frames": { "orange": { "x": 0, "y": 0, "w": 128, "h": 128 } }
 *     }
 *   },
 *   "textures": {                              // 形状 id → 贴图
 *     "emoji:🍊":     { "file": "orange.png" },
 *     "shape:circle": { "atlas": "fruits", "frame": "lemon" },
 *     "level:mvp-rect-01": { "file": "orange.png", "scale": 1, "fit": "cover" }
 *   }
 * }
 * ```
 *
 * **形状 id 的解析顺序**（先具体后通用，见 `resolveTextureKey`）：
 *   1. `level:<关卡id>#<物体序号>` —— 关卡 + 第几个物体（双切关逐个指定）
 *   2. `level:<关卡id>`           —— 整个关卡的物体
 *   3. `emoji:<形状的 emoji>`      —— 语义身份（🍊 = 橘子；当前关卡数据里已有 emoji）
 *   4. `shape:<形状类型>`         —— 几何身份（circle / rect / heart …）
 *   5. `*`                        —— 兜底
 *
 * ⚠️ **待对齐（2026-12-23）**：美术官正在出素材，规范以
 *    `docs/art/README.md` 为准（README 还没到位）。上面这套**键名与优先级**
 *    是本线的**临时约定**，不是最终规范 —— 键的解析只集中在
 *    `textureKeyCandidates` 一个函数里，README 到位后**改这一处**即可对齐，
 *    渲染层别处不认任何形状 id。
 *
 * ## 判定轮廓口径（与 objects.json 对齐）
 *
 * 贴图的**摆放**与**切割遮罩**都不另算一套几何：
 *   - 摆放用 `session.objects[i].box`（core 的形状包围盒）；
 *   - 遮罩用 `session.cutContours[i]`（core 用**同一份 tr** 变换出来的那份轮廓）；
 *   两者都是**判定侧的几何**，将来 objects.json 带的判定轮廓字段与之一一对应。
 *
 * ## 降级纪律（**加载失败绝不阻断游戏**）
 *
 *   - 清单拉不到 / 解析不出条目 / 贴图文件 404 / 容器不支持位图
 *     → 一律**静默降级**为现有的「纯色 + emoji」模式；
 *   - 清单为空（出厂默认）→ **全部**走现有模式，行为与现在**逐字节一致**；
 *   - 降级只影响**这一个物体**：别的物体有贴图就用贴图。
 *
 * 加载用 Pixi Assets（`Assets.load`），图片按 URL 去重后**并发预载**；
 * 单个文件失败只影响引用它的那些条目。
 */

import { Assets, DOMAdapter, Rectangle, Texture } from 'pixi.js';
import type { ShapeConfig } from '../core';

/** 清单里默认的贴图目录（相对页面根；tt 容器读不到相对路径 → 降级） */
export const DEFAULT_TEXTURE_BASE = 'textures/';

/** 清单文件的默认位置（相对页面根；构建时复制到 `dist/data/textures.json`） */
export const DEFAULT_TEXTURE_MANIFEST_URL = 'data/textures.json';

/** 单个贴图的引用方式：整图文件，或图集里的某一帧 */
export interface TextureSpec {
  /** 整图文件（相对 `base` 或绝对地址） */
  file?: string;
  /** 图集名（对应清单的 `atlases`） */
  atlas?: string;
  /** 图集帧名 */
  frame?: string;
  /** 额外缩放（默认 1；1 = 贴图按形状包围盒铺满） */
  scale?: number;
  /** 贴图与形状包围盒的贴合方式：`cover` = 铺满（默认）/ `contain` = 完整放入 */
  fit?: 'cover' | 'contain';
}

/** 图集定义：一张图 + 若干帧的矩形 */
export interface AtlasDef {
  /** 图集图片（相对 `base` 或绝对地址） */
  sheet: string;
  /** 帧名 → 帧矩形（源图像素坐标） */
  frames: Map<string, Rectangle>;
}

/** 解析后的清单（内部结构；对外只暴露只读视图） */
export interface ParsedManifest {
  /** 贴图目录 */
  base: string;
  /** 图集表 */
  atlases: Map<string, AtlasDef>;
  /** 形状 id → 贴图规格 */
  textures: Map<string, TextureSpec>;
}

/** 一个物体最终拿到的贴图绑定 */
export interface TextureBinding {
  /** 命中的清单键（调试 / 断言用） */
  key: string;
  /** 贴图本体 */
  texture: Texture;
  /** 规格（缩放 / 贴合方式） */
  spec: TextureSpec;
}

/** 贴图加载状态（自动化断言 / 调试面板用） */
export interface TextureStatus {
  /** 清单是否拉到了（false = 没拉到 / 解析失败 / 拉不动） */
  manifestLoaded: boolean;
  /** 清单里的条目数 */
  entries: number;
  /** 成功加载的条目数 */
  loaded: number;
  /** 加载失败的条目数 */
  failed: number;
  /** 是否已完成（成功或失败都算完成 —— 游戏不等它） */
  ready: boolean;
}

const EMPTY_MANIFEST: ParsedManifest = {
  base: DEFAULT_TEXTURE_BASE,
  atlases: new Map(),
  textures: new Map(),
};

/** 单个贴图加载的超时（毫秒）—— 超了就算失败（游戏继续跑纯色模式） */
const LOAD_TIMEOUT_MS = 8000;

/* ------------------------------------------------------------------ 工具 */

/** 相对地址 → 绝对地址（相对**页面根**，与构建产物摆放一致）。
 *  拿不到 base（tt 容器 / 无 DOM）时原样返回 —— 后续加载会失败 → 降级。 */
export function resolveAssetUrl(path: string): string {
  if (!path) return path;
  if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith('//') || path.startsWith('/')) {
    return path;
  }
  let base = '';
  try {
    base = DOMAdapter.get().getBaseUrl?.() ?? '';
  } catch {
    base = '';
  }
  if (!base) return path;
  try {
    return new URL(path, base).href;
  } catch {
    return path;
  }
}

/** 拼贴图地址：`base` + 文件名（文件本身是绝对地址时直接用） */
function textureUrl(base: string, file: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(file) || file.startsWith('//') || file.startsWith('/')) {
    return file;
  }
  const prefix = base && !base.endsWith('/') ? `${base}/` : base;
  return resolveAssetUrl(`${prefix}${file}`);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function readNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/* ------------------------------------------------------------------ 解析 */

/**
 * 解析一条贴图规格。
 *
 * 允许两种写法：
 *   - 字符串：`"orange.png"`（等价于 `{ "file": "orange.png" }`）
 *   - 对象：`{ file }` 或 `{ atlas, frame }`，可选 `scale` / `fit`
 *
 * 写坏了就**丢掉这一条**（不抛错）—— 清单里的一个错条目不该拖垮整个游戏。
 */
export function parseTextureSpec(raw: unknown): TextureSpec | null {
  if (typeof raw === 'string') {
    const file = readString(raw);
    return file ? { file } : null;
  }
  if (!isPlainObject(raw)) return null;
  const file = readString(raw.file);
  const atlas = readString(raw.atlas);
  const frame = readString(raw.frame);
  if (!file && !(atlas && frame)) return null;
  const spec: TextureSpec = {};
  if (file) spec.file = file;
  if (atlas && frame) {
    spec.atlas = atlas;
    spec.frame = frame;
  }
  const scale = readNumber(raw.scale);
  if (scale !== null && scale > 0) spec.scale = scale;
  if (raw.fit === 'cover' || raw.fit === 'contain') spec.fit = raw.fit;
  return spec;
}

/** 解析图集的一帧（源图像素矩形） */
function parseFrame(raw: unknown): Rectangle | null {
  if (!isPlainObject(raw)) return null;
  const x = readNumber(raw.x);
  const y = readNumber(raw.y);
  const w = readNumber(raw.w);
  const h = readNumber(raw.h);
  if (x === null || y === null || w === null || h === null) return null;
  if (w <= 0 || h <= 0) return null;
  return new Rectangle(x, y, w, h);
}

/**
 * 解析整份清单（**永不抛错**）。
 *
 * 拉不到 / 不是对象 / 字段写错 → 返回空清单 → 全部走现有纯色模式。
 */
export function parseTextureManifest(raw: unknown): ParsedManifest {
  if (!isPlainObject(raw)) {
    return { base: DEFAULT_TEXTURE_BASE, atlases: new Map(), textures: new Map() };
  }
  const base = readString(raw.base) ?? DEFAULT_TEXTURE_BASE;
  const atlases = new Map<string, AtlasDef>();
  if (isPlainObject(raw.atlases)) {
    for (const [name, def] of Object.entries(raw.atlases)) {
      if (!isPlainObject(def)) continue;
      const sheet = readString(def.sheet);
      if (!sheet) continue;
      const frames = new Map<string, Rectangle>();
      if (isPlainObject(def.frames)) {
        for (const [frameName, frameRaw] of Object.entries(def.frames)) {
          const rect = parseFrame(frameRaw);
          if (rect) frames.set(frameName, rect);
        }
      }
      if (frames.size === 0) continue;
      atlases.set(name, { sheet, frames });
    }
  }
  const textures = new Map<string, TextureSpec>();
  if (isPlainObject(raw.textures)) {
    for (const [key, def] of Object.entries(raw.textures)) {
      const spec = parseTextureSpec(def);
      if (spec) textures.set(key, spec);
    }
  }
  return { base, atlases, textures };
}

/* ------------------------------------------------------------------ 形状 id */

/**
 * 形状 → 贴图键的候选（**按优先级从高到低**）。
 *
 * 渲染层只认这张顺序表 —— 美术素材怎么组织由清单决定，代码不写死。
 *
 * ⚠️ **待对齐**：键名与优先级是临时约定，以 `docs/art/README.md` 为准；
 *    README 到位后只改这一个函数。
 */
export function textureKeyCandidates(
  levelId: string,
  shape: ShapeConfig,
  objectIndex: number,
): string[] {
  const keys: string[] = [];
  if (levelId) {
    keys.push(`level:${levelId}#${objectIndex}`);
    keys.push(`level:${levelId}`);
  }
  const emoji = shape.emoji;
  if (emoji) keys.push(`emoji:${emoji}`);
  keys.push(`shape:${shape.type}`);
  keys.push('*');
  return keys;
}

/** 某个物体的贴图键（清单里第一个命中的；没有则 null） */
export function resolveTextureKey(
  manifest: ParsedManifest,
  levelId: string,
  shape: ShapeConfig,
  objectIndex: number,
): string | null {
  for (const key of textureKeyCandidates(levelId, shape, objectIndex)) {
    if (manifest.textures.has(key)) return key;
  }
  return null;
}

/* ------------------------------------------------------------------ 拉清单 */

/**
 * 拉清单（**永不抛错**）：拉不到 / 不是 JSON → null（→ 空清单 → 纯色模式）。
 */
export async function fetchTextureManifest(url: string): Promise<unknown | null> {
  try {
    const res = await fetch(resolveAssetUrl(url), { cache: 'no-store' });
    if (!res || !res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ 贴图仓库 */

/**
 * 贴图仓库：清单 → 预载 → 按物体取贴图。
 *
 * 生命周期：`setManifest` → `preload`（并发、逐个失败不抛）→ `bindingFor`。
 * 游戏**不等**它：预载完再重建物体视图即可（见 GameRenderer）。
 */
export class TextureStore {
  private manifest: ParsedManifest = EMPTY_MANIFEST;
  /** 清单键 → 贴图（只有加载成功的才有） */
  private readonly bindings = new Map<string, TextureBinding>();
  /** URL → 已加载的贴图（图集与整图共用；同 URL 只加载一次） */
  private readonly sources = new Map<string, Texture>();
  private readonly status: TextureStatus = {
    manifestLoaded: false,
    entries: 0,
    loaded: 0,
    failed: 0,
    ready: false,
  };

  /** 装上清单（还没预载） */
  setManifest(manifest: ParsedManifest, loaded: boolean): void {
    this.manifest = manifest;
    this.status.manifestLoaded = loaded;
    this.status.entries = manifest.textures.size;
    this.status.loaded = 0;
    this.status.failed = 0;
  }

  /** 当前状态（自动化断言用） */
  get stats(): TextureStatus {
    return { ...this.status };
  }

  /** 是否预载完成（成功或失败都算完成） */
  get ready(): boolean {
    return this.status.ready;
  }

  /**
   * 预载清单里引用到的所有贴图（按 URL 去重后并发加载）。
   *
   * 单个文件失败 → 只影响引用它的条目 → 那些物体降级为纯色模式；
   * 整体**永不抛错**。
   */
  async preload(): Promise<void> {
    const entries = [...this.manifest.textures.entries()];
    this.status.entries = entries.length;
    try {
      if (entries.length === 0) return;

      // 1) 收集要加载的源（整图 / 图集图片），按 URL 去重
      const wanted = new Set<string>();
      for (const [, spec] of entries) {
        if (spec.file) {
          wanted.add(textureUrl(this.manifest.base, spec.file));
        } else if (spec.atlas && spec.frame) {
          const atlas = this.manifest.atlases.get(spec.atlas);
          if (atlas) wanted.add(textureUrl(this.manifest.base, atlas.sheet));
        }
      }

      // 2) 并发加载（逐个失败不抛）
      await Promise.all(
        [...wanted].map(async (url) => {
          const texture = await this.loadTexture(url);
          if (texture) this.sources.set(url, texture);
        }),
      );

      // 3) 组装每个清单键的贴图
      for (const [key, spec] of entries) {
        const texture = this.textureForSpec(spec);
        if (texture) {
          this.bindings.set(key, { key, texture, spec });
          this.status.loaded += 1;
        } else {
          this.status.failed += 1;
        }
      }
    } finally {
      // 无论成败都算「预载结束」—— 游戏不等它，但自动化要有个确定的信号
      this.status.ready = true;
    }
  }

  /** 某个物体的贴图绑定（没有可用贴图 → null → 该物体走纯色模式） */
  bindingFor(levelId: string, shape: ShapeConfig, objectIndex: number): TextureBinding | null {
    for (const key of textureKeyCandidates(levelId, shape, objectIndex)) {
      const binding = this.bindings.get(key);
      if (binding) return binding;
    }
    return null;
  }

  /** 规格 → 贴图（整图或图集帧） */
  private textureForSpec(spec: TextureSpec): Texture | null {
    if (spec.file) {
      return this.sources.get(textureUrl(this.manifest.base, spec.file)) ?? null;
    }
    if (spec.atlas && spec.frame) {
      const atlas = this.manifest.atlases.get(spec.atlas);
      if (!atlas) return null;
      const sheet = this.sources.get(textureUrl(this.manifest.base, atlas.sheet));
      const rect = atlas.frames.get(spec.frame);
      if (!sheet || !rect) return null;
      // 图集帧 = 从图集贴图上切一块（不改源贴图；源贴图由 Assets 缓存）
      return new Texture({ source: sheet.source, frame: rect });
    }
    return null;
  }

  /** 加载一个贴图（失败 / 超时 → null；**永不抛错**） */
  private async loadTexture(url: string): Promise<Texture | null> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      // 注意：这里必须自带 catch —— 否则超时后迟到的 reject 会变成未捕获异常
      const loading = Assets.load<Texture>(url)
        .then((texture) => texture ?? null)
        .catch(() => null);
      const timeout = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), LOAD_TIMEOUT_MS);
      });
      const result = await Promise.race([loading, timeout]);
      return result && 'width' in result ? (result as Texture) : null;
    } catch {
      return null;
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }
}
