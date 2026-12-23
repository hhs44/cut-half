# TapTap 小游戏前置备案 —— 主人侧材料清单（ICP 备案）

> 这份是**给主人自己填**的清单。原因：备案要提交主体证件材料 + 负责人实名信息，CLI 的文件字段只接受平台对象存储的 `oss_key`（我没有上传通道，且负责人证件信息按规矩不代填）。
> 状态：TapTap 侧当前 `record_exists: false`（尚未提过备案草稿）。**注意：正式上线才需要备案，预约状态发布不需要** —— 这件事不卡当前的预约审核。
> 官方周期：≈20 个工作日（初审 12–16 个工作日 → 工信部短信核验 **24 小时时限**，超期自动退回重来）。

## 一、要准备的 7 份文件（扫描件/照片，JPG 或 PNG）

| # | 字段名 | 这份材料是什么 | 备注 |
|---|---|---|---|
| 1 | `business_scope` | **经营范围材料** | 营业执照上的经营范围页，或单独出具的经营范围说明 |
| 2 | `description` | **备案说明**（游戏情况说明） | 一页说明：游戏名称、玩法简述、为何需要备案 |
| 3 | `filing_declaration_documents` | **备案承诺书** | 平台会给模板，签字/盖章后上传 |
| 4 | `operation_authorization_letters` | **运营单位通知函** | 个人主体 → 主体与负责人同一人时，官方说明可**不交授权书**；若要交则是主体出具的授权函 |
| 5 | `operation_unit_notification_letters` | **运营单位通知函**（省局专属材料） | 主体是个人/个体时用；有运营单位（如发行商）时用 |
| 6 | `operator_id_documents` | **运营单位证件** | 运营单位的营业执照 |
| 7 | `residence_permit` | **居住证** | 部分省局要求（无住所登记时用） |
| 8 | `service_approval_commitment_letter` | **服务审批承诺书** | 涉及前置审批时用（一般游戏用不到） |

> 后 4 项各省局要求不同（属地规则），拿不准就留空，别硬填。

## 二、负责人信息（你的实名信息，我这边不代填）

| 字段 | 填什么 | 说明 |
|---|---|---|
| `manager_name` | 负责人姓名 | 小游戏负责人必须是本人（个人主体） |
| `id_type` | 证件类型 | **0** 营业执照 / **1** 中国大陆身份证 / **2** 港澳台通行证 / **3** 护照 |
| `id_number` | 证件号码 | |
| `id_valid_start_date` | 证件有效起始日 | 格式 `yyyy-MM-dd` |
| `id_valid_end_date` | 证件有效终止日 | 格式 `yyyy-MM-dd` |
| `phone` | 手机号 | **填你自己的号** —— 后面工信部短信核验会打这个号，24 小时内必须回复 |
| `email` | 邮箱 | |
| `emergency_contact_phone` | 应急联系电话 | 可与手机号相同 |

## 三、另外两项文字

| 字段 | 建议填法 |
|---|---|
| `copyright_owner_name` | 著作权人名称 = 你的主体名（个人主体填本人姓名；若后续有公司主体则填公司全称）。**注意：软著我们决定不做，但备案的著作权人字段仍要填** |
| `game_introduction` | 一句话介绍，**≤100 字符**。可直接用：「手指自由挥刀划过物体，系统按直线两侧面积判定，切出的面积正好一半才算赢，单指操作、一刀定胜负的竖屏休闲益智小游戏。」 |

## 四、怎么填（两个途径）

**途径 1（推荐）：开发者后台自己填**
后台地址：https://developer.taptap.cn/v3/596287/app/1195532/store/update → 资质/备案页
后台会直接给你文件上传入口（自动转 oss_key），你上传 + 填文字 + 提交即可。

**途径 2：填完把结果给我，我用 CLI 写回**
如果你在后台填到一半卡住，或想让我代填文字部分（游戏简介这类非敏感信息），把已填的截图/内容给我，我用 `save-mini-app-filing` 存草稿。但**文件 oss_key 这一层我在 CLI 侧拿不到**（`asset-library upload-image` 只能传图片，不是对象存储），所以文件仍需你在后台传。

## 五、命令参考（我这边用）

```bash
taptap-cli qualification get-mini-app-filing-progress --app-id 1195532 --dev-id 596287
taptap-cli qualification save-mini-app-filing --app-id 1195532 --dev-id 596287 \
  --data @filing.json --idempotency-key <key> --dry-run   # 再 --yes
taptap-cli qualification submit-mini-app-filing --app-id 1195532 --dev-id 596287 \
  --data @filing-submit.json --idempotency-key <key> --dry-run   # 再 --yes
```

`data` 与 `entity` 两个对象都是必填，**是整份覆盖** —— 改之前必须先 `get-mini-app-filing-progress` 读回当前内容，否则会清空已填字段。

## 六、顺序提醒

ICP 备案要求「包体与实际上线内容一致」，所以**必须等包体定版后再提备案**。而包体定版又取决于主人选 A（新建 H5 app）还是 B（只留 PWA + itch.io）—— **所以备案这件事应该排在 A/B 拍板之后**。
