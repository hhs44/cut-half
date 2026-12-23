# TapTap A 路线（H5 形态新 app）字段与物料复用清单

> 前提：主人拍板走 A = 新建 H5 形态 app（app_id 会变、资料重录、预约审核重跑）。
> 现状：app_id 1195532（mini_app 形态）已提交资料审核 audit_id 1556850 / version_id 1556850，状态「审核中」，**不撤审不重置**。
> 本清单 = 新 app 上要原样复刻的全部内容与操作顺序，可直接给脚本化用。
> 生成时间：2026-12-23 · app_id 1195532 · developer_id 596287 · taptap-cli v2026.12.20

## 0. 建 app 前的口径（不可省）

| 项 | 值 | 说明 |
|---|---|---|
| developer_id | 596287 | 厂商「正好一刃工作室」，已认证 |
| 包体类型 | **`h5`** | **建 app 时就选 H5** —— 声明创建后不可改（两条门禁实测 422，见 item 58） |
| app 名 | 「切得刚刚好」 | 不得带「极速版」等搜索词后缀 |
| 分类 | `casual` | |
| 适龄 | 12+ | 取严，审核规范口径；启动页与商店页都要标 |
| 发布状态 | 预约（`region_flag_android/ios = 3`） | 预约态不卡包体与资质 |

建 app 是**不可逆写入且 app_id 会变**，必须主人明确点头后，先 `--dry-run` 把每步预览给主人看再执行。

## 1. 物料（全部已在素材库，新 app 需重新上传）

新 app 的素材库是空的，**所有文件都要重新上传**，不能跨 app 复用 assetId。

| 素材 | 源文件（仓库路径） | 规格 | 幂等键（新 app 用新键） |
|---|---|---|---|
| 图标 | `docs/taptap/assets/icon-512.png` | 512×512 PNG 直角，73,915 B | `cuthalf-img-icon-<appid>-2026xxxx` |
| 横版宣传图 | `docs/taptap/assets/promo-1920x1080.png` | 1920×1080 PNG，1,430,511 B | `cuthalf-img-banner-<appid>-...` |
| 方形宣传图 | `docs/taptap/assets/promo-square-1440.png` | 1440×1440 PNG，1,070,181 B | `cuthalf-img-square-<appid>-...` |
| 截图 1 | `docs/taptap/assets/shot-01-menu.png` | 1440×2560 PNG | `cuthalf-img-shot01-<appid>-...` |
| 截图 2 | `docs/taptap/assets/shot-02-levels.png` | 1440×2560 PNG | `cuthalf-img-shot02-<appid>-...` |
| 截图 3 | `docs/taptap/assets/shot-03-cut.png` | 1440×2560 PNG | `cuthalf-img-shot03-<appid>-...` |
| 截图 4 | `docs/taptap/assets/shot-04-clear.png` | 1440×2560 PNG | `cuthalf-img-shot04-<appid>-...` |
| 截图 5 | `docs/taptap/assets/shot-05-shape.png` | 1440×2560 PNG | `cuthalf-img-shot05-<appid>-...` |
| 实机录屏 | `docs/taptap/assets/gameplay-9x16.mp4` | 9:16 mp4，690,673 B | `cuthalf-video-gameplay-<appid>-...` |

**不要上传**：`splash-preview.png`（启动页证据图）、`age-rating-12plus.png`（适龄标识证据图）—— 都不是资料字段素材。

上传命令形态：

```bash
taptap-cli upload docs/taptap/assets/<name> --app-id <NEW> --dev-id 596287 \
  --idempotency-key <stable-ascii-key> --dry-run     # 再 --yes
taptap-cli upload-video docs/taptap/assets/gameplay-9x16.mp4 --app-id <NEW> --dev-id 596287 \
  --scene gameplay_demo_video --idempotency-key <key> --dry-run   # 再 --yes
```

**图片的 `info` 五项必须来自 upload 回执的 `data.info`**（size/format/width/height/image_ave.rgb），禁止手写或估算 —— 写入字段时用它原样填。

## 2. 资料字段（新 app 上原样复刻）

### 2.1 basic-info

- `title` = `切得刚刚好`
- `category` = `casual`
- `description` = 下列全文（注意：不要有多余空行，正文按原样）

```
手指自由挥刀划过物体，系统会把你的刀路自动取直，再按直线两侧的面积判定——切出的面积正好是一半（50%）才算赢，差 1% 也是失败。

单指操作，一刀定胜负。慢慢画准，比手快更重要。

- 自由挥刀：刀路随意，系统自动取直，不要求手稳
- 精准判定：只看切出的面积比例，50% 才是正解
- 逐关进阶：形状越来越刁钻，从矩形到圆形、三角形，再到多段轮廓
- 失败不气馁：每次落刀都有近失手提示，慢慢逼近那条中线

一局几十秒，通勤、排队、睡前都能玩。失败了不惩罚你，只告诉你差多少，下一刀更准一点。
```

- `icon` = 上述图标 upload 回执的 `{url, info}`

### 2.2 assets-upload

- `banner_4` = 横版宣传图 upload 回执 `{url, info}`
- `square_promo_image` = 方形宣传图 upload 回执 `{url, info}`
- `screenshots` = 5 张截图的 `[{url, info}, ...]`（数组顺序：menu → levels → cut → clear → shape）
- `gameplay_demo_video` = 录屏 upload 回执的**数字 videoId**（不是对象）

### 2.3 profile-promotion

- `promotion_material_type` = `GAMEPLAY_DEMO`（首页推荐选录屏；options = BANNER_4 / GAMEPLAY_DEMO / TRAILER）
- `promotion_text` = `一划定胜负：切出的面积正好一半才算赢，差1%也失败`
  - **长度限制 25 字符**（服务端硬校验，超了整批 400 全不写入）。第一版文案超了 25 字被拒，全量重写后才成功 —— 别踩这个坑。

### 2.4 developer-info

- `developer_type` = `developer`
- `developer_message` = 下列全文（314 字，原样填，不要改写）

```
「切得刚刚好」是一款竖屏单手操作的休闲益智小游戏。

玩法很简单：手指在屏幕上自由划一道，系统会把刀路自动取直，然后按直线两侧的面积判定结果——切出的面积正好是一半（50%）才算过关，差一点也算失败。所以每一刀都不靠手快，靠手准。

我们希望你玩的时候能感受到那种「再来一刀」的较劲：明明只差百分之几，明明形状只是稍微歪了一点，但就是差那么一点。这种把误差压到最小的手感，是我们做这个游戏最想给你的东西。

游戏内容：数十个关卡，形状从规则矩形到圆形、三角形，再到带凹凸的复杂轮廓；每关都有近失手提示，帮你看清差在哪里。通关全部关卡后还有无尽挑战。

没有内购，没有体力限制。慢慢玩，把每一刀都切到刚好。

—— 正好一刃工作室
```

### 2.5 platform-status（预约状态）

- `region_flag_android` = `3`（预约），`region_flag_ios` = `3`（预约）
- `app_platforms` = `["MOBILE"]`

### 2.6 release-settings

- `release_schedule` = `{"kind":"manual"}` —— **预约不是 release_schedule 的值**（它只有 immediate / scheduled_exact / manual 三值）；预约由 `region_flag_*=3` 表达。

### 2.7 未填字段（当前 app 也没填，新 app 可同样留空）

`description_ios` / `icon_ios` / `title_ios`（继承 Android，可不管）、`trailer`、`pc_package_id`、`author_name` / `publisher_name`。

## 3. 字段写入纪律（read-before-write）

```bash
# 每条 change 必须带 expected = 该字段当次 get-module 返回的 current_value（新 app 上多为 null）
taptap-cli app save-changes --app-id <NEW> --dev-id 596287 \
  --data @changes.json --idempotency-key <key> --dry-run   # 再 --yes
```

- 图片字段：`value` = `{url, info}`，info 五项来自 upload 回执
- 数组字段 op 闭集：`append` / `remove` / `replace_one` / `replace`
- 图标若新 app 仍是系统默认图 → `icon` 用 `op: replace_one` + `old_value` = 默认图对象
- 写完必须读回确认 `stale: []` 且 `updated_fields` 覆盖预期字段

## 4. 包体（与 1195532 相反：这里可以传）

- 新 app 声明 `h5` → 用 `taptap-cli upload-h5-package <zip> --app-id <NEW> --dev-id 596287 ...`
- **不要用 `upload-mini-app-package`**（那是小游戏通道，且 1195532 上已被它拒过一次）
- H5 包预检口径：zip 根目录唯一 `game/` + 入口 `game/index.html`（与官方 CLI 预检 `INVALID_ROOT_DIRECTORY` 规则一致）
- 上传成功后 `list-packages` 读候选 → `select-package` 绑到 `main` 槽（`expected` 取 `package_slots.main.expected` 原样）

## 5. 资质（新 app 上要重走）

| 项 | 动作 | 备注 |
|---|---|---|
| 适龄分级 | `save-age-grade` + `submit-age-grade` | 12+，提交后 audit_id 记录 |
| AI 接入声明 | `qualification save-draft`，`qualification_type: ai-declaration`，`aigc_qualification: {provide_aigc_service: false, package_types: ["h5"]}` | **`package_types` 必须填**，只传 `provide_aigc_service` 会「返回成功但读回仍 pending_upload / has_saved_material=false」 |
| 隐私声明 | `save-mini-app-no-processing-draft`（仅传 `expected_snapshot` + `confirm_no_processing: true`） | 主人已确认「游戏及第三方服务不处理个人信息」；**答案不得从包体/扫描结果推断** |
| 隐私提交 | `prepare-privacy-scan` → `submit-privacy-review` | H5 包体版本 ID 用 `list-h5-packages` 的 `package_id`（**不是** `h5VersionId`、不是资料 version_id） |
| ICP 备案 | **H5 形态**：`save-h5-game-filing` + `submit-h5-game-filing`（著作权人与主体由服务端按认证资料生成，CLI 不传证件字段；mini_app 通道的 7 个 `oss_key` 文件字段不适用） | 已实测：1198434 上 save 草稿成功（filing_id 48054）；**提交须主人拍板** |
| 游戏资质草稿 | `qualification save-draft` 设 `release_intent: "pre_registration"`、`package_types: ["h5"]` | 预约态下多数 requirement 为 not_applicable |

## 6. 提审链（口径不变）

```bash
taptap-cli app analyze-status --app-id <NEW> --dev-id 596287           # 必填缺口归零
taptap-cli app prepare-review-snapshot --app-id <NEW> --dev-id 596287  # 取 version_id
taptap-cli app precheck-review --app-id <NEW> --dev-id 596287 --data '{"release_schedule":{"kind":"manual"}}'
taptap-cli app submit-review --app-id <NEW> --dev-id 596287 \
  --data '{"release_schedule":{"kind":"manual"}}' --idempotency-key <key> --dry-run   # 再 --yes
```

- `submit-review` 的 `release_schedule` 必须与 `precheck-review` 一致，`version_id` 必须与 `prepare-review-snapshot` 一致
- 写操作一律 `--dry-run` → `--yes`，同一意图**幂等键不变**
- 无 SCE 协议 blocker（我们非关卡、非 TapMaker），`is_level=false`

## 7. 机审已知会再问的点（第二轮意见，advisory）

宣传图第一轮硬红线已过（画面唯一文字 = 游戏名）。第二轮机审只剩审美主观项：「三角形与披萨素材直接拼贴，风格不够统一」「标题排版临时感」—— **blockers 为空、不阻断提交**。若主人要更高完成度，新 app 上换图时一次到位（换素材 → 重传 → 重跑快照+预检）。
