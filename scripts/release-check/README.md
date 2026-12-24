# release-check —— 发版门禁「线上复核」工具集

放行门禁第 2 条（发版后用干净缓存复核线上版本真的能用）的可重复执行实现。
**纯新增工具目录，不进 dist、不影响产物字节**，与 `scripts/gate-fullpath.mjs`、`scripts/touch-check.mjs`
（判定依据，已在 `scripts/` 下）配套使用。

## 一条命令

（工具集放仓库 `scripts/release-check/`，与仓库既有 `scripts/` 单一约定一致；不进 dist、不影响产物字节。）

清单可直接由本目录生成：

```bash
node scripts/release-check/make-manifest.mjs dist > /tmp/release-manifest.txt
```

```bash
bash scripts/release-check/next-round-gate.sh <线上URL> <放行清单文件> [输出目录] [仓库根]
```

环境变量（可选）：

- `GH_REPO=owner/repo` —— 启用第 ⑦ 项：拉 GitHub 上 gh-pages 分支的文件树，核对「= 放行清单 + .nojekyll」
- `GH_BRANCH=gh-pages` —— 默认 `gh-pages`
- `CHROME=/path/to/chrome` —— 指定浏览器（不设时按系统 Chrome → Chromium → Edge → google-chrome 顺序找）

第四参数给仓库根时，判定脚本优先用仓库内 `scripts/gate-fullpath.mjs`、`scripts/touch-check.mjs`；
不给则脚本会从自身所在目录向上找含 `package.json` 的目录自动认仓库根。

末行输出 `RESULT: PASS|FAIL`，有红项退出码 1；证据目录留截图与 JSON 报告。

## 七项检查

| 项 | 内容 | 脚本 |
|---|---|---|
| ① | 线上产物逐文件 sha256 + 字节数对放行清单；**贴图 26 张 + `data/textures.json` 单列一行逐项打印** | `verify-online-manifest.py` |
| ② | `index.html` 入口 chunk 与清单一致且 200；清单外历史 chunk 全 404 | `verify-chunks.py` + `known-old-chunks.txt` |
| ③ | 干净缓存真实指针全路径（菜单→选关→设置→无尽锁→开始游戏→挥刀→结算→成就→第二关→回主菜单） | `scripts/gate-fullpath.mjs` |
| ④ | 390×844 触摸路径（开始游戏→触摸划一刀→结算→回主菜单） | `scripts/touch-check.mjs` |
| ⑤ | 运行期 `textureStatus` 26/26、`failed` 0 | `probe-textures.mjs` |
| ⑥ | SW 运行期 `caches` 只剩新版本缓存名、旧 chunk 不在预缓存里 | `probe-sw-cache.mjs` |
| ⑦ | gh-pages 文件树 = 放行清单 + `.nojekyll`（需 `GH_REPO`） | `verify-gh-pages-tree.py` |

辅助：`probe-modes.mjs`（逐关 `objectTextureModes`）、`shot-level.mjs`（关卡实拍，需等 ≥12s 等贴图加载完）。

## 放行清单格式

每行三个字段，**两种列序都接受**（解析器按「64 位 hex = sha256、纯数字 = 字节数」识别）：

```
<sha256> <字节数> <相对路径>      # canonical
<相对路径> <sha256> <字节数>      # 等价
```

例：

```
60115f684cdc54ce487a1da093b7e7b4532a0ee6228c5da5de4f6d3200562972 702131 assets/index-DPvDhGhO.js
d9d8e94f7fd8a8ba8fa70e001cb0cb06a26c60c08c9796f61c052a37e4538503 63023 textures/toast.png
```

- 路径相对仓库产物根（`index.html`、`sw.js`、`assets/...`、`textures/...`、`data/...`）
- 只列**产物文件**（浏览器版 dist 的文件），不含 `.nojekyll`；`.nojekyll` 由第 ⑦ 项自动补进期望集合
- **不含**「顶层结构基线」那一行：第 ⑦ 项自己从清单推导期望文件树，并打印顶层计数供人工自查
- `#` 开头与空行忽略

## 判定口径

- 判定依据只有 `scripts/gate-fullpath.mjs` + `scripts/touch-check.mjs`；`scripts/live-check.mjs` **已弃用**
  （进入游戏场景后才去找菜单「设置」按钮，会假红；旧基准 dc82855 与 2026-12-25 候选构建都复现同一假红）。
- 第 ① 项「整体 58 项通过」不能替代贴图 27 项的独立结论，故贴图单列一节打印。

## 维护

每轮发版后，把新下线的旧 chunk 名追加进 `known-old-chunks.txt`（每行一个 `assets/<name>.js`），
下一轮第 ② 项会逐个要求 404。
