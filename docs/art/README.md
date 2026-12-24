# 美术素材 · 可切物精灵（阶段 2 · 美术线）

> 切割对象从「纯色卡片 + emoji」换成**实物感贴图**（水果忍者式）。
> 本目录是素材与规范的**唯一权威**：命名、清单格式、形状 id 映射都以这里为准；
> 渲染层的键解析集中在 `render/textures.ts` 的 `textureKeyCandidates()` 一个函数里，
> 两边已经对齐（键名、优先级、字段名完全按那边的真实代码写，没有自造字段）。

---

## 0. 快速看图

| 文件 | 内容 |
|---|---|
| `contact-sheet.jpg` | 26 张 PNG 的原样联络表（透明底精灵本体） |
| `preview-sheet.jpg` | **运行效果模拟**：按渲染层的算法（cover + scale + 判定轮廓遮罩 + 挖洞）把贴图贴到形状上 —— 游戏里真正会看到的样子 |

两张图都可重新生成：`python3 scripts/gen-textures.py --contact --preview`。

---

## 1. 素材清单

目录：`public/textures/`（vite 构建后原样落到 `dist/textures/`）。
每张都是 **512×512 RGBA 透明底 PNG**，物体居中、四周约 4% 均匀留白，单文件 ≤200KB。
全部由 `scripts/gen-textures.py` **纯程序化绘制**（Pillow + numpy），**零第三方素材**
（无网图 / 图库 / AI 图站 / emoji 字体渲染 —— emoji 只作为清单里的**键名**出现，不会画进贴图）。

| 贴图 id | emoji 键 | 形状类型 | 形状包围盒（设计稿） | 当前覆盖 | 文件体积 |
|---|---|---|---|---|---|
| `watermelon.png` | `emoji:🍉` | circle | 320×320 | 4 关 | 128 KB |
| `toast.png` | `emoji:🍞` | rect（扁） | 460×300 | 1 关 | 127 KB |
| `strawberry.png` | `emoji:🍓` | heart | 320×320 | 5 关 | 117 KB |
| `banana.png` | `emoji:🍌` | crescent | 360×320 | 3 关 | 72 KB |
| `pumpkin.png` | `emoji:🎃` | gourd | 320×320 | 1 关 | 79 KB |
| `donut.png` | `emoji:🍩` | circle（中间有洞） | 320×320 | 9 关 | 166 KB |
| `waffle.png` | `emoji:🧇` | square | 240×240 | 6 关 | 137 KB |
| `window.png` | `emoji:🪟` | square（中间镂空） | 320×320 | 3 关 | 113 KB |
| `honey.png` | `emoji:🍯` | hexagon | 320×320 | 4 关 | 117 KB |
| `house.png` | `emoji:🏠` | pentagon | 320×320 | 2 关 | 98 KB |
| `cucumber.png` | `emoji:🥒` | rect（高） | 360×460 | 1 关 | 179 KB |
| `pancake.png` | `emoji:🥞` | rect（扁） | 500×220 | 1 关 | 63 KB |
| `pizza.png` | `emoji:🍕` | triangle | 340×300 | 1 关 | 82 KB |
| `cake.png` | `emoji:🍰` | trapezoid | 340×300 | 1 关 | 109 KB |
| `icecream.png` | `emoji:🍦` | triangle（倒） | 320×320 | 1 关 | 92 KB |
| `dumbbell.png` | `emoji:🏋️` | dumbbell | 320×160 | 1 关 | 79 KB |
| `plank.png` | `emoji:🪜` | notch | 340×300 | 1 关 | 149 KB |
| `apple.png` | `emoji:🍎` | circle | 320×320 | 备用 | 122 KB |
| `lemon.png` | `emoji:🍋` | ellipse | 360×260 | 备用 | 173 KB |
| `grapes.png` | `emoji:🍇` | circle | 320×380 | 备用 | 90 KB |
| `pineapple.png` | `emoji:🍍` | ellipse | 300×420 | 备用 | 103 KB |
| `carrot.png` | `emoji:🥕` | ellipse | 280×420 | 备用 | 89 KB |
| `kiwi.png` | `emoji:🥝` | ellipse | 320×320 | 备用 | 161 KB |
| `peach.png` | `emoji:🍑` | circle | 320×320 | 备用 | 176 KB |
| `orange.png` | `emoji:🍊` | circle | 320×320 | 备用 | 98 KB |
| `chili.png` | `emoji:🌶️` | ellipse | 260×400 | 备用 | 50 KB |

共 26 张，合计约 3.0 MB。前 17 张覆盖**当前 `data/levels.json` 里出现的全部 17 种
emoji → 40 关的所有切割物体全部换成贴图**；后 9 张是备用水果（内容线将来加
`🍎🍋🍇🍍🥕🥝🍑🍊🌶️` 的关卡即刻生效，不用再出图）。

> **阶段 3 画法口径（2026-12-25，A′ 方案）**：**形状一个字不改**，物件身份随形状走 ——
> 9 个几何感最强的关卡换成与形状同形的物件（矩形 → 🍞 吐司、正方形 → 🧇 华夫饼，
> 六个方形关共用一张 `waffle.png`），其余 8 张判读失败/偏弱的贴图重画。硬要求：
> **整块贴图 = 物件本体，物件外轮廓 = 判定轮廓边缘**；不留底板、不做居中图标式构图、
> 不画描边面板、不用横向/纵向色带；每张至少 3 个一眼可辨特征；单一左上光源、
> 扁平插画 + 轻微体积感，风格基准 = 已过审的 `ch1-05-circle` 西瓜切面。
> `🍊` 橙子不再挂矩形关卡（橙子天生圆，塞进矩形 = 单色几何块），改为自由造型备用素材。

### 观感口径（TapTap 驳回第一条的直接对策）

- **不是拼贴**：每个物体本身就是一个完整成品 —— 球面明暗（高度场 → 法线 → 漫反射 +
  高光 + 边缘遮蔽），  表面细节逐个画（西瓜深绿条纹与切面放射层次、橙子圆球的
  蒂与叶、草莓籽与绿萼、香蕉深色两端果端 + 果柄桩 + 糖斑、南瓜纵棱 + 粗瓜蒂 + 绿叶、菠萝菱形鳞片与叶冠、
  胡萝卜根纹、葡萄半透明果粒与果霜、黄瓜圆柱明暗 + 不规则纵纹 + 麻点凸起 + 锥形瓜蒂与叶、松饼分层 + 黄油 + 糖浆、
  吐司金黄面包体 + 焦斑 + 可见气孔 + 焦糖脆边、华夫饼圆角方坑 + 琥珀糖浆 + 黄油、木窗框四格暖光 + 十字棂 + 窗台 …）。
- **统一光向**：左上主光（`LIGHT = (-0.52, -0.60, 0.61)`）+ 右下暖环境反射 +
  左上冷补光，26 张共用同一套着色函数 `shade()`。
- **统一质感语言**：同一套柔和写实渲染（无描边、无卡通高光），同一组暖色基调。
- **接触阴影**：PNG 底部带一层很淡的柔和阴影（贴地、半透明）。注意它**会被运行时的
  判定轮廓遮罩裁掉**（遮罩 = 形状轮廓，阴影在轮廓外），只影响素材观感不影响游戏。

---

## 2. 为什么每张图要按「形状」画（关键口径）

运行时贴图是**用形状的判定多边形做遮罩**的（`render/shapeDraw.ts` 的
`createTexturedNode`：`sprite.mask = 判定轮廓`，摆放用 `session.objects[i].box`，
遮罩用 `session.cutContours[i]` —— 判定同源）。所以：

1. 贴图的轮廓必须**盖住**判定轮廓，否则遮罩内会露出背景色缺口；
2. 贴图被遮罩裁出的**最终形状 = 判定轮廓**（所见即所判）；
3. 因此每个物体的画布轮廓 = **该形状自己的多边形**（`scripts/gen-textures.py` 里
   从 `core/shapes.ts` 逐点移植的同一套几何）：西瓜画成圆、草莓画成心、香蕉画成
   月牙、披萨画成三角、蛋糕画成梯形、蜂巢画成正六边形……关卡数据里「emoji ↔ 形状」
   本来就是一一对应的，贴图顺着这套对应走。

**留白与缩放的配合**：PNG 里物体占画布 92%（`FIT = 0.92`，四周留 8% 均匀透明边），
清单里用 `scale: 1.1` 把它补回来 —— 运行时贴图与判定轮廓**齐平且富余 ~1.2%**，
遮罩一裁边缘干净无缺口。改 `FIT` 必须同步改 `RUNTIME_SCALE`（`scale ≈ 1/FIT` 再放 2%）。

---

## 3. 命名与目录规范

```
public/textures/<id>.png     # id = 物件的英文小写短名（watermelon / orange / …）
data/textures.json           # 清单（由 gen-textures.py 生成后提交）
scripts/gen-textures.py      # 生成器（可重跑、确定性：噪声全部用固定 seed）
docs/art/README.md           # 本文档
docs/art/contact-sheet.jpg   # 素材联络表（--contact 重新生成）
docs/art/preview-sheet.jpg   # 运行效果模拟（--preview 重新生成）
```

- id 用**物件名**而不是形状名/关卡名：同一个物件可能被多关复用（🍩 出现在 9 关）。
- 禁止：中文文件名、大写、空格、`-copy` 之类后缀。
- 测试贴图（`test-*.png`，挂点线的 `scripts/gen-textures.mjs` 产物）已被
  `.gitignore` 忽略，与本目录的真素材互不干扰。

## 4. 清单格式与形状 id 映射

`data/textures.json`（构建时由 postbuild 装到 `dist/data/textures.json`）：

```json
{
  "base": "textures/",              // 贴图目录（相对页面根；构建后 dist/textures/）
  "atlases": {},                    // 本套用单文件，不用图集（见 §6）
  "textures": {
    "emoji:🍉": { "file": "watermelon.png", "fit": "cover", "scale": 1.1 }
  }
}
```

- **`file` 是相对 `base` 的文件名**（`base: "textures/"` + `file: "watermelon.png"` →
  `dist/textures/watermelon.png`）。等价写法是 `base: ""` + `file: "textures/x.png"`，
  二选一，别混用。
- 键 = 形状 id，解析优先级（`render/textures.ts` 的 `textureKeyCandidates`）：

  | 优先级 | 键 | 本套是否使用 | 用途 |
  |---|---|---|---|
  | 1 | `level:<关卡id>#<物体序号>` | 否 | 双切关逐个物体指定 |
  | 2 | `level:<关卡id>` | 否 | 整关指定 |
  | 3 | `emoji:<形状emoji>` | **是（26 条全是）** | 语义身份：🍉 = 西瓜 |
  | 4 | `shape:<形状类型>` | 否 | 几何身份兜底 |
  | 5 | `*` | 否 | 全局兜底 |

  只用 `emoji:` 一层的原因：当前关卡数据里每种 emoji 只对应一种形状（emoji ↔ 形状
  一一对应），语义键最稳、且内容线加新关卡不用改清单。
- 可选字段：`scale`（额外缩放，本套恒 1.1，见 §2）、`fit`（`cover` 铺满 / `contain`
  完整放入，本套恒 `cover`）。
- 写错的条目会被 `parseTextureSpec` **静默丢弃**；文件 404 / 容器不支持位图 /
  清单拉不到 → 一律降级回「纯色 + emoji」，不阻断游戏（挂点线已保证）。

### 映射表（emoji → 贴图 → 形状 → 关卡数）

见 §1 的表格「emoji 键 / 形状类型 / 当前覆盖」三列。emoji 字符串（含变体选择符，
如 `🏋️` = U+1F3CB U+FE0F）直接取自 `data/levels.json` 原文，生成器在跑的时候实时
读关卡数据取键，不会抄错。

## 5. 如何新增一种物体（比如加一个「桃子罐头」）

1. 在 `scripts/gen-textures.py` 里写一个 `art_peach_can(sp)`，返回
   `(albedo, height, alpha, spec_mask, shade参数)`；画布工具都在 `Sprite` 上
   （`sp.u/sp.v` 是形状包围盒的归一化坐标，`sp.px()/sp.len_px()` 换算像素）。
2. 往 `TEX_SPECS` 加一行：
   - 关卡里已经有这个 emoji → `dict(id="peach-can", art=art_peach_can, level="<关卡id>")`
     （形状与 emoji 自动从 `data/levels.json` 读）；
   - 还没有关卡 → `dict(id="peach-can", art=art_peach_can, shape=dict(type="ellipse", width=…, height=…), emoji="🥫")`（备用）。
3. `python3 scripts/gen-textures.py` —— 出图 + 重写 `data/textures.json`（清单不用手改）。
4. 自检：`--contact`（看素材本体）+ `--preview`（看运行效果）+ `npm run verify:build`。
5. 提交 PNG + 清单 + 脚本 + 本 README 的表格（表格体积列会变）。

硬约束（超了请改画法而不是放宽）：512×512、RGBA、透明底、四周均匀留白、
单文件 ≤200KB（高熵噪声最吃体积，加噪要克制）。

## 6. 图集取舍

**本套用单文件，不用图集**（`atlases: {}`）。理由：

- 26 张 × 平均 ~115KB ≈ 3.0MB，gzip 后的 JS 主包才 ~198KB —— 贴图是**懒加载资产**
  （`Assets.load` 并发预载、失败逐个降级），不进 bundle，图集省不了首屏；
- 单文件可以逐张换、逐张降级（一张 404 不影响别的）；图集 sheet 坏一处整本报废；
- 清单里 `atlas + frame` 的通路挂点线已经实现并测过（`TextureStore.textureForSpec`
  会从 sheet 上切帧），将来若要做 TapTap 包体的极限压缩，只需在 `atlases` 里给
  `sheet` 与帧矩形表 `x/y/w/h`，**渲染层一行都不用改**。

## 7. TapTap 官方驳回点 → 本线产出对照

官方驳回原文两条要点：

**① 美术完成度不足** —— 「纯色空底、切割对象单色几何块贴写实图标风格割裂、
主界面与结算界面仍是通用扁平按钮模板、按钮层次与对比度、顶栏/底部小字/主标题
无层级、动态提示遮挡」。

| 驳回子项 | 本线是否解决 | 说明 |
|---|---|---|
| 切割对象 = 单色几何块 + 贴写实图标，风格割裂 | **是（本线主责）** | 40 关所有切割对象换成程序化绘制的实物贴图：物体本身是完整成品（球面明暗 + 材质细节），不再有「色块 + emoji 贴纸」的拼贴感；清单驱动的静默降级保留了纯色路径作为兜底，不会出现两种风格混排（要么全贴图、要么退回旧观感） |
| 统一画风 / 配色 | **是（本线主责）** | 26 张共用一套光照（左上主光 + 右下环境反射）与暖色基调、同一套柔和写实渲染函数；见 §1「观感口径」 |
| 主界面 / 结算界面扁平按钮模板、层级、对比度 | **否（另一条线）** | UI 线负责（按钮模板 / 顶栏 / 底部小字 / 主标题层级 / 提示遮挡），本线不碰 `render/` 的 UI 代码 |
| 纯色空底 | **部分** | 切割物体不再是纯色块；**游戏底色 / 背景美化**不在本线（关卡 `background` 字段属内容线，背景绘制属渲染线） |

**② 宣传图不符素材要求（原生高清 + 清晰标题 LOGO + 审美排版）** —— **不在本线**。
宣传图重做由 `compliance/taptap-promo-redesign` 线负责（已有一版「去 HUD 文字 +
重新构图 + 标题艺术化」的产物，见 git log）。本线只负责**游戏内切割对象**的观感。

## 8. 验收 & 自检（怎么复跑）

```bash
# 1. 生成（确定性：固定 seed，重跑产出逐字节一致的 PNG）
python3 -m pip install "pillow>=10" numpy     # 仅开发期依赖，不进 package.json
python3 scripts/gen-textures.py               # 出图 + 写 data/textures.json
python3 scripts/gen-textures.py --contact --preview   # 两张对照图

# 2. 构建 + 启动级验收（无头 Chrome 起真实静态服务）
npm run verify:build

# 3.（可选）运行时口径断言：无头 Chrome 打开 dist 后在控制台看
#    cutHalf.renderer.textureStatus  → { manifestLoaded: true, entries: 26, loaded: 26, failed: 0, ready: true }
#    cutHalf.renderer.objectTextureModes → ["sprite", ...]（有贴图的物体不再是 "color"）
#    cutHalf.renderer.objectTextureKeys  → ["emoji:🍞", ...]（命中了哪个清单键）
```

已在本机验证（2026-12-23）：`verify:build` 全绿；`textureStatus =
{manifestLoaded:true, entries:26, loaded:26, failed:0}`，第一关（mvp-rect-01）
`objectTextureKeys = ["emoji:🍞"]`、模式 `sprite`。

## 9. 已知风险 / 待主程（渲染线）对齐

1. **tt 抖音包看不到这套贴图**：`vite build --mode tt` 是 `publicDir: false` 的
   单文件 lib 构建，`dist-tt/` 里没有 `textures/`，`data/textures.json` 也不会被
   `pack-tt.mjs` 装进去 → 运行时清单拉不到 / 贴图 404，**静默降级回纯色模式**
   （不报错、不阻断，但 TapTap 真机上的观感不会变）。要把贴图带进 tt 包需要动
   `vite.config.ts`（tt 模式）与 `scripts/pack-tt.mjs` —— 都不在本线的文件所有权
   内，**请主程/A 线决定**（带上后注意 tt 包体上限）。
2. **`scale` 依赖「形状 ↔ 贴图」一一对应**：`emoji:🍞` 的贴图是按 `rect 460×300`
   的包围盒画的。若内容线将来让同一个 emoji 配**别的形状**，贴图会被遮罩裁成新形状
   （不会破、不会露底，但构图可能不理想）→ 那时改用 `level:<id>` 级别的键最稳。
3. **贴图与判定轮廓的贴合**靠 `FIT=0.92 + scale=1.1` 的配比（净富余 ~1.2%）。
   如果主程将来调整 `fitScale` 的语义（比如改成非等比拉伸），这里的 `scale` 要重算。
4. **PNG 底部的接触阴影**在运行时会被判定轮廓裁掉（设计使然，见 §1）。如果美术
   官希望「物体自带投影」进游戏，需要渲染层加投影 pass，不是贴图能解决的。
5. 生成脚本依赖 `Pillow + numpy`（本机 12.2.0 / 2.3.5）。它**只**是开发期工具，
   没进 `package.json`（不引入任何运行时依赖、不进 bundle）；换机器重跑前装一下即可。

## 10. 图集之外：为什么不用 AI 生成 / 网图

TapTap 审核 + 软著申报都要求素材可溯源。本线所有像素都由 `scripts/gen-textures.py`
算出来（噪声用固定 seed，可复现），生成脚本入 git —— 版权与「素材来源」问题从根上
不存在。引入任何第三方素材（含 emoji 字体渲染成图）都会破坏这一点，**别做**。
