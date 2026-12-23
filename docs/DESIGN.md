# 切一半 — 技术方案 v2（重设计提案）

> 状态：**实现栈已定 —— 方案 B（PixiJS v8 + TypeScript + Vite），2026-12-19 主人拍板**，见 [adr/0001-技术栈选型-pixijs.md](adr/0001-技术栈选型-pixijs.md)。
> 范围四项也已全部拍板（见第五节 / [ADR-0002](adr/0002-范围决定.md)）；交互于 2026-12-20 改版为「自由挥刀 + 自动取直判定」（[ADR-0003](adr/0003-交互改版-自由挥刀.md)）。
> **2026-12-22 追加第七节：渲染层设计（阶段 2 C1-render）** —— 多边形绘制 + 机制动画同相位 + 六画面与选关场景。
> **2026-12-22 追加 8.5：C2-render 的渲染侧消费** —— 多形状渲染 / 洞的画法（Pixi cut()）/ 同相位三件套的多物体化 / 限时驱动 / 无尽场景。
> **2026-12-23 追加第十一 / 十二节：PWA 与离线 + itch.io 分发（阶段 2 平台线）** —— 生成链 / 版本化缓存 / 更新激活流程 / 离线范围 / 打包与冒烟（决策记录见 [ADR-0007](adr/0007-平台能力-pwa可安装化与itch分发.md)）。
> 需求侧不变（见 [PRD.md](PRD.md)），本文只讨论"用什么做、怎么组织、怎么验证"。
> 旧 v0.4 的实现记录保留在 [legacy/](legacy/)。

---

## 一、为什么要重做（先说事实，不说感觉）

| 事实 | 影响 |
|---|---|
| 旧实现**从未在本机跑起来过**：仓库里只有源码文件，本机没装 Cocos Creator，也没有一次真机/模拟器构建记录 | 旧代码的"✅ 已完成"是**文档自评**，不是验收结果 —— 不能当基线 |
| 5 个 `.scene` 是 Cocos 编辑器维护的二进制/半二进制 JSON，历史上被编辑器"简化模板"覆盖过一次（见 legacy/decisions-v0.4.md D009） | 二进制场景进 git 是长期返工点；重做必须去掉它 |
| 旧仓库把 **~30MB 音频直接提交进 git**（7 个 mp3/wav） | 抖音小游戏主包限制（PRD 8.3 记的是首包 ≤2MB；配分包时主包 ≤4MB、单分包 ≤20MB）—— 这批资源**必然放不进主包**，必须外置 CDN 或分包 |
| 30+ TS 脚本里，`GameManager`/`AudioManager`/`ItemManager` 三个单例 + 一个全局事件总线 + 5 个场景 UI 控制器 | 架构不算差，但**没有任何自动化测试**，`CutValidator` 这种纯函数都没被单测覆盖过 |
| 依赖编辑器：改一个 UI 要开 Cocos Creator、场景文件可能冲突 | 迭代速度是这次重做最该改善的东西 |

**结论：玩法需求（严格 50%、3 刀、2 道具、情绪色）保留，落地方式重来。**

---

## 二、硬约束（设计前必须认下来的）

1. **平台**：抖音小游戏（`tt` 容器），竖屏 720×1280，`ResolutionPolicy` 等价的宽度对齐策略。
2. **包体**：主包 ≤ 4MB 量级（单分包 ≤ 20MB），大图外置 CDN 或分包，**不进 git**；音频阶段 2 起随包（自制 5 个 wav 约 414KB，见 [ADR-0005](adr/0005-平台能力-tt真机上线.md) 第 2 条——总量余量足，等 CDN 白名单配好再评估回切）。
3. **运行环境**：小游戏容器提供 WebGL canvas，**没有 DOM、没有 `document`、没有 `window`**；音频、存储、激励视频、排行榜都走 `tt.*` API。
4. **首包可玩**：从点图标到能玩 ≤ 2MB 下载。
5. **审核**：需要真机可玩、类目/名称/图标合规 —— 这意味着必须有一台真机做验收，不能只在编辑器里看。

---

## 三、三个方案

### 方案 A — 保留 Cocos Creator 3.8（做减法）

- 做法：废弃 5 个 `.scene`，场景与 UI 全部**代码构建**（沿用旧项目 `generate-scenes.js` 的思路）；`core/` 抽成**不依赖引擎**的纯 TS 包并上单测；音频全部外置 CDN；打包配置只留主包 + 一个分包。
- 优点：抖音小游戏对 Cocos 的适配最成熟，美术资源管线现成；旧代码里"游戏层/逻辑层分离"那部分可以整体复用。
- 缺点：**本机没有 Cocos Creator**，重装 + 熟悉编辑器本身就是成本；编辑器驱动的工作流与"纯代码 + git 友好"的目标冲突；产物体积和构建时间都偏重。

### 方案 B — PixiJS v8 + TypeScript + Vite（推荐）

- 做法：抖音小游戏本身就是 Web 容器，直接用 **PixiJS（WebGL 渲染）** 写；写一层薄适配层（`canvas` 创建、`tt.*` API、触摸、存储、音频、激励视频）；场景/UI 全部代码构建；构建产物用 Vite 打成小游戏包；`core/` 纯 TS，单测在 Node 里跑。
- 优点：
  - **没有编辑器**：改一行 UI 就是改一行代码，git diff 可读、可回滚、可并行；
  - **可在浏览器里跑**：同一份核心逻辑能先在 Chrome 里当原型玩，把"手感验证"与"小游戏适配"彻底解耦；
  - **CI 可构建**：一次 `npm run build` 出包，不用开编辑器；
  - 核心玩法（几何判定）与渲染引擎完全解耦 —— 引擎换不换，玩法代码不动。
- 缺点：小游戏容器没有 DOM，PixiJS 的 DOM 便利（文本测量、事件）要自己适配；字体、音频、tt API 都要踩一遍坑，预计 **1–2 天**打通容器层；抖音小游戏对 WebGL 有 canvas 尺寸/显存限制，需要真机验证。

### 方案 C — LayaAir / 其他引擎

- 与 A 同类（编辑器 + 导出小游戏），但抖音生态适配不如 Cocos。
- **不推荐**：换引擎不换工作方式，重做的主要痛点（编辑器 + 二进制场景）没解决。

### 方案 D — 先做纯 HTML5 原型，再定引擎（与 B 配套，也可单独走）

- 不接任何引擎，先用 **Canvas 2D + TypeScript** 做一个"手感原型"：拖线、严格 50%、3 刀、失败情绪色、道具栏、倒计时 —— 浏览器直接玩，手机也能开网页玩。
- 产出：**手感结论**（值不值得做）+ **判定的单测** + 一套可复用的 `core/` 逻辑。
- 之后无论选 A 还是 B，这套 `core/` 直接带走，引擎只负责渲染。
- 成本：约 2–3 天；风险最低。

---

## 四、推荐路径

```
阶段 0（不依赖任何引擎，2–3 天）
  └─ 纯 Canvas2D/TS 手感原型 + CutValidator 单测  → 结论：手感成立吗？刀数 3 刀够吗？
阶段 1（选定栈后，主包工程，3–5 天）
  └─ core/（纯 TS，单测）+ 渲染层 + 平台适配层 + 资源外置 CDN  → 真机能玩
阶段 2（上线准备，2–3 天）
  └─ tt 激励视频 / 分享 / 排行榜（开放数据域）/ 隐私与类目合规 / 真机适配
```

**无论选哪个栈都保留的架构约束**（这些是旧项目做对的部分，值得带走）：

| 约束 | 来源 |
|---|---|
| 判定**整数化**：全程整数域运算、`=== 50` 严格比较，消灭浮点误差（原 D001 公式 `round(y*100/h)` 随 ADR-0003 改为整数几何面积比：采样/交点取整 → 半平面裁剪 → round(较小侧 2×面积 × 100 ÷ 矩形 2×面积)，整数比较的传统不变） | legacy/decisions D001 + ADR-0003 |
| **逻辑层与渲染层分离**：判定/刀数/道具全是纯函数与纯数据，不碰任何渲染 API | legacy/ARCHITECTURE §2 |
| **事件驱动**而非全局直接调用，模块可单测 | legacy/decisions D002 |
| **主题集中**：颜色/字号/圆角只在一处定义，业务代码不写字面量 | legacy/ARCHITECTURE §2 |
| **关卡数据 JSON 驱动**，不写死在代码里 | PRD 8.2 |
| **资源不入 git**：音频/大图走 CDN 或分包，仓库只留代码与配置 | 本次新约束 |
| **核心逻辑 100% 单测覆盖**（判定、刀数、道具、倒计时、情绪色分档） | 本次新约束 |

---

## 五、范围决定（2026-12-19 已全部拍板，见 [ADR-0002](adr/0002-范围决定.md)；2026-12-20 交互按 [ADR-0003](adr/0003-交互改版-自由挥刀.md) 改版）

1. ✅ **实现栈**：**方案 B（PixiJS v8 + TypeScript + Vite）**，见 [ADR-0001](adr/0001-技术栈选型-pixijs.md)；其关键假设由阶段 0 的 tt 容器 spike 检验，spike 结论优先于 ADR
2. ✅ **平台范围**：**只做抖音** —— 适配层只写 `tt.*` 一层，不做微信小游戏适配，不引入多平台抽象
3. ✅ **玩法范围**：原拍板「MVP 单关（拖线 → 切到 50% → 通关 + 3 刀 + 2 道具 + 情绪色）」。两项后续演进：**交互于 2026-12-20 改版为「自由挥刀 + 自动取直 + 按直线两侧面积比判定」**（ADR-0003，拖线 + 确认按钮作废）；**关卡数据从第一天 JSON 配置驱动**不写死，`data/levels.json` 现预置 **3 个矩形关卡**（尺寸/配色/图案不同、玩法一致，不做解锁递进），文档口径以实现为准
4. ✅ **美术**：**emoji + 纯色扁平** —— 零美术成本，不建美术资源管线，素材不进 git

**资质现状（影响验证方式与上线时间表）**：抖音侧目前**无 AppID、无企业主体、无版号**。因此阶段 0 的 `tt` spike 目标降级为「**代码侧 + 模拟器**」验证；**真机预览与审核相关的结论一律在报告中标注「未验证（缺 AppID/资质）」**，不得把"没验证"写成"已通过"。M6 上线时间表受阻于资质，资质到位前不承诺上线日期。

---

## 六、风险清单

| 风险 | 应对 |
|---|---|
| 小游戏容器（无 DOM）适配踩坑 | 阶段 0 先在浏览器验证逻辑；容器层单独做一个 spike，1 天内验证 PixiJS 能不能在 `tt` 里跑起来 |
| 包体超限 | 阶段 1 第一件事就是量包体（主包 + 分包），音频一律外置 |
| 真机性能（低端安卓） | 目标 60 FPS，场景少、DrawCall 少；阶段 2 做真机压测，低端机降级方案先想好 |
| 审核不过 / 类目资质 | 阶段 2 提前准备：名称、类目、隐私政策、素材版权 |
| 音频版权 | 旧项目的音频来源不明，正式版必须换成可商用授权或自制音效（阶段 1 已落实：5 个音效/BGM 全部由 `scripts/gen-audio.mjs` 纯代码合成，仓库 0 音频文件） |
| **抖音资质缺失**（无 AppID / 无企业主体 / 无版号） | 阶段 0 的 tt spike 降级为「代码侧 + 模拟器」验证；真机预览与审核结论一律标注「未验证」；M6 上线时间表受阻，资质到位前不承诺上线日期 |

## 七、渲染层设计（阶段 2 C1-render，2026-12-22）

> 这一节描述**渲染层怎么把 core 的形状库与机制变成屏幕上的东西**，
> 以及最关键的一条纪律：**显示与判定必须是同一份几何**。

### 7.1 分层与职责（不变的那部分）

```
core/     纯 TS：判定、形状库、关卡、进度、道具、刀数     ← 唯一事实来源，零渲染依赖
render/   PixiJS v8：画、把指针翻译成 core 调用、订阅 core 事件
          ├─ GameRenderer.ts   六个画面 + 面板 + 动画
          ├─ LevelSelect.ts    选关场景的视图（章节分组 + 关卡格）
          └─ levelHost.ts      关卡宿主（app 层胶水：目录 + 进度 + 开关关）
platform/ 浏览器 / tt 适配：canvas、触摸、存储、音频
src/      入口（main.ts / main.tt.ts）：组装宿主 + 渲染器 + 平台
```

**app 层（`render/levelHost.ts` 的 `LevelApp`）这轮新增的职责**：把「关卡目录 + 进度 + 开关关」
三件事从渲染层里拿出来 —— 渲染层只认一个 `LevelHost` 接口：

```ts
interface LevelHost {
  levels: LevelConfig[];
  chapters: ChapterConfig[];
  getProgress(): ProgressStore;
  startLevel(level: LevelConfig): void;   // 宿主负责建 session / 换 session
  startNextLevel(): void;                 // 「开始游戏」= 下一未通关关
  getLastClear?(): { levelId: string; prevBestDiffPct: number | null } | null;
}
```

这样做的三个好处：
1. 渲染层不碰存储、不碰 session 生命周期 —— 换关只是 `renderer.installSession(session)`；
2. 进度口径**只有一份实现**（`LevelApp`）：浏览器入口与 tt 入口共用，不会走偏；
3. 没传 `host` 的入口（比如 tt 老入口）**自动用默认宿主**（关卡数据 + 平台存储），
   行为与浏览器入口一致 —— 不需要给渲染层写两套，也不需要改 tt 入口就能有
   「选关 / 三星 / 解锁链 / 下一关」。

### 7.2 多边形绘制

- **形状来源**：一律 `core/shapes.ts` 的 `shapePolygon(shape)`（整数顶点）。
  渲染层**不再自己拼形状**（阶段 1 是 `roundRect`）。
- **画法**：PixiJS v8 `Graphics.poly(flatPoints, true)` → `fill()` → `stroke()`；
  凹多边形按顶点序一笔画完，Pixi 内部走 earcut 三角化，**nonzero 语义**下
  凹口不会被填上（心形 / 月牙验证过）。
- **切开的碎块**：判定结果里的两块多边形用 `core/geometry.ts` 的 `polygonComponents`
  拆成简单连通块再画 —— 凹多边形被直线裁剪后的环可能带「零面积桥」，
  拆开后三角化更稳（桥的绕数为 0，本来就不可见）。
- **显示 = 判定**：屏幕上的多边形就是参与判定的多边形（顶点逐个相同）。
  代价是矩形关不再画圆角（`cornerRadius` 字段保留但不再用于渲染）——
  这是**故意**的：精准游戏里「看起来切了一半」必须等于「判定就是 50%」。
- **emoji 贴纸**：贴在多边形的**视觉重心**（顶点平均）而不是包围盒中心，
  凹形（月牙）不会把贴纸掉进缺口；贴纸的位置用与 `transformPolygon` 相同的公式变换。

### 7.3 机制动画与判定**同相位**（这轮最容易出 bug 的地方）

浮动 / 旋转关卡里，**玩家看到的形状**和**切刀那一刻参与判定的形状**必须是同一份。
做法是**只允许一个时间→变换的来源**：

```
每帧（渲染层主循环）：
  t  = 动画时钟（毫秒）
  tr = core 的 motionTransformAt(motion, t)      ← 唯一的时间→变换来源
  session.setShapeTransform(tr)                  ← 判定侧：core 记下这一刻的形状状态
  poly = transformPolygon(basePolygon, bbox, tr) ← 渲染侧：同一份 tr → 同一份顶点
```

三条纪律：

| 纪律 | 违反后果 |
|------|---------|
| 渲染层**不许自己写插值**（不许自己写 `Math.sin` 求位置、不许自己累加角度） | 动画与判定错相位：看到的位置 ≠ 判定的位置，切歪了还找不到原因 |
| 动画时钟**只用这一个**，且换关 / 重开时归零 | 换关后物体从任意相位开始，玩家没法预期 |
| 喂给判定的必须是 `motionTransformAt` 的**同一个返回值**，不是「等价的另算一遍」 | 整数取整 / 浮点误差造成亚像素偏差，严谨玩法下会被玩家读出来 |

`motionTransformAt` 的参数是**毫秒**（`periodMs` / `speedDegPerSec` 同单位），
角度约定**屏幕顺时针为正**，与 `transformPolygon` 一致（core 侧口径，未改）。

静态关卡走 `session.setShapeTransform(null)` —— 判定多边形 = 基础多边形。

### 7.4 场景与状态机

六个画面（主菜单 / 选关 / 游戏 / 通关 / 失败 / GameOver）+ 设置面板，
由渲染层的 `SceneKind` 切；**core 只关心局内状态**，不关心场景。

- 换关 = 换 `GameSession`（core 的 session 与关卡绑定）：`installSession()`
  负责退订旧 session 的事件 → 换引用 → 订阅新事件 → 刷新关卡相关 UI
  （背景色 / 关卡名 / 物体 / 引导位置）。
- 面板（结算）与场景正交：面板是游戏场景上的一层，`closePanel()` 后立刻能继续挥刀。

### 7.5 选关场景与自实现滚动

- 视图构建在 `render/LevelSelect.ts`：按章分组 → 章节头（名称 / 主题色 / 星数小计）
  → 4 列关卡格（序号 / 已得星 / 最佳「差 X%」/ 锁定态）。
- **解锁判定一律调 core**（`isLevelUnlocked` / `isChapterUnlocked`），
  渲染层不自己写「上一章全清才解锁」的逻辑。
- **滚动自己实现**：页面 `touch-action: none`（平台层统一设的，浏览器手势不会滚页面），
  所以拖动 = 滚动：按下记录起点，移动超过阈值（12px）判定为拖动并平移内容容器，
  没拖动 = 点击（命中格子 → 开关；锁定格直接忽略）。
- 内容容器的 y 被夹在 `[min(0, 可视区高 − 内容高), 0]`，可视区 = 顶栏下方。

### 7.6 性能注意

- 机制关**每帧重绘多边形**（顶点取整后的 `transformPolygon` 结果）——
  顶点最多 128（心形），单次 path 重建的量级很小；静态关只画一次。
- 低端机保护沿用 B 线的 `fxQuality`（粒子 / 彩带降级），机制动画**不降级**
  （降级会让显示与判定不同相位 —— 那比掉帧更糟）。
- 切开的碎块、爆汁粒子、彩带都挂在独立的 Graphics 上，动画结束即回收。

### 7.7 手感参数中心 `render/feel.ts`（阶段 2 B 线，2026-12-23 补）

- **唯一入口**：所有**表现层**手感参数（刀光 / 果冻 / 粒子 / 庆祝 / 音效分档 /
  连败文案阈值 / mock 广告倒计时 / 限时 HUD 颜色与脉动 / 超时情绪色）集中在
  `render/feel.ts` 的 `FEEL` 常量里 —— **改手感只改这一个文件**。
- **边界**：`FEEL` 里**不放玩法数值**（50% 判定、刀数上限、倒计时秒数）——
  那些归 `core/` 与 `data/levels.json`；文案本体归 `data/game.json` 的 `copy` 表。
  理由：core 是「判定与进度的唯一事实来源」，表现层参数进 core 会污染这条纪律。
- **降级入口**：`GameRendererOptions.fxQuality = 'low'` 可直接指定低配；
  另外**连续掉帧会自动降级**（阈值与参数见 `FEEL.particles`，一次性不回升）。
- **参数全表与决策记录**：[ADR-0006](adr/0006-手感与爽感层-B线.md)
  （含每个参数的实际取值、代码位置与「放弃了哪些替代方案」），
  PRD 第六章 6.4 / 6.5 / 6.7 是同一份参数的**需求侧口径**。
  三处（代码 / PRD / ADR）不一致时**以代码为准**。

---

## 八、阶段 2 C2 的设计要点（多轮廓 / 多形状 / 限时，2026-12-22）

> 这一节记 **core 侧**的三处设计决定与它们的口径论证。
> 渲染侧怎么消费这些接口，见 8.5（阶段 2 C2-render 补）。

### 8.1 多轮廓（镂空形状）：面积怎么算

Sutherland–Hodgman 只能表达**单环**（输入一个环、输出一个环），所以镂空不能靠
「把洞也塞进 SH」解决 —— 那会得到一团没法解释的顶点串。C2 的做法是**分层**：

```
ShapeContours = { outer: Pt[]; holes: Pt[][] }
```

- **外环**：形状本体（`shapePolygon(shape)`，与 C1 逐顶点相同）；
- **内环（洞）**：`shape.holes` 声明，core 展开成整数顶点环，**绕向与外环相反**
  （渲染层 nonzero 填充下即挖空 —— 绕向由 core 统一给，渲染层不要自己 reverse）。

判定时的面积口径（整数域，全程 2×面积）：

```
形状净面积   = |外环| − Σ|内环|
某一侧净面积 = |该侧外环| − Σ|该侧内环|
比例         = round(较小一侧净面积 × 100 ÷ 形状净面积)，严格 === 50 命中
```

**洞被切线劈开怎么办**：SH 对一个环裁剪出的结果可能是「带零面积桥的单环」
（两瓣由一条重合的桥连着）。桥的 signed 面积贡献严格为 0，
所以 `polygonAbsArea2` 仍然是这一侧洞的**精确**面积 —— 与 C1 处理凹多边形的方式
完全一致（`geometry.polygonComponents` 负责拆块给渲染层，本模块不碰它，
它的单测不受影响）。两侧的洞面积之和 = 洞的总面积（整数精确，有单测守着）。

**为什么不在解析期允许重叠的洞**：两个洞重叠时「外环 − 内环」不再是唯一口径
（重叠区会被减两次）。所以 `core/levels.ts` 在解析期就拒绝：
洞必须**完全落在外轮廓内部**、**不与外轮廓的边相交**、**彼此不相交且不互相包含**。
宁可拒绝脏数据，也不给一个说不清的判定。

**单轮廓路径不受影响**：`GameSession` 对「单物体 + 无洞」的关卡仍然走
`evaluateStroke` / `evaluateStrokeOnPolygon`（**旧路径一个字不动**），
只有镂空 / 多物体才走新的 `evaluateStrokeOnObjects`。

### 8.2 多形状（一刀双切）：session 怎么泛化

`GameSession` 从「一个形状」泛化成「**物体列表**」：

```ts
session.objects        // SessionObject[]：{ config, basePolygon, baseContours, box, motion, transform }
session.objectCount    // 1~3
session.basePolygons   // 各物体的基础多边形
session.cutContours    // 各物体「切刀那一刻」的轮廓（含各自变换）
session.setShapeTransform(tr, index)   // 单个物体的变换
session.setShapeTransforms([tr0, tr1])   // 一次性同步全部（多物体各动各的）
```

**兼容性**：旧的访问器 `basePolygon` / `cutPolygon` / `rect` 全部保留，
语义变成「第 0 个物体」的视图 —— C1 的 20 关与老渲染层代码**一行不改**也能跑。

**同一条刀路**：多物体判定时，直线**只拟合一次**（`fitLine` + `lineThrough`），
这一条线同时作用于所有物体 —— 这正是「一刀双切」的定义（同一次采样、同一条直线）。
每个物体各自算净面积与比例；**所有**物体都恰好 50% 才算命中。

**整刀的比例口径**：失败时失败面板要显示「差 X%」。多物体时取
**偏差最大（最差）的那个物体**的比例 —— 成绩由最差的那个物体决定
（关卡没过，就是因为它没过）。`StrokeEvaluation.objects[]` 里带着每个物体的比例，
渲染层想显示「第二个偏了 7%」也有数据。

**防误触的一致性**：刀路必须划到**每一个**物体，否则整刀算「没划到」
（不出刀不耗刀）—— 与单物体的口径一致。

### 8.3 每刀限时：计时状态机

`core/cutTimer.ts` 是一个纯状态机（core 不碰计时器）：

```
startCutTimer(limitMs) → { limitMs, elapsedMs, running, expired }
advanceCutTimer(state, deltaMs)   // 渲染层每帧喂 dtMs
cancelCutTimer(state)             // 抬手 / 误触 / 换关
```

- **计时起点** = `beginStroke`（手指按下 / 第一笔采样）—— 与现有挥刀起点同口径；
- **到点** = 该刀判失败：−1 刀 → 失败面板 → 3 秒倒计时 → 撤销剑 / 再切一刀
  （与「切错」走同一条失败流程，只是事件里带 `reason: 'timeout'`）；
- **不冻结形状动画**：core 不碰任何变换状态，渲染层照常动画 ——
  冻结会让「玩家看到的形状」与「参与判定的形状」错相位，比掉帧更糟。

**误触中途抬手的处理（本期的取舍）**：误触（点数太少 / 太短 / 没划到）
在 ADR-0003 的口径里就是「不出刀不耗刀」—— 防误触机制本来就**原谅**手指的意外。
如果误触还按限时惩罚，等于「已经原谅的动作再罚一次」，而且玩家根本没机会瞄准。
所以：**抬手（无论成型与否）就结束这一刀的计时；误触 → 不耗刀、计时作废、
下一刀重新给满时限**。但如果玩家**把手指按在屏幕上超过时限**（哪怕没划到物体），
计时照样到点 —— 「按住不放地犹豫」正是限时机制要压缩的行为。

### 8.4 数据驱动与可解性

- 40 关全在 `data/levels.json`（`chapters` + 形状 + 洞 + 机制 + 限时 + 多物体 + 主题）；
  `data/levels.schema.json` 同步扩展（形状含洞、机制含限时 / 多物体 / 变形）。
- **逐关可解性验证**（不是「写完数据就信」）：每一关都用**真实判定代码**
  验证「对称轴那一刀严格 === 50」；浮动关验 t=T/4、旋转关验转满一圈、
  变形关验最大幅度相位；双切关额外验「**同一条直线**同时把所有物体切到 50%」。
- **无尽模式**（`core/endless.ts`）：从已解锁形状集抽形状 + 随机机制参数，
  **种子可注入**（同种子 → 同一关，可重放 / 可测）。可解性是**构造保证**：
  生成器用真实判定代码算出形状的竖直 / 水平中轴比例，据此决定布局
  （左右排 → 共用水平线；上下叠 → 共用竖直线），加洞后再验一次，验不过就不要这个洞。
  纪录走 `core/progress.ts` 的存储适配器（`ENDLESS_KEY`），**不计星数、不解锁**。

### 8.5 渲染侧怎么消费（阶段 2 C2-render，2026-12-22 补）

> 第八章 8.1~8.4 是 core 侧的口径；这一节记**渲染层**把 C2 的新机制画出来的关键决定。

#### 多形状（一刀双切）渲染

- 一局 1~3 个物体，**每个物体一个容器**（多边形 + emoji 贴纸 + 可切区提示），
  按 `session.objects[i]` 逐个建 / 更新 —— 不再只有第 0 个物体。
- 每个物体自己的 `basePolygon / baseContours / box / motion`，自己的变换，
  自己的 emoji（锚点 = 各自多边形的视觉重心）。
- 切割分离动画**逐个物体**做（`playSplitAnimation` 遍历 `result.objects[]`）：
  每个物体各自判「哪一半掉落」、各自爆汁、各自带洞；动画结束统一 `commitCut`。
- 失败面板逐物体展示：
  「第一个 50% ✓ · 第二个 43%（偏 7%）」—— 数据来自 `StrokeEvaluation.objects[]`
  （core 的整刀比例取最差那个物体，渲染层把每个都摊开给玩家看）。

#### 洞的画法：**不是** nonzero 缠绕，是 Pixi 的 `cut()`

查证过 PixiJS v8 的实现（`ShapePath` / `buildContextBatches`）：
同一个 `fill()` 里的多个 `poly()` 是**各自独立的图元**，会被填成同色 ——
**没有**「外环 + 反绕洞 → nonzero 挖空」这回事。真挖空要走 Pixi 的官方挖洞 API：

```ts
g.poly(外环顶点, true);
g.fill({ color });      // 先填外环
g.poly(洞顶点, true);
g.cut();                // 把这条路径登记成上面那个 fill 的洞
```

- **洞的绕向**由 core 保证（`shapeContours` 统一给反绕向），渲染层**不自己 reverse** ——
  这条纪律不变；只是 Pixi 的 earcut 挖洞靠「洞在外环内部」而不是靠绕向数。
- **未切开的形状**：core 在解析期保证洞严格在外环内部（不与外环相交）
  → 全部走 `cut()`，真挖空（洞里露出关卡背景）。
- **被切线劈开的洞**：那一瓣的平边正好压在切割线（= 外环边界）上，
  `cut()` 的 earcut 挖洞会失败 —— 渲染层判「洞是否严格在轮廓内部」
  （顶点都在里面且不落在边界上），不严格就**用关卡背景色填洞**：
  背景是纯色，视觉与挖空等价。
- 每个洞再描一圈边（同外环的 2px 半透明黑）—— 洞的内边缘有线，
  「这是个环」一眼看出来。
- 镂空形状**不放 emoji 贴纸**：贴纸的锚点（视觉重心）正好落在洞里，会把环盖没。

#### 同相位三件套在**多物体**下的应用

```
每帧（渲染层主循环）：
  t = 动画时钟（毫秒；只有一个，换关 / 重开归零）
  for 每个物体 i:
    tr[i] = core 的 motionTransformAt(session.motions[i], t)   ← 各物体各自的机制
  session.setShapeTransforms(tr[])                             ← 判定侧
  渲染 = session.cutContours[i]                                 ← core 用同一份 tr 变换出的轮廓
```

- `session.motions[i]` 已解析好「物体自己的 motion 覆盖关卡级 motion」；
- 渲染直接取 `session.cutContours[i]` —— 那就是判定的那一份几何（同一份 tr、
  同一套 `transformContours`），「显示 = 判定」由构造保证，不靠约定；
- **变形（deform）**的 scaleX/scaleY 也在同一份 tr 里：形状绕包围盒中心做平滑正弦
  缩放（果冻呼吸，不是逐顶点乱抖）；emoji 贴纸的位置用 `transformPolygon` 变换、
  缩放跟 tr 走 → 跟着形状一起呼吸，不会掉队。

#### 每刀限时的驱动

- core 的 `advanceCutTimer(dtMs)` 由渲染层**每帧**喂，与机制动画**同一个 dtMs** ——
  计时与形状动画共用同一份帧时钟，到点不会与画面错拍；
- HUD 只读 core 的剩余秒数（`cutTimerRemainingSeconds`），**自己不计时**；
- 顶栏正中一个药丸位（左关卡名 / 右刀数，互不重叠）；剩 ≤2 秒变红 + 脉动
  （参数 `FEEL.timer`）；
- 到点：core 发 `game:cut-timeout`，失败面板显示「超时」并跳过「最佳差多少 %」的记账
  （渲染层按 `reason === 'timeout'` 跳过 `recordCut` —— core 给的 ratio=0 不是真实比例）；
- 超时用**独立的紫色情绪档**（`FEEL.timeout`，渲染层常量 —— core 的四档红橙黄不动）。

#### 无尽模式（渲染侧）

- 入口在主菜单（坐标见 PRD 6.8），开放条件走 core 的进度判定；
- 关卡生成调 core 的 `generateEndlessLevel`（种子 / 形状池 / 局数），
  界面只展示「局数 / 种子 / 摘要 / 最佳纪录 / 累计出刀」与三个按钮；
- 纪录走 core 的无尽存档（`ENDLESS_KEY`，与关卡进度分开）；
  换关用 `host.startEndless`（不进关卡进度、不计星数、不解锁）。

## 九、阶段 2 C3 的设计要点（成就 / 完美连击 / 高光，2026-12-22）

### 9.1 core 侧：数据位与纯函数（`core/achievements.ts`）

- **成就定义数据驱动**：`data/achievements.json`（+ `achievements.schema.json`），
  8 条定义（id / 名称 / 描述 / 图标 / goal / 声明式条件），`parseAchievementsFile`
  解析期校验（风格同 `core/levels.ts`：脏数据直接拒）；
- **判定纯函数**：`aggregateStats({ progress, endless, levels, achievements })`
  一次性聚合（总出刀 / 通关 / 星数 / 一刀命中的关数 / 全清的大关数 / 旗标），
  `evaluateAchievements(defs, stats, store, now)` 按 `stat ≥ n` / `flag` 判定，
  幂等（已解锁不重复发）；**判定不重复扫关卡数据** —— 扫的活全在 aggregateStats；
- **完美连击状态机**（纯转移函数）：`achOnPerfectClear` / `achOnCutFailed` /
  `achOnLevelCleared` / `comboConsumeBonus`。关卡 / 无尽各自计数、跨关保留、
  失手打断、达 `rewardEvery`（data，默认 3）的倍数发 +1 刀（pending 上限 `bonusCap`）；
- **存档**：独立键 `cut-half.achievements.v1`（解锁 map + 连击 + 事件计数 + 旗标），
  `load/saveAchievementStore` 与 progress 同一套防御（损坏 / 字段类型不对 → 零值回退）。

### 9.2 core 侧：既有文件的三处小改（行为兼容）

- `core/progress.ts`：`LevelProgress` 新增**可选**字段 `closestHitPct`
  （「先差一点、随后制胜」的局里，制胜前失败刀的最小差距）；
  `recordClear` 追加可选参数 `runClosestDiffPct`。**可选**是刻意的：
  旧存档没有该字段（读取按无记录处理）、老调用不传参则字段不出现 ——
  既有单测的 `toEqual` 字面量（如 progress.test.ts 的整关断言）不受影响；
- `core/GameSession.ts`：`GameSessionOptions.knifeBonus`（连击奖励刀，
  `createKnifeState(initial + bonus)`，重开不没收；`levelConfig.initialKnives`
  保持基础值 → 星级口径不被奖励污染）；`_cutsThisRun` 计数 → 一刀命中时
  （本局第一刀就中）发 `game:perfect-cut`（**先于** `game:level-cleared` 发，
  通关面板读连击数时已是最新）；每刀发中性埋点 `analytics:cut`
  （levelId / ratio / reason / knivesRemaining / stars）；
- `core/events.ts`：登记 `game:perfect-cut` / `game:achievement-unlocked` /
  `analytics:cut`（legacy D002：每个事件都进字典）。

### 9.3 宿主层接线（`render/levelHost.ts`）

- `LevelApp` 载入成就存档；对每个 session 订阅 `cut-result` / `perfect-cut` /
  `level-cleared` / `item:used` / `restarted`，把事件喂给 core 的纯转移函数：
  - 失手 → `achOnCutFailed`（连败 +1、对应模式连击打断）；超时同样算失手；
  - 一刀命中 → `achOnPerfectClear`；通关 → `achOnLevelCleared`
    （韧性旗标 / 素手连击 / 险胜计数 / `recordClear` 带本局最险差距）；
  - 每次变更后 `evaluateAndSave` + 新解锁发 `game:achievement-unlocked`；
- **奖励发放路径**：`startLevelWithComboBonus`（消费 pending → `new GameSession(level, { knifeBonus })`），
  只挂在通关面板「下一关 / 下一章」上；`startLevel`（菜单 / 选关 / 测试钩子）
  **不消费** —— 既有 e2e 的刀数断言（FAIL-02 / DUAL-01 / OVER-03）因此全部不动；
- `LevelHost` 接口新增 `getAchievements()` / `startLevelWithComboBonus()`（可选方法，
  旧入口没有也能跑）。

### 9.4 渲染侧（`render/GameRenderer.ts` + `render/Achievements.ts`）

- **成就面板**：独立场景（`achievementsLayer`），主菜单「成就」入口
  （设计稿 210,1168,300,76 —— 四个既有入口坐标一个字不动）；
  8 行（icon / 名称 / 描述 / 状态行），已解锁亮色 + 日期、未解锁灰显 + 进度，
  数据全部来自 `host.getAchievements()`（渲染层零判定）；
- **连击 HUD**：`game:perfect-cut` 事件 → 读 core 存档刷新（N ≥ 2 才显示）；
  失手 → 静默隐藏；奖励开局 → 刀数 HUD 下一次性「连击奖励 +1 刀」；
- **成就 toast**：`game:achievement-unlocked` → 顶部一次性（点击忽略 / 7 秒自动消失）；
  **tweener 被清的路径**（重开 / 换关 / 撤销）都显式收掉，防「淡出回调被清导致常驻」；
- **高光**：险刀（0 < diff ≤ `nearMissPct`）在 `playSplitAnimation` 里**判定前**就
  识别（endStroke 的 result.ratio 已知）→ 分离动画时长 ×2.2（同一份物理，更长的
  墙钟时间）+ `shapeLayer` 绕切割区中心放大 1.45×（`clearShapePieces` /
  `restoreObject` 复位）+ 金色横幅压在结算面板之上；命中刀的通关面板高光行
  「🎯 完美命中 · 差 0%」（连击 ≥2 附连击数）；
- **分享文案**：`platform/tt-share.ts` 的 `formatShareTitle` 扩展为
  险刀（未通关局）> 连击 ≥2 > 常规，模板进 `data/game.json` 的 `share` 段；
  tt 入口只注入 getter（`comboCount` / `highlightDiffThisRun`），分享机制一字未动；
  浏览器端通关面板「复制战绩」（`navigator.clipboard`，失败静默）。

### 9.5 测试

- 单测：`core/__tests__/achievements.test.ts`（49 条：解析 / 连击状态机 / 聚合 /
  判定幂等 / 持久化回退 / 事件转移 / closestHitPct 迁移 / GameSession 新事件与奖励刀）
  + `platform/__tests__/tt-share.c3.test.ts`（7 条文案优先级）；既有 406 条一字未动；
- e2e：追加 CMB-01~04 / HL-01~03 / ACH-01~04（12 条，mouse + touch 双轮全过）；
  既有 40 条的编号与断言一字未改。HL-02 的「差 1%」刀路是手工算的整数几何
  （mvp-rect-01 的 y=527 → 上侧 147/300 = 49%），详见 e2e 清单的说明。

## 十、阶段 2 QA 的口径澄清与验收辅助（2026-12-22）

### 10.1 星级口径：core 算一次，渲染层与存档读同一份

第三轮真人试玩撞到一条自相矛盾的显示：**「首刀即中 · 差 0%」却只给 2 星**。
查下来是两处口径打架：

| 位置 | 原来怎么算 | 问题 |
|------|-----------|------|
| 通关面板（`render/GameRenderer.ts`） | `starsForClear(本局刀数, session.knives.cap)` | `cap` 是**会变**的刀数上限（连击奖励 +1、「再切一刀」道具）→ 刻度被撑大，面板能显示 3 星而存档只有 2 星 |
| 关卡存档（`render/levelHost.ts`） | `recordClear(..., 本局刀数, level.initialKnives)` | 宿主层**自己数刀**（数的是「切了几次」），撤销剑撤销掉的那一刀仍然算数 |

修正后的最终口径（ADR-0004 §一 · PRD 4.3）：

- **有效出刀数** = 本局实际出的刀 − 撤销剑撤销掉的刀
  （撤销 = 那一刀没出过：刀已经还回去了；倒计时到点的**自动撤销**同理）；
- 星级 = `starsForClear(有效出刀数, 关卡基础刀数)`：
  **一刀命中 3 星 / 两刀 2 星 / 三刀 1 星**，超过三刀保底 1 星；
- 刻度用**基础刀数**（`levelConfig.initialKnives`，40 关恒为 3）：
  连击奖励刀与「再切一刀」只是余量，**不进刻度**；
- **重玩取历史最高**（存档取 `max(历史星级, 本局星级)`）；
- 权威值由 core 在 `game:level-cleared` 事件里给出（`cuts` / `stars`），
  渲染层直接显示、宿主层直接存档 —— **两边不再各算各的**；
- 「首刀即中」徽标 / 完美连击（`game:perfect-cut`）/ 「🎯 首刀即中」成就
  （`stars === 3`）现在**同源**（都是有效出刀数 = 1）。

### 10.2 验收辅助：调试 URL 参数

三条盲区机器跑不到，只能靠人眼看：高光节奏、成就面板全貌、选关界面全貌。
于是加了这几个 URL 参数（实现见 `core/debug.ts` + `src/main.ts`）：

| 参数 | 效果 | 人工验收路径 |
|------|------|-------------|
| `?endless=1` | 跳过「通关全部关卡」的开放条件，直接进无尽场景（既有入口） | 开页面 → 直接进无尽场景 → 「开始这一局」→ 试玩 → 「换一局」看种子变化 |
| `?debug=nearmiss` | 进第 1 关自动打一刀 **49%**（差 1%） | 开页面 → 看**慢放（×2.2）/ 特写（×1.45）/ 金色横幅**的节奏 → 失败面板写「49%」 |
| `?debug=achievements` | 8 个成就全部解锁 | 开页面 → 主菜单「成就」看面板 8/8 + 解锁日期；顶部 toast 逐个弹（1.2s 一个） |
| `?debug=unlock-all` | 40 关全部标记通关 + 三星 | 开页面 → 「选关」看 40 格全亮（★★★ / 已通关）+ 无尽入口变成可点 |

安全边界（生产构建里同样可用，因为它们**无副作用**）：

1. 带 `?debug=` 时，关卡进度 / 无尽纪录 / 成就存档全部走**独立命名空间**
   （`cut-half.dbg.progress.v1` / `cut-half.dbg.achievements.v1` …），
   **真实存档键（`cut-half.progress.v1` …）一个字节都不动**；
2. 「全成就解锁 / 全关卡通关」是**内存里的视图叠加**（`withAllAchievementsUnlocked` /
   `withAllLevelsCleared`），不落盘；
3. 没有 `import.meta.env.DEV` 之类的门槛 —— 上两条保证了它不会污染真实进度。

### 10.3 误触阈值的现状与风险（只评估，不改代码）

`core/stroke.ts` 的 `STROKE_DEFAULTS`（全部可配，默认值在这里）：

| 阈值 | 当前值 | 判定的时机 |
|------|-------|------------|
| `minPoints` | **3** 个采样点 | 去噪之后点数 < 3 → `misfire`（too-few-points） |
| `minLength` | **24** 设计稿像素 | 去噪之后折线总长 < 24 → `misfire`（too-short） |
| `denoiseDistance` | **4** 设计稿像素 | 离上一个保留点 < 4px 的采样直接丢弃（橡皮筋去噪） |

判定顺序（`core/CutValidator.ts`）：去噪 → 点数 → 长度 → **刀路必须划到物体**
（没划到 = `miss`，同样不出刀）。

**风险**：浏览器端只收**普通 `pointermove` 事件**（`platform/browser.ts`，
没用 `getCoalescedEvents()`），采样密度取决于系统上报频率与手势速度 ——
**快速划一下可能只攒到 2 个有效采样点**，于是被判 `misfire`（点数不足），
表现为「划了没反应」。代价是**零惩罚**（不出刀、不耗刀、不记进度，
`levelHost` 只在真的切出结果时才记成绩），但玩家的第一印象是「手感不跟手」。

**人工验证方法**（不改阈值的前提下先摸清风险有多大）：

1. 桌面 Chrome 开 `?level=mvp-rect-01`，在物体中轴上做**快速划一下**（约 100ms 内划过），
   重复 20 次；看物体是否分离、刀数 HUD 是否从 3/3 掉下来；
   - 分离且刀数不变 = 正常；不分离且刀数不变 = 被判误触（点数/长度不足）；
2. 再做**慢速拖动**（约 300ms 以上）重复 20 次作对照 —— 慢速应当 100% 出刀；
3. 手机真机同样各试 20 次（tt 端走 `tt.onTouchMove`，采样密度与浏览器不同）；
4. 记录被误触的次数与手势速度的粗略区间，写进验收结论；
   若误触率不可接受，**再单独立项**讨论（可选方向：浏览器端改用
   `getCoalescedEvents()` 补齐子帧采样 / 对相邻采样做线性插值补点 /
   放宽 `minPoints`），**本轮不动阈值**。

---

## 十一、PWA 与离线（阶段 2 平台线，2026-12-23）

> 决策与完整参数表见 [ADR-0007](adr/0007-平台能力-pwa可安装化与itch分发.md)；这一节只记技术方案侧的链路与口径。全部实现落在 `scripts/gen-pwa.mjs` 与 `index.html`，`core/` / `render/` / `platform/` 一行未动。

### 11.1 生成链

```
npm run build
  = tsc --noEmit → vite build → postbuild：node scripts/gen-pwa.mjs
（prebuild：node scripts/gen-audio.mjs 先合成音频）
```

`gen-pwa.mjs` 在 `dist/` 里追加四件：图标 ×4（`icons/`，现画 PNG）、`manifest.webmanifest`、`sw.js`（**生成产物，不要手改**；改行为 = 改 `gen-pwa.mjs` 模板再 build）、以及把 `index.html` 的 `__SW_VERSION__` 占位符换成构建版本号。**全部相对路径（`./`）**：GitHub Pages 子路径 `/cut-half/` 与 itch 包根（路径不定）共用同一份产物 —— 绝对路径必然在其中一处 404。

### 11.2 缓存策略与版本化

- **版本号 = 内容指纹**：遍历 `dist/` 全部产物（除 `sw.js` 自身），对「文件名 + 文件内容」连乘 sha256 取前 12 位 → **内容一变版本必变**（`gen-pwa.mjs:270-278`）。
- **缓存名带版本号**：`cut-half-<VERSION>` —— 每次发布都是一个全新缓存；activate 时删掉**除当前版本以外的全部缓存**（旧 chunk / 旧 html 物理消失）。
- **注册 URL 带版本号**：`./sw.js?v=<VERSION>`（`index.html:70-77`）→ 每次发布都是新 SW URL，浏览器必定重新取脚本并重装，**不赌 SW 脚本的 24 小时更新节流**。
- **请求分流**（`gen-pwa.mjs:357-400`，仅同源 GET）：
  - **HTML（导航请求）network-first**：联网时永远拿新版入口（入口里带着新版本号与新 chunk 名），断网才回落缓存 —— 入口是唯一不带哈希名的资源，不能 cache-first，否则玩家停在旧入口引用旧 chunk → 404（「发新版却卡旧 bundle」的故障模型，详见 ADR-0007 §四）；
  - **带哈希的 `assets/` / `audio/` 及图标等 cache-first**：命中即用（快 + 离线可用），未命中走网络并写回当前版本缓存。
- **install 预缓存**：入口 / manifest / 图标 / assets / audio / favicon 逐个 `cache.add`（带 `cache: 'reload'` 绕开 HTTP 缓存），**单个失败只告警不炸安装**。
- **注册失败全 catch**（`index.html:73-77`）：非安全上下文 / 不支持的浏览器下没有 SW 也照样能玩，只是不离线。

### 11.3 更新与激活流程

```
玩家打开页面（联网）
  → html network-first 拿到新 index.html → 注册 ./sw.js?v=新版本（新 URL 必重装）
  → install：预缓存 + skipWaiting()（不等旧 SW 退役）
  → activate：删光旧版本缓存 + clients.claim() + postMessage(SW_UPDATED)
  → 页面：只有「之前已有 controller」（= 更新而非首装）时 controllerchange → reload 一次
```

端到端证据：e2e 的 `pwa` 轮（PWA-01~05，独立源 + 全新 profile），其中 PWA-05a（缓存里没有服务器已删文件）/ PWA-05b（模拟发布后旧缓存被清光）就是「旧 chunk 必失效」的直接断言。

### 11.4 离线可玩范围

预缓存清单 = **当前版本的完整同源产物**（入口 / manifest / 图标 / 全部哈希资源 / 音频 / favicon）→ 断网状态下可以打开、进游戏、真实切刀（PWA-04：断网 reload 后 `ignoreCache` 绕过 HTTP 缓存，切一刀 `ratio === 50` 命中）。范围之外：没有任何外链依赖（`pack:itch` 硬校验），所以"离线"没有隐藏缺口；存档本来就在本地（localStorage）。iOS 侧的兜底（apple-touch-icon、meta、`env(safe-area-inset-bottom)`）见 ADR-0007 §五。

## 十二、itch.io 分发（阶段 2 平台线，2026-12-23）

> 决策记录见 [ADR-0007](adr/0007-平台能力-pwa可安装化与itch分发.md) §六；打包操作提示与实测证据见 [docs/qa/itch-pack.md](qa/itch-pack.md)。

- **打包脚本**：`npm run pack:itch`（`scripts/pack-itch.mjs`）= `npm run build` + 产物自洽校验 + 打 zip + 解包冒烟；`--no-build` 用现成 `dist/`，`--no-smoke` 跳过冒烟。产物：`dist-itch.zip`（QA 实测 24 个文件 / ≈742 KB）+ `dist-itch.manifest.json`（逐文件字节数清单）。与 TapTap 包（`pack-tt.mjs`）完全独立。
- **相对路径约定**：包内 index.html 在根，所有资源引用 `./…`；**硬校验**（不过即失败）：index.html 与 `assets/*.js` 无绝对路径、无外链、PWA 三件套（manifest / sw.js / 四图标）齐全、无调试 / 探针文件（文件名含 probe / debug、`.map`）。
- **可复现**：zip 时间戳字段写死，同样输入产出同样字节（脚本自带最小 zip 写 / 读器，不依赖外部工具）。
- **冒烟验证方式**：自带 zip 读器解到临时目录（顺带证明 zip 没坏）→ 对**解包目录**起静态服务（不是伺服 `dist/`）→ 无头 Chrome（390×844）等 `cutHalf.renderer` 就绪 → **真实指针点「开始游戏」** → 断言 `scene: menu → game` 且 `status === "playing"`；失败即退出码非 0（打包失败 = 门禁失败）。
- itch 托管域名是 https（安全上下文）→ **itch 上的 SW / 安装 / 离线同样可用**；托管路径每次上传可能变，由全相对路径约定覆盖。

## 十三、贴图挂点（阶段 2 美术方向变更的准备线，2026-12-23）

> 主人拍板：切割物体要从「纯色卡片 + emoji」换成**实物感贴图**（水果忍者式：水果 / 食物 / 日常物被切开）。
> 美术素材由**美术 bot**产出；这条线**只做接口挂点，不产出任何美术素材**。

### 13.1 为什么要先做挂点

美术素材到位那天才改渲染 = 玩法代码与素材同时动 = 回归风险叠在一起。所以这条线先把
「贴图怎么进、怎么摆、怎么切、怎么降级」定死，**渲染层一个形状 id 都不写死**：
素材到不到位，玩法表现都不变。

### 13.2 清单：`data/textures.json`（数据驱动）

```json
{
  "base": "textures/",
  "atlases": {
    "fruits": { "sheet": "fruits.png", "frames": { "orange": { "x": 0, "y": 0, "w": 128, "h": 128 } } }
  },
  "textures": {
    "emoji:🍊":         { "file": "orange.png" },
    "shape:circle":     { "atlas": "fruits", "frame": "lemon" },
    "level:mvp-rect-01": { "file": "orange.png", "scale": 1, "fit": "cover" }
  }
}
```

- **形状 id 的优先级**（先具体后通用，集中在 `render/textures.ts: textureKeyCandidates` 一个函数里）：
  `level:<关卡id>#<物体序号>` → `level:<关卡id>` → `emoji:<形状 emoji>` → `shape:<形状类型>` → `*`。
- **图集**：一张图 + 帧矩形（清单自带帧表，不依赖打包器的私有格式）。
- **贴合方式**：`fit` 默认 `cover`（贴图铺满形状包围盒）；`scale` 是额外缩放。
- 运行时按相对路径 `data/textures.json` 拉清单（构建时由 `scripts/gen-textures.mjs --manifest` 复制进 `dist/data/`）。

> ⚠️ **待对齐（2026-12-23）**：键名、图集约定与文件命名以美术官的 `docs/art/README.md` 为准
> （README 还没到位）。上面这套是本线的**临时约定** —— 因为键的解析只在一个函数里，
> README 到位后**改那一处**即可整体对齐，渲染层别处不认任何形状 id。

### 13.3 加载与降级纪律（**加载失败绝不阻断游戏**）

- 拉清单 / 预载贴图用 **Pixi Assets**（`Assets.load`），按 URL 去重后并发预载；**预载不阻塞启动**
  —— 游戏先跑起来，贴图到位后再把物体切到贴图模式。
- 清单拉不到 / 解析不出条目 / 贴图 404 / 容器不支持位图（tt 容器 `createImage` 直接抛）
  → 一律**静默降级**为现有的「纯色 + emoji」模式；单个文件失败只影响引用它的那些物体。
- **出厂清单为空** → 全部走现有模式，**行为与现在逐字节一致**（这是本线的默认口径）。

### 13.4 渲染：双模式 + 判定轮廓同源

- **纯色模式**（默认）：多边形填充 + 洞 + 描边 + emoji 贴纸 —— 与贴图线之前**逐字节一致**。
- **贴图模式**：贴图精灵按形状几何摆放（位置 / 旋转 / 缩放），用**判定多边形**做遮罩
  （Pixi 模板遮罩）；多边形只保留描边；不再贴 emoji（贴图本身就是这个物体的「脸」）。
- **摆放与遮罩都不另算一套几何**：
  - 摆放用 `session.objects[i].box`（core 的形状包围盒）；
  - 遮罩用 `session.cutContours[i]`（core 用**同一份 tr** 变换出来的那份轮廓）；
  - 机制变换一律走 core 的 `transformPolygon` —— **与判定同相位**的纪律不变。
- **两半怎么切**：两半各放**同一张贴图**，用各自那半的判定轮廓做遮罩 ——
  于是「一个果子被切成两半」，两半显示的是同一张图上对应的位置（不是各贴一张图）。
  掉落 / 果冻 / 爆汁动画沿用现有实现（碎块容器绕质心做变换，贴图与遮罩同在其中）。
- **洞的口径**：与纯色模式同源（Pixi 的 `cut()`，不是 nonzero 缠绕）；
  贴图模式下「洞被切线劈开、挖不动」的那一小块会被贴图盖住 —— 只在镂空形状被切开的一瞬间出现。

### 13.5 美术官需要按什么格式交付

| 项 | 约定 | 状态 |
|---|---|---|
| 贴图文件 | PNG，放在 `public/textures/`（构建后落 `dist/textures/`）；矩形 1:1 方形，透明底 | **待 README 确认** |
| 图集 | 一张图 + 帧矩形（帧表写在清单的 `atlases` 里） | **待 README 确认** |
| 清单 | `data/textures.json`：形状 id → `{file}` 或 `{atlas, frame}` | **待 README 确认** |
| 形状 id | `level:` / `emoji:` / `shape:` 三档优先级 | **待 README 确认** |
| 判定轮廓 | **不用美术出** —— 轮廓与包围盒一律取 core 的判定几何（`objects.json` 的判定轮廓字段与之同源） | 已对齐 |

### 13.6 测试

- 单测（`render/__tests__/textures.test.ts`）：清单解析、坏条目丢弃、形状 id 优先级、缺文件降级、贴合缩放。
- e2e（`scripts/e2e-menu-click.mjs` 的 `texture` 轮，编号 TEX-01~03）：
  TEX-01 有贴图时进游戏且物体走贴图模式；TEX-02 贴图模式下切一刀判定照常（切中 50% → 通关面板）；
  TEX-03 贴图缺文件时静默降级为纯色 + emoji 且游戏照常能玩。
  这一轮临时改 `dist/` 里的清单与测试贴图（跑完还原），测的是**真实链路**（清单 → 预载 → 精灵 → 遮罩 → 切开两半）。
- 测试贴图是 `scripts/gen-textures.mjs` **纯代码画**的小 PNG（不入 git，不是美术素材）。

---

*本文件是提案，不是决定。等主人在 item 上回复后，把选定方案写进本文件顶部并追加一条 ADR。*

