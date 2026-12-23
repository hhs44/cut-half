# PWA e2e 用例清单（可安装化 / 离线 / 旧 chunk 失效）

> 执行方式：`npm run e2e:menu`（或随 `npm run verify:build` 自动执行）
> 实现脚本：`scripts/e2e-menu-click.mjs`（第四个独立轮次 `pwa`）
> 生成脚本：`scripts/gen-pwa.mjs`（`npm run postbuild` 自动跑，产出 manifest / 图标 / sw.js）
> 本清单与脚本里的用例编号一一对应 —— **清单 = 测试 = 证据**。

这一轮跑在**独立的静态服务 + 独立的浏览器 profile** 上：

| 项 | 值 | 为什么 |
|---|---|---|
| 视口 | 390×844 / dpr=3 / `mobile=true` | 与真机一致 |
| 静态服务 | **独立端口**（独立源） | Service Worker 的注册是「按源」的 → 这一轮的 SW 不会影响 mouse / touch 两轮 |
| 浏览器 profile | 全新 | SW / Cache Storage 不跨轮携带 |

被测对象是 **`npm run build` 的产物**（含 `postbuild` 生成的 PWA 三件套）。

## 用例

| 编号 | 用例名 | 操作 | 机器可判定断言 |
|---|---|---|---|
| PWA-01 | manifest 可达且字段正确 | `GET /manifest.webmanifest` | HTTP 200 且能解析；`name === "切得刚刚好"`、`short_name === "切得刚刚好"`、**`start_url === "./"`**、**`scope === "./"`**、`display === "standalone"`、`orientation === "portrait"`、`background_color === "#FFF8F0"`、`theme_color === "#FF7F50"`；图标清单含 192×192、512×512 与一个 `purpose: "maskable"` |
| PWA-02 | 图标全部 200 且尺寸正确 | 逐个 `GET` manifest 里的图标 | 每个都是 HTTP 200，且读 PNG 的 IHDR 得到实际尺寸 = 声明尺寸：192×192 / 512×512 / 512×512(maskable) / 180×180(apple-touch) |
| PWA-03 | Service Worker 注册成功并激活 | 加载页面 → 等 `navigator.serviceWorker.ready` | `registration.active` 存在且 `state === "activated"`；**注册 URL 带版本号**（`sw.js?v=<hex>`）；页面已被 controller 接管；`caches.keys()` 恰好 1 个且名为 `cut-half-<版本号>` |
| PWA-04 | 断网后仍能启动并玩 | 正常加载一次（等缓存收满）→ CDP `Network.emulateNetworkConditions offline=true` → `Page.reload({ignoreCache:true})`（**绕过 HTTP 缓存** → 只可能由 SW 供给） | 页面仍然启动（`cutHalf.renderer` 在）；首屏是主菜单（`currentScene === "menu"`）；能进游戏（`currentScene === "game"`）；**断网状态下真实指针切一刀 → `kind === "cut"`、`ratio === 50`** |
| PWA-05a | 缓存里没有服务器上已失效的文件 | 遍历当前缓存的每个条目，逐个向服务器发 `cache: "no-store"` 请求 | 条目数 > 0，且**没有任何一条返回非 2xx**（= 缓存里不存在服务器已经删掉的文件 → 不会有「旧 chunk 被继续使用」） |
| PWA-05b | 版本更新后旧缓存被清掉 | 造一个假的旧版本缓存 `cut-half-zzz-oldversion`（塞一个旧 chunk + 旧 html）→ 服务端把 `sw.js` 与 `index.html` 换成**另一个版本号**（= 模拟一次发布）→ 重新加载 | 更新前 `caches.keys()` 里有 2 个（含假旧缓存）；更新后**只剩 1 个**且名为 `cut-half-<新版本号>`（旧版本缓存与假旧缓存都被 activate 清掉） |

## 「旧 chunk 失效」怎么证明的

三道证据，缺一不可：

1. **缓存名带版本号**（PWA-03）：缓存名 = `cut-half-<构建版本号>`，版本号 = 全部产物文件内容的
   sha256 前 12 位 → 内容一变版本就变。
2. **注册 URL 带版本号**（PWA-03 + PWA-05b）：`sw.js?v=<版本号>` → 每次发布都是一个**新的 SW URL**
   → 浏览器必定重新取脚本 → 字节不同就重装（不靠「24 小时节流」）。
3. **activate 时删光旧缓存**（PWA-05b）：activate 里 `caches.keys()` → 删掉**除当前版本以外的全部缓存**。
   PWA-05b 就是这条的端到端证据：假造的「上个版本」缓存 + 真版本缓存，在新 SW 接管后**只剩新版本那一个**。
4. **缓存里不留服务器已删的文件**（PWA-05a）：当前缓存的每一条都必须还能从服务器拿到 2xx；
   拿不到 = 缓存里躺着一个「旧 chunk」→ 直接判失败。

另外：html（导航请求）走 **network-first** —— 联网时永远拿新版入口（`index.html` 里带的是新版本号
与新的 chunk 文件名），断网才回落缓存；带哈希名的 `assets/` 走 **cache-first**（命中即用，快 + 离线可用）。

## 产物清单（`npm run build` 之后）

```
dist/
├── index.html              ← 注册 sw.js?v=<版本号>；controllerchange 时刷新一次
├── manifest.webmanifest    ← start_url / scope 都是相对路径 "./"
├── sw.js                   ← 版本化缓存 + 激活清旧缓存 + html network-first
├── icons/
│   ├── icon-192.png        ← 现画的图标（不是默认 favicon、不做圆角）
│   ├── icon-512.png
│   ├── icon-maskable-512.png  ← 主体缩到 62%（系统裁成圆形也不切到主体）
│   └── apple-touch-icon.png   ← 180×180，不透明（iOS 自己圆角）
├── assets/                 ← 带内容哈希的 js
├── audio/                  ← 音效 / BGM
├── favicon.svg / favicon.ico
```

图标是**脚本现画**的（`scripts/gen-pwa.mjs` 里手写的 PNG 编码器 + 4×4 超采样光栅化）：
一块方糖被一刀斜切开，缺口露出背景 —— 珊瑚色渐变底 + 白色上半块 + 浅色下半块。
不是默认 favicon，也没有做圆角（圆角交给系统）。

## 产物里没有的东西

- **没有调试 / 探针产物**：`dist/` 里只有上表这些；TapTap 的探针页、`?debug=` 视图叠加、itch 打包临时目录都不进产物。
- `?autotest=1` 的端到端自检仍然在主 bundle 里（它是**URL 参数开关**的功能，不是独立 chunk），
  行为与阶段 2 一致（见 `npm run verify:build` 第 ③ 步）。
