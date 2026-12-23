# itch.io 可分发包（打包说明 + 冒烟证据）

> 脚本：`scripts/pack-itch.mjs`（`npm run pack:itch`）
> 产物：`dist-itch.zip` + `dist-itch.manifest.json`（+ 暂存目录 `dist-itch/`）
> **产物与 TapTap 包完全独立**：`scripts/taptap-pack.mjs` 一个字没改，行为不变。

## 一句话

`npm run pack:itch` → 得到一个**全相对路径**的 zip（index.html 在包根），
解包后用静态服务打开能进游戏 —— 可直接上传 itch.io。

## 与 Pages（gh-pages）的差别只有一处：路径

| | Pages | itch |
|---|---|---|
| 托管路径 | `/cut-half/`（子路径） | 平台自定（通常根或随机目录） |
| 资源引用 | 必须**相对** | 必须**相对** |
| 结论 | 一份产物两处都能用（`./assets/...` + `start_url: "./"` + `scope: "./"`） | 同左 |

> 为什么不用绝对路径：`/cut-half/assets/x.js` 在 itch 上必然 404。
> 相对路径 `./assets/x.js` 在任何前缀下都成立。

## 包内容（24 个文件 / ≈742 KB）

```
index.html              ← 注册 sw.js?v=<版本号>；PWA meta
manifest.webmanifest    ← start_url / scope 都是 "./"
sw.js                   ← 版本化缓存 + 激活清旧缓存
icons/                  ← icon-192 / icon-512 / icon-maskable-512 / apple-touch-icon
assets/                 ← 带内容哈希的 js
audio/                  ← 音效 / BGM
favicon.svg / favicon.ico
```

**没有**的东西（打包时会硬校验，不通过就直接失败）：

- 任何**绝对路径**引用（index.html 与 assets/*.js 都会扫）
- 任何**外链**资源（itch 包内不允许依赖外网）
- 任何**调试 / 探针文件**（文件名含 probe / debug、`.map`）
- 缺件（manifest / sw.js / 四个图标少一个就报错）

## 可复现

- zip 里的时间戳固定（1980-01-01，DOS 纪元）→ 同样的输入产出**同样的字节**
- 清单 `dist-itch.manifest.json` 记录：版本号、每个文件的路径与字节数、zip 总体积

## 解包冒烟（打包脚本自带）

`pack:itch` 跑完会：

1. 用**自带的最小 zip 读器**把 zip 解到临时目录（顺带证明 zip 本身没坏）
2. 对解包目录起一个静态服务（**不是**直接伺服 dist/）
3. 无头 Chrome 打开 → 等 `cutHalf.renderer` 就绪 → **真实指针点「开始游戏」**
4. 断言：首屏 `scene === "menu"`，点完 `scene === "game"` 且 `status === "playing"`

失败即退出码非 0（打包失败 = 门禁失败）。

实测输出：

```
[pack-itch] ✅ 产物自洽（相对路径 / 无外链 / PWA 三件套齐全 / 无调试文件）
[pack-itch] zip → dist-itch.zip（741.7 KB，24 个文件）
[pack-itch] 解包 → dist-itch-smoke（24 个条目）
[pack-itch] ✅ 冒烟通过：解包产物首屏=menu，点「开始游戏」→ scene=game status=playing
```

（系统 `unzip -t dist-itch.zip` → `No errors detected in compressed data` ✓）

## 上传 itch.io 的操作提示

1. `npm run pack:itch`（会先 `npm run build`）
2. itch.io 后台 → New Project → **Upload a file** → 选 `dist-itch.zip`
3. 项目设置里把 **「This file will be played in the browser」** 打开，**Viewport width = 390**
   （游戏是竖屏 720×1280 设计稿；宽屏下 contain 居中也能玩）
4. 可选：把 `dist-itch.zip` 上传到itch 之前，确认 manifest 里没有绝对路径
   （`node -e "console.log(require('./dist-itch.manifest.json').files)"`）

## 与 PWA 的关系

itch 上传的是 zip，解包后由 itch 的服务器托管 → **Service Worker 依然可用**
（itch 的托管域名是 https → 安全上下文 ✓）：玩家在 itch 上打开也能「添加到主屏幕」/ 离线玩。
但注意：**itch 的托管路径每次上传可能变**，所以 manifest / sw.js / 资源引用必须全是相对路径
（这正是本包的全部约束）。

## 对外分发时的自检入口声明

itch 上架材料需要声明一句：包内**含开发自检入口**（URL 参数 `?autotest=1`、`?debug=nearmiss|achievements|unlock-all`），
它们走 `cut-half.dbg.*` **独立存储命名空间**，真实存档键 `cut-half.progress.v1` / `cut-half.settings.v1` 一个字节不动——
**含开发自检入口，不影响正常玩法与存档**。
