# 切得刚刚好（Cut Half）

**一句话**：手指**自由挥刀**划过物体，系统把刀路自动取直后按直线两侧面积判定——**切出的面积正好一半（50%）**才算赢，差 1% 也是失败。

**类型**：休闲益智 / 精准操作 · 抖音小游戏（竖屏 720×1280）

---

## 当前状态（2026-12-20）

项目重启中。原仓库（`hhs44/cut-half`）建于 2026-06-04，只活了 35 分钟：源码被第二次提交删掉，且**从未在本机跑起来过**（本机没有 Cocos Creator，也没有一次构建记录）。旧实现保留在 [docs/legacy/](docs/legacy/) 作为参考，**需求保留、实现重做**。

- **需求**：[docs/PRD.md](docs/PRD.md) —— 玩法、道具、难度、美术、流程、变现（v0.4 整理稿，2.2/2.3 已按交互改版重写）
- **技术方案**：[docs/DESIGN.md](docs/DESIGN.md) —— 重设计；范围已全部拍板：实现栈 **PixiJS v8 + TypeScript + Vite**（[ADR-0001](docs/adr/0001-技术栈选型-pixijs.md)）、只做抖音、emoji 纯色扁平（[ADR-0002](docs/adr/0002-范围决定.md)）；交互已于 2026-12-20 改版为**自由挥刀 + 自动取直判定**（[ADR-0003](docs/adr/0003-交互改版-自由挥刀.md)），MVP 预置 3 个矩形关卡（`data/levels.json`）
- **tt 容器 spike 报告**：[docs/spike/tt-container-report.md](docs/spike/tt-container-report.md) —— PixiJS v8 **已在抖音开发者工具模拟器里跑起来**，tt API 逐条实测表；阶段 2 起音频随包、真 AppID，主包约 0.96 MB（4 MB 硬线的 23%，见 [ADR-0005](docs/adr/0005-平台能力-tt真机上线.md)）
- **决策记录**：[docs/adr/](docs/adr/) —— ADR
- **旧实现留档**：[docs/legacy/](docs/legacy/) —— v0.4 的架构文档、10 条设计决策、道具设计、高保真原型

### 快速上手

```bash
npm install
node scripts/gen-audio.mjs   # 生成 5 个音效/BGM 到 public/audio/（纯代码合成，不入 git；不跑则构建出的是无声版）
npm test          # core 纯逻辑单测（12 文件 / 136 条）
npm run dev       # 浏览器手感原型（手机浏览器也能开）
npm run build     # 浏览器可分发产物 → dist/
npm run build:tt   # 抖音小游戏包 → dist-tt/（typecheck → vite --mode tt → pack-tt：音频随包 + 真实 AppID）
```

验收辅助：`npm run verify:build`（构建产物在真实静态服务 + 无头 Chrome 下的启动与端到端自检）、`npm run size`（两个产物的逐文件体积）。

### 调试 URL 参数（验收用）

| 参数 | 效果 |
|------|------|
| `?level=<id>` | 直接进指定关卡（见 `data/levels.json`） |
| `?menu=0` | 跳过主菜单直接进游戏 |
| `?endless=1` | 跳过「通关全部关卡」的开放条件，直接进无尽场景 |
| `?debug=nearmiss` | 进第 1 关自动打一刀 **49%**（差 1%）—— 慢放 / 特写 / 金横幅的**节奏**要人眼看 |
| `?debug=achievements` | 8 个成就全部解锁（成就面板 / toast / 分享文案验收） |
| `?debug=unlock-all` | 40 关全部标记通关 + 三星（选关界面全貌 + 无尽解锁态） |

`?debug=*` 的存档走**独立命名空间**（`cut-half.dbg.*`），**真实进度键一个字节都不动**；
生产构建里同样可用（细节见 [docs/DESIGN.md](docs/DESIGN.md) 第十章）。

目录：`core/`（纯 TS，零渲染依赖，全单测）· `render/`（PixiJS v8，零判定逻辑）· `platform/`（browser / tt 双适配 + tt API 探针）· `data/`（levels.json + game.json，**游戏名唯一可改处**）。

## 玩法一句话版

```
自由挥刀划过物体（系统自动取直为直线） → 切到 50% 通关（不消耗刀）
                 ↓ 切错
              失败 −1 刀 → 3 秒内可用「撤销剑 / 再切一刀」
                 ↓ 3 刀用完
              游戏失败
```

没划到物体或手势过短 = 误触，不出刀不扣刀（防误触靠判定层，不再有确认按钮）。

## 里程碑

| 阶段 | 目标 | 状态 |
|---|---|---|
| 阶段 0 | 手感原型 + 判定逻辑单测 + tt 容器 spike | **已完成**（浏览器 + tt 模拟器验证；真机未验证，缺 AppID） |
| 阶段 1 | 自由挥刀改版（ADR-0003）+ MVP 全功能 | **实现完成，待验收**（core/渲染/五画面/音效/设置完成，12 文件 136 测全绿；2026-12-20 发布质检拦截：主菜单按钮未注册进渲染层命中列表，P0 修复中；真机与审核未验证，缺 AppID） |
| 阶段 2 | 上线准备：tt 激励视频 / 分享 / 排行榜 / 真机适配 / 审核 | 待开始 |
| M4+ | 20 关、多形状、复杂道具、排行榜、无尽模式 | 规划中 |

## 文档导航

```
README.md
docs/
├── PRD.md                    需求文档（玩法事实来源）
├── DESIGN.md                 技术方案 v2
├── spike/                    阶段 0 的 tt 容器 spike 报告 + 截图
├── compliance/               上线资质调研 / 命名候选
├── adr/                      ADR
├── software-copyright/       软著登记材料（说明书 / 源程序摘录 / 材料清单）
└── legacy/                   v0.4 旧实现留档
```
