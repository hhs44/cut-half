# 切得刚刚好（Cut Half）

**一句话**：拖动一条水平切割线，把物体**精确切到 50%** 才算赢 —— 差 0.1% 也是失败。

**类型**：休闲益智 / 精准操作 · 抖音小游戏（竖屏 720×1280）

---

## 当前状态（2026-12-20）

项目重启中。原仓库（`hhs44/cut-half`）建于 2026-06-04，只活了 35 分钟：源码被第二次提交删掉，且**从未在本机跑起来过**（本机没有 Cocos Creator，也没有一次构建记录）。旧实现保留在 [docs/legacy/](docs/legacy/) 作为参考，**需求保留、实现重做**。

- **需求**：[docs/PRD.md](docs/PRD.md) —— 玩法、道具、难度、美术、流程、变现（v0.4 整理稿）
- **技术方案**：[docs/DESIGN.md](docs/DESIGN.md) —— 重设计；范围已全部拍板：实现栈 **PixiJS v8 + TypeScript + Vite**（[ADR-0001](docs/adr/0001-技术栈选型-pixijs.md)）、只做抖音、MVP 单关（数据 JSON 驱动）、emoji 纯色扁平（[ADR-0002](docs/adr/0002-范围决定.md)）
- **tt 容器 spike 报告**：[docs/spike/tt-container-report.md](docs/spike/tt-container-report.md) —— PixiJS v8 **已在抖音开发者工具模拟器里跑起来**，主包 0.52 MB，tt API 逐条实测表
- **决策记录**：[docs/adr/](docs/adr/) —— ADR
- **旧实现留档**：[docs/legacy/](docs/legacy/) —— v0.4 的架构文档、10 条设计决策、道具设计、高保真原型

### 快速上手（阶段 0 代码）

```bash
npm install
npm test          # core 纯逻辑单测（9 文件 / 99 条）
npm run dev       # 浏览器手感原型（手机浏览器也能开）
npm run build     # 浏览器可分发产物 → dist/
npm run build:tt && node scripts/pack-tt.mjs   # 抖音小游戏包 → dist-tt/
```

目录：`core/`（纯 TS，零渲染依赖，全单测）· `render/`（PixiJS v8，零判定逻辑）· `platform/`（browser / tt 双适配 + tt API 探针）· `data/`（levels.json + game.json，**游戏名唯一可改处**）。

## 玩法一句话版

```
拖动切割线 → 点「切」 → 切到 50% 通关（不消耗刀）
                 ↓ 切错
              失败 −1 刀 → 3 秒内可用「撤销剑 / 再切一刀」
                 ↓ 3 刀用完
              游戏失败
```

## 里程碑

| 阶段 | 目标 | 状态 |
|---|---|---|
| 阶段 0 | 手感原型 + 判定逻辑单测 + tt 容器 spike | **已完成**（浏览器 + tt 模拟器验证；真机未验证，缺 AppID） |
| 阶段 1 | 自由挥刀改版（ADR-0003）+ MVP 全功能 | **进行中**（core/渲染/音效/设置/五画面已完成，136 测全绿；真机与审核未验证，缺 AppID） |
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
└── legacy/                   v0.4 旧实现留档
```
