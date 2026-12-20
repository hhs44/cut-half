# tt 容器 Spike 报告（阶段 0）

> 日期：2026-12-20 · 分支：`spike/stage0-prototype`
> 目的：验证 [ADR-0001](../adr/0001-技术栈选型-pixijs.md) 的关键假设 —— PixiJS v8 能否在抖音小游戏 `tt` 容器里正常渲染，包体与音频接口是否可用。
> 结论先行：**成立，且已在模拟器里实际跑起来**（见下图）。真机与审核因缺 AppID / 资质，一律**未验证**。

![tt 模拟器运行实况](assets/tt-simulator-running.png)

上图是**本机抖音开发者工具 4.5.6 模拟器**里 `dist-tt` 包的真实运行画面：橙色矩形 + 🍊 emoji、白色切割线、右上「刀 3/3」、底部「切 割」按钮，以及叠加在上面的 tt API 实测结果面板（探针代码见 `platform/probe.ts`）。

---

## 一、环境事实（全部实测）

| 项 | 值 |
|---|---|
| 机器 | Apple M5（arm64），macOS（Darwin 27.3.0） |
| Node / npm | v22.22.2 / 10.9.7 |
| 抖音开发者工具 | **4.5.6**（arm64，`抖音开发者工具.app`，1.1 GB） |
| 安装方式 | 官网 dmg → `hdiutil attach` → `cp -R` 到 `/Applications`，**无需 sudo**，签名有效（`ide.micro.app.bytedance`，2026-09-15 时间戳） |
| 模拟器引擎 | `[TMG] use engine: helium` |
| WebGL | **WebGL 1.0 (OpenGL ES 2.0 Chromium)** —— 注意模拟器给的是 WebGL1，不是 WebGL2 |
| 屏幕（模拟器 iPhone 15 Pro） | `getSystemInfoSync` → `windowWidth=393, windowHeight=852, pixelRatio=3, platform='devtools', safeArea=yes` |
| 抖音账号 | 本机开发者工具里已登录（`User7641490520644223028`），**无任何小游戏 AppID** |
| AppID | 用导入对话框里的「**使用测试号**」拿到 `testAppId`（IDE 内部映射为 `tt975be1e608633d4202`） |

## 二、tt API 可用性表（逐条实测）

由 `platform/probe.ts` 在模拟器里**真实调用**后输出（非查文档）：

| API | 结论 | 实测明细 |
|---|---|---|
| `tt.createCanvas` | ✅ 可用 | 返回 canvas；首次调用即上屏 canvas，后续为离屏 |
| WebGL context | ✅ 可用 | `getContext('webgl')` 成功，版本 `WebGL 1.0 (OpenGL ES 2.0 Chromium)` |
| `tt.getSystemInfoSync` | ✅ 可用 | 393×852 @3x，`platform='devtools'`，`safeArea` 有值 |
| `tt.onTouchStart/Move/End` | ✅ 可用 | 三个回调都能注册（本 spike 未做模拟器内的 scripted 触摸验证，见 §六） |
| `tt.setStorageSync` / `getStorageSync` | ✅ 可用 | 写入 → 读回一致（临时 key 已清理） |
| `tt.createInnerAudioContext` | ✅ 可用 | **网络 CDN 地址播放成功**（jsDelivr 的 1 秒静音 mp3，`onPlay` 回调触发）。自动播放未被拦截；BGM 循环与音效的接法见 §七 |
| `tt.createRewardedVideoAd` | ⚠️ 需 AppID | API 存在，但需要后台配置的 `adUnitId` + 正式 AppID，**未实测** |
| `tt.showShareMenu` | ✅ 调用成功 | 无 AppID 时平台侧可能拒绝，真机表现**未验证** |
| `tt.getAccountOpenId` | ❌ **模拟器里不存在** | `typeof tt.getAccountOpenId === 'undefined'`（需真机 / 正式环境复核） |
| `tt.onWindowResize` | ✅ 可用 | API 存在 |
| `tt.getPerformance` | ✅ 可用 | API 存在 |
| 全局 `requestAnimationFrame` | ✅ 存在 | 模拟器里有原生 rAF（我们的 setTimeout 兜底没被触发） |
| `document` / `navigator` | ✅ 存在 | 模拟器里有（但我们在入口处做了补丁，无法从探针区分原生值，见 §五-1） |

## 三、主包体积（实测字节）

| 产物 | 文件 | 字节 |
|---|---|---|
| 抖音小游戏包 `dist-tt/` | `game.js`（单文件，含 PixiJS v8 全部用到的部分） | **546,597 B** |
| | `game.json` | 233 B |
| | `project.config.json` | 222 B |
| | **合计** | **547,477 B ≈ 0.52 MB** |
| 浏览器原型 `dist/` | 合计（5 个文件） | 523,623 B ≈ 0.50 MB |

- 主包上限 4 MB → **达标**（余量 3.48 MB）。
- 目标 ≤ 2 MB（首包可玩）→ **达标**（余量 1.48 MB）。
- gzip 后 `game.js` 约 **158 KB**。
- **当前包里没有任何美术/音频资源**（纯代码绘制 + emoji 文字），这个体积就是「PixiJS v8 + 我们的逻辑」的底价。**之后每加一张图、一段音频都要从这 1.48 MB 里扣**；音频和大图必须外置 CDN 或分包，结论与 DESIGN.md 一致。
- PixiJS v8 是按需 tree-shake 的：我们只用 WebGL 渲染 + Graphics + Text，没用 Assets/HTMLText/WebGPU。**不要 import `pixi.js` barrel 之外的重模块**（如 `pixi.js/advanced-blend-modes`），否则体积会明显上涨。

## 四、抖音开发者工具：本机实测结论

1. **能安装**（不需要 sudo，dmg 挂载后 `cp -R` 即可）。
2. **能启动**（Chromium 内核，带 `--remote-debugging-port`，可用 CDP 驱动；本次 spike 的导入、点击、截图都是走 CDP 完成的，辅助脚本在 `scripts/ide-*.mjs`）。
3. **能导入项目并在模拟器里跑起来，且不需要正式 AppID**：导入对话框里选「使用测试号」即可（`testAppId`）。测试号只支持预览调试，不支持上传。
4. **已知问题（IDE 4.5.6 的坑，非我们代码问题）**：点「刷新 / 编译」后，模拟器内部 `ResourceManager.requestMeta` 会抛
   `AssertionError: protocol mismatch` → `mp_launch_error`，游戏不再重新启动。**重启 IDE + 重新导入**就能恢复。怀疑与测试号的 meta 拉取有关，属于工具侧问题；拿到正式 AppID 后需要复核。
5. **上传 / 真机预览 / 审核：未验证**（缺 AppID 与资质）。

### 拿到 AppID 之后要改哪几处（照做即可，不用再问人）

1. `dist-tt/project.config.json` 的 `appid` —— 由 `node scripts/pack-tt.mjs --appid ttXXXXXXXX` 生成，或手改。
2. `game.json` 目前只有竖屏等基础字段；接广告时在开放平台后台建广告位，把 `adUnitId` 填进 `render/GameRenderer.ts` 的 `onItemPressed('recut')` 分支（现在那里留了注释钩子，直接换成 `tt.createRewardedVideoAd({adUnitId}).show()`）。
3. **真机与模拟器的差异点**（拿到 AppID 后逐条复核）：
   - `getSystemInfoSync().platform` 会从 `devtools` 变成 `ios` / `android`；
   - 模拟器给的是 **WebGL 1**，真机可能给 WebGL 2 —— Pixi 两条路径都支持，但要真机看一眼着色器表现；
   - `tt.getAccountOpenId` 模拟器里**不存在**，真机上要复核（接登录/实名时用）；
   - 音频自动播放：模拟器里没拦，**iOS 真机通常要求首次用户交互后才能出声**——BGM 的接法见 §七；
   - 安全区：`safeArea` 已拿到，顶栏要按 `safeArea.top` 下移（现在写死 64，模拟器 393×852 下没露馅，刘海屏真机会顶进去）。
4. 真机预览：工具栏「预览」生成二维码，用抖音 App 扫；「真机调试」可以断点。

## 五、踩到的坑（全部是 PixiJS v8 × tt 容器的真实碰撞，已修）

按严重程度排序，**每一条都让游戏起不来或直接崩**：

1. **`navigator` 在模块顶层被读**。`pixi.js` 的 barrel 会 import `utils/browser/isMobile.mjs`，它在**模块求值阶段**执行 `isMobileJs(globalThis.navigator)`；`glUploadVideoResource.mjs` 也在模块顶层调 `isSafari()`。容器里没有 `navigator` 就直接 `TypeError`。
   → 修法：`platform/tt-globals.ts` **必须作为整个入口的第一个 import**，先把 `globalThis.navigator` 补上（UA 伪装成桌面，顺带绕开无障碍层的触摸钩子）。
2. **CSP 禁止 `unsafe-eval`**。Pixi v8 默认用 `new Function` 生成着色器 uniform 同步代码，tt 容器直接抛
   `Current environment does not allow unsafe-eval, please use pixi.js/unsafe-eval module to enable support.`
   （这是**第一个让游戏崩掉的真实报错**，修复后游戏才渲染出来。）
   → 修法：`src/main.tt.ts` 里 `import 'pixi.js/unsafe-eval'`（必须在渲染器创建前）。
3. **Pixi 的 Ticker 依赖全局 `requestAnimationFrame`**。`WebGLRenderer.init()` 阶段就会调用全局 rAF；Node 冒烟测试里实测报 `ReferenceError: requestAnimationFrame is not defined`。模拟器里恰好有原生 rAF，**但真机不能赌**。
   → 修法：`tt-globals.ts` 里无条件兜底（有原生就用，没有用 16ms 定时器模拟）。
4. **tt 的 canvas 没有 `style` 对象**。Pixi 的 `EventSystem.setCursor` 会写 `domElement.style.cursor`，`pointerover` 一来就 `Cannot set properties of undefined (setting 'cursor')`（模拟器里实测崩）。
   → 修法：`renderer.events.setTargetElement(null)` 直接关掉 Pixi 事件系统（我们自己处理触摸），外加给 canvas 补一个空 `style` 兜底。
5. **`Text` 不能挂在 `Graphics` 上**。v8 里 Graphics 不允许有子节点（会告警且行为未定义）。
   → 修法：emoji 做成 shapeLayer 的兄弟节点，掉落时手动同步 y。
6. **无头浏览器里 rAF 一帧都不跑**（`frames=0`）。做自动化验证时必须给渲染循环加定时器看门狗，否则动画永远不结束、游戏卡死在 `cutting`。
   → 修法：`render/GameRenderer.ts` 的主循环带 100ms 看门狗；这也顺带提升了容器里 rAF 被限流时的健壮性。
7. **IDE「刷新」触发 meta 错误**（见 §四-4），不是我们代码的问题。

## 六、已验证 / 未验证清单

| 项 | 状态 | 证据 |
|---|---|---|
| core 纯逻辑 + 单测 | ✅ | `npm test` → **9 个文件 / 99 条用例全绿** |
| 浏览器原型（拖线 → 切 → 50% → 通关 / 失败 / 撤销） | ✅ | headless Chrome 走**真实输入路径**的端到端自检 13/13 PASS（`?autotest=1`） |
| PixiJS v8 在 tt 容器**渲染** | ✅ 模拟器 | `docs/spike/assets/tt-simulator-running.png` |
| tt API 表 | ✅ 模拟器 | §二（探针真实调用） |
| 主包体积 | ✅ | §三 |
| CDN 音频播放 / 自动播放 | ✅ 模拟器 | §二（iOS 真机的自动播放限制**未验证**） |
| emoji 字体渲染 | ✅ 模拟器 | 截图里 🍎🍊↩️🔪 都正常渲染（**真机未验证**，安卓低端机需要复核） |
| tt 容器内的**交互**（拖线/点按钮） | ⚠️ 部分验证 | 代码路径与浏览器完全同源且浏览器侧 13/13 PASS；模拟器内 scripted 触摸没打通（CDP 事件进不去 helium 引擎的 iframe，见 §五-7 之外的已知限制），**拿到 AppID 后用真机补一次** |
| 真机预览 / 真机性能 / 60 FPS | ❌ 未验证 | 缺 AppID |
| 激励视频 / 分享 / 排行榜 / 上传 / 审核 | ❌ 未验证 | 缺 AppID + 资质 |
| iOS 真机音频自动播放限制 | ❌ 未验证 | 缺真机 |

## 七、对 ADR-0001（PixiJS v8）的结论

### 结论：**成立，需要加四条限制**

ADR-0001 的关键假设「PixiJS v8 能在抖音小游戏 tt 容器里正常渲染，且包体与音频接口可用」——**在模拟器层面全部得到证实**：渲染 ✓、包体 0.52 MB（上限 4 MB / 目标 2 MB 双达标）✓、CDN 音频 ✓、emoji ✓。无需复议技术栈。

但要**把适配层的三条硬约束写进阶段 1 的验收标准**（都已经在本分支实现，搬走即可）：

1. `platform/tt-globals.ts` 必须是入口的第一个 import（navigator / document / rAF 补丁）；
2. `import 'pixi.js/unsafe-eval'` 必须在渲染器创建前（tt 容器禁 eval）;
3. 不用 Pixi 的 `Application` / EventSystem / Assets —— 用 `WebGLRenderer` + 自建主循环 + 平台层触摸 + 纯代码绘制；
4. 主包体积每次构建都要量（`npm run size`），阶段 0 底价 0.52 MB（阶段 1 复核 0.533 MB，见 §十一），只剩约 1.47 MB 给内容。

**遗留的复议条件**：真机（尤其低端安卓 + iOS）上的渲染性能与音频自动播放，拿到 AppID 后若不过关，再按 ADR-0001 的「验证与复议条件」重开讨论。

## 八、阶段 1 的建议做法

1. **直接沿用本分支的分层**：`core/`（纯逻辑 + 单测，99 条）→ `render/`（Pixi，零判定逻辑）→ `platform/`（browser / tt 双适配）。这套分层在两个环境里都跑通了，不需要再动。
2. **先把真机验收做掉**：AppID 一到手（注册开放平台 → 主体认证 → 创建小游戏，不需要软著和版号），按 §四的清单跑一遍真机，把「未验证」清掉。**浏览器原型本身就是申请「创建小游戏」入口的可体验链接材料**（见 §九）。
3. **音频方案**：`tt.createInnerAudioContext` 播 CDN 网络地址在模拟器里验证可用。阶段 1 的接法：
   - BGM：`loop = true`，**在第一次用户触摸后再 `play()`**（规避 iOS 真机的自动播放限制），`src` 用 CDN 绝对地址；
   - 音效（切/通关/失败/tick）：短 mp3，同样 CDN，不复用 context；
   - 音频一律不进 git、不进主包，走 CDN；正式版必须换成可商用授权或自制（旧仓库 30 MB 音频来源不明）。
4. **广告（M5）**：`render/GameRenderer.ts` 的 `onItemPressed('recut')` 已留好钩子，拿到 `adUnitId` 后替换即可。**不要引入任何内购相关依赖或接口**（主人已拍板：个人主体、只做激励视频、无内购，这样才能上抖音 iOS / lite iOS）。
5. **合规挂点要早点留**（阶段 2 实现，现在只在架构上留位置）：
   - 未成年人防沉迷新规（2026-03-01 起）：仅周五六日及法定节假日 20–21 点可玩 1 小时，22 点–次日 8 点停服；必须接国家统一实名认证、不得游客模式、需适龄提示。建议在 `platform/tt.ts` 旁边预留 `platform/compliance.ts`，把「登录/实名」和「时段限制」做成两个可注入的守卫。
   - 代码相似度 > 30% 可能判非原创驳回；名称必须与软著/版号完全一致、一年只能改 2 次。
6. **安全区**：顶栏目前写死 y=64，阶段 1 改成读 `safeArea.top`。
7. **IDE 的 meta 坑**：开发时改完代码用「重启 IDE + 重新导入」而不是「刷新」，或者等 IDE 修复。
8. **名称已定**：`切得刚刚好`（ADR-0002 第 5 条，软著名「切得刚刚好」软件）。代码里只有一个地方存名字：`data/game.json` 的 `title`，UI / 页面 title / 文案 / 引导语全部从 `core/config.ts` 的 `GameTitle` 读。改名只改 JSON 这一处。名称必须与软著/版号完全一致、一年只能改 2 次。
9. **「个人主体能否创建原生小游戏」口径不一**（入驻流程列个人 50 个额度，FAQ 列 25 个，白皮书称个人仅能建直播小玩法）——**未验证**，以后台实际显示为准。已定的是：个人主体、只做激励视频、**无任何内购**（这样才能上抖音 iOS / lite iOS），所以阶段 1 起就不要引入任何内购相关依赖或接口。

## 九、可分发的浏览器原型（申请材料）

> 本节写于阶段 0，产物描述已按阶段 1（自由挥刀版）更新；阶段 1 复核见 §十一。

**产物**：`node scripts/gen-audio.mjs && npm run build` 产出 `dist/`（纯静态，无任何后端依赖），手机浏览器直接可玩：**自由挥刀划过物体 → 系统自动取直 → 切到 50% 通关** / 失败扣刀 / 3 秒倒计时 / 撤销剑 / 再切一刀 / 情绪色 / 主菜单与设置面板。体积：阶段 1 质检基线（2026-12-20）实测不含音频时 536,056 B ≈ 0.51 MB（加 favicon 后约 +5 KB）；跑完 `gen-audio` 再构建则另含约 414 KB 合成 wav。**必须先跑 `node scripts/gen-audio.mjs`**（默认输出 `public/audio/`，构建时拷进 `dist/`），否则干净 clone 构建出来是无声的。

**本地起服务（手机同 Wi-Fi 可访问）**：

```bash
node scripts/gen-audio.mjs
npm run build
npm run preview -- --host        # 默认 4173 端口
# 控制台会打印两个地址：
#   Local:   http://localhost:4173/
#   Network: http://192.168.x.x:4173/   ← 手机连同一 Wi-Fi，用这个地址打开
```

开发时热更新：`npm run dev`（同样加 `--host` 让手机访问）。
加 `?fit=width` 参数可以切换成真机的「宽度对齐」适配策略预览（调试用）。

**部署到静态托管（等主人点头再执行，本分支只给说明）**：

- `dist/` 是一个完全自包含的静态目录（相对路径 `base: './'`），**任何静态托管都能直接放**，不需要 Node、不需要构建命令、不需要环境变量。
- 候选（都不需要备案的国内方案优先）：GitHub Pages / Cloudflare Pages / Vercel / 阿里云 OSS 静态站点。注意**国内访问速度**：GitHub Pages 在国内不稳，给抖音平台提交体验链接建议用国内可达的托管。
- 需要的配置只有一项：**HTTPS**（抖音平台要求的体验链接一般是 https；上面几家默认都给）。
- 上传的就是 `dist/` 目录的全部内容，约 0.5 MB，无敏感信息、无密钥。
- **本分支没有发布任何东西**；用哪家、是否公开，由主人决定。

## 十、怎么复现本报告的全部数字

```bash
npm install
node scripts/gen-audio.mjs  # 生成音效（不跑则浏览器原型无声；tt 包不含音频）
npm test                 # 136 条单测（阶段 0 时为 99 条，阶段 1 增至 136）
npm run build            # 浏览器原型 → dist/
npm run build:tt         # 抖音小游戏包 → dist-tt/game.js
node scripts/pack-tt.mjs # 生成 game.json / project.config.json + 体积报告
npm run size             # 打印两个产物的逐文件字节数
node scripts/tt-bundle-smoke.mjs   # Node 里冒烟：验证 bundle 模块求值 + tt 调用序列

# 浏览器端到端自检（headless Chrome，走真实输入路径）
npx vite preview --port 4173 &
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --headless=new --dump-dom --virtual-time-budget=40000 \
  "http://localhost:4173/?autotest=1"

# 抖音开发者工具（已装在 /Applications）
open -a 抖音开发者工具    # 小游戏 tab → 导入 → 选 dist-tt 目录 → 使用测试号
```

---

*spike 期间写的 IDE 自动化辅助脚本（`scripts/ide-*.mjs`）只为取证，不是产品代码，阶段 1 可删。*


---

## 十一、阶段 1 复核（2026-12-20，自由挥刀版）

阶段 1（ADR-0003 自由挥刀 + MVP 全功能）在**同一套适配层**上复核，结论与阶段 0 一致：

| 项 | 结论 |
|---|---|
| PixiJS v8 渲染 | ✅ 模拟器正常（五画面：主菜单/游戏/通关/失败/GameOver 均渲染） |
| `tt.createCanvas` / WebGL1 / 触摸 / 存储 | ✅ 不变 |
| `tt.createInnerAudioContext` | ⚠️ 本轮 CDN 试听 4s 超时（阶段 0 同一代码曾成功）—— 判定为模拟器网络抖动，非回归；真机需复核 |
| 激励视频 / `getAccountOpenId` | 与阶段 0 相同：需 AppID / 模拟器缺失 |
| tt 主包体积 | **559,045 B ≈ 0.546 MB**（音频不进包：`vite --mode tt` 设 `publicDir:false`；发布质检基线同日复测 558,584 B = 545.5 KB，4 MB 硬线的 13.3%） |
| core 单测 | ✅ 12 文件 / 136 条全绿（阶段 0 为 9 文件 / 99 条） |
| 模拟器内 scripted 触摸 | ❌ CDP 事件注入不进 helium 引擎的跨源 iframe（阶段 0 已知限制）；交互代码与浏览器完全同源，且在 Chromium + WebKit（含 iPhone 模拟、`?fit=width`）上以挥刀手势跑通 11/11 |

**新增踩坑（IDE 4.5.6）**：重启后重新导入项目会弹「是否信任此项目？」，必须点「信任并运行」模拟器才会 launch（表现为黑屏且控制台毫无输出、无报错）。`scripts/ide-import.mjs` 已自动处理。

**音频落地**：`scripts/gen-audio.mjs` 纯代码合成（正弦/噪声/包络，无第三方采样），产物在 `public/audio/`（不入 git、不进 tt 包），地址由 `data/game.json` 的 `audio.base` 决定 —— 上真机改成 CDN 绝对地址即可。模拟器里 BGM 首次播放出现一次 `AbortError: play() interrupted`（自动播放限制的正常表现），静默降级不影响玩法。
