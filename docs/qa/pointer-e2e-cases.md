# 真实指针 e2e 用例清单（发布门禁）

> 执行方式：`npm run e2e:menu`（或随 `npm run verify:build` 自动执行）
> 实现脚本：`scripts/e2e-menu-click.mjs`
> 本清单与脚本里的用例编号一一对应 —— **清单 = 测试 = 证据**。

每轮分两种输入模式跑一遍，共两轮：

| 模式 | 视口 | 输入 |
|---|---|---|
| `mouse` | 390×844 桌面 | CDP `Input.dispatchMouseEvent`（真实鼠标事件） |
| `touch` | 390×844 + `mobile=true` + `deviceScaleFactor=3` | CDP `Emulation.setTouchEmulationEnabled` + `Input.dispatchTouchEvent`（真实触摸，由浏览器生成 pointer 事件） |

另有**第三个独立轮次** `mobile`（阶段 2 P0 追加）：390×844 / `deviceScaleFactor=3` /
`mobile=true` / 触摸仿真 + **独立浏览器 profile**，专测**真实触摸路径**上的
`pointercancel`、合并事件与 contain 坐标换算（见文末「移动端触摸路径」一段）。

被测对象是 **`npm run build` 的产物**（脚本自带静态服务，也可 `node scripts/e2e-menu-click.mjs <url>` 指向现成服务）。

## 用例

### 主菜单

| 编号 | 用例名 | 操作（点哪 / 坐标区域） | 机器可判定断言 |
|---|---|---|---|
| MENU-01 | 初始在主菜单 | 加载页面，不操作 | `renderer.currentScene === 'menu'` |
| MENU-02 | 点「开始游戏」→ 进入游戏场景 | 点击主菜单「开始游戏」按钮中心（设计稿 360,812） | `currentScene === 'game'` 且 `session.status === 'playing'` |
| MENU-03 | 游戏场景里物体出现 | 同上 | `renderer.hasShapeVisible() === true` |
| MENU-04 | 刀数 HUD 显示 X/3 | 同上 | `session.knives.remaining === 3` |
| MENU-05 | 点「设置」→ 设置面板打开 | 点击「设置」按钮（设计稿 360,930） | `renderer.currentPanel === 'settings'` |

### 设置面板

| 编号 | 用例名 | 操作 | 断言 |
|---|---|---|---|
| SET-01 | 音效开关切换并持久化 | 点击「音效」开关（设计稿 465,610） | `audio.soundEnabled` true→false，且 `localStorage['cut-half.settings.v1'].soundEnabled === false`（tt 端等价 `tt.setStorageSync`） |
| SET-02 | 再点一次恢复开启 | 同上 | `audio.soundEnabled === true` |
| SET-03 | 音乐开关切换 | 点击「音乐」开关（设计稿 465,710） | `audio.musicEnabled` true→false |
| SET-04 | 点「返回」→ 回到菜单 | 点击「返回」（设计稿 360,818） | `currentPanel === 'none'` 且 `currentScene === 'menu'` |

### 游戏 / 挥刀

| 编号 | 用例名 | 操作 | 断言 |
|---|---|---|---|
| GAME-01 | 再次点「开始游戏」进入游戏 | 真实指针点主菜单按钮 | `currentScene === 'game'` |
| GAME-02 | 切中 50% → 通关面板 | 在物体中线高度（设计稿 y=530）真实指针**横扫一刀**（press → 14 次 move → release，跨过整个物体） | `currentPanel === 'clear'`，面板文字含 `%` 与 `完美` |
| GAME-03 | 通关面板「再来一局」 | 点击（设计稿 360,768） | `session.status === 'playing'` |
| GAME-04 | 通关面板「← 主菜单」 | 点击（设计稿 360,856） | `currentScene === 'menu'` |

### 失败面板

| 编号 | 用例名 | 操作 | 断言 |
|---|---|---|---|
| FAIL-01 | 切偏 → 失败面板打开 | 在物体 1/4 高度（设计稿 y=455）真实指针横扫一刀 | `currentPanel === 'fail'`，面板文字含 `%` 与 `剩余刀数` |
| FAIL-02 | 失败扣 1 刀（3 → 2） | 同上 | `session.knives.remaining === 2` |
| FAIL-03 | 3 秒倒计时在走 | 同上 | `session.countdown.running === true` 且 `total === 3` |
| FAIL-04 | 失败面板点「撤销剑」 | 点击道具栏撤销按钮（设计稿 288,650） | `status === 'playing'`、`knives === 3`（恢复）、`currentPanel === 'none'` |
| FAIL-05 | 失败面板点「再切一刀」 | 点击底部按钮（设计稿 360,898） | `status === 'playing'`（且回到游戏后还能继续挥刀） |

### GameOver

| 编号 | 用例名 | 操作 | 断言 |
|---|---|---|---|
| OVER-01 | 刀用完 + 道具耗尽 → GameOver | 连续 6 次切偏：第 1 次用撤销剑、第 2~4 次点「再切一刀」、第 5 次点 🔪 recut 道具、第 6 次后等 3 秒倒计时 | `currentPanel === 'gameover'` 且 `status === 'game-over'` |
| OVER-02 | GameOver 画面有结算 UI | 同上 | 面板文字含 `游戏失败` 与 `%` |
| OVER-03 | GameOver 画面点「再来一局」 | 点击（设计稿 360,768） | `status === 'playing'` 且 `knives === 3`（重开） |

### 触摸行为

| 编号 | 用例名 | 操作 | 断言 |
|---|---|---|---|
| TOUCH-01 | 页面未因触摸/手势滚动 | 完成 touch 轮全程后检查 | `window.scrollY === 0` 且 `documentElement.scrollHeight <= innerHeight + 2` |
| TOUCH-02 | canvas 的 touch-action 生效 | 读取 `#game-canvas` 的计算样式 | `getComputedStyle(canvas).touchAction === 'none'` |

### 选关场景（阶段 2 C1-render 追加）

> 追加于 2026-12-22（阶段 2 C1-render）。**原有编号与断言一个字未改**，本节自成一段。
> 选关格子的坐标不写死：用测试钩子 `renderer.levelSelectCellRect(<关卡 id>)` 取设计稿矩形
> （返回的是**内容坐标系**的格子，点之前要加上 `renderer.levelSelectScrollY`）。

| 编号 | 用例名 | 操作 | 断言 |
|---|---|---|---|
| LSEL-01 | 主菜单点「选关」→ 选关场景出现 | 先用测试钩子 `showMenuForTest()` 回主菜单，再真实指针点「选关」（设计稿 360,1034） | `currentScene === 'levelselect'` 且 `renderer.isLevelSelectVisible === true` |
| LSEL-02 | 通关过的关卡显示已得星级 | 同上（停在选关场景）读 `renderer.levelSelectCells` 里 `mvp-rect-01` 的星数（本轮 GAME-02 已通关第 1 关） | 该关卡 `stars >= 1`（本轮实测 3） |
| LSEL-03 | 锁定关点击无反应 | 真实指针点 `ch2-01-pentagon` 的格子（第 2 大关未解锁） | `currentScene === 'levelselect'` 且 `session.levelConfig.id` 不变（没跳关） |
| LSEL-04 | 点第 1 关 → 进入该关 | 真实指针点 `mvp-rect-01` 的格子 | `currentScene === 'game'`、`session.levelConfig.id === 'mvp-rect-01'`、`session.status === 'playing'` |
| LSEL-05 | 选关场景可上下滚动 | 回到选关场景后，在设计稿 (360,900) → (360,700) 竖直拖动 | `renderer.levelSelectScrollY` 变小（< 0 = 往上滚了） |
| LSEL-06 | 通关面板「下一关」→ 进入下一关 | 回主菜单 → 点「开始游戏」（进入下一未通关关）→ 在物体中线横扫一刀切中 50% → 点「下一关 →」（设计稿 360,670） | `currentScene === 'game'`、`session.status === 'playing'`、且 `session.levelConfig.id` **变成了另一关** |

> 说明：LSEL-03 依赖「第 2 大关未解锁」——本轮用例跑到这里时第 1 大关还没全清，
> 解锁链（core 的 `isChapterUnlocked`）判定第 2 大关锁定，故该断言稳定成立。
> C2 已把关卡扩到 40 关（大关 1 有 8 小关），解锁链比原来更严，
> 本轮只会通关第 1~3 关，第 2 大关依然锁定，断言继续成立。

### 镂空 / 双切 / 限时 / 无尽（阶段 2 C2-render 追加）

> 追加于 2026-12-22（阶段 2 C2-render）。**原有编号与断言一个字未改**，本节自成一段。
>
> 新机制关（第 4 / 5 大关）在门禁里是**锁定**的，本节用测试钩子
> `renderer.startLevelForTest(<关卡 id>)` 直接开关（与玩家点选关格走同一条
> `host.startLevel` 路径，只是不做解锁校验）；无尽用例另用调试参数
> `?endless=1`（跳过「通关全部 40 关」的开放条件），在 END 段**重新导航**一次。

| 编号 | 用例名 | 操作 | 断言 |
|---|---|---|---|
| HOLE-01 | 镂空形状切中 50% → 通关 | `startLevelForTest("ch4-01-ring")`（甜甜圈：外环 + 圆洞 + 每刀限时 5 秒），在并集包围盒水平中轴真实指针横扫一刀 | `currentPanel === 'clear'` 且面板文字含 `50%`（净面积口径：外环 − 洞） |
| DUAL-01 | 双切关一刀两物体都达 50% → 通关 | `startLevelForTest("ch5-01-dual-square")`（并排两块华夫饼），在并集包围盒水平中轴横扫一刀（一刀要划到每一个物体） | `currentPanel === 'clear'` 且 `knives.remaining === 3`（0 消耗通关） |
| DUAL-02 | 双切切偏 → 失败面板逐物体展示偏差 | 同关重开后，在 1/4 高度横扫一刀（两块都偏） | `currentPanel === 'fail'`，面板文字同时含 `第一个` 与 `第二个`；`renderer.lastObjectResults` 返回 2 条（每物体各自的比例） |
| TMR-01 | 限时 HUD 显示剩余秒数并倒数 | `startLevelForTest("ch4-02-frame")`（每刀限时 5 秒），真实指针**按住不放**，间隔 1.4s 读两次 `renderer.hudTimerText` | 首次匹配 `⏱ 5.0` 形态，第二次数值更小且 > 0 |
| TMR-02 | 限时到点 → 判失败且面板文案是「超时」 | 同上按住不放 ~5.6 秒（跨过时限），抬起 | `currentPanel === 'fail'`，面板文字含 `超时` 且**不含** `^\d+%$` 形态的比例数字；`renderer.lastFailureReason === 'timeout'` |
| TMR-03 | 超时不进最佳成绩 | 同上（该关只出过一刀超时） | `localStorage['cut-half.progress.v1'].levels['ch4-02-frame']` 为 `null`（渲染层按 `reason === 'timeout'` 跳过 `recordCut`，core 给的 ratio=0 不许白拿「最佳」） |
| END-01 | 调试参数直达无尽场景 | 重新导航到 `?endless=1` | `renderer.endlessUnlocked === true`、`renderer.isEndlessVisible === true`、`currentScene === 'endless'` |
| END-02 | 无尽场景生成了一局 | 同上（停在无尽场景）读 `renderer.endlessSummary` | `id` 以 `endless-` 开头、`round === 1`、`objectCount >= 1`、`seed` 为数字 |
| END-03 | 点「开始这一局」→ 进入游戏 | 真实指针点 `renderer.endlessButtonRects().start` 中心 | `currentScene === 'game'`、`status === 'playing'`、`session.levelConfig.id` 以 `endless-` 开头 |
| END-04 | 主菜单「无尽模式」入口可点 | `showMenuForTest()` 回主菜单，真实指针点 `renderer.endlessMenuRect` 中心（设计稿 360,1130） | `renderer.isEndlessVisible === true` |
| END-05 | 无尽场景点「换一局」→ 换新种子 | 真实指针点 `endlessButtonRects().reroll` 中心 | 换局后 `endlessSummary.seed` 与换局前不同，且 `round` 恰好 +1 |

> 说明：
> - HOLE-01 / DUAL-01 的「水平中轴必中」由 core 的逐关可解性单测保证
>   （`core/__tests__/levelsData.c2.test.ts` 用真实判定代码验过对称轴一刀 === 50），
>   e2e 走的是**真实指针 → 拟合直线 → 判定**的整条链路。
> - TMR 的「按住不放」正是限时机制要压缩的「按住犹豫」：core 口径里哪怕没划到物体，
>   按住超过时限同样判超时（误触抬手才不罚）。

### 成就 / 高光 / 完美连击（阶段 2 C3 追加）

> 追加于 2026-12-22（阶段 2 C3）。**原有编号与断言一个字未改**，本节自成一段。
>
> C3 用例开头会**清掉成就存档键并重新导航**（连击 / 成就计数要干净起步；
> 关卡进度保留在同一 profile）。连击奖励只在通关面板「下一关」推进路径上消费
> （CMB-03），主菜单「开始游戏」进入不消费 —— 前面 FAIL-02 / DUAL-01 的
> 刀数断言因此不受影响。

| 编号 | 用例名 | 操作 | 断言 |
|---|---|---|---|
| CMB-01 | 首刀即中触发 perfect-cut 与连击计数 | 清成就存档 → 重新导航 → `startLevelForTest("mvp-rect-01")` → 物体中线横扫一刀 | `renderer.lastPerfectCut.levelId === "mvp-rect-01"`、`renderer.comboCount === 1`、`cutHalf.achievements.store.combo.current === 1` |
| CMB-01b | 首刀即中解锁成就 → toast 出现 | 同上（停在通关面板） | `renderer.lastAchievementToastName === "首刀即中"`（名称来自 core / data） |
| CMB-02 | 连击 ×2 → HUD 显示连击数 | 点「下一关」（设计稿 360,670）→ 再一刀命中 | `comboCount === 2` 且 `renderer.hudComboText === "连击 ×2"` |
| CMB-03 | 连击达 3 → 下一关初始刀数 +1 | 第三次一刀命中 → 点「下一关」 | 新关 `knives.remaining === 4`、`cap === 4`、`levelConfig.initialKnives === 3`（星级口径不被奖励污染）、`pendingKnifeBonus === 0`（已消费） |
| CMB-04 | 失手打断连击（HUD 静默消失） | 在 1/4 高度横扫一刀（切偏） | `comboCount === 0`、`hudComboText === ""`（不惩罚、不提示） |
| HL-01 | ≤1% 通关 → 高光文案出现 | 一刀命中（差距恒 0 ≤ 阈值 1），停在通关面板 | 面板文字含 `完美命中` |
| HL-02 | 差 1% 险刀 → 高光横幅 | `startLevelForTest("mvp-rect-01")`，在设计稿 **y=527**（上侧 147/300 = 49%，1 设计像素宽的确定性刀路）横扫一刀 | `currentPanel === "fail"` 且 `renderer.lastHighlightBanner === "差 1%！就差这么一点"`（慢放 / 特写在分离动画期，文字断言取横幅） |
| HL-03 | 通关面板有「复制战绩」（浏览器端分享文案） | 同 HL-01 | 面板文字含 `复制战绩`（tt 端分享走右上角系统菜单，游戏内不放按钮） |
| ACH-01 | 主菜单点「成就」→ 成就面板打开 | `showMenuForTest()` 回主菜单，真实指针点 `renderer.achievementsMenuRect` 中心（设计稿 360,1206） | `currentScene === "achievements"` 且 `renderer.isAchievementsVisible === true` |
| ACH-02 | 面板列出 8 条（名字来自 data） | 停在成就面板读 `renderer.achievementsLines` 与 `cutHalf.achievements.defs` | `defs.length === 8` 且每个 `name` 都在 `lines` 里 |
| ACH-03 | 已解锁亮色 + 日期，汇总 1 / 8 | 同上 | `achievementsSummary === "1 / 8"`、有 `^✓ \d{4}/\d+/\d+$` 形态的状态行、有条件描述行 |
| ACH-04 | 成就面板「← 返回主菜单」→ 回主菜单 | 真实指针点 `renderer.achievementsBackRect` 中心 | `currentScene === "menu"` |

> 说明：
> - HL-02 的「差 1%」刀路是**手工算出来的整数几何**：mvp-rect-01 的判定矩形
>   y ∈ [380, 680]，水平线 y=527 把它切成 147/300 = 49%。指针坐标经
>   design→canvas→design 两次变换后仍稳定落回 527（mouse / touch 两轮都过）；
>   若未来改布局 / 视口策略导致漂移，这一条允许降级为单测覆盖（判定逻辑本身在
>   `core/__tests__/achievements.test.ts` 有全覆盖）。
> - 无尽局的一刀命中（无尽连击）没有 e2e：随机种子的关卡对称轴方向不定
>   （并排横切 / 上下叠竖切），真实指针没法稳定命中 —— 覆盖走单测
>   （`achOnPerfectClear` 的 endless 分支）。
> - 高光的**慢放 + 特写**（分离动画时长 ×2.2、shapeLayer 绕切割区放大 1.45×）
>   是纯视觉，e2e 只断言文字；视觉效果留给队长 Chrome 试玩轮确认。

### 关卡进程链路（质检官第二轮门禁追加）

> 追加于 2026-12-22（第二轮内部测试）。**原有编号与断言一个字未改**，本节自成一段。
>
> 进程链路要**从零开始的进度**：本段开头清空全部存档键
> （progress / endless / achievements / hints）并重新导航 —— 前面用例已经清过
> 一堆关（GAME / LSEL / HOLE / DUAL / CMB），不清档就断不出「9 星」与「第 2 大关
> 仍锁定」。本段放在**全清单最后**，清档不影响任何前面的用例；mouse / touch
> 两轮各自全新浏览器 profile，互不携带进度。

| 编号 | 用例名 | 操作 | 断言 |
|---|---|---|---|
| PROG-01 | 菜单→选关→点小关 1→一刀命中通关 | 清档重导航 → 真实指针点主菜单「选关」（设计稿 360,1034）→ 点 `mvp-rect-01` 格子（`levelSelectCellRect` + 当前滚动偏移）→ 在该关中线高度横扫一刀 | 进入时 `scene=game`、`id=mvp-rect-01`、`status=playing`，且 `currentPanel === "clear"` |
| PROG-02 | 「下一关」连续推进并一刀命中 | 点通关面板「下一关」（设计稿 360,670）→ 小关 2 中线一刀 → 又点「下一关」→ 小关 3 中线一刀 | 两次进入的关卡依次是 `mvp-rect-02`、`mvp-rect-03`，最终 `currentPanel === "clear"` |
| PROG-03 | 三星累计：3 关全一刀 = 9 星 | 读 `cutHalf.progress.levels`（core 的 totalStars 口径）与 `cutHalf.achievements.stats.firstCutClearLevels` | 三关 `stars` 全 3、合计 9、`cleared` 全 true、`firstCutClearLevels === 3`（一刀命中的关数） |
| PROG-04 | 第 2 大关仍锁定（8 关制只清 3 关） | 通关面板「← 主菜单」（设计稿 360,856）→「选关」→ 读 `levelSelectCells` → 真实指针点 `ch2-01-pentagon` 格 | 该格 `unlocked === false`；点击后仍 `scene=levelselect`、`session.levelConfig.id` 不变（没跳关）；已清三关的格子 `stars === 3`（选关侧星数交叉验证） |
| PROG-05 | 无尽入口存在且未解锁 | 选关顶栏「← 返回」（设计稿 102,76）回主菜单 → 读 `endlessUnlocked` → 真实指针点无尽入口中心 | `endlessUnlocked === false`、点后 `scene === "menu"`、`isEndlessVisible === false`（只弹一行提示，不进无尽；`?endless=1` 调试路径不用于本条） |

> 说明：
> - 全链路（点格子 → 挥刀 → 下一关 → 回菜单 → 选关）走**真实指针**；
>   「下一关」按钮（360,670）与星级弹入动画互不遮挡（动画只动星与文案，
>   按钮矩形固定），LSEL-06 / CMB-02 / CMB-03 已多次复用该坐标，无稳定性问题。
> - 点第 2 大关的格子前做了**防御性滚动**（`tapLevelCell` 内部：格子不在
>   可视区就先拖一段）—— 当前布局下第 2 大关首行在 scrollY=0 时已可见，
>   滚动通常不触发。
> - PROG-05 的「入口存在」断言为行为式：入口可点（真实指针命中）但锁定态下
>   不进无尽场景（`isEndlessVisible === false`），与 END-01 的解锁路径互为反面。


### 撤销剑 × 星级口径（阶段 2 QA 修正的回归用例）

> 追加于 2026-12-22（阶段 2 QA：星数口径改为**有效出刀数 + 基础刀数刻度**，
> core 在 `game:level-cleared` 里给权威 `cuts` / `stars`）。
> **原有编号与断言一个字未改**，本节自成一段。
>
> 本段开头**只清 progress 键**并重新导航：第三轮试玩撞到的
> 「首刀即中 · 差 0%，却只给 2 星」发生在撤销剑路径上，若该关存档里已有
> 3 星（历史最高 max 合并），存档侧断言就失去意义 —— 必须从零记起。
> 成就 / 无尽存档不动；PROG 段在全清单最后仍会全清一次。

| 编号 | 用例名 | 操作 | 断言 |
|---|---|---|---|
| UNDO-01 | 撤销剑把那一刀「还回去」 | 清 progress 键重导航 → `startLevelForTest("mvp-rect-01")` → 在 1/4 高度横扫一刀（切偏，出失败面板）→ 真实指针点「撤销剑」（设计稿 288,650，与 FAIL-04 同一坐标） | `status === "playing"`、`knives.remaining === 3`（刀数复原）、`session.cutsThisRun === 0`（**撤销掉的那一刀不计入有效出刀数**） |
| UNDO-02 | 撤销后再一刀命中 = 一刀命中 | 紧接上例，在该关中线高度横扫一刀 | 通关面板 **3 颗 `★`、0 颗 `☆`**、含「首刀即中！」徽标、`session.cutsThisRun === 1`（修正前面板显示 2 颗 ★ 且无徽标 —— 本条即那次试玩事故的锁） |
| UNDO-03 | 存档与面板同源（星数口径回归） | 读 `cutHalf.progress.levels` | `mvp-rect-01` 的 `cleared === true && stars === 3`，且全档总星数 `=== 3`（core 的 totalStars 口径，只有这一关有记录） |

### 长线成就的真触发路径（阶段 2 QA 追加）

> 追加于 2026-12-22。**原有编号与断言一个字未改**，本段自成一段。
>
> 本段开头**只清成就键**并重新导航（连败 / 素手计数要干净起步；关卡进度保留
> —— UNDO 段刚记的那颗星不影响这里，PROG 段最后仍会全清）。
> 全部走**真实出刀路径**（每刀都是真实指针横扫 → 拟合 → 判定 → 事件 →
> core 状态转移 → 存档），不用 `?debug=` 的视图叠加 —— `?debug=achievements`
> 是 UI 验收路径，与本段互不替代。

| 编号 | 用例名 | 操作 | 断言 |
|---|---|---|---|
| ACH2-01 | 百折不挠：连败 10 刀后仍通关 | 清成就键重导航 → `startLevelForTest("mvp-rect-01")` → 循环 10 次{1/4 高度横扫切偏 → 等 fail 面板 → `session.restart()`（重开不是道具，连败不清零）} → 中线一刀命中（全程没用任何道具） | 循环后 `counters.failStreak === 10`；通关后 `flags.overcameFailStreak === true`、`unlocked["comeback-ten"]` 存在、`lastAchievementToastName === "百折不挠"` |
| ACH2-02 | 素手通关：连续 5 次不用道具通关 | 紧接上例（连败后的那次通关就是第 1 次）→ 循环 4 次{真实指针点「再来一局」（360,768）→ 中线一刀命中} | `counters.cleanClearStreak === 5`、`unlocked["clean-clears-5"]` 存在、`lastAchievementToastName === "素手通关"` |

> **术语（同名不同义）**：本段断言里的 `counters.failStreak`（ACH2-01）与「连败不清零」
> 指 `core/achievements.ts` 的**成就计数**（跨局保留，**只有通关才清**）；
> 渲染层的**文案档位** `failStreak` 见 `render/GameRenderer.ts` 与
> `docs/adr/0006-手感与爽感层-B线.md` §六「连败保护：档位安慰文案」（同关重开即清零）。
> 两个都叫 `failStreak`，读代码 / 写文档时务必说清是哪一个。

> 说明（三个长线成就的覆盖矩阵）：
> - **做了 e2e 真触发**：素手通关（ACH2-02，任务点名的一个）、百折不挠
>   （ACH2-01，顺手补上 —— 10 次切偏的几何是确定性的，两轮各 ~20 秒）。
> - **没做 e2e**：百炼成刀（累计 100 刀 —— 100 次真实出刀是分钟级，门禁跑
>   mouse + touch 两轮吃不消）与险中求胜（5 次「差 1% 险刀 → 随后制胜」，
>   每轮都要 1 像素精度刀路 ×5，时长与脆弱性不划算）；两者的判定逻辑
>   （aggregateStats 的 `stat ≥ n`）与事件转移在 `core/__tests__/achievements.test.ts`
>   有全覆盖。全三星的真触发另有 `?debug=unlock-all` 人工验收路径（会真解锁）。
> - ACH2-01 通关那一下会同时新解锁「首刀即中」（progress 里已有 3 星关），
>   toast 依次弹出，断言取**最后一个**（`comeback-ten` 在 data 定义顺序里
>   晚于 `first-perfect-cut`）—— 与实现的事件顺序一致，不是巧合依赖。

### 移动端触摸路径（阶段 2 P0：手机上「划不动」的回归锁）

> 追加于 2026-12-23（阶段 2 P0：主人在手机浏览器里「点开始游戏能进，但手指滑动切不出刀」）。
> **原有编号与断言一个字未改**，本节自成一段。
>
> 这一段跑在**第三个独立轮次** `mobile` 里（独立浏览器 profile）：
> 移动端模拟（390×844 / `deviceScaleFactor=3` / `mobile=true` / 触摸仿真）。
>
> **为什么既有 touch 轮抓不到这个 bug**：既有 touch 轮只发
> `Input.dispatchTouchEvent`，浏览器**不会**把手势判成滚动，于是
> **永远收不到 `pointercancel`** —— 真机上「浏览器把指针流收走」这条路径
> 在那一轮里根本没被走到。本段专门补上它。

| 编号 | 用例名 | 操作 | 断言 |
|---|---|---|---|
| MOB-01 | 移动端触摸路径真实滑一刀 → 出判定与切割 | 390×844 / dpr=3，**只发 touch 事件**（press → 14 次 move → release）在物体中线横扫一刀 | `game:stroke-ended` 的结果 `kind === "cut"`、`ratio === 50`、`hit === true`；通关面板 `currentPanel === "clear"`；采样点 ≥ 3 |
| MOB-02a | 触摸中途被取消 → 这一笔作废 | 划到一半发 `touchCancel`（浏览器收走手势时发的是 `pointercancel` + `touchcancel`） | **没有** `game:stroke-ended` 事件（这一笔根本没送去判定）、`cutsThisRun === 0`（不出刀）、`knives.remaining === 3`（不耗刀）、`currentPanel === "none"` |
| MOB-02b | 取消后应用状态干净 | 紧接 MOB-02a 再滑一刀 | 取消后 `status === "playing"`（没卡在「按着」）；再切一刀 `kind === "cut"` 且通关面板打开 |
| MOB-03 | 合并事件要展开 | 合成一串 `pointermove`，每个 move 带 5 个 `getCoalescedEvents()` 采样点（共 8 个 move） | 这一刀收到的采样点 ≥ 25（**派发的 move 只有 8 个** → 合并点被逐个展开），且判定 `kind === "cut"` |
| MOB-04 | contain 模式坐标换算 | 在画布**上沿**（设计 y=40）与**下沿**（设计 y=1240）附近各横扫一刀 | 采样点的设计稿 y 与预期一致（±2 设计像素）：上沿 40、下沿 1240（offset / scale 都算进去了） |
| MOB-05 | 浏览器把手势判成滚动时仍切得动 | 把 canvas 的 `touch-action` 改回 `auto`（模拟「浏览器 / WebView 不认 touch-action:none」→ 浏览器有权收走指针流），再横扫一刀 | 判定 `kind === "cut"`、`hit === true`；`pointercancel` 计数为 0（平台层的 `preventDefault` 挡住了滚动） |
| MOB-06a | 指针流被整个吃掉 → 那一笔停在「进行中」 | 合成 `pointerdown` + 5 个 `pointermove`，**既不发 `pointerup` 也不发 `pointercancel`** | `session.status === "stroking"`（这一笔永远停在进行中 = 真机「划一次之后就卡住」的状态） |
| MOB-06b | 下一笔自愈（不再卡住） | 紧接上例再发一整笔（新的 `pointerdown` → move → `pointerup`），第二笔划在**另一个高度**（残留点混进来会把直线拉歪） | 判定 `kind === "cut"`、`hit === true`（直线没被残留点拉歪）；这一笔的采样点数 = 新一笔自己的点数（卡住那一笔的残留点没有混进来） |

> 说明（这一段为什么这么写）：
> - **MOB-05 是本次 P0 的主回归锁**：把 `touch-action` 打回 `auto` 后，
>   浏览器就会收走指针流（`pointercancel`）。修好之前，那一刀只剩 1~2 个
>   采样点 → core 判「误触」→ **划了没反应（像卡死）**；修好之后照样切得动。
> - **MOB-02a 与 MOB-05 是一对**：前者是「浏览器把**整笔**收走」
>   （这一笔作废，不出刀、不耗刀、状态干净），后者是「浏览器只是有权收走」
>   （平台层用 `preventDefault` 挡住滚动 → 根本不收）。
> - **MOB-06 锁的是「卡住」**：真机症状里「划一次之后卡住」对应的是
>   **core 侧那一笔永远停在 `stroking`** —— 后续每一笔的采样都追加到那一笔里，
>   看得见刀痕，就是不切。修好之后：下一笔的 `pointerdown` 会把卡住的那一笔
>   作废并重新开一笔（平台层 + 渲染层各一道保险）。
> - MOB-04 锁的是 `toDesign()` 的坐标换算：**contain 模式**下画布上下有黑边
>   （offset ≠ 0），采样点必须落在预期的设计稿坐标上。

### 贴图模式（阶段 2 贴图挂点线追加）

> 追加于 2026-12-23（阶段 2 美术方向变更的准备线：切割物体从「纯色卡片 + emoji」
> 换成实物感贴图）。**原有编号与断言一个字未改**，本节自成一段。
>
> 这一段跑在**最后一个独立轮次** `texture` 里：它会临时改**构建产物**里的两样东西
> （`dist/data/textures.json` 换成测试清单、`dist/textures/test-*.png` 放纯代码生成的测试贴图），
> 跑完**还原清单** —— 所以前面的轮次始终保持出厂行为（清单为空 = 纯色 + emoji）。
> 这样测的是**真实链路**（清单 → 预载 → 贴图精灵 → 判定轮廓遮罩 → 切开两半），不是测试专用后门。

| 编号 | 用例名 | 操作 | 断言 |
|---|---|---|---|
| TEX-01 | 有贴图时：贴图加载成功 + 进游戏 + 物体走**贴图模式** | 清单里给第 1 关的 🍞 配一张测试贴图 → 加载页面 → 真实指针点「开始游戏」 | `texturesReady === true`；`textureStatus.loaded ≥ 1`；`currentScene === "game"`；`objectTextureModes` 全部为 `"sprite"`（**不是** `"color"`）；命中的清单键 = `emoji:🍞` |
| TEX-02 | 贴图模式下切一刀：判定与结算照常 | 在物体中线横扫一刀（真实指针） | 通关面板打开（`currentPanel === "clear"`）、`status === "cleared"`、面板上有 `50%` 与「完美」 |
| TEX-03 | 贴图**缺文件**：静默降级为纯色 + emoji | 把清单换成指向不存在文件的版本 → reload → 点「开始游戏」 | `textureStatus.failed ≥ 1`；`currentScene === "game"`；`hasShapeVisible() === true`；`objectTextureModes` 全部为 `"color"`（**没崩、没白屏**） |

> 说明：
> - **TEX-01 / TEX-02 锁的是「贴图接进来之后玩法没坏」**：贴图只该换掉「这个物体长什么样」，
>   不该动判定、切开、结算。
> - **TEX-03 锁的是「降级纪律」**：清单拉不到 / 贴图 404 / 容器不支持位图
>   → 一律回落到现有的纯色 + emoji，**绝不阻断游戏**（这条是贴图线的出厂口径）。
> - 测试贴图由 `scripts/gen-textures.mjs` **纯代码画**（小 PNG，不入 git，不是美术素材）。

## 结果格式

```
[mouse] PASS | MENU-02 点「开始游戏」→ 进入游戏场景 | scene=game status=playing
[touch] PASS | OVER-03 GameOver 画面点「再来一局」→ 回游戏 | status=playing knives=3
[mobile] PASS | MOB-05 浏览器把手势判成滚动时仍切得动 | kind=cut hit=true pointercancel=0
[texture] PASS | TEX-02 贴图模式下切一刀：判定照常（切中 50% → 通关面板打开） | panel=clear status=cleared
RESULT | ALL PASS
```

退出码非 0 = 有 FAIL；`npm run verify:build` 会把它作为发布门禁的一环（第 ④ 步）。

## 历史事故对照

- **2026-12-23 手机浏览器「划不动」（P0）**：主人在手机浏览器里点「开始游戏」能进游戏，
  但**手指滑动切不出刀**（看得见刀痕，就是不切；划一次之后像卡住）。根因是
  **浏览器把手势判成滚动 → 收走指针流（`pointercancel`）**，那一笔只剩 1~2 个
  采样点 → core 判「误触」→ 不出刀不耗刀（**无声无息**）。
  既有 touch 轮抓不到它（那一轮永远收不到 `pointercancel`）——
  MOB-01~06 就是这条事故的回归锁。

- **2026-12-20 菜单死按钮（P0）**：主菜单「开始游戏」「设置」从未登记进指针命中表（`hitTargets` 只在面板按钮的 `addButton()` 里 push），真实指针物理上打不到。本清单的 MENU-02 / MENU-05 即为当时的复现用例 —— 提交 `716967a` 留有「红」状态的现场，修复提交使其转绿。
