# TapTap 素材替换清单（1198434）

> 触发原因：1195532 的资料审核被驳回，驳回原因 = **美术完成度不足 + 宣传图不符合素材要求**（原文见 [[TapTap审核驳回与整改清单]]）。
> 现状：新 H5 app **1198434** 上跑着旧版素材（8 张图 + videoId 6319633），**全部会被替换**。
> 执行纪律：**等主程/美术官通知后再换，现在不传新版**。替换后由我重跑 `analyze-status` 确认缺口归零，再交队长与主程拍提审。

## 一、硬约束（先看这条）

**五样必须一次全换，新旧混提大概率再撞同一类驳回。**

理由：驳回第 1 条直指**游戏内 UI**（主界面/选关/游玩/结算界面、字体层次、按钮对比度）。截图 5 张与实机录屏是**游戏内实机画面**，UI 一改，旧截图旧录屏立刻过期 —— 留着旧的等于把「美术完成度不足」原样再交一次。

## 二、固定替换顺序与规格

顺序固定为：**图标 → 横版宣传图 → 方形宣传图 → 5 张截图 → 录屏**。先换静态图再换视频，是因为静态图替换是秒级的，能立刻看到前后对比；录屏最耗时，放最后。

| # | 物料 | 规格 | 归属 | 现有（会被替换） |
| --- | --- | --- | --- | --- |
| 1 | 游戏图标 | **512×512** 方图，禁止自行切圆角 | 美术官 | assetId 1632873 |
| 2 | 横版宣传图 | **1920×1080** | 美术官 | assetId 1632874 |
| 3 | 方形宣传图 | **1440×1440** | 美术官 | assetId 1632875 |
| 4 | 实机截图 ×5 | **1440×2560** | **主程** | assetId 1632876 / 1632878 / 1632882 / 1632885 / 1632887 |
| 5 | 实机录屏 | **9:16** | **主程** | videoId 6319633 |

截图与录屏的采集纪律：**UI 改造完成后用真实指针路径实跑截取/录制，不得手工拼图、不得复用旧画面。**

## 三、验收点

### 3.1 图标（512×512）

- 正方形，1:1，不得自行切圆角
- 画面文字：**只能是游戏名「切得刚刚好」**（红线，见 3.3）
- 无手机 UI、无水印、无时间戳、无其他平台标识

### 3.2 宣传图（横版 1920×1080 / 方形 1440×1440）

官方驳回原文对宣传图的要求，逐条对照：

| 要求 | 验收点 |
| --- | --- |
| 原生高清素材 | **不得用拼贴**。上一版被评「拼贴感」；须有原生绘制的高清主视觉素材 |
| 有清晰可辨识的游戏标题或 LOGO | 标题必须一眼可辨，不能糊、不能被裁、不能小到读不出 |
| 能稳定传递游戏风格、玩法的元素 | 画面要能看出「一刀切开、切出正好一半」这个玩法与题材，不能只有装饰 |
| 符合 TapTap 标准的审美排版 | **参考站内编辑推荐游戏**的水准；构图、留白、字重、层级成套，不是「临时排版感」 |
| 传递游戏画风 | 与 UI 改造后的实际画风一致，不能宣传图一套、游戏里另一套 |

### 3.3 硬红线（违反即驳回，历史上踩过）

- **宣传图画面里只能有游戏名** —— 不得出现游戏内 HUD 文字。第一轮就是因画面里残留「小披萨」「刀 3/3」被驳回
- 不得直接用未排版的实机截图当宣传图
- 不得是大字报（只有标题没有画面的海报式构图）
- 截图禁手机状态栏、时间戳、水印、其他平台标识；五张之间不重复
- 录屏：前 5 秒内展示核心玩法且核心玩法持续 ≥10 秒，整段 ≥15 秒，无手机 UI 边框，无配音字幕（官方 videoSpec 硬性值，见 3.6）
- 不得引流、不得出现兑换码、不得有外链

### 3.4 尺寸与体积（官方规则集，权威值）

用 CLI 内建规则集查，不要凭记忆：

```bash
taptap-cli asset-library +ai-image-rules --json        # 列出全部规则与上限
taptap-cli asset-library +ai-image-validate <file> --rule <rule_id> --manifest <相对路径> --json
```

| 物料 | rule_id | 尺寸 | max_file_size | 格式 |
| --- | --- | --- | --- | --- |
| 游戏图标 | `icon` | ≥512×512，1:1 | — | jpg/png |
| 横版宣传图 | `header_banner` | ≥1920×1080，16:9 | **4MB**（4194304） | jpg/png |
| 方形宣传图 | `square_promo_image` | ≥1440×1440，1:1 | **4MB** | jpg/png |
| 游戏截图 | `screenshot` | 竖版 720×1280 起，比例 0.375–0.625 | 4MB | jpg/png |

⚠️ **体积上限是 4MB，不是 2MB**（此前记忆里的「宣传图 ≤2MB」是错的，已更正）。

`+ai-image-validate` 同时返回官方 `manual_checks` —— 这是机审的内容维度，可直接当美术验收表：

- **横版宣传图**：16:9；完整游戏标题且无额外文案；**纯色或渐变背景只放标题/LOGO 是不够的，必须有可辨识的游戏美术内容**；画面必须忠于真实玩法与视觉识别
- **方形宣传图**：1:1；须是横版的自然方形适配而非重新设计；完整标题 + 可辨识美术内容，纯色/渐变背景放标题不够
- **图标**：1:1 完整方图；**不得加圆角、App 图标框、按钮壳、贴纸壳、底板**

注意：`+ai-image-validate` 的输入路径与 `--manifest` 都必须在 cwd 内（绝对路径会被拒）；`valid: true` 只代表**规格**合规，不代表机审通过 —— 内容维度仍要看 manual_checks 与服务端 precheck。

当前占用：横版 1.4MB、方形 1.0MB、截图 120–276KB、录屏 665KB —— 体积有充裕余量，新版别超上限即可。

#### 3.4.1 截图 rule 的完整要点（2026-12-24 取规则集原文）

```
generation_mode: source_edit_only   source_requirement: actual game capture
model_operations: crop / resize / format_conversion / compression   ← 只允许源保真处理
count_range: { min: 3 }             consistent_aspect_ratio: true
dimensions: 横版 ≥1280×720（比例 1.6–2.667）｜竖版 ≥720×1280（比例 0.375–0.625）
max_file_size: 4194304（4MB）
content_constraints: 全部截图须与第一张同比例；必须来自真实游戏画面；不得臆造玩法/UI/关卡/游戏状态
forbidden_elements: invented gameplay / invented UI / new scene redraw or visual repaint
negative_terms: watermark / blurry / empty scene / malformed UI text / invented gameplay
```

要点澄清：

- **screenshot rule 不禁止画面里有 HUD 文字**（禁文字是 `icon` rule 的 `text_rules`）。`negative_terms` 里的 `malformed UI text` 指的是**畸形/乱码文字**，不是禁止文字本身。所以游戏内 HUD（如「刀 3/3」「小披萨」）出现在截图里是合规的。
- **尺寸可以不同，比例必须相同** —— 例如 720×1280 与 1440×2560 比例同为 0.5625，满足 `consistent_aspect_ratio`；但 720×1280 恰好压在竖版下限，别再往下缩。
- **`count_range.min = 3`** → 截图少于 3 张不合规。

⚠️ **`+ai-image-validate` 的截图必须整批校验**：`screenshot` rule 带 `count_range`，**逐张校验会报 `valid: false` + `errors: ["at least 3 image files are required; found 1"]`** —— 这是**误报**，每张候选自身的 `candidates[].valid` 仍是 `true`。正确做法是把这几张放进一个只含截图的目录再整批校验：

```bash
mkdir -p /tmp/shotval && cp shot-0*.png /tmp/shotval/ && cd /tmp/shotval
taptap-cli asset-library +ai-image-validate . --rule screenshot --manifest ./vf.json --json
```

`--expected-count` **不能**用于 screenshot（CLI 报 `expected count ... may only be used with image_gallery_work_series`）；`--expected-file` 也只属于该工作流。

#### 3.4.2 2026-12-24 当前批次的官方校验结果（自测，非转述）

| 物料 | 官方校验 | 数字 |
| --- | --- | --- |
| 5 张截图（整批） | **valid: true** | shot-01/02/04/05 = 1440×2560、shot-03 = 720×1280，比例统一 0.5625；787KB / 541KB / 357KB / 459KB / 599KB |
| 图标 `icon-512.png` | **valid: true** | 512×512、245KB（西瓜 + 刀，无文字/无圆角/无底板） |
| 录屏 `gameplay-9x16.mp4` | 判据自测全绿 | 20.90s / 627 帧 / avg 30/1 / 末帧 pts 20.867 ≤ 容器 20.900 / >1s 间隔 0 个 / 最长密集段 20.87s / 1.57MB |

⚠️ 上表是**工作区当前字节**的自测结果（2026-12-24 10:53 版）。素材仍在重跑，**定稿一律以主程提交的 commit 内字节为准**，数字须在步骤 0 从 `git blob` 导出后重测一遍，不沿用本表。

### 3.6 录屏官方规格（`upload-video --dry-run` 返回的 videoSpec，权威值）

```
min_seconds: 15          ← 整段时长硬性下限
min_width: 540
min_height: 540
max_seconds: 1800
aspect_ratio: "9:21 ~ 21:9"   （9:16 在区间内）
formats: [mp4, mov]
requirements:
  - 需充分演示核心玩法
  - 前 5 秒内展示核心玩法，核心玩法展示至少持续 10 秒
  - 请勿使用额外人声配音及字幕
  - 请勿使用画中画或露出手机等设备 UI
```

**两条叠加**：`min_seconds: 15`（整段 ≥15 秒）+ 「前 5 秒内开始、核心玩法持续 ≥10 秒」。2026-12-24 实测旧档 7.5 秒两条都不满足 → 主程重录到 15–20 秒（不卡边界）。

#### 3.6.1 录屏的帧连续性判据（时长达标 ≠ 达标，2026-12-24 实测踩坑）

官方 spec 只写 `min_seconds`，但 requirement「前 5 秒内展示核心玩法，核心玩法展示至少持续 10 秒」是**连续画面**的要求 —— 用超长静止帧凑时长不满足。

2026-12-24 实测主程一版 VFR 中间产物（`docs/taptap/assets/gameplay-9x16.mp4`，已被打回）：

```
duration=134.40s   nb_frames=64   avg_frame_rate=10/21 (≈0.48fps)   bit_rate=26kbps
末帧 pts_time=151.16s  ← 超出容器声明时长 134.40s 达 16.76s
间隔 >1s 的间隔数=38，合计 140.3s（几乎占满全片）
密集区（间隔 ≤0.5s）只有 0.0s~3.7s
最长间隔：11.8s / 9.4s / 8.4s / 7.5s / 7.2s
```

**判定：时长 134s 达标，但「核心玩法连续展示 ≥10 秒」不达标（密集区仅 3.7s）→ 明确不满足官方 requirement**；且末帧 pts 超出容器时长 = **VFR concat 的时间戳生成有缺陷**，播放尾部会跳变/黑屏，服务端转码后时长也可能异常。

上传前的可核门槛（全部用 ffprobe 读，不靠目测）：

| 判据 | 门槛 |
| --- | --- |
| 整段时长 | `duration ≥ 15s`（官方 min_seconds） |
| 有效帧率 | `nb_frames ≥ 15s × 15fps ≈ 225`，且 `avg_frame_rate ≥ 15` |
| 核心玩法连续段 | **前 15 秒内不应出现 >1s 的帧间隔**；密集段须覆盖 ≥10 秒 |
| 无超长静止帧 | 不得用 >1s 的单帧间隔凑时长 |
| 时间戳自洽 | **末帧 `pts_time` 必须 ≤ 容器 `duration`**（当前那版超出 16.76s） |
| 分辨率与比例 | ≥540×540；9:16 在 9:21~21:9 内（当前 720×1280 ✓） |

```bash
ffprobe -v error -show_entries format=duration -show_entries \
  stream=nb_frames,avg_frame_rate,width,height,bit_rate -of default=nw=1 gameplay-9x16.mp4
ffprobe -v error -select_streams v:0 -show_entries frame=pts_time -of csv=p=0 gameplay-9x16.mp4 \
  | tr -d ',' | python3 -c "
import sys
ts=[float(x) for x in sys.stdin.read().split() if x.strip()]
gaps=[(ts[i+1]-ts[i],ts[i]) for i in range(len(ts)-1)]
long=[(g,s) for g,s in gaps if g>1.0]
print(f'帧数={len(ts)} 末帧pts={ts[-1]:.2f}s')
print(f'间隔>1s: {len(long)} 个, 合计 {sum(g for g,_ in long):.1f}s')
dense=[s for g,s in gaps if g<=0.5]
print(f'密集区覆盖 {ts[0]:.1f}s~{dense[-1]+0.12:.1f}s')
"
```

#### 3.6.2 录屏录制的实现事实与改法参考（2026-12-24 实查 `scripts/taptap-materials.mjs`）

**根因不是「截图间隔」，是两个时长数不一致**：那版 materials.json 里录屏项自己记着 `recordedSec: "152.7"`（录制时间戳跨度）而 `durationSec: "134.40"`（ffmpeg 输出的容器时长），**差 18.3 秒** —— concat 把 152.7 秒的录制内容塞进声明为 134.4 秒的容器，于是末帧 pts 溢出 16.76 秒、播放尾部跳变。改法就是让**录制时长 == 容器时长**（恒定帧率输出 + 录制期间不产生超长静止间隔），两个数自然对齐。

**帧率瓶颈在传输量，不在截图往返**：录制已用 `Page.startScreencast`（合成器逐帧推送，只在画面变化时推帧），不是等间隔 `Page.captureScreenshot`（后者在 swiftshader 软渲染下往返约 6 秒）。但当前 screencast 用 `maxWidth: 1440, maxHeight: 2560` —— 每帧 PNG+base64 体积很大。**官方只要 ≥540×540，最终交付也是 720×1280 → 录制端 screencast 改用 720×1280 可显著提速**，25–30fps 更可达。

**静止段是机制性缺口**：screencast「只在画面变化时推帧」，静止时天然无帧 → 上一版出现 38 个 >1s 间隔。对症做法是录制期间不让静止等待超过 1 秒（通关面板一出现就点走）；若仍有零星静止，输出端用 ffmpeg 恒定帧率（`-fps_mode cfr`）对齐，而不是靠重复帧把时长糊上去。

**`buildVersion` 的现成来源**：脚本里已有 `readBuildVersion()` —— 从 `dist/index.html` 的 `cut-half-<12 位 hex>` 或 `dist/sw.js` 读取（与 `gen-pwa.mjs:278` 生成的 VERSION 同一值）。2026-12-24 实查：materials.json **顶层与所有 items 的 params 都还没有 `buildVersion` 字段**，需主程写值时直接用该函数的输出。

**交叉核对来源**：录屏项的 `params` 已含 `durationSec` / `recordedSec` / `frames` / `encoding` / `spec` → 上传前我把这三项与 ffprobe 实测互校（上一版：materials 记 frames 63 / durationSec 134.40，ffprobe 实测 64 帧 / 134.40s，一致；recordedSec 152.7 与末帧 pts 151.16 对得上，印证根因）。

读规格的命令（不写任何东西）：

```bash
taptap-cli upload-video gameplay-9x16.mp4 --app-id <app> --dev-id <dev> \
  --scene gameplay_demo_video --idempotency-key <k> --dry-run
```

### 3.7 内容一致性

五样物料是同一款游戏的同一时刻状态 —— 必须来自**同一版 UI**、同一套配色、同一批文案。新旧混用会被机审直接看出不一致。

#### 3.7.1 游戏真实美术的事实基线（宣传图「忠于真实玩法」的依据，2026-12-24 实查）

**游戏里的物体长这样**（`data/levels.json` + `data/textures.json` + `render/textures.ts`）：

- 每个物体 = **一个几何形状**（rect / square / circle / triangle / trapezoid …，带 x/y/width/height/color/cornerRadius）+ **一张水果贴图按 `fit: cover, scale: 1.1` 填满该形状**。
- 贴图绑定规则是 `emoji:<形状 emoji>` → `textures/<file>`（`data/textures.json` 的 `textures` 段，26 条）：🍉→watermelon、🍞→toast、🍓→strawberry、🍌→banana、🎃→pumpkin、🍩→donut、🧇→waffle、🍕→pizza、🍰→cake、🍦→icecream、🥒→cucumber、🥞→pancake、🍯→honey、🏠→house、🏋️→dumbbell、🪜→plank、🪟→window、🍎→apple、🍋→lemon、🍇→grapes、🍍→pineapple、🥕→carrot、🥝→kiwi、🍑→peach、🍊→orange、🌶️→chili。
- **游戏里没有「一颗完整水果」这种物体** —— 只有「形状里填满水果贴图」。所以宣传图主体若做成一颗完整西瓜摆在台面上，反而**不是游戏里的东西**。
- 背景/台面：关卡 `background` = **`#FFF8F0`**（暖米白），与 `public/assets/ui/game.png` 的暖米白程序化裂纹石材同源 ✓ —— 台面用 `game.png` 是对的。
- 40 关的 emoji 分布：🍩7、🧇6、🍓4、🍉3、🍌3、🍯3、🪟3、🏠2，其余各 1（🍞 / 🥒 / 🥞 / 🎃 各 1）。

**机审判词的真实来源**（2026-12-24 precheck 原文）：横幅与方形两条 warning 都是「整体拼贴感较强（**纯色三角形中直接贴入披萨素材**），且标题文字设计较为简单并被白线横穿」。可见当前宣传图做的正是**把游戏内「形状 + 贴图」的呈现方式原样搬到宣传图** —— 纯色几何体里贴一张素材图。这正是官方 `header_banner` 禁止项里的「tiled or collaged screenshots / unrelated concept-art packaging」，也是 manual_checks 第 3、4 条（纯色背景只放标题不够、画面必须忠于真实玩法与视觉识别）被判不过的原因。

**由此得出的 v3 主体正解**：不是「一颗完整西瓜放在台面上」，而是「**游戏里那个被切开的形状**」—— 一个带厚度与投影的**形状**（轮廓取自真实关卡，如 ch1-05-circle 的圆形），表面是真实水果贴图纹理（`watermelon.png`），被斜切一刀，落在 `game.png` 台面上并有接触阴影与环境遮蔽。这样同时满足：忠于真实玩法（切开是核心玩法）、有可辨识的游戏美术内容（真实贴图纹理）、主体与背景同一套渲染语言（都是程序化/低多边形）、且不再是「纯色形状贴素材」。
（切口的画法见下段 —— 游戏里没有立体切面。）

**游戏里「切开」的真实形态**（2026-12-24 实查 `render/shapeDraw.ts` + 旧版 shot-03 截图实证）：

- 切割是 **Pixi `cut()` 真挖洞**（2D 平面），被切掉的部分**直接消失、露出后面的背景**（暖米白 `#FFF8F0`）—— **游戏里没有立体切面、没有果肉断面**。
- 切割瞬间的视觉要素：切口沿线**白色刀光** + 黄/橙/白小圆点**粒子** + 物体自身的投影。
- 旧版 shot-03 实证：被切物体是**三角形 + 披萨贴图**，切口是「浅色缝隙、与背景同色」，画面有 HUD 文字「小披萨」「刀 3/3」。
- **因此当前宣传图被判「纯色三角形中直接贴入披萨素材」，是因为它照抄了这张截图的构图**（三角形 + 披萨 + 斜切口）—— 机审一眼看出是截图拼贴。

**对 v3 主体的直接约束**：宣传图可以美术化放大（要有体积感与投影，否则会被判「没有美术设计」），但**切口必须是空的、露出暖米白台面**，而不是凭空画一层 3D 果肉横截面 —— 后者在游戏里根本不存在，会撞 manual_checks 第 4 条「画面必须忠于真实玩法与视觉识别」。推荐形态：**一个带厚度的西瓜纹理圆盘（真实 watermelon.png 纹理，轮廓取自 ch1-05-circle）被斜切一刀，切口空、后面是 game.png 台面，配刀光与少量粒子**。切法与角度也避开 shot-03 的三角形斜切，避免又变成照抄截图。

写到这里就够，具体选版由队长定。

#### 3.7.2 v3 候选筛版结论（2026-12-24 自测官方校验 + 目视 + 量化）

四张候选（worker 工作区 `stage2-promo-v2/docs/art/promo-v2/`）官方校验**全部 valid: true**：

| 文件 | rule | 尺寸 | 体积 |
| --- | --- | --- | --- |
| `promo_landscape_v3_a.png` | `header_banner` | 1920×1080 | 720,418 B |
| `promo_landscape_v3_b.png` | `header_banner` | 1920×1080 | 686,666 B |
| `promo_square_v3_a.png` | `square_promo_image` | 1440×1440 | 688,107 B |
| `promo_square_v3_b.png` | `square_promo_image` | 1440×1440 | 683,101 B |

**⚠️ 方形与横版必须成对同源选（不能跨字母混搭）** —— 实测 `gen_promo_v2.py` 的 preset：方形 a 与横版 a 共用 `cut=(-1.05,0.52) / cut_light_w=15 / glow=1.00 / thickness=0.05`；方形 b 与横版 b 共用 `cut=(-0.42,0.50) / cut_light_w=14 / glow=0.95`。官方 `square_promo_image` 要求「须是横版的**自然方形适配**而非重新设计」→ 跨字母混搭会让两图切口朝向与光效强度不一致，反而更像重新设计。**只能 a+a 或 b+b。**

**机审三条逐张结论**：四张都**不再**是旧版那种「纯色形状贴素材」，且**均无白线横穿标题**、均无标题以外文字。
- **横版 a**：真空缺口透出台面（缺口内可见台面拼缝）、白刀光压切口边、投影/AO/台面反射齐全 → 首选横版。
- **横版 b**：缺口亦露台面，但「切口的窄边是不透明白色切面/高光」、「物体接触面阴影较弱、白色切边较图形化，仍带一点后期合成感」→ 次选。
- **方形 a**：主体中央俯视圆西瓜、右上沿斜切、缺口与米色背景连续 → 过；短板是切口透出台面不如横版明显。
- **方形 b**：舞台化/3D 渲染海报感、光影统一 → 过。

**标题对比度（逐列扫描，只统计含文字像素的列；勿用估算字位）**：

| 版本 | 含字列对比度中位数 | 末字「好」区域 |
| --- | --- | --- |
| 横版 a | 4.43:1 | 3.26:1 |
| 横版 b | 4.81:1 | 3.99:1 |
| 方形 a | **7.00:1** | 5.86:1 |
| 方形 b | **7.56:1** | 6.18:1 |

→ 方形两版的标题对比都显著优于横版两版；「方形 a 末字对比偏弱」在量化上不成立，a 与 b 差距（7.00 vs 7.56）远小于目视印象。真正的短板是方形 a 的切口表达，不是标题。

#### 3.7.3 标题可读性的验收口径与调参路径（2026-12-24 实读 `gen_promo_v2.py`）

**验收用两套口径，同时达标才算过**：
1. **主口径 = 脚本自带的 `measure_title_contrast(canvas, tmask)`** —— 奶白字色 `CREAM` vs **字周围一圈背景像素**（上下左右 18px、排除字本身），以真实字形掩膜为准，比列扫描更贴合「标题可读性」。**交付说明里必须打印这个数。**
2. **交叉口径 = 逐列扫描**（只统计含文字像素的列；勿用估算字位，空列会把结果拉到 1.0x）。

**根因**：横版 a 最弱含字列是「亮 0.902 / 底 0.781」，即**字落在亮台面上**。`darken_for_title()` 以标题中心为原点、rx=`dark_rx*W`、ry=`dark_ry*H`、**falloff=1.5** 的径向压暗，横版 a 的 `dark=0.40 / dark_rx=0.40 / dark_ry=0.40` 在标题右缘衰减后压暗不足。**光靠压暗底做不出 4.5:1**（要底 L≈0.17 ≈ 把台面压到 1/4），真正能同时抬高两套口径的是**描边与投影**（描边像素就在字的紧邻处，两套口径都把它计入背景）。

**调参顺序（只动标题层，不动场景）**：
1. 描边加宽 + 加深：`blur_mask(mask, 3.2)` → 5~6，`STROKE` 取更深，系数 0.95 → 1.0；
2. 投影加强：偏移 8 → 10、blur 5 → 6、强度 0.5 → 0.62；
3. 暗化区微调：`dark` 0.40 → 0.48、**`dark_ry` 0.40 → 0.46**；**`dark_rx` 不动** —— 横版主体在 x≈1330，加大 rx 会压暗右侧主体；
4. **绝不动这五个同源锚点**：`cut=(-1.05,0.52)` / `cut_light_w=15` / `glow=1.00` / `thickness=0.05` / `crop_y=380`，以及 `subject=(1330,600,600)`。动了就不再是「自然方形适配」。
5. **方形 a2 要与横版 a2 用同一套描边/投影参数**，否则两图字重不一致（方形是横版的自然适配，字重不一致更刺眼）。

**截图尺寸口径（2026-12-24 定）**：官方 `screenshot` rule **只要求比例一致**（`consistent_aspect_ratio: true`；条款原文「all screenshots must use the same aspect ratio as the first screenshot」），**没有同尺寸条款** → 720×1280 与 1440×2560 同为 0.5625 合规。但**建议统一 1440×2560**：① 720×1280 卡在官方竖版下限，容错最低，展示端放大会糊；② 混尺寸时服务端缩放行为可能不一致；③ 统一后五张同批同源，字节冻结与「同一时刻」判据更干净。统一成本高则保持现状也不违规。

#### 3.7.4 a2 只读预检（2026-12-24，worker 工作区，**未提交、不可上传**）

worker 工作区 `/Users/huanghaoshu/orca/workspaces/cut-half/stage2-promo-v2/docs/art/promo-v2/` 已有 a2 两张，**但尚未提交进 git** → 按「定稿字节必须先提交进 git」纪律，**这批字节不可上传**。只读测量如下：

| 文件 | 尺寸 | 体积 | sha256（工作区当前字节） |
| --- | --- | --- | --- |
| `promo_landscape_v3_a2.png` | 1920×1080（精确 ✓） | 729,053 B | `b9995fbc8a5f201a2909d9fc6892e4fa3b96463e058750fe1e5c091a44d2cc43` |
| `promo_square_v3_a2.png` | 1440×1440（精确 ✓） | 688,406 B | `431d62e8676ce356d937654b2d499d084df7c39b769d7006f2e4cc88bc289d21` |

**双口径标题对比度（同坐标同方法，a → a2 可直接比对）**：

| 版本 | 含字列中位数 | 末字「好」区 | 整行标题区 |
| --- | --- | --- | --- |
| 横版 a | 4.43:1 | 3.26:1 | 5.05:1 |
| **横版 a2** | **6.63:1** | **4.56:1** | 7.94:1 |
| 方形 a | 7.00:1 | 5.86:1 | 7.58:1 |
| **方形 a2** | **7.09:1** | **6.31:1** | 7.90:1 |

→ 队长给的两条目标（中位 ≥5:1、末字 ≥4.5:1）**a2 双双达成**；方形 a2 与横版 a2 用同一套描边/投影参数，字重一致（7.09 vs 6.63 同量级），满足「方形是横版的自然方形适配」。

**目视（视觉模型）**：标题深色描边与右下投影明显加深、米白字面反差足够、**无白线横穿标题**（亮色斜线只出现在西瓜切口处）；主体是带厚绿皮的西瓜圆盘沿左上→右下被斜切、红色瓜瓤沿直边终止，符合「圆盘被斜切」的逻辑；整体像统一美术风格的海报而非杂乱拼贴。
**残留风险**：目视提到「斜切边缘仍有一条连续、均匀的浅白色窄带」→ 若机审把它读成「画上去的白线」，可能复现上一轮第一条判词。我沿切口方向做的法向剖面采样**未能定位到该带**（采样穿的是缺口区），故**不作为量化证据**；仅作目视风险提示。若第二批 precheck 仍 rejected 且仍提「拼贴感 / 白线」，再让 worker 弱化窄边白高光、让缺口露出更多台面纹理。

**⚠️ 远端分支事实**：origin **不存在** `hhs44/stage2-promo-v2`（`git ls-remote` 无、`git fetch` 报 `couldn't find remote ref`）。本地同名分支存在但**树里没有 `promo-v2/` 目录**（是更早的 v1 产物）。→ 队长交付 commit sha 时必须确认**对象在 origin 可达**，否则我只能 fetch 或改用本地可达来源。

#### 3.7.5 a2 批次判「不过」的原因，与 final 批次的新验收闸口（2026-12-24 队长判词）

**a2 不上传。** 队长逐张实看后判：标题这条过了（对比度达标），**但整体仍不过**。视觉模型原话（横版 a2）：
> 「背景是虚化的米灰色几何分块，无角色/UI/图标/场景道具等可识别游戏美术元素」「文字、卡通西瓜与背景风格和光影分离，像后期叠加的合成画面，存在叠加拼贴感」

方形 a2 同样问题。撞的是两条硬约束：
1. 官方 asset-library 规则「**纯色/渐变背景只放标题不够，必须有可辨识游戏美术内容**」；
2. 上一轮驳回原话「**拼贴感强**」。

→ 结论：v3 这一路（背景 = 程序化裂纹石材 + 程序化渲染几何分块）**整体不成立**，问题不在标题、不在切口表达，而在**背景不是游戏里的美术**。a2 字节保留在 worker 工作区做对比基线，不删不上传。

**worker 新批改法（队长已给，msg_920149da1013）**：背景必须用仓库真实游戏素材搭出「像游戏里的一屏」—— `public/textures` 26 张真实水果贴图 + `public/assets/ui/game.png` 台面 + 刀光轨迹 + 果汁飞溅 + 多边形接缝高光；主体与其余水果**同光向、同投影、同色温**；删掉硬边矩形阴影带，改椭圆接触暗部 + 柔和投影 + 底部倒影；标题去掉独立投影、改同调深色渐变遮罩；斜切白窄带弱化。

#### 3.7.5.1 🛡️ 新验收闸口：合成输入清单必须命中真实游戏素材的 blob sha256（比目视更硬）

上一轮之所以要靠目视才发现「又程序化生成」，是因为**没有可核的中间产物**。现在把验收前置成一条可执行的事实核对：

- **基线**：`docs/compliance/tools/real-art-baseline.json` —— `origin/main` 里 26 张 `public/textures/*.png` + `public/assets/ui/{game,menu,panel}.png` 共 **29 个真实素材文件的 blob sha256**（可随时用 `git cat-file blob origin/main:<path> | shasum -a 256` 重算）。
- **闸口脚本**：`docs/compliance/tools/verify-promo-inputs.py` —— 读 worker 交付的「合成输入资产 sha256 清单」（宽松兼容 list/dict 两种格式），与基线求命中：
  - 命中 ≥1 条真实素材 → exit 0，继续走目视；
  - **一条不命中 → exit 1 → 直接判不过**（说明这批又是程序化生成，不必等目视）。
- **自测已做**：全程序化清单 → exit 1 并报「未命中任何真实游戏素材」；含 `watermelon.png` + `game.png` 真实 sha256 的清单 → exit 0 并列出命中条目。
- **格式兼容（2026-12-24 实测后补）**：worker 的 `promo-inputs.json` 实为 `{"note":..., "files":[...]}` 包装形状，最初只认顶层 list/顶层 path→sha 字典 → 报「清单里没有可识别的 sha256 条目」exit 2。已让 `normalize` 递归展开 `files` 包装 → worker 原始清单直接 exit 0，顶层 list 写法也仍 exit 0（两者都回归过）。
- **交付要求（补进 worker 规格）**：final 批次交付时，除 commit hash + 两路径 + 两 sha256 外，**必须附「合成输入资产 sha256 清单」**，且**必须 push 到 origin 新分支 `hhs44/stage2-promo-v2`**（该分支目前 origin 上不存在）；我按 `git cat-file -e <sha>:<path>` 核，核不过先 fetch 再核，仍不过就停并报队长。
- **尺寸硬断言照旧**：banner_4 精确 1920×1080、square_promo_image 精确 1440×1440、均 ≤4MB（脚本 `assert_exact_size` 已覆盖）。

**闸口 2.0（补强，防自报造假）** —— 清单是 worker 自报的，**自报能骗过**（列了真实贴图的 sha256、实际仍程序化画）。所以脚本再加 `--script <合成脚本>`：核**合成脚本源码真的从 `public/textures/*.png` / `public/assets/ui/*.png` 读字节**。源码里的路径引用骗不了 —— 要用真贴图字节就必须真的从仓库路径读。两道闸口都过才算过（清单命中 **且** 脚本引用 ≥1 个基线路径）。
- 自测已做：清单命中 + 假脚本（只程序化画）→ **exit 1**「脚本没用真贴图字节，判不过」；清单命中 + 真脚本（读 `public/textures/watermelon.png`、`public/assets/ui/game.png`）→ **exit 0** 并列出引用到的真实贴图路径。

#### 3.7.5.2 🔍 像素级贴图核验工具：「画面里的水果是否就是仓库贴图」（队长分给我的那一关）

队长的分工：队长核「拼贴感=无、背景含可辨识游戏美术内容=是」，我核「**画面中每颗水果的表面纹理是否就是仓库贴图**」（源码引用数 ≠ 画面水果数）。这条口头判据容易糊弄，故做成可复算工具：`docs/compliance/tools/verify-promo-textures.py` —— SIFT 特征匹配 + Lowe ratio test + RANSAC 单应 inlier 判定，模板取 `origin/main` 的真实 blob（不读工作区），尺度/旋转不变，模板只用 alpha 不透明区域提特征。

- **为什么不用多尺度模板匹配**：实测在 a2（程序化几何分块背景）上给出 **0.70~0.78 的高相关假阳性** —— 小尺度模板（71×92）在同色块背景里会随机撞上相似纹理。SIFT + RANSAC 无此问题（真贴图给出成片内点，程序化画面不会）。
- **适用边界（必须知道，否则会误杀）**：SIFT 依赖纹理密度，仓库贴图差异极大 —— `orange` 1551 个特征点、`strawberry` 64、`apple` 只有 10、`watermelon` 只有 6、`game.png` 只有 1。**光滑水果（apple/watermelon）纹理弱，SIFT 天然不可靠**；这类模板工具只输出参考值并标注「弱纹理·仅供参考」，**不计入未找到**。它们是否真在画面里，以脚本侧证据（脚本从哪张贴图读字节、放到哪个位置）为准。
- **双向自测已做**（否则无法证明它能分辨真假）：
  | 自测图 | 结果 |
  |---|---|
  | 正向：真贴图合成图（game.png 底 + apple/orange/strawberry 贴上） | `orange` good=669 inliers=666、`strawberry` inliers=39 → 判「出现」 |
  | 反向：a2 程序化几何分块图 | 0 张出现，`strawberry` inliers=0 判「未找到」 |
- **判定口径**：inliers ≥ 20 → 出现；6~19 → 疑似；< 6 → 未找到（仅对特征点 ≥ 50 的可靠模板生效）。
- **我的关卡 = 脚本侧证据 + 像素侧 + 目视** 三者合看：闸口 2.0 核「脚本读了哪几张贴图」，本工具核「画面里能否找到这些贴图」，目视补「每颗水果的表面纹理是否就是仓库贴图」。→ 已请队长向 worker 索取**每张贴图在画面中的用途说明**（哪颗水果用了哪张贴图），否则「源码引用数 ≠ 画面水果数」这条无法闭环。

#### 3.7.5.3 🧭 按一个 commit 一次性验收的编排脚本（worker push 后一条命令跑完）

纪律要求「导出字节只从 git blob、不读工作区」「清单/脚本/成品图必须是同一批」。所以新增 `docs/compliance/tools/verify-promo-commit.py` —— **验收对象是一个 commit，全部输入都从 `<commit>:<path>` 读**，不碰工作区文件：

```bash
python3 docs/compliance/tools/verify-promo-commit.py \
  --commit <sha> --landscape <path> --square <path> \
  --inputs <path> --script <path> \
  --expect-landscape-sha <sha> --expect-square-sha <sha>
```
六步：① 可达性（`git cat-file -e`，不可达先 fetch 再试，仍不可达 → FAIL）② sha256（给了期望值才比）③ 精确尺寸（banner_4 精确 1920×1080、square 精确 1440×1440）④ 体积 ≤4MB ⑤ 闸口 1.0/2.0（清单命中真实素材 + 脚本引用仓库贴图）⑥ 像素贴图核验（**只查清单里声称用到的贴图** —— 查全部 29 张会把「没用到当然找不到」误报成不符）。

**四条路径自测已做**：正例 → exit 0「通过」；sha256 与期望不符 → exit 1 并逐条列出 FAIL；commit 不可达 → exit 1「对象不可达」；模板源仓库没有 origin → exit 2 且明说「这是环境问题，不是『贴图不符』」（原实现会 exit 1 被误读成不符，已改）。

### 3.8 宣传图 v2（备用批次，若 v3 仍挂 banner_4 / square_promo_image）

- 来源：受管 worker `ctx_90259509bfc`，分支 `hhs44/stage2-promo-v2`
- **产物目录写死为 `docs/art/promo-v2/`**（worker 规格里落盘路径就是这个，不覆盖 `docs/art/promo/`）
- ⚠️ `docs/art/promo/` 是**旧版 v1** —— 已被机审判「拼贴感」的那一版（`gen_promo.py` + `icon_512.png` / `promo_landscape_1920x1080.png` / `promo_square_1440x1440.png`），**不是 v2 产物，不要混用**
- 用途：**只换横版 + 方形两张宣传图**，截图与录屏不动 —— 因截图与录屏已是本轮新 UI 真实画面，与 v2 出自同一时刻状态，不构成新旧混提
- 执行：**v2 两张由队长侧 worker 产出，队长提供 assetId 后由我写入资料字段**（assetId 一律按顶层 `data.assetId` 口径给）；写入仍按 `save-changes` 的 expected 纪律一次写两张，再复跑 `precheck-review`

## 四、替换后我做什么

1. 按固定顺序上传（图片走 `upload` + 稳定幂等键；录屏走 `upload-video --scene gameplay_demo_video`）
2. 写入资料字段（图片必须带完整 `info` 五项：size / format / width / height / image_ave.rgb，取上传返回的 `data.info`，禁止手写；录屏写返回的数字 `videoId`）
3. **注意**：新素材需要新的 `assetId` / `videoId` —— 1195532 的 videoId 6316896 不能跨 app 复用，实测必须重传；新 app 内换版也要重新上传取新 ID
4. 重跑 `analyze-status` 确认 blockers 归零、warnings 只剩在审项
5. 跑 `app precheck-review` 确认 `preaudit_status` 从 `rejected` 转过来、`blockers` 空
6. 把替换前后结果**原样**回报队长与主程，**由他们拍提审**

### 4.1 precheck-review 的 warning 文案会变

`precheck-review` 的 `preaudit_status` 与 `warnings` 里，机审文案**每次调用的措辞会微调**（同一张图，两次调用可能是「整体美术完成度较低…视觉表现较粗糙」与「整体美术完成度偏低…整体拼贴感较强」）。所以**转给美术官时按实质要求，不要把机审文案当合同**。宣传图 v3 的实质验收点：

- 标题 LOGO 要有美术设计感，且与画面融合（不能只是基础字体 + 简单描边/渐变）
- 主体元素不能是「纯色三角形直接贴披萨素材」这类零加工合成
- 背景不能只是简单渐变
- 整体不能有拼贴感 / 低成本拼图感

### 4.2 `save-changes` 的 expected 取法（实测规则）

`save-changes` 每条 change 必须带 `expected`，取「该字段当次 `get-module` 返回的 `current_value`」：

- 字段**已填** → `expected` = 那个值
- 字段**未填**（`filled: false`，且返回里**没有** `current_value` 键）→ `expected` = `null`，这是服务端的合法快照值
- `op: replace_one` 除 `old_value` 外**同样要带** `expected`，否则 422
- **`force=true` 不作为自动恢复手段**

实例（2026-12-24，1198434 补 `miniapp_ad_enabled`）：字段未填 → `expected: null` → `value: "false"`，一次通过，返回 `updated_fields` 含该字段、`stale: []`。

### 4.3 上传返回的取值位置（易踩）

`taptap-cli upload` 的返回里 **`assetId` 在顶层 `data.assetId`**，`info` 与 `url` 同在 `data` 下 —— **不在 `data.result`**。按 `data.result` 取会拿到 None（2026-12-24 实测踩过）。

```
data.assetId   ← 素材 ID
data.url       ← 素材 URL
data.info      ← {size, format, width, height, image_ave.rgb}（五项，禁止手写）
```

`upload-video` 同理：videoId 在 `data.videoId`（不是 `data.result`）。

### 4.4 写入前必须校验素材指纹（防止 assetId 指向旧图）

`upload` 出的 assetId **绑定的是上传那一刻的文件字节**。若素材在上传后又被重出（新一轮物料、UI 改动后重录），那个 assetId 就指向旧画面 —— 写进资料字段等于把旧图提交上去。

**判据以 sha256 为准**：sha256 相同 → 字节一致 → assetId 仍有效，直接复用，不必重传；sha256 变了 → 重传取新 assetId。**mtime 变化本身不算失效**（重跑脚本可能产出同样的字节）。

三条硬规则：

1. **上传当刻就把 sha256 记下来**（连同 assetId 一起存档）。没有基线就无从判断 —— 2026-12-24 就是这个疏漏：备料时只记了 size，等要校验时字节已被重跑覆盖，sha256 基线从 git 也恢复不了（那批截图只在工作区、从未进 git）。
2. **文件缺失 = 该 assetId 失效**。物料重跑的中间态会出现文件被删除、只剩部分产出的情况（2026-12-24 实测：8 个文件只剩 2 个）。
3. **基线不可从 git 恢复**，除非那批字节已经提交。共享工作区里未提交的素材随时可能被覆盖 —— 基线必须来自上传当刻的记录。

2026-12-24 实测经过：备料完成（8 个 assetId）→ 主程重跑物料 → 8 个文件只剩 shot-01 与 mp4，shot-01 字节已变 → **已上传的那批 assetId 全部作废，改为定稿后全量重传**，不做指纹抢救。

### 4.4.1 物料冻结纪律（2026-12-24 起执行）

1. **定稿字节必须先提交进 git** —— 定稿那批文件随 commit 入库，之后任何时候都能用 `git show <rev>:docs/taptap/assets/<file>` 取回基线，不依赖记忆里的 hash。
2. **「上传取 assetId」之前，物料文件不得被任何重跑覆盖。** 重出必须先落盘定稿、确认文件不再变动，才允许上传。
3. **上传之后，谁都不许再动这些文件的字节。** 需要改 → 重新走一遍全量重传（旧 assetId 弃用）。

**纪律覆盖的是「字节」不是「目录」**：宣传图 v3 落在 `docs/art/promo-v2/`、截图与录屏落在 `docs/taptap/assets/`，两处都受同一纪律约束 —— 不限于 `docs/taptap/assets/` 目录。

**上传的字节从 git 导出，不用工作区文件。** 这是把纪律 1（先提交）与纪律 3（上传后冻结）在物理上绑成一个动作：两者不可能不一致。

```bash
# 从已提交的定稿字节导出（分支可用 worker 的分支名，不必 merge）
mkdir -p /tmp/taptap-final && cd /Users/huanghaoshu/orca/projects/cut-half
git show <rev>:docs/taptap/assets/shot-01-menu.png > /tmp/taptap-final/shot-01-menu.png
git show hhs44/stage2-promo-v2:docs/art/promo-v2/promo_landscape_v3_a.png > /tmp/taptap-final/promo_landscape_v3_a.png
# 校验导出字节与仓库一致，再上传
cd /tmp/taptap-final && shasum -a 256 *.png *.mp4
```

就绪判定四步（缺一不算就绪）：

| # | 步骤 | 判据 |
| --- | --- | --- |
| 1 | 文件齐全 | 9 个文件（图标 + 2 宣传图 + 5 截图 + 录屏）全部存在且可读 |
| 2 | 建基线 | 从 git 导出定稿字节，逐个算 sha256 存档（以 git blob 为准，不以工作区文件为准） |
| 3 | 传存储取 | 上传取 assetId，把 sha256 与 assetId 一一对应存档 |
| 4 | 写前复核 | 写字段前再校验一次 sha256 未变 |

### 4.4.2 「同一时刻状态」的可核判据（宣传图在 worker 分支、截图录屏在 main，两个 commit）

**为什么不能直接比构建版本号**：构建版本号 = `dist/` 全部文件内容的 sha256 前 12 位（`scripts/gen-pwa.mjs:278`）。但

- `dist/` **不入库**（main 与 `hhs44/stage2-promo-v2` 均为 0 条）→ 版本号事后无法从 git 取回，只能在构建当时记录；
- **宣传图不进 `dist/`、不参与该哈希** → 「宣传图的构建版本号」在当前流水线里**没有载体**，无法直接比对。

因此构建版本号只能作为「截图批次」的标识：由主程在构建当时把 `gen-pwa` 打印的 VERSION 写进 `materials.json` 的 `params.buildVersion`（现有 params 只有 url/viewport/waitMs/click/note，**尚无此字段**）。

**可核判据（两条都过才算同一时刻）**：

1. **字节对应**：宣传图合成所依赖的 `public/` 资产，与截图批次构建所用的是同一份字节。截图批次的构建必然包含 `assets/ui/game.png`（运行时地址 `assets/ui/<slot>.png`，见 `render/uiTheme.ts:441`），所以可直接比 sha256。
   2026-12-24 实测：main 与 `hhs44/stage2-promo-v2` 上 `public/assets/ui/game.png`、`public/textures/watermelon.png`、`public/assets/ui/menu.png` 三者 sha256 **完全一致** → 此条当前成立。
   宣传图侧请在交付说明里附**合成输入清单 + 各输入文件的 sha256**，我按 sha256 集合核对。
2. **时间不倒挂**：宣传图 commit 的提交时间 **不早于「交付说明给出的素材 commit」（截图 + 录屏那一批）的提交时间**。
   ⚠️ **比对对象必须是交付说明里给的那个素材 commit，不能用 main 的 HEAD** —— main 的 HEAD 可能已被文档类提交推前（2026-12-24 实测：main HEAD 恰是合规文档 commit，而素材 commit 更早），用 HEAD 比会产生**假倒挂**。

**执行方式（两条都是 git blob 对 blob，不依赖 dist）**：

```bash
BR=hhs44/stage2-promo-v2            # 宣传图分支
for P in public/assets/ui/game.png public/textures/watermelon.png public/assets/ui/menu.png public/assets/ui/panel.png; do
  a=$(git cat-file blob main:$P   | shasum -a 256 | cut -c1-16)
  b=$(git cat-file blob $BR:$P   | shasum -a 256 | cut -c1-16)
  [ "$a" = "$b" ] && echo "✓ $P 一致" || echo "✗ $P 不一致 $a vs $b"
done
# 时间不倒挂：b 用宣传图 commit，m 用素材 commit（都取交付说明给的 sha，不是 HEAD）
m=$(git log -1 --format='%ct' <素材commit>); b=$(git log -1 --format='%ct' <宣传图commit>)
[ "$b" -ge "$m" ] && echo "✓ 不倒挂" || echo "✗ 倒挂"
```

**2026-12-24 预演结果**（当时状态，v3 尚未提交）：判据① 四项**全部一致**（game.png / watermelon.png / menu.png / panel.png）；判据② 当前倒挂（worker 分支最新仍是 12-23 的 ec55d19）—— 属预期，v3 提交后重判。

任一条不成立 → 先回报队长确认，**不自行判断「算同一时刻」**。

### 4.4.1 第一批物料写入记录（2026-12-24 已执行，5 截图 + 录屏）

**范围**：只写 `screenshots`（5 张）与 `gameplay_demo_video`（1 段）。**`banner_4` / `square_promo_image` / `icon` 三个宣传图位本批不动**（v3 定稿后走第二批连同宣传图全量重传）。包体与资质字段本批一律未动，**未 submit-review**。

**字节来源**：`f150aeebcfb2f55c5a60e73c38309731daa66b59`（origin/main 可达），全部经 `git cat-file blob` 导出后复验 sha256：

| 文件 | sha256 | 尺寸/参数 | 体积 |
| --- | --- | --- | --- |
| `docs/taptap/assets/shot-01-menu.png` | `fb86042bf50bbf1d14322c0178b536044f1d6fcb0695317bb93ed946c74b6983` | 1440×2560（0.5625） | 787,561 B |
| `docs/taptap/assets/shot-02-levels.png` | `238bb5854e9e5193db7500255112f47e9ad11ce49f90153afbcb130b97ad3b32` | 1440×2560（0.5625） | 541,021 B |
| `docs/taptap/assets/shot-03-cut.png` | `1f67dd1c7832abae0c043a98ee54dd1c1a770cc3469cf0312b9b441925170145` | 1440×2560（0.5625） | 914,924 B |
| `docs/taptap/assets/shot-04-clear.png` | `182ccf2baa7b5361ee983685149877e20694c6cfc8518c5666ebf5f602c45dce` | 1440×2560（0.5625） | 458,739 B |
| `docs/taptap/assets/shot-05-shape.png` | `0f8dfce3ee8a725adf7cb64bc2dfb466e4e4e4194335af00f70bef0678166e9b` | 1440×2560（0.5625） | 599,028 B |
| `docs/taptap/assets/gameplay-9x16.mp4` | `16076e048acbe56f12a7663c02e31cb3bf323c64c58ffa45db45bf8f869b4b02` | 720×1280 / 16.20s / 486 帧 / 30fps | 1,361,375 B |

→ 五张截图已统一为 1440×2560（比例全 0.5625），`shot-03` 不再是 720×1280 例外。

**上传结果**（`data.assetId` / `data.info` 五项原样取用，未手写）：

| 文件 | assetId | info |
| --- | --- | --- |
| shot-01 | `1679628` | png / 1440×2560 / 787561 / rgb `0xe0c0a0` |
| shot-02 | `1679631` | png / 1440×2560 / 541021 / rgb `0xddc0a2` |
| shot-03 | `1679634` | png / 1440×2560 / 914924 / rgb `0xdfc0a0` |
| shot-04 | `1679638` | png / 1440×2560 / 458739 / rgb `0x8d8d72` |
| shot-05 | `1679642` | png / 1440×2560 / 599028 / rgb `0xdfbfa0` |
| 录屏 | videoId `6329980` | — |

**写入结果**：`save-changes` → `ok:true`、`status:completed`、`revision 1562341`、`stale: []`、`updated_fields: [screenshots, gameplay_demo_video]`（幂等键 `cuthalfA-v3-save-materials-20261224`；payload 只含这 2 条 change，`expected` 取服务端现值：旧 5 张数组 / `6319633`，无 force）。读回确认：screenshots 5 张新 url 全部生效、`gameplay_demo_video = 6329980`。

**写入后复核**：
- `precheck-review`：`blockers: []`、`preaudit_status: rejected`，warnings 仍是 **`banner_4` + `square_promo_image` 两条 PREAUDIT**，原文见下 —— **这两条针对的还是旧宣传图**（黄三角形 + 披萨切片拼贴），宣传图位本批未换，属预期，第二批换图后重跑才作数。
- `analyze-status`：`blockers: []`、`suggestions: []`、`warnings: []`。
- `qualification get-status`：**2 项 approved（privacy-compliance、ai-declaration）+ 6 项 pending_upload**，与基线一致；`declared_app_features` 五项全 false、`package_types:["h5"]`、`release_intent:pre_registration`、`version V-20261223` —— **与写入前基线逐项相同，无状态漂移**。
- `get-privacy-progress`：`review_state=approved`、`audit_id=42941`、`effective_state=no_processing`、`personal_data_count=0`、`sdk_count=0` —— 与基线一致；`submit_blockers:[saved_editable_draft_required]`、`withdraw_blockers:[independent_review_required]` 是结构性说明，非本库阻塞。**未做任何 withdraw / submit / 重置。**

**本批踩到的两个脚本坑（已修进 `taptap-apply-materials.py`）**：
1. `values = {...}` 赋值会**覆盖**先前已采集的字段（video 分支会把 screenshots 冲掉）→ 改为 `values[key] = ...`。
2. 截图规则带 `count_range` → **逐张 `+ai-image-validate` 必然误报**「at least 3 image files are required; found 1」且 rc≠0，会把整条链打断 → 改为**整批（目录）校验**，并把校验改为读 manifest 的 `candidates[].valid` 判定，不再因 rc≠0 直接中止。本批整批结果：`valid=True`，5 张全部 valid。

### 4.5 替换日执行清单（逐条可执行，2026-12-24 实测过路径规则）

> **执行脚本**：`docs/compliance/tools/taptap-apply-materials.py` 已把下列步骤 0–5 串成一条命令链（导出 → sha256 存档 → 上传 → 读 expected → 生成 payload → dry-run → `--apply` 才写 → 复核）。
> ```bash
> # 演练（不写任何东西，用现值当 value 验证 payload 生成与 dry-run）
> python3 docs/compliance/tools/taptap-apply-materials.py --noop
> # 正式：先只到 dry-run
> python3 docs/compliance/tools/taptap-apply-materials.py --rev <commit> --assets assets.json
> # 确认 dry-run ok:true 后再真写
> python3 docs/compliance/tools/taptap-apply-materials.py --rev <commit> --assets assets.json --apply
> ```
> `assets.json` 形如 `{"icon":{"path":"…","sha256":"…"},"screenshots":{"files":[{"path":"…","sha256":"…"}]},"gameplay_demo_video":{"path":"…","sha256":"…"}}`。
> 脚本内建的纪律：导出字节只来自 git blob（不读工作区）、交付 sha256 与 git blob 不一致即停、上传前复验导出字节、上传后用服务端返回的 `data.assetId`/`data.url`/`data.info`（**禁手写**）与 `data.videoId`、每条 change 必带 `expected`、数组用 `op:"replace"`、**不用 force**、失败重试用**同一幂等键**（换 key 重投 replace_one 会 400）、**永不调用 submit-review / withdraw**。
> 已实测（2026-12-24 no-op 演练）：`--noop` 跑通，dry-run `rc=0 / ok:true`，生成 payload 5 条 —— icon/banner_4/square_promo_image/gameplay_demo_video 为 `op:"replace_one"` 且带 `expected`+`old_value`，screenshots 为 `op:"replace"` 且 `expected` 为旧 5 张数组。
> ⚠️ **演练抓到的真实坑**：`--data @file` 的路径必须落在 **cwd 内** —— 用绝对路径 `/tmp/taptap-final/changes.json` 会被服务端拒（`input path resolves outside the current working directory`）。正确做法：`cwd=/tmp/taptap-final` + `--data @changes.json`。上传同理：`--data @file` 与素材路径都必须在 cwd 内 → 逐个文件 `cd` 到其所在目录执行。

> **只写指定字段（2026-12-24 队长口径）**：脚本的写入范围 = `--assets` 里**列出的键**，一一对应，**不存在「默认全写」**；未列出的字段既不读也不改、不重传。
> - **第二批（宣传图）**：`assets.json` 只列 `banner_4` 与 `square_promo_image` 两键 → 只上传并写这两个字段；`icon` / `screenshots` / `gameplay_demo_video` **不参与**（icon 现图官方未点名且已合规，换它只是多一次作废风险；截图与录屏第一批已落库、字节已冻结）。
> - **第一批（截图+录屏）**：`assets.json` 只列 `screenshots` 与 `gameplay_demo_video` 两键 → payload 只含这 2 条 change，已实测（见 4.4.1）。
> - `expected` 一律现读服务端现值；`replace_one` 必带 `old_value`；数组用 `op:"replace"`；不使用 force。
> - ⚠️ **写入幂等键按批换新**：同 key 重放会返回**首次**结果 → 拿第一批的键 `cuthalfA-v3-save-materials-20261224` 去写第二批，会被**静默吞掉**（不报错但新图不生效）。第二批用 `cuthalfA-v3-save-promos-20261224`（脚本 `--idem` 参数可指定）。但**同一次失败的重试必须用同一键**（换 key 重投 `replace_one` 因 old_value 已不存在会 400）。

#### 步骤 0：前置核对（收到 commit + 路径 + sha256 时先做）

```bash
cd /Users/huanghaoshu/orca/projects/cut-half
git cat-file -e <commit>:<path> && echo "路径存在"
git cat-file blob <commit>:<path> | shasum -a 256   # 与队长给的 sha256 比对
```

- sha256 **不一致就停下核对**，不猜、不自行取舍。
- 已实测：`git show <commit>:<path> > file` 对 PNG 字节无损（sha256 与 `cat-file` 完全一致，245811B）；分支名可直接用于 `git show <branch>:<path>`，**不必 merge**。
- 已实测：工作区同名文件的字节此时**已与仓库不同**（`d5df9b1b…` vs 仓库 `23303e1e…`）—— 中间态实证，故必须以 git blob 为准。

#### 步骤 1：导出定稿字节到专用目录

```bash
mkdir -p /tmp/taptap-final && cd /Users/huanghaoshu/orca/projects/cut-half
git show <commit>:docs/taptap/assets/shot-01-menu.png   > /tmp/taptap-final/shot-01-menu.png
git show <branch>:docs/art/promo-v2/promo_landscape_v3_a.png > /tmp/taptap-final/promo_landscape_v3_a.png
cd /tmp/taptap-final && shasum -a 256 *          # 存档基线
```

上传路径必须在 cwd 内（绝对路径 / `..` / 越界符号链接会被拒），所以导出到专用目录后再 `cd` 进去上传。

#### 步骤 2：上传取 assetId（顺序：图标 → 横版 → 方形 → 5 截图 → 录屏）

```bash
cd /tmp/taptap-final
taptap-cli upload <file> --app-id 1198434 --dev-id 596287 --idempotency-key <key> --yes --json
taptap-cli upload-video gameplay-9x16.mp4 --app-id 1198434 --dev-id 596287 \
  --scene gameplay_demo_video --idempotency-key <key> --yes --json
```

- 取值：**`assetId` / `url` / `info` 都在顶层 `data`**（不是 `data.result`）；录屏 videoId 在 `data.videoId`（数字）。
- `info` 五项（size / format / width / height / image_ave.rgb）**必须原样取自 upload 返回，禁止手写**。
- 幂等键用稳定 ASCII（不用中文），同一意图续跑必须复用原值。

#### 步骤 3：读 expected（写字段前现读，不要沿用旧记录）

```bash
taptap-cli app get-module --app-id 1198434 --dev-id 596287 --data '{"module_id":"basic-info"}'     --json  # icon
taptap-cli app get-module --app-id 1198434 --dev-id 596287 --data '{"module_id":"assets-upload"}' --json  # 其余四字段
```

`icon` 属 `basic-info`；`banner_4` / `square_promo_image` / `screenshots` / `gameplay_demo_video` 属 `assets-upload`。

**宣传图硬规格（2026-12-24 队长更正，final 必须精确匹配）** —— 服务端 `image_spec` 带 `aspect_ratio`，**比例不符即判不合格**，不是「≥下限」即可：

| 字段 | aspect_ratio | min_width×min_height | **必须精确** | max_file_size_mb |
| --- | --- | --- | --- | --- |
| `banner_4` | 16:9 | 1920×1080 | **1920×1080** | 4 |
| `square_promo_image` | 1:1 | 1440×1440 | **1440×1440** | 4 |
| `icon` | 1:1 | 512×512 | **512×512** | — |
| `screenshots` | 竖版 | 720×1280 | **1440×2560**（本批已统一） | — |
| `gameplay_demo_video` | 9:16 | 720×1280 | **720×1280** | — |

执行脚本已把这条做成**上传前硬断言**（`assert_exact_size`，图片用 PIL 读、录屏用 ffprobe 读），尺寸不等于精确值即停、不上传。反向验证已做：用 1440×2560 撞 `banner_4` 被正确拦下。
**体积以 worker 提交的 commit 为准**：此前记录的 720418 B / 688107 B 是**上一轮候选**（`landscape_v3_a` / `square_v3_a`）的体积，**不是 final**，final 字节与体积一律从 git blob 复测。

**🚦 固定闸口：字节级写入前，必须把 expected 现值对象原文贴给队长过目并等放行**（2026-12-24 队长定，本项目固定流程，不得跳过）。
- 贴的是 `get-module` 读回的**原样 JSON**（`current_value` 整段，含 `url` 与 `info` 五项），不加解释性改写。
- **时机是「上传完成、写入之前」** —— 预读可以提前贴，但真正写入前那一轮必须**现读一次**再贴（服务端的现值可能已变，不能沿用预读或旧记录）。
- 队长放行后才执行 `save-changes --yes`；未放行一律停在 dry-run。

**图标来源待队长裁决（2026-12-24）** —— 三枚候选都会通过官方 icon 校验，**只能选一枚**（两枚来源会在字节冻结与「同一时刻」判据上打架）：
| 候选 | 来源 | 内容 | sha256 |
|---|---|---|---|
| A（推荐） | 主程素材批次 `docs/taptap/assets/icon-512.png` | 圆形西瓜 + 右下角一把刀，米黄渐变底，无文字/无圆角/无底板，64px 可辨，官方 `valid: true` | `1ea2c7bd…` |
| B | v3 worker 按「被切一半的圆形 + 瓜瓤切面」另画 | 与 v3 宣传图同源；须与素材批次**同一 commit** 交付 | 待出 |
| C（不推荐） | 构建自带 `dist-itch/icons/icon-512.png` | 橙底 + 浅色块被橙色斜缝切开，语义最贴「切」，但与另两枚均不同源；dist 不入库 → 需另行提交 | `05387dfd…` |

官方 `icon` 规则的 `reference_rules` 原文「prefer ... **existing icon** as the reference」→ 沿用既有图标是加分项，故推荐 A。

#### 步骤 4：构造 changes.json 并 dry-run → 写入

```json
{"app_id":1198434,"changes":[
 {"field_id":"icon","op":"replace_one","expected":<旧图标对象>,"old_value":<旧图标对象>,"value":{"url":"<新>","info":{...}}},
 {"field_id":"banner_4","op":"replace_one","expected":<旧横版>,"old_value":<旧横版>,"value":{...}},
 {"field_id":"square_promo_image","op":"replace_one","expected":<旧方形>,"old_value":<旧方形>,"value":{...}},
 {"field_id":"screenshots","op":"replace","expected":<旧5张数组>,"value":[<新5张>]},
 {"field_id":"gameplay_demo_video","expected":6319633,"value":<新videoId数字>}
]}
```

```bash
taptap-cli app save-changes --app-id 1198434 --dev-id 596287 --data @changes.json --idempotency-key <key> --dry-run --json
taptap-cli app save-changes --app-id 1198434 --dev-id 596287 --data @changes.json --idempotency-key <key> --yes --json
```

- 每条 change **必须带 `expected`**；未填字段（`filled:false` 且无 `current_value` 键）→ `expected: null`。
- 数组字段 op 闭集 `append/remove/replace_one/replace`；`replace_one` 必须带 `old_value` **且** `expected`。
- **不用 `force=true`**。

**跨模块一次写入（未真实验证，有回退）**：`changes` 是扁平字段列表，CLI schema 对模块无任何限制表述；`icon` 属 `basic-info`、其余四字段属 `assets-upload`。但 **`--dry-run` 只回显请求、不做服务端校验**（`data` 里只有 `operationId` 与 `request`，无 validation 字段）→ 跨模块是否被服务端接受**尚未验证**。
若真写返回 400：服务端不会写入任何东西 → **不重试同样组合**，改为拆两笔（先 `basic-info` 的 icon，再 `assets-upload` 的四字段），各用独立幂等键。

**失败重试必须用同一个幂等键**：schema 明示「同一 Idempotency-Key 重放返回首次结果；**换新 key 重投 `replace_one` 会因 old_value 已不存在返回 400**」。换键重投不是恢复手段。

**iOS 变体字段本次不写**：`icon_ios` / `banner_4_ios` / `square_promo_image_ios` / `screenshots_ios` / `title_ios` / `description_ios` 全部 `state: optional`、`filled: false`、无 `current_value` 键 → **不阻塞提审**，本次只写通用（Android 侧）那 5 个字段。若日后要覆盖 iOS，需另上传一份素材并再写 6 个字段。

**其它 schema 硬规则**（照做即可）：
- 图片值必须带**完整 info 五项**（`url` + `info{size,format,width,height,image_ave.rgb}`），缺一即 400；URL 必须来自素材库上传，外部地址不能直接写。
- `replace_one` 缺 `old_value`、新值为空、新值多于 1 个、`old_value` 未命中 → 均 400。
- 数组字段 op 闭集 `append/remove/replace_one/replace`，对 `screenshots` / `screenshots_ios` 与 `app_platforms` 均生效；数组的 `remove` 选择器可只给 URL。
- **不用 `force=true`**（schema 也把它列为「显式覆盖最新值、跳过 expected 校验」，是最后手段不是自动恢复手段）。

#### 步骤 5：复跑并回报

```bash
taptap-cli app analyze-status  --app-id 1198434 --dev-id 596287 --json
taptap-cli app precheck-review --app-id 1198434 --dev-id 596287 --json
```

看 `preaudit_status` 与 `blockers`。**只读预检不构成提审**；`submit-review` 仍锁死。

#### 步骤 5.1：写入后必须复核资质审核状态（换素材可能触发重审需求）

写入物料是改 app 资料，**可能连带影响已通过的资质审核** —— 所以写入后除了复跑预检，还要复核资质状态，与写入前基线逐项比对：

```bash
taptap-cli qualification get-status           --app-id 1198434 --dev-id 596287 --json
taptap-cli qualification get-privacy-progress  --app-id 1198434 --dev-id 596287 --json
```

**写入前基线（2026-12-24 实测，写入后应完全一致）**：

| 项 | 基线值 |
|---|---|
| `qualifications[privacy-compliance].status` | `approved` |
| `qualifications[ai-declaration].status` | `approved`（`submitted_fields: ["aigc_qualification"]`） |
| `get-privacy-progress.result.review_state` | `approved` |
| `get-privacy-progress.result.audit_id` | `42941` |
| `get-privacy-progress.result.effective_state` | `no_processing` |
| `get-privacy-progress.handoff.userActionRequired` | `false` |
| `assessment.material_summary.age_grade` | `12` |
| `assessment.read_state` / `package_conflict` | `complete` / `false` |
| `assessment.declared_app_features` | 五项全 `false`（`has_ai_content`/`has_in_app_purchase`/`has_ip_authorization`/`has_text_story_simulation`/`is_internet_required`） |
| `assessment.package_types` / `release_intent` | `["h5"]` / `pre_registration` |
| 其余 6 项 qualification | `pending_upload` 且 `has_saved_material: false`（H5 下为 not_applicable 的正常态，非阻塞） |

**比对要点**：若写入后出现 `privacy-compliance` / `ai-declaration` 从 `approved` 变为非 approved，或 `handoff.userActionRequired` 变 `true`，**说明写入触发了资质重审** → **立即停下回报**，不自行 withdraw / submit / 重置任何审核。

### 4.5.1 第二批宣传图写入记录（2026-12-24 已执行，只写 banner_4 + square_promo_image）

**交付字节**（worker 提交于 `origin/hhs44/stage2-promo-v2`，commit `084490e23b76aaf26cbb720f2feeccd89a4d96cf`）：
```
docs/art/promo-v2/promo_landscape_final.png  sha256 d21dea18d359633e6f8f709fbeb5ece7cd74f369dd4f9ab92c0b1147ee9c7463  精确 1920×1080  955622 B
docs/art/promo-v2/promo_square_final.png     sha256 a26a95f41b3f77ba84ac44d1eb0b387ef98493e46b745171e62ef03591db7b4b  精确 1440×1440  828646 B
```
官方 `asset-library +ai-image-validate --rule header_banner / square_promo_image`（单张）均 `ok=true / valid=true`。

**上传**（顶层 `data`，info 五项原样取服务端，禁手写）：
```
landscape → assetId 1681239  url …/c2abcce337c696be11d2ef767e25436c.png  info{png,1920,1080,size 955622,image_ave.rgb 0xbe9e7f}
square    → assetId 1681243  url …/c4fd1f34b1c107057075847599f94997.png  info{png,1440,1440,size 828646,image_ave.rgb 0xddbd9d}
```
服务端 `info.size` 与 git blob 字节数相同 → 上传的就是锁定的那批字节。

**写入**（键 `cuthalfA-v3-save-promos-20261224`，只 2 条 `replace_one`，带 expected+old_value，无 force）：`ok=true / status=completed / revision=1562341 / stale=[] / updated_fields=[banner_4, square_promo_image]`。

**precheck-review 对比（关键）**：blockers `[]`；warnings 仍 2 条 PREAUDIT，但**判词已完全改指**——
- ✅ 消失：上一轮的「拼贴感强」「白线横穿标题」「背景无角色/UI/图标/场景道具等可识别游戏美术元素」**三条全部不再出现**；
- ⚠️ 新判词（原文）：
  - banner_4：「16:9宣传图的标题“切得刚刚好”排版较为生硬，文字后方叠加的深灰色羽化阴影块与画面背景融合度较低，整体呈现临时排版感。建议对标题文字进行更精致的美术设计与构图排版，使其与游戏画风自然融合。」
  - square_promo_image：「1:1宣传图的标题“切得刚刚好”直接放在左下角并垫有生硬的深灰色羽化阴影，文字与背景及画面元素缺少融合，整体构图较为零散。建议重新优化画面视觉中心和标题排版设计，提升宣传图整体质感。」
- `preaudit_status` 仍为 `rejected` → **按队长口径贴原文回报，不自行改图**。
→ 新问题指向**标题后那块深灰羽化底带**（机审读成「生硬阴影块 / 临时排版感」）与**方形标题位于左下角显得构图零散**，不再指向背景美术或拼贴。

**基线比对（全部无漂移）**：`analyze-status` blockers/suggestions/warnings 全空；`qualification get-status` 8 条 = **2 approved**（privacy-compliance、ai-declaration）+ **6 pending_upload**；`declared_app_features` 五项全 false、`package_types=["h5"]`、`release_intent=pre_registration`；`get-privacy-progress` `approved / audit_id=42941 / effective_state=no_processing / personal_data_count=0 / sdk_count=0`。

**读回确认**：`banner_4` → url `…/c2abcce3…` + info{0xbe9e7f, 955622}；`square_promo_image` → url `…/c4fd1f34…` + info{0xddbd9d, 828646}；**未被波及**：`icon`（basic-info `…/ecce9a0a…` 512×512 / 74330 B）、`screenshots` 5 张（原 url 与尺寸体积一致）、`gameplay_demo_video` `6329980`。
> 📌 **icon 在 `basic-info` 模块，不在 `assets-upload`** —— 读回比对时别在 assets-upload 里找（那里没有 icon 字段）。

**工具变化**：`taptap-apply-materials.py` 新增 `--preloaded <json>`（已上传完时跳过上传，直接现读 expected → 生成 changes → dry-run → 写入），避免重复上传产生冗余素材；`--noop` 已回归。

### 4.5.2 第三轮（宣传图 v4）待命口径（2026-12-24 队长开单）

第二批（v3）写入后 **precheck 仍 rejected**，但判词已从「素材来源/光影」层整体移到**排版与构图层**（构图松散、小水果零散、视觉中心不突出、标题背后深色模糊衬底与背景融合度低）。v3 已冻结在 git 与服务端，**不回滚、不自行再改图**；v4 由队长的单条 worker 线产出（`origin/hhs44/stage2-promo-v4`），避免双线漂移。

**v4 的四条改法（队长给 worker）**：① 主体放大成唯一视觉焦点，配角水果减到 2~3 颗、成组有层次；② **删掉标题下的深色渐变衬底**，改成画面内的木牌/纸标/刻字台面（用 `public/assets/ui/` 现有材质当牌底，与画面有前后遮挡）；③ 标题做精致：书法感字形、描边 + 与光向一致的投影/高光、配色与暖调协调；④ 光影融合：主体/配角/招牌/台面同源同透视，交界处接触暗部 + 色彩溢出，无硬边色块。方形必须是横版的自然方形适配、同一设计。

**我这边的待命项（不碰图）**：
- 验收闸口**沿用不变**：可达性 → 两道闸口（清单命中真实素材 + 脚本引用仓库贴图）→ 像素贴图核验（弱纹理只看参考值）→ sha256 → 精确尺寸 1920×1080 / 1440×1440 → 体积 ≤4MB → 官方 `+ai-image-validate`（`header_banner` / `square_promo_image`）→ **上传后等队长放行 → 现读 expected 原文贴队长 → 队长放行 → 才写入**。
- 工具无需改动：`verify-promo-commit.py` 可直接吃 v4 的 commit（`<commit>:<path>` 读字节）；`taptap-apply-materials.py --preloaded` 支持「上传完再直写」，避免重复上传。
- ⚠️ **写入幂等键必须用第三批新键 `cuthalfA-v3-save-promos-v4-20261224`**（脚本 `IDEM_WRITE_BATCH3`）—— 前两批的键 `cuthalfA-v3-save-materials-20261224`（第一批）与 `cuthalfA-v3-save-promos-20261224`（第二批）都已用过，重用会被**静默吞掉**（返回首次结果、不报错但新图不生效）。同一次失败重试仍必须用同一键。
- ⚠️ **上传幂等键同样按批换新**（2026-12-24 补记，此前只准备了写入键）：上传同 key 重放**不会重复上传，而是返回上一次的 assetId** —— 第三批若复用第二批的上传键，就会拿到**旧图的 assetId** 并把旧图写回字段（极隐蔽，且 precheck 判词会指向旧问题）。第三批上传键已备好（脚本 `IDEM_UPLOAD_BATCH3`）：
  ```
  banner_4           → cuthalfA-v3-upload-promo-landscape-v4-20261224
  square_promo_image → cuthalfA-v3-upload-promo-square-v4-20261224
  ```
  → **三批三套键**（写入 ×3、上传 ×3），同批重试同键、跨批换键。
- 🛡️ **上传后三项核对（防呆，已做进脚本并自测）** —— `assert_upload_fingerprint()`，任一项不符**立刻停、不进入写入**：
  ① **sha256** = 导出字节 = commit 里那张图的 sha256（不能只信文件名）；
  ② **assetId ≠ 上一批的值**（内置 `PRIOR_ASSET_ID`：banner_4=1681239、square_promo_image=1681243、录屏=6329980）—— 相等即说明上传键被复用或传了旧字节；
  ③ **info.size = git blob 字节数**（服务端 info 五项原样取，不手写）。
  自测四例：正常 → 打印三项并通过；assetId 撞旧值 → 拦截；info.size 不符 → 拦截；无 assetId → 拦截。
  可用 `--prior-asset-id <json>` / `--upload-idem <json>` / `--upload-idem-batch3` 覆盖内置值。
- 📌 **第三批执行顺序（队长 2026-12-24 定，一次问完不来回）**：
  1. 上传（从 git blob 导出 → 复测 sha256 → 官方 validate → 上传 → **三项核对**）；
  2. **先跑一次 dry-run（不写入）**，把 payload 两条 change 原文贴队长；
  3. 同时贴齐**四项**给队长一次看完：① payload 两条 change 原文 ② 三项核对结果（sha256 / assetId≠旧值 / info 五项）③ expected 现值原文（现读，不沿用预读）④ 官方 validate 结果；
  4. 队长放行 → 才写入：用**第三批写入键** `cuthalfA-v3-save-promos-v4-20261224` + `--preloaded`（**不重复上传**，直接吃已上传的 url/info/assetId）。
- 🔁 **写入后读回核对（第④步，已做进脚本并自测）** —— `assert_readback()`：写完立刻现读 `assets-upload`（icon 在 `basic-info`），逐字段比对**本次写入的值**：
  - 图片字段：**url 精确串相等** + **info 指纹五项**（format/width/height/size/image_ave）全相等；
  - 视频字段：videoId 相等；
  - 不一致 → 停下并打印**现值原文**（提示「写入已发生 → 立刻贴原文给队长，别自行重写」）。
  - ⚠️ **事实：服务端 current_value 不含 assetId**（实测只有 url + info）→ 无法在读回时直接比对 assetId；改用 **url 精确串**锁定 —— url 是内容哈希文件名（`img-tc.tapimg.com/market/images/<hash>.png`），不同批次必然不同；assetId 的比对发生在**上传那一刻**（三项核对第②项）。
  - 自测四例：读回==本次写入 → 通过；读回是上一批 url → 拦截；url 对但 info.size 不符 → 拦截；字段读回不存在 → 拦截。
- 🗃️ **素材库冗余**：第二批那批（1681239 / 1681243）已写进字段，第三批用新上传键 → 新 assetId，**素材库里会同时留着旧图与新图，属预期**；字段只指向新图即可，不做清理（避免多余上传动作）。

### 4.6 `miniapp_ad_enabled` 这类「声明型」必填项

该字段 `options` 只有 `["false"]`（账号无小游戏广告变现权限是既成事实），选「关闭」是**声明**而非申请开通 —— 不需要主人联系厂商管理员，H5 形态同样必须显式声明。

## 五、执行边界

- 提审继续锁死：美术与 UI 改造完成 → 队长抽玩 → 质检官门禁 → 才提审。在此之前**不 precheck-review、不 submit-review、不撤审、不动 1195532**
- 唯一例外：**`precheck-review` 是只读预检，不构成提审**，可在替换后用于确认 `preaudit_status` 与 blockers（2026-12-24 已在队长要求下跑过一次用于清 `MINIAPP_AD_CHOICE_REQUIRED` 阻塞）。`submit-review` 仍然锁死，**不放行不提交**
- 替换前不上传任何新版素材；现有 8 张图与 videoId 6319633 保留到替换当日
- ICP 备案仍走主人侧（item 65），不代填证件
- 隐私与 AI 声明已提交审核，**提交后不撤审、不重置**；若被驳回或要补材料，先回报不自行补
