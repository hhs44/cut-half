# 切得刚刚好 · TapTap 宣传图（final）

TapTap 预检（机审）连续两轮驳回 v1/v2/v3，原话是「背景简单 + 主体纯色贴图 + 拼贴感强 +
标题基础字体描边」，v3 a2 的实看判词是「背景是虚化的米灰色几何分块，**无角色、UI、图标或
场景道具等可识别游戏美术元素**」「文字、卡通西瓜与背景在风格和光影上较分离，像后期叠加的
合成画面」。

final 换掉的是**背景与渲染语言**，不是继续在 v3 上调参：

- 背景 = `public/assets/ui/game.png` 台面材质 **+ 7 张仓库真实水果贴图**（strawberry /
  lemon / kiwi / apple / banana）**+ 游戏内元素**（切割轨迹带、果汁飞溅、多边形台面接缝高光）
- 主体与配角水果**全部直接读取仓库贴图字节**（`Image.open(public/textures/*.png)`），
  没有任何程序化重画的水果；刀光/果汁/接缝高光是程序化叠加
- 横版与方形**同源**：同一批贴图、同一光向（0.74, 0.14）、同一台面材质与同一像素比例
  （`COUNTER_SCALE = 1920/720`），方形只是取景窗口不同 → 同一张台面、同一颗西瓜

## 交付件（final）

| 文件 | 尺寸 | 字节 | sha256 |
|---|---|---|---|
| `promo_landscape_final.png` | 1920×1080 | 955 622 | `d21dea18d359633e6f8f709fbeb5ece7cd74f369dd4f9ab92c0b1147ee9c7463` |
| `promo_square_final.png` | 1440×1440 | 828 646 | `a26a95f41b3f77ba84ac44d1eb0b387ef98493e46b745171e62ef03591db7b4b` |

- 合成输入清单：`promo-inputs.json`（**顶层 list**，`[{path, size, sha256}, ...]`）
- 每张贴图在画面中的用途：`promo-inputs-usage.json`（哪颗水果、放在画面哪个位置）
- 图标：**不在本轮范围**。沿用主程已交付的 `docs/taptap/assets/icon-512.png`
  （512×512，官方 icon 规则已 valid、已在 `origin/main`）。

## 复现

```bash
cd <repo-root>
python3 docs/art/promo-v2/gen_promo_v2.py --final      # 两张 final + 输入清单 + 用途说明
python3 docs/art/promo-v2/gen_promo_v2.py               # v3 候选（归档用）
```

固定随机种子 → 字节可复现；PNG 不写入时间戳元数据。

## 合规闸口自测

```bash
python3 docs/compliance/tools/verify-promo-inputs.py \
  docs/art/promo-v2/promo-inputs.json \
  --script docs/art/promo-v2/gen_promo_v2.py
```

exit 0；闸口 1.0 命中真实素材 7 条，闸口 2.0 脚本路径引用命中 10 条。

## 每张真实贴图在画面中的用途

| 贴图 | 画面角色 | 位置 |
|---|---|---|
| `public/assets/ui/game.png` | 台面材质层（底） | 整幅；横版取 `src_x=0, src_y=380`，方形取 `src_x=90, src_y=380`（同一像素比例） |
| `public/textures/watermelon.png` | **主体：大西瓜，切开一刀** | 横版 (1330, 585) 直径 600；方形 (980, 790) 直径 470 |
| `public/textures/strawberry.png` | 远景配角（心形水果） | 横版上方偏左 (1015, 178)；方形上方偏左 (770, 232) |
| `public/textures/lemon.png` | 远景配角 | 横版右上角 (1755, 232)；方形右上 (1310, 300) |
| `public/textures/kiwi.png` | 远景配角 | 横版左上角 (640, 214)；方形左上 (470, 262) |
| `public/textures/apple.png` | 近景配角 | 横版左下 (862, 906)；方形左下 (640, 1092) |
| `public/textures/banana.png` | 近景配角 | 横版右下 (1610, 934)；方形右下 (1170, 1122) |

程序化叠加（不计入输入清单，但都是游戏内元素的复刻）：切割轨迹带（对齐
`render/BladeTrail.ts` 的半透明白色斜带）、切口汁液飞溅点、多边形台面接缝高光
（从 `game.png` 自身的暗接缝提取并偏移加亮）、标题下的深色渐变遮罩。

远景水果带大气透视雾（越远越向台面色调收敛），近景保留饱和度 —— 画面有纵深，
不是平铺的贴纸。

## v3 候选（归档）

- 脚本：`docs/art/promo-v2/gen_promo_v2.py`（程序化生成，固定随机种子 → 字节可复现）
- 复现命令：

  ```bash
  cd <repo-root>
  python3 docs/art/promo-v2/gen_promo_v2.py              # 横版 + 方形
  python3 docs/art/promo-v2/gen_promo_v2.py --only landscape
  python3 docs/art/promo-v2/gen_promo_v2.py --only square
  ```

- 候选（6 张，归档；最终以本目录实际文件为准）：

  | 文件 | 尺寸 | 字节 | sha256 |
  |---|---|---|---|
  | `promo_landscape_v3_a.png` | 1920×1080 | 720 418 | `faeaec469243908279c0ba01d1749a3511b85b36552ece162d261d4e35f21703` |
  | `promo_landscape_v3_b.png` | 1920×1080 | 686 666 | `a34f1dd38070e425f98474446ce55e7f40f459984615015e5a6f696370bb01e5` |
  | `promo_square_v3_a.png` | 1440×1440 | 688 107 | `dfe20579bd71a370632f6957ea331af4bbbacff98331cf9969e8420b43fc5799` |
  | `promo_square_v3_b.png` | 1440×1440 | 683 101 | `392f85a3cbe26cb39ffb142e9d618676db65980a3c9c5cc0521e147e2f38ddc1` |
  | `promo_landscape_v3_a2.png` | 1920×1080 | 729 053 | `b9995fbc8a5f201a…` |
  | `promo_square_v3_a2.png` | 1440×1440 | 688 406 | `431d62e8676ce356…` |

  全部远低于官方 4MB 上限（横版/方形/图标同为 4MB）。

- 图标：**不在本目录产出**。沿用主程已交付的 `docs/taptap/assets/icon-512.png`
  （512×512，`sha256` `1ea2c7bd…`），官方 `reference_rules` 偏好沿用既有图标符号，
  且它已在素材批次内、与截图/录屏同 commit，「同一时刻」判据天然成立。

## 每版一行说明

| 候选 | 构图 | 光照方向 | 标题位置 |
|---|---|---|---|
| `promo_landscape_v3_a` | 圆盘主体偏右下占右半幅，西瓜纹理圆盘被斜切一刀、切口线右上→右下、缺口贴盘缘斜切走保留大半盘；果汁与粒子溅在盘前 | 主光来自画面右上（0.66, 0.24），台面上方一片窗光池，向左下衰减 | 左侧留白区居中（520, 540），行楷白字 + 深棕描边 + 同向投影，不压主体 |
| `promo_landscape_v3_b` | 主体偏左下，西瓜圆盘切口线左上→右下、缺口贴盘缘；果汁溅在左下前景 | 主光来自左上（0.30, 0.22），暗部在右下 | 右侧留白区（1450, 560），行楷白字 + 深棕描边 + 同向投影 |
| `promo_square_v3_a` | 方形 = 横版同一场景语言的 1:1 适配：主体居中偏上，切口斜切、缺口贴盘缘留大半盘，果汁在下 | 主光来自上方偏右（0.52, 0.20） | 底部居中（720, 1215），行楷白字 + 深棕描边 |
| `promo_square_v3_b` | 同上，切口角度改为左上→右下、盘心略偏左，其余一致 | 主光来自上方偏左（0.44, 0.18） | 底部居中（720, 1230），行楷白字 + 深棕描边 |

## 合成输入清单（逐个文件 + git blob sha256）

rev = `origin/main` HEAD = `5d47f52e6242afed42f8e3dabbed31b66dac8871`
（工作区副本与该 rev 的 blob 逐字节一致，已核对）

| 输入 | 用途 | `git cat-file blob <rev>:<path> \| shasum -a 256` |
|---|---|---|
| `public/assets/ui/game.png` | 台面材质层（程序化裂纹石材，纯材质、无 HUD/文字） | `5eb7dc30fa9c18312971e32de66f6052bd4f8966343fb5f2341a427d1e7ff345` |
| `public/textures/watermelon.png` | 主体：西瓜纹理（`emoji:🍉` 绑定，`fit: cover`，`scale: 1.1`） | `fef119ec94a8cdf3d5729ee165c9daffc3cba056a9b7bdd5b29f50c2230eb40f` |

标题字体（系统字体，非仓库资产，不参与 git blob）：

| 字体 | 路径 | sha256 |
|---|---|---|
| Xingkai SC Bold（index 0） | `/System/Library/AssetsV2/com_apple_MobileAsset_Font8/13b8ce423f920875b28b551f9406bf1014e0a656.asset/AssetData/Xingkai.ttc` | `c98c343f2ce468b8db651c20ed287015b913e8e4189bfd54911eaa3270ff7e20` |

未使用任何第三方版权素材；`menu.png` / `levelselect.png` / `achievements.png`
等整屏 UI 截图一律不作背景。

## 切割语义（忠于真实玩法）

源码事实：`render/shapeDraw.ts` + `render/textures.ts` ——
切割是 **Pixi `Graphics.cut()` 真挖洞（2D 平面）**，被切掉的部分直接消失，
**露出后面的背景**，游戏里**没有立体切面、没有果肉断面**。

因此 v3：

- 主体轮廓取真实关卡对象 `ch1-05-circle` 的**圆形**，表面是真实 `watermelon.png` 纹理；
- 给 sprite 的 alpha 加**斜向切口 mask**，真的把盘体一侧挖掉 → 缺口后面就是
  `game.png` 台面（不是画上去的白线、不是贴图）；
- 白色刀光 + 少量黄/橙/白小圆点粒子压在**切口边缘**（与游戏内一致）；
- 不画果肉断面。

## 光照与体积（把主体嵌进台面，而不是贴上去）

| 环节 | 做法 |
|---|---|
| 圆盘厚度 | 盘体轮廓向下偏移的窄带 = 外皮侧面（压暗、去饱和） |
| 接触阴影 | 由主体自身 alpha 轮廓偏移 + 模糊生成，贴着台面，方向随主光 |
| 环境遮蔽 AO | 紧贴盘缘的一圈暗部 |
| 台面反射 | 以盘底为轴竖直镜像 + 模糊 + 向下渐隐（石材微反射） |
| 颜色溢出 | 绿皮的绿色向台面溢出一圈柔光 |
| 重新打光 | 主体按场景主光方向再乘一层光照场，与台面渐变一致 |
| 统一光源 | 全图只有一处主光：台面上一片柔和光池 + 四周衰减 + 暗角 |

## 文字

- 只有游戏名「切得刚刚好」五个字；无英文、无副标题、无小字胶囊、无 HUD 残留。
- 字体：华文行楷 Xingkai SC Bold，逐字微旋转/缩放/升降 + 干笔飞白 alpha 纹理
  → 书法字形，不是基础黑体加描边。
- 填色奶白 + 深棕描边（`#3A200E`）+ 与主体同光源方向的投影。
- 标题不压主体、无任何元素横穿。
- 对比度（奶白字色 vs 周围背景像素，脚本自动压暗标题区并收敛到阈值）：

  | 候选 | 对比度 |
  |---|---|
  | `promo_landscape_v3_a` | 5.00:1 |
  | `promo_landscape_v3_b` | 5.72:1 |
  | `promo_square_v3_a` | 7.50:1 |
  | `promo_square_v3_b` | 7.91:1 |

## 与旧版（v1 / v2）的差异

| | v1 / v2 | v3 |
|---|---|---|
| 母图 | 手工绘制的木纹台面 + 贴图式主体（v1）/ 程序化木纹场景（v2） | 游戏真实资产：`game.png` 材质层 + `watermelon.png` 真实纹理 |
| 主体 | 完整西瓜切面贴图直接摆上去 | 真实圆形对象被斜切一刀，缺口真挖空、透出台面 |
| 切割 | 一条压在完整体上的白色发光斜线 | alpha 上的斜切口 mask + 只压在缺口边缘的刀光与粒子 |
| 体积 | 无接触阴影 / 无 AO / 无台面反射（拼贴感主因） | 厚度侧壁 + 接触阴影 + AO + 反射 + 颜色溢出 + 同源重新打光 |
| 光照 | 混合渲染语言 | 全图单一主光 |
| 文字 | 基础字 + 描边，HUD 残留 | 行楷美术字，单一游戏名，高对比，无横穿 |
| 背景 | 曾用整屏 UI 截图 | 仅用 `game.png` 纯材质层（无 HUD） |
| 图标 | 脚本自产 | 沿用主程 `docs/taptap/assets/icon-512.png` |
