# ADR-0007：平台能力 —— PWA 可安装化 + itch.io 分发

- 日期：2026-12-23
- 状态：**已决定 + 已实现**（随移动端线合入 `main`：`765bf28` PWA 可安装化、`0658568` itch.io 可分发 zip；本 ADR 是这两个平台能力的**正式决策记录**，参数以 `scripts/gen-pwa.mjs` / `scripts/pack-itch.mjs` / `index.html` 的实际代码为准）
- 关联：[ADR-0001](0001-技术栈选型-pixijs.md)（网页应用是自然形态）· [ADR-0005](0005-平台能力-tt真机上线.md)（tt 侧平台能力，本 ADR 是浏览器侧的对应篇）· [DESIGN.md](../DESIGN.md) 第十一 / 十二节（技术方案侧）· [docs/qa/pwa-e2e-cases.md](../qa/pwa-e2e-cases.md) · [docs/qa/itch-pack.md](../qa/itch-pack.md)
- 触发：发布质检官记档要求 —— PWA 可安装化 / 离线可玩 / itch.io 渠道属平台能力与渠道变更，须在 PRD / ADR / DESIGN 留记录后才可提交对外分发 / 上架材料。

---

## 背景与决定

浏览器版（gh-pages）此前只是"一个网页"。移动端线之后玩家的实际用法是**手机打开链接玩**，于是补两件平台能力，均已合入 `main`：

1. **PWA 可安装化**：手机浏览器"添加到主屏幕"→ 独立图标 + 全屏 standalone + 离线可开，用起来像个 App；
2. **itch.io 分发**：`npm run pack:itch` 产出可直接上传 itch.io 的 zip（网页内嵌运行）。

**为什么是 PWA 而不是原生打包（APK / IPA）**：原生链路要签名证书、要应用商店（或真机侧载 + 信任设置）、更新等于重新发包 —— 成本高一个量级。PWA 的"安装"是浏览器的一次书签级动作：**零签名、零应用商店，主人当天就能把游戏钉到主屏幕**；更新由 Service Worker 换代承担（见 §四）。游戏本体就是 PixiJS 网页应用（ADR-0001），PWA 是它的自然形态，无需任何移植。

**为什么 itch.io 作为第二个分发渠道**：gh-pages 只有裸 URL；itch 给一个有游戏页、可评论、可直接下载 zip 的"店面"，且**无审核门槛**（对比抖音小游戏 / 应用商店），上传即上线、玩家可直接下载 / 侧载。它对产物的唯一实质要求是"解到任何路径下都能跑" —— 正好被全相对路径约定满足（见 §一）。

> 边界说明：随移动端线合入的**触摸 P0 修复**（pointercancel 作废该笔、合并事件展开、指针流自愈、canvas touch-action）是**缺陷修复**，QA 已覆盖，不属于设计决策，不进本 ADR 的决定清单。

---

## 一、产物与生成链：一份产物，两处托管

```
npm run build
  = typecheck → vite build → postbuild(node scripts/gen-pwa.mjs)
                        （prebuild 的 gen-audio.mjs 先合成音频）
```

`gen-pwa.mjs` 在 `dist/` 里追加四件东西：图标 ×4（`dist/icons/`）、`dist/manifest.webmanifest`、`dist/sw.js`、以及把 `dist/index.html` 里的 `__SW_VERSION__` 占位符换成构建版本号（`scripts/gen-pwa.mjs:405-414`）。

**全部相对路径（`./`）** 是整条线的地基：GitHub Pages 托管在子路径 `/cut-half/`，itch 解包后的托管路径平台自定（通常根或随机目录）—— 绝对路径 `/assets/x.js` 必然在其中一处 404；相对路径 `./assets/x.js` 在任何前缀下都成立。所以 **manifest 的 `start_url` / `scope` / `id` 与所有资源引用都用 `./`，Pages 与 itch 包共用同一份产物**，不做两套构建。

## 二、manifest：字段逐项（`scripts/gen-pwa.mjs:219-260`）

| 字段 | 取值 | 说明 |
|---|---|---|
| `name` / `short_name` | `切得刚刚好` / `切得刚刚好` | 与 `data/game.json` 的游戏名同源口径（短名 5 字够用，无需另起短名） |
| `description` | `一刀切一半，切得刚刚好。` | |
| `lang` / `dir` | `zh-CN` / `ltr` | |
| `id` / `start_url` / `scope` | `"./"` | **相对路径**：Pages 子路径与 itch 包根同一份产物都能解析（§一） |
| `display` | `standalone` | 安装后无浏览器地址栏，全屏像 App |
| `orientation` | `portrait` | 竖屏 720×1280 设计稿（ADR-0001），横屏没有可玩布局 |
| `background_color` | `#FFF8F0` | 启动闪屏底色 = 游戏米白背景（PRD 5.2） |
| `theme_color` | `#FF7F50` | 系统标题栏 / 安装提示取主色 |
| `categories` | `["games", "entertainment"]` | |

图标清单四条（§三）。机器断言在 e2e 的 PWA-01（字段逐项核对）。

## 三、图标：现画、非默认、直角（`scripts/gen-pwa.mjs:115-215`）

| 文件 | 尺寸 | purpose | 主体缩放 | 位置 |
|---|---|---|---|---|
| `icons/icon-192.png` | 192×192 | any | 1 | `gen-pwa.mjs:202` |
| `icons/icon-512.png` | 512×512 | any | 1 | `gen-pwa.mjs:203` |
| `icons/icon-maskable-512.png` | 512×512 | maskable | **0.62** | `gen-pwa.mjs:205` |
| `icons/apple-touch-icon.png` | 180×180 | any | 0.86 | `gen-pwa.mjs:207` |

- **现画**：一块方糖被一刀斜切开（缺口露出背景），珊瑚渐变底 `#FFA870 → #FF6B3D` + 白色上半块 + 浅色下半块；脚本内手写 PNG 编码器（8-bit RGB 无 alpha）+ 每像素 4×4 超采样抗锯齿。**不是默认 favicon 冒充图标**。
- **直角、不做圆角**：圆角交给系统（安卓 adaptive icon / iOS 自己圆）—— 自己画圆角在不同系统的遮罩下会出现"圆角套圆角"的穿帮。
- **maskable 主体缩到 62%**：系统可能把图标裁成圆形 / 圆角矩形 / 水滴形，留足安全边距保证任何裁法都切不到主体。
- **apple-touch-icon 180×180 不透明**：iOS 不认 manifest 图标装主屏，只认这个 link；PNG 无 alpha（iOS 给透明图标垫黑底，很难看）。

## 四、Service Worker：版本化，旧 chunk 必失效

这是本 ADR 里**最不能错**的一条，单独立论。

**故障模型**：`assets/` 里的 chunk 文件名带内容哈希，**每次构建必变**。如果装过 PWA 的玩家手里还留着旧 `index.html`（引用旧 chunk 名），而服务器上已经是新产物，旧 chunk 就 404 → 白屏 / 卡死。表现为「**明明发了新版，主人手机上还是旧版（或坏版）**」，且只发生在装过 PWA 的设备上 —— 最隐蔽的一类线上故障。所以整条 SW 链路的目标就一句话：**新版本发布后，装过 PWA 的设备下一次打开必拿到新入口，且旧缓存物理不复存在**。

四道保险，环环相扣：

| # | 保险 | 实现 | 位置 |
|---|---|---|---|
| 1 | **版本号 = 内容指纹** | 遍历 `dist/` 全部产物（除 `sw.js` 自身），对「文件名 + 文件内容」连乘 sha256 取**前 12 位** → 内容一变版本必变 | `gen-pwa.mjs:270-278` |
| 2 | **注册 URL 带版本号** | `index.html` 注册 `./sw.js?v=<VERSION>` → 每次发布都是一个**新的 SW URL**，浏览器必定重新取脚本、字节不同必重装 —— **不赌浏览器的「SW 脚本 24 小时更新节流」** | `index.html:70-77` + `gen-pwa.mjs:409-413` |
| 3 | **activate 删光旧缓存** | 缓存名 `cut-half-<VERSION>`（每版一个新缓存）；activate 时 `caches.keys()` 删掉**除当前版本以外的全部**，再 `clients.claim()` 接管页面、`postMessage({type:"SW_UPDATED"})` 通知窗口 | `gen-pwa.mjs:311-312, 335-347` |
| 4 | **HTML network-first** | 导航请求联网时永远拿新版入口（入口里带着新版本号与新 chunk 名），断网才回落缓存；带哈希的 `assets/` / `audio/` 走 **cache-first**（命中即用，未命中走网络并写回当前版本缓存） | `gen-pwa.mjs:357-400` |

**安装与激活流程**（发布 → 玩家拿到新版的全链路）：

```
玩家打开页面（联网）
  → html network-first：拿到新 index.html（新版本号 / 新 chunk 名）
  → 注册 ./sw.js?v=新版本 → 新 URL，浏览器必取必装
  → install：预缓存（入口 / manifest / 图标 / assets / audio / favicon），
             逐个 add、单个失败只告警不炸安装；请求带 cache:'reload' 绕开 HTTP 缓存
  → install 末尾 skipWaiting() → 立刻激活，不等旧 SW 退役
  → activate：删光旧版本缓存 + clients.claim() + 通知窗口
  → 页面侧：只有「之前就已有 controller」（= 这次是更新而非首装）时，
             controllerchange 触发 location.reload() 一次 —— 主人不手动刷新也能拿到新版
```

（页面侧逻辑在 `index.html:78-84`；首装没有 controller，不会多余刷新。）

**注册失败绝不影响游戏**：注册包在 `window load` 后执行且整体 `.catch()` 吞掉（`index.html:73-77`）—— 非安全上下文（http）、浏览器不支持等场景下**没有 SW 也照样能玩**，只是不离线。

端到端证据在 e2e 的 `pwa` 轮（独立源 + 全新浏览器 profile）：PWA-03（注册成功、URL 带版本、缓存恰一个）、PWA-04（断网 reload 后仍可开可玩、断网真实切一刀 50% 命中）、PWA-05a（缓存里没有任何服务器已删文件）、PWA-05b（模拟一次发布，旧版本缓存被 activate 清光）。

## 五、iOS 兜底：meta + 安全区（`index.html:13-19, 50`）

iOS Safari 没有 install prompt、也不读 manifest 图标，单独兜底：

| 项 | 取值 | 位置 |
|---|---|---|
| `viewport` | `viewport-fit=cover`（其余同前） | `index.html:5-8` |
| `apple-touch-icon` | `<link sizes="180x180" href="./icons/apple-touch-icon.png">` | `index.html:14` |
| `theme-color` | `#FF7F50` | `index.html:15` |
| `mobile-web-app-capable` / `apple-mobile-web-app-capable` | `yes` / `yes` | `index.html:16-17` |
| `apple-mobile-web-app-status-bar-style` | `default` | `index.html:18` |
| `apple-mobile-web-app-title` | `切得刚刚好` | `index.html:19` |

加到主屏后 standalone 全屏，底部横条区用 `env(safe-area-inset-bottom, 0px)` 避让（`index.html:50`，提示文案的定位）—— 浏览器端用 CSS `env()`，tt 端走 core 的 `safeArea`（ADR-0005 §5），两边各管各的域。

## 六、itch.io zip：打包 / 校验 / 冒烟（`scripts/pack-itch.mjs`）

**入口**：`npm run pack:itch`（= `npm run build` + 校验 + 打包 + 解包冒烟；`--no-build` 用现成 `dist/`，`--no-smoke` 只打包不冒烟）。

- **产物**：`dist-itch.zip`（QA 实测 **24 个文件 / ≈742 KB**，index.html 在包根，全相对路径）+ `dist-itch.manifest.json`（版本号、逐文件路径与字节数、zip 总量，供 QA 与主人核对）+ 暂存目录 `dist-itch/`。与 TapTap 包（`pack-tt.mjs`）**完全独立**，互不影响。
- **产物自洽硬校验**（不通过直接失败，`pack-itch.mjs:173-219`）：① `index.html` 与 `assets/*.js` 无任何**绝对路径**引用；② 无任何**外链**资源（itch 包内不允许依赖外网）；③ PWA 三件套齐全（manifest / sw.js / 四个图标缺一即报错 —— itch 上也要能装成 App / 离线可开）；④ 无**调试 / 探针文件**（文件名含 probe / debug、`.map`）。
- **可复现**：zip 时间戳字段写死 → 同样的输入产出同样的字节（脚本自带最小 zip 写器，deflate level 9，UTF-8 文件名）。
- **解包冒烟**（`pack-itch.mjs:259-405`，失败即退出码非 0）：用**自带的最小 zip 读器**解到临时目录（顺带证明 zip 本身没坏）→ 对解包目录起静态服务（**不是**伺服 `dist/`）→ 无头 Chrome（390×844）打开 → 等 `cutHalf.renderer` 就绪 → **真实指针点「开始游戏」** → 断言首屏 `scene === "menu"`、点后 `scene === "game"` 且 `status === "playing"`。
- **itch 上 PWA 依然可用**：itch 的托管域名是 https（安全上下文），玩家在 itch 页面打开同样能"添加到主屏幕" / 离线玩；托管路径每次上传可能变，正是全相对路径约束覆盖的场景。
- 上传操作提示（Viewport 390 等）见 [docs/qa/itch-pack.md](../qa/itch-pack.md)。

---

## 七、放弃的替代方案

| 议题 | 放弃的方案 | 为什么放弃 |
|---|---|---|
| 安装形态 | 原生打包（APK / IPA） | 签名证书 + 应用商店 / 真机侧载信任链，成本高一个量级；更新 = 重新发包；PWA 当天可装、更新走 SW 换代 |
| 分发产物 | 游戏本体与 itch 包做**两套构建**（各自 base / 各自入口） | 两份产物两份维护与验证成本；全相对路径约定让一份产物两处可用（§一），且被 `pack:itch` 硬校验守住 |
| SW 版本 | 固定版本号 / 手动改版本 | 忘了改 → 玩家永远卡旧版（正是 §四的故障模型）；内容 sha256 让版本号不可能漏 |
| SW 更新 | 依赖浏览器默认的 SW 更新（含 24h 脚本轮询节流） | 节流窗口内发布的新版拿不到；注册 URL 带版本 = 每次发布都是新 SW URL，必取必装 |
| 缓存清理 | 只删「自己的旧版本」缓存 | itch 与 Pages 换源 / 换路径后缓存名对不上就会漏删；activate 删**除当前外全部**最粗暴也最稳 |
| HTML 缓存策略 | HTML 也 cache-first | 入口是唯一不带哈希名的资源，cache-first 会让玩家停在旧入口 → 引用旧 chunk → 404；network-first 才保证"联网即新版" |
| 图标 | 用 favicon / 默认图标凑合 | 安装提示与主屏上很难看，像"没做完"；现画成本极低（纯代码） |
| 图标形状 | 自己画圆角 | 系统遮罩各不相同，圆角套圆角穿帮；直角交给系统裁 |

## 八、已知边界：公开 bundle 内保留参数化调试入口

浏览器产物（Pages / itch 包同源）**保留**参数化调试入口：

- `?autotest=1`：端到端自检（真实挥刀输入路径跑一遍，结果写 `#autotest` 元素，`src/autotest.ts`）；
- `?debug=nearmiss|achievements|unlock-all`（另有 `?endless=1` / `?level=`）：验收辅助视图（DESIGN 10.2）。

安全口径：带 `?debug=` 时存档走**独立命名空间** `cut-half.dbg.*`（`core/debug.ts:41` 的 `DEBUG_STORAGE_PREFIX`），**真实存档键（`cut-half.progress.v1` 等）一个字节都不动**；「全解锁」类是内存视图叠加，不落盘。

**对外口径**：itch / TapTap 上架材料需声明一句「**含开发自检入口，不影响正常玩法与存档**」。打包侧已保证独立探针 / 调试文件不进包（§六硬校验 ④）；入口是 URL 参数开关的功能，留在主 bundle 里（`verify:build` 第 ③ 步覆盖）。

## 九、后果

- `npm run build` 的产物从"网页"升级为"PWA"：多出 `manifest.webmanifest` / `sw.js` / `icons/` 四个 PNG，`index.html` 被注入版本号 —— **`core/` / `render/` / `platform/` 一行未动**，平台能力全部落在构建脚本与 `index.html`。
- 新增门禁：e2e 的 `pwa` 轮（PWA-01~05）随 `verify:build` 跑；`pack:itch` 自带解包冒烟。
- `sw.js` 是生成产物，**不要手改**（文件头已注明）；改 SW 行为 = 改 `scripts/gen-pwa.mjs` 模板后重新 build。
- 记档口径（对质检官）：本 ADR + DESIGN 十一 / 十二 + PRD 范围表补记三处齐备后，对外分发 / 上架材料方可提交。

---

*参数抄录时间：2026-12-23，基准 `main` @ `c7ae7bc`。文档与代码不一致时**以代码为准**。*
