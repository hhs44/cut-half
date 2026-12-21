# 真实指针 e2e 用例清单（发布门禁）

> 执行方式：`npm run e2e:menu`（或随 `npm run verify:build` 自动执行）
> 实现脚本：`scripts/e2e-menu-click.mjs`
> 本清单与脚本里的用例编号一一对应 —— **清单 = 测试 = 证据**。

每轮分两种输入模式跑一遍，共两轮：

| 模式 | 视口 | 输入 |
|---|---|---|
| `mouse` | 390×844 桌面 | CDP `Input.dispatchMouseEvent`（真实鼠标事件） |
| `touch` | 390×844 + `mobile=true` + `deviceScaleFactor=3` | CDP `Emulation.setTouchEmulationEnabled` + `Input.dispatchTouchEvent`（真实触摸，由浏览器生成 pointer 事件） |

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
| DUAL-01 | 双切关一刀两物体都达 50% → 通关 | `startLevelForTest("ch5-01-dual-square")`（并排两块方糖），在并集包围盒水平中轴横扫一刀（一刀要划到每一个物体） | `currentPanel === 'clear'` 且 `knives.remaining === 3`（0 消耗通关） |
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


## 结果格式

```
[mouse] PASS | MENU-02 点「开始游戏」→ 进入游戏场景 | scene=game status=playing
[touch] PASS | OVER-03 GameOver 画面点「再来一局」→ 回游戏 | status=playing knives=3
RESULT | ALL PASS
```

退出码非 0 = 有 FAIL；`npm run verify:build` 会把它作为发布门禁的一环（第 ④ 步）。

## 历史事故对照

- **2026-12-20 菜单死按钮（P0）**：主菜单「开始游戏」「设置」从未登记进指针命中表（`hitTargets` 只在面板按钮的 `addButton()` 里 push），真实指针物理上打不到。本清单的 MENU-02 / MENU-05 即为当时的复现用例 —— 提交 `716967a` 留有「红」状态的现场，修复提交使其转绿。
