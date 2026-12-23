# TapTap 审核驳回原文与整改清单（2026-12-23）

> 状态：**已驳回，等美术改造**。本文件记录服务端原文、结论判断与替换顺序，供美术官与主程对照执行。
> 相关：[[TapTap-A路线复用清单]] · [[ICP备案-主人侧材料清单]] · [[资质进度与待办]]

## 一、事实

| app_id | 形态 | 版本 | 状态 | 说明 |
| --- | --- | --- | --- | --- |
| 1195532 | mini_app | V-20261222 | **审核失败（rejected）** | `last_event: review_rejected`，`status_value: 2`。留档，不再重提、不撤审、不清主槽 |
| 1198434 | h5 | V-20261223 | draft（未提审） | 新建 H5 形态 app，包体/物料/资料已就位，等美术改造后提审 |

`1195532` 的驳回理由原文（服务端存储的那份；`analyze-status` / `get-version` / `list-versions` 三处一致）：

> 1. 当前游戏美术完成度不足，请按以下方向优化：主界面、选关和核心游玩界面几乎都是大面积纯色空底，切割对象也只是单色几何块中间贴上写实食物图标，风格割裂且缺少成品游戏氛围，建议确立一套贴合切物题材的主视觉与统一配色基调，把切割场景与物件画风完整统一起来；主界面与结算界面仍偏通用扁平按钮模板，且结算界面中部分次要按钮对比度过低难以辨认，建议围绕同一画风重做成套的游戏化界面框架并补齐按钮层次与材质细节；顶栏信息、底部小字与主标题拉不开设计主次，部分动态提示与连击文字也容易产生遮挡，建议统一字体风格、加强字号与明暗对比并合理规划界面信息层级。
>
> 2. 宣传图目前暂不符合素材要求，宣传图应在原生高清图片素材的基础上，有清晰可辨识的游戏标题或LOGO以及能稳定传递游戏风格、玩法的元素，并且有符合TapTap标准的审美排版保证宣传图的精美观感，建议参考站内编辑推荐游戏，优化主体呈现、构图排版与整体美术表现。

**2026-12-23 更正：原文从未在服务端截断。** 第 1 条完整结尾是「…建议统一字体风格、加强字号与明暗对比并合理规划界面信息层级。」全文 402 字（第 1 条 271 字 + 第 2 条 130 字 + 换行），以「。」收尾、不含省略号；`list-versions` / `get-version`（含 logs[].reason）/ `prepare-review-snapshot` 四处接口用 `--json` 读回一字不差。此前看到的「明暗…」是 CLI 默认 pretty 输出在工具展示层被 768 字节截行所致（UTF-8 下该行在「明暗」后恰好断开），不是服务端数据截断。**无需人工去后台看完整意见，本节原文即完整版。**

另有一条并列警告（不是驳回理由，但会影响下一次过审）：

> 仍有资质待完成：AI 接入声明（已保存）、隐私合规（草稿已保存，待提交审核）、ICP 备案（待补齐）。继续提审可能被驳回。

## 二、结论：三类原因

| 类别 | 结论 | 依据 |
| --- | --- | --- |
| (a) 包体类型 / 包体缺失 | **排除** | 驳回原文一字未提包体或类型；1198434 侧 H5 包体上传与主槽绑定均实测通过（941734 ready） |
| (b) 资质类（ICP / 隐私 / AI） | **不是本次原因，但是下一轮的雷** | 资质内容是独立的 warning（QUALIFICATION_INCOMPLETE），与 AUDIT_REJECTED 分开列出；原文两条理由全是美术与宣传图 |
| (c) 物料 / 美术机审 | **就是本次原因** | 第 1 条直指游戏内美术完成度，第 2 条直指宣传图素材要求 |

### 关键教训：审美 advisory 不是安全的

第一轮驳回是**硬红线**：宣传图画面里残留游戏内 HUD 文字（「小披萨」「刀 3/3」），违反「宣传图画面只能有游戏名」。worker 重做后第二轮机审 blockers 空、只剩审美 advisory（拼贴感、标题排版临时感），当时按指示不再打磨 —— **这次驳回证伪了该判断：审美 advisory 会直接变成驳回理由**。

后续策略：对外物料按「站内编辑推荐游戏」的素材水准做，不以「机审过了」为验收标准。

## 三、整改范围（美术官执行）

### 3.1 游戏内 UI（驳回第 1 条 —— 这是主战场，不是换图能解决的）

- 主界面、选关界面、核心游玩界面、结算界面：统一一套贴合切物题材的主视觉与配色基调
- 切割场景与物件画风完整统一（现为「单色几何块 + 贴写实食物图标」，风格割裂）
- 主界面与结算界面从通用扁平按钮模板改为成套的游戏化界面框架，补齐按钮层次与材质细节；结算界面次要按钮对比度需可辨认
- 顶栏信息 / 底部小字 / 主标题拉开设计主次；统一字体风格与字号；动态提示与连击文字避免遮挡

### 3.2 宣传图（驳回第 2 条）

- 原生高清素材（不是拼贴）
- 有清晰可辨识的游戏标题或 LOGO
- 能稳定传递游戏风格与玩法元素
- 符合 TapTap 标准的审美排版 —— 参考站内编辑推荐游戏
- 硬红线仍然有效：宣传图画面里**只能有游戏名**，不得出现游戏内 HUD 文字

### 3.3 连带项：截图与录屏必须一起重做

截图 5 张与实机录屏是**游戏内实机画面**，UI 改完必然过期。美术改造完成后一次性替换：

| # | 物料 | 规格 | 新 app assetId（当前版本） |
| --- | --- | --- | --- |
| 1 | 游戏图标 | 512×512 方图，禁止自行切圆角 | 1632873 |
| 2 | 横版宣传图 | 1920×1080 | 1632874 |
| 3 | 方形宣传图 | 1440×1440 | 1632875 |
| 4 | 实机截图 ×5 | 1440×2560 | 1632876 / 1632878 / 1632882 / 1632885 / 1632887 |
| 5 | 实机录屏 | 9:16 | videoId 6319633 |

新旧素材混着提交大概率还是同一类驳回 —— **五样全换**。

## 四、1198434 准备状态（提审前一步已到位）

| 项 | 状态 |
| --- | --- |
| app_id / 包体类型 | 1198434，`declared_package_types: ["h5"]`、`package_type_saved: true` ✅ |
| 9 项资料字段 | 已写入并读回（description / icon / banner_4 / square_promo_image / screenshots / gameplay_demo_video / promotion_material_type=GAMEPLAY_DEMO / promotion_text / developer_message），`revision 1562341`，stale 空 |
| 发布状态 | 双端 `region_flag_android/ios = 3`（预约） |
| H5 包体 | package_id 941734，`status: ready`，主槽 `{"kind":"h5","h5_version_id":"941734"}` |
| AI 接入声明 | 在审（audit_id 534442，与适龄同一单，`status=reviewing`，`submitted_fields: ["aigc_qualification"]`） |
| 隐私声明 | **✅ 已通过审核**（audit_id 42941，`review_state: approved`，`effective_state: no_processing`，`personal_data_count: 0`、`sdk_count: 0`） |
| 适龄分级 | 12+ 在审（audit_id 534442，`material_summary.age_grade: 12`） |
| 提审 | **未提审**，版本仍 `draft_created`，无 review_submitted 事件 |

> 隐私提交前置：`prepare-privacy-scan` → `state_partial`，`report_key` 已取，绑定 `matched`（941734）。
> `has_limitations: true`（`alias_limit` / `dynamic_code` / `module_dependencies`）是静态扫描器对压缩后 H5 产物的固有限制码，不是本游戏收集个人信息的证据；实际口径以主人的「不处理个人信息」确认为准。
> 提交后不撤审、不重置；若被驳回或要补材料，先回报不自行补。

### 资质判断事实（已确认，QUALIFICATION_FACTS_UNCONFIRMED 警告已消失）

`is_internet_required=false` · `has_in_app_purchase=false` · `has_ai_content=false` · `has_ip_authorization=false` · `has_text_story_simulation=false` · `release_intent=pre_registration` · `package_types=["h5"]`

确认依据（源码 + 产物实测，非记忆断言）：
- 源码全量扫描：仅 `render/textures.ts` 一处 `fetch`（拉贴图清单）与 `platform/tt-pixi-adapter.ts` 的 DOM adapter 转发，无业务网络请求
- `dist-taptap.zip` 解包实测：无外部 URL（仅 pixijs.com / w3.org 两个库注释字符串），默认清单路径 `data/textures.json` 不在包内 → 贴图线拉不到即退回纯色模式，不联网
- 无内购/支付代码，无外部链接引流

## 五、ICP 备案短信：查无在途流程

- `requires_sms_verification = false`（1195532 与 1198434 均读为 false；1198434 备案草稿保存后仍为 false）
- 备案从未**提交**（1198434 仅存了草稿，`review_state: status_not_submitted`）→ 不可能有工信部短信
- 资质各单无「待短信验证」状态
- CLI 全库无查询「已发短信」的通道（唯一含短信语义的是上面那个 false 标志）

**结论：没有证据显示存在需要主人 24 小时内回应的短信流程**，也没有证据把该短信与本次驳回关联。

**2026-12-23 事后闭环（消息线代查，事项已关闭）**：本机 Messages 数据库短信转发正常（历史含 10086/银行/公安 SMS），最新一条停在 2026-12-21 21:00（长安车联验证码），12-22、12-23 两天零短信；全库搜 备案/工信/审核/资质/驳回/TapTap/切得 全部零命中；唯一沾边的是 12-20 两条抖音开放平台验证码（当时做抖音个人入驻用，已消费）。→ 系统侧与本机均无在飞或待回应短信，无截止时间风险，主人侧零待办。若主人手机日后出现 TapTap 相关短信，贴原文判优先级即可。

## 六、H5 备案 CLI 通道实测（2026-12-23，1198434）

此前口径「ICP 备案只能主人在后台传 7 份文件」来自 **mini_app** 通道（`save-mini-app-filing` 的文件字段全要对象存储 `oss_key`）。**H5 形态另有独立通道**，实测：

| 命令 | 参数 | 说明（官方 schema 原文） |
| --- | --- | --- |
| `qualification save-h5-game-filing` | `app_id / developer_id / expected_snapshot / version_id`（可选 `game_introduction`） | 「著作权人按认证主体资料生成，**不接受手动填写**。主体与材料由业务服务预填」—— CLI 侧**不要求传任何证件字段** |
| `qualification submit-h5-game-filing` | 同上 | 「待审记录仅按原版本和原简介补提，不允许修改待审资料」—— **提交即锁死，等主人拍板才执行** |

**已执行（准备性写入，非提交）**：dry-run → `--yes`（幂等键 `cuthalf-1198434-h5-filing-20261223`），读回：

```
filing_id: 48054
scene: filing_scene_h5_game          filing_state: filing_status_pending
icp_state: icp_status_not_required    （官方字段说明：未启用，≠已通过或永久免办）
review_state: status_not_submitted    requires_sms_verification: false
snapshot: a95dc63f658c62a88d04b035f65af9b11db5a0bf480d3891ebc061d4b3b5763f
```

**提交口径**：`submit-h5-game-filing` 已 dry-run 跑通（body 只含 `expected_snapshot` + `version_id`），**未执行** —— 排在包体定版 + 正式上线决策之后，等主人点头。周期 ≈20 工作日；初审通过后工信部短信核验 24h 时限（负责人须主人本人）。

## 七、launch 口径资质试算（preview-assessment，只读）

`release_intent: "launch"` + `package_types: ["h5"]`（其余四项事实不变）：

- **required ×3**：privacy-compliance（**已 approved**）· ai-declaration（在审）· age_grade（在审）
- **optional ×6**：game-license / icp-filing / anti-addiction / software-copyright / authorization-letters / security-assessment
- **`is_internet_required` true / false 两种假设结果完全相同**（icp-filing 均为 optional）→ H5 形态下资质矩阵不把 ICP 当硬 required；「Tap 小游戏始终需要 ICP 备案」的官方手册口径针对 mini_app 形态，H5 以 `save-h5-game-filing` 通道与 `icp_state` 实读为准

## 八、待拍板

1. 美术改造谁做、多久（新的关键路径，不在资质线）
2. 素材替换与提审的执行顺序：美术交付 → 五样全换 → 重跑 `analyze-status` 确认缺口归零 → 拍提审
3. H5 备案草稿（filing_id 48054）何时 `submit-h5-game-filing`：建议排在包体定版 + 正式上线决策之后

执行口径：不提审、不撤审、不清主槽、不动 1195532、不传新版宣传图（等美术官交付）、不代填 ICP 证件、不 `submit-h5-game-filing`（等主人拍板）。
