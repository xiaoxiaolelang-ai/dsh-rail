# 窄轨 · dsh-rail

给 DeepSeek Harness 的侧边栏做减法：把面板图标收进一条窄栏，把宽度还给会话列表，把工作区与会话分出层次，并在底部栏上方常驻一条 DeepSeek 余额。

## 功能

- **图标窄栏。** 侧栏改成「40px 图标列 + 内容列」两列栅格：所有面板图标进左边竖栏，品牌、新建会话、工作区与会话列表占右边整列。工作区不再被挤在下半栏，会话标题能拿到完整宽度。图标悬停有原生 title 提示，当前面板左侧有一条 2px 强调条。
- **侧栏层次。** 不再绘制额外的工作区竖线、工作区间分隔线、会话发丝线或选中/焦点强调条；组间距与行底色使用官方默认样式。保留会话计数、工作区标题字重 500、文件夹图标对比度和会话标题明暗层次。
- **会话数。** 工作区行末尾显示它下面有几个会话（11px、三级色、等宽数字），悬停时让位给行操作按钮。
- **会话标题层次。** 普通会话次级色，选中 / 悬停 / 键盘聚焦升到主色，选中再加一档字重。相对时间保持三级色。
- **滚动条边距。** 会话列表右缘按原生滚动条宽度 + 偏移内缩，行 hover 底色和滚动条对齐。
- **余额条。** 侧栏底部栏正上方一行：状态圆点 + `¥ 23.41` + **今日 0.42** + **累计 3.70**（小标签 + 数值，右对齐成组，中间一条竖线）。圆点四档：正常中性灰、低于 50 琥珀、低于 10 红、未登录暗灰；数字本身也按同样阈值变色。平时每 60 秒自动刷一次，切回窗口时也会刷。
- **点一下去充值。** 点击余额条直接在**新窗口打开平台充值页**——地址来自宿主账号状态（`deepseekAccount.getState().links.topUpUrl`），不是插件里写死的。**Shift + 点击**才是立即刷新；宿主没给地址时，点击退回刷新。悬停看充值 / 赠金分项、更新时间、今日与累计消费（含累计起始日）、今日充值 / 今日赠金。
- **跟随主题。** 零处硬编码颜色，全部走 `--dsw-alias-*` 主题令牌（包括线条的 alpha 叠加），浅色 / 深色自动跟随。

## 会话数是怎么来的

展开状态下数的是屏幕上真实的会话行；折叠状态下宿主根本不渲染那些行，所以用的是上次展开时记下的值（`localStorage`，键 `dsh-rail:session-counts:v2`）。

- 展开过一次之后，折叠状态也会一直显示；
- **首次启动、且该工作区处于折叠状态时不显示数字**——插件不猜，也不去读宿主内部状态；
- 某个工作区在别处增删了会话，折叠时显示的是旧值，等它下次展开才会纠正。

## 今日花费是怎么算的

右侧那个 `↓1.50` 是**今日累计消费**，不是"当前余额和早上比差了多少"。

- **只用分钱包采样**（充值余额、赠金余额各算各的）。原先读写 `DSH_HOME/dsh-usage/usage-ledger.json` 的"账本优先"路径已移除：已经没有插件在写那个文件，读它只会显示过期数字。合并成总余额做差是不行的：一次净涨既可能是充值、也可能是赠金到账，事后拆不开——上一版正是因此把「充值 10 元」显示成了别的数。
  - 任一钱包余额下降 → 记进**今日消费**（不管从哪个钱包扣的）；
  - 充值钱包上升 → 记进**今日充值**；
  - 赠金钱包上升 → 记进**今日赠金**；
  - 因此充值之后今日消费既不会变负、也不会被冲掉。
  - **累计消费** = 已完成日期的合计 + 今天；换日时把当日消费并入累计并持久化（状态文件当前为 `v: 5`，按币种分桶；旧状态会自动迁移，不凭空造历史）。
  - 余额掉了 → 把降幅加进今日消费，基准移到新余额；
  - 余额涨了（充值 / 赠金）→ **不动已经累计的消费**，只把基准抬高，涨幅另外记进 `toppedUpToday`；
  - 因此**充值之后今日消费不会变负数、也不会被冲掉**。
- 基准和累计值落在 `DSH_HOME/dsh-rail/day-spend.json`，重启当天接着算；跨天自动归零。
- 精度取决于 60 秒的轮询间隔：同一分钟内"先充值后消费"会被当成净涨，那点误差不值得更复杂的记账。
- 今天还没花到一分钱就不显示数字；悬停能看到今日花费与今日充值。

## 累计消费的口径（重要）

- 这个数字**不是**账号的历史总消费：官方余额接口只给三个余额（总额 / 充值 / 赠金），反推不出历史。
- 它只覆盖**插件持续运行期间**观察到的余额下降；DSH 关闭或插件被禁用期间的消耗会漏记。
- 就算你在平台网页直接调 API，只要插件在跑，余额下降仍会被记到。
- 累计**始终显示**：第一天它与“今日”同值（观测起点就是今天），第二天起才会与今日不同；旧状态文件迁移时会归整历史值，不重复计入当日消费。

### 和"计价方式"无关（这决定它不会算错）

插件**从不按 token × 单价计算**，只看余额差值——所以下面这些都不会让它偏：

- **高峰 / 低峰价**：DeepSeek 的低峰价是高峰的一半（高峰为 UTC 01:00–04:00 与 06:00–10:00，周一至周五，中国法定节假日除外）。
  低峰时段余额少扣，差值自然就小，插件不需要知道当前是哪个时段。
- **缓存命中 / 未命中**：命中价更低，同样只体现在余额上。
- **模型换代、单价调整**：换 model 或调价都只改变余额下降幅度，不改算法。
- **赠金优先扣**：官方规则是"有赠金时先扣赠金"。所以日常消耗常常先动赠金，
  悬浮里的「其中赠金」在高峰期会是正常数值，不代表异常。

唯一需要外部信息、接口给不出来的，是"赠金过期"——它和"被消费"在余额上长得一样，
插件只能如实计入消费并单独标注。

## 布局切换与快捷键

侧栏底部余额条右端有一个小图标，点一下在「图标栏」与「完整侧栏」之间切换；
选择记在浏览器本地，重启仍然生效。

如果那个按钮被宿主页脚布局挤没了，用 **Alt + Shift + L** 切回来——这个组合
不依赖任何界面元素。

## 余额显示的行为

- **暂时读不到时不闪**：宿主短暂拿不到结果时返回“暂不可用”，客户端会继续显示
  5 分钟内最后一次成功的读数，并在悬浮里标注「显示的是上次成功的读数」。
- **只有真正登出才显示未登录**：账号服务在刷新令牌时可能短暂报 signed-out，
  宿主连续两次确认后才认定登出（真登出最多晚一次轮询）。
- **页脚布局两种模式一致**：余额条在「图标栏」与「完整侧栏」下都撑满整行，
  切换时宽度与位置不跳动；侧栏拉窄时先隐藏「累计」，切换按钮始终留在同一行。

## 窄轨模式下的取舍

图标栏里隐藏了宿主的行尾区域与「取消固定」按钮——它们在 40px 宽的列里会盖住图标。
需要取消固定或查看行内操作时，按 **Alt + Shift + L**（或点余额条右端按钮）切到完整侧栏。

## 与 DSH 0.3.0 的兼容

DSH 0.3.0 起宿主不再往页面注入 `style[data-plugin-css]`，客户端沙箱也会把裸
`fetch` / `setTimeout` 变成抛错函数。本插件因此改为：

- 宿主类名**从真实 DOM 的 class 反推**（0.2.x 的样式表路径仍保留）；
- 网络请求走 `window.fetch`，定时器走 `window.setTimeout`。

DSH 0.4.0-rc.1 保留了这里使用的侧栏 / 工作区插槽、`sidebar.footer.action` 和所需 CSS Module 类名；0.7.3 已在 0.4.0-rc.1 上验证。

## 安装

插件管理器里添加 `dsh-rail`，或者：

```
dsh plugin install dsh-rail
```

安装后刷新页面（首次安装或升级客户端代码时，正常退出 Desktop 再启动最稳妥）。

## 配置

可在 profile 的 `cordis.patch.yml` 的 `dsh-rail` 行写 `config`（全部可选）：

```yaml
- id: dsh-rail
  config:
    pollSeconds: 60    # 15–3600，余额自动刷新间隔（秒）
    layout: rail       # rail | full；浏览器里没有已保存布局时使用
    showCounts: true   # 是否在工作区行末尾显示会话数
```

这些值在 Host 启动时校验，并随 `/api/dsh-rail/balance` 的 `ui` 字段下发给客户端。点过布局切换按钮后，本地 `dsh-rail:layout` 选择优先于 `layout` 配置。

## 余额从哪来

- 优先用宿主内置的 DeepSeek 账号（`deepseekAccount` 服务）。已登录就能显示，**不需要 API Key**。
- 账号不可用时回退到 `DEEPSEEK_API_KEY`：先读环境变量，再读宿主凭据记录。明文只在 Host 进程内使用，不会下发到浏览器。这条请求带 10 秒超时，不会让余额条卡在「读取中」。
- 两条都拿不到时显示「未登录」，不编造数字。

凭据只存在 Host 侧，浏览器通过 `connection` 的精确 fetch 路由（`/api/dsh-rail/balance`）取已算好的 JSON。

## 工作原理

不替换任何 slot、不重排 React 树、也不追加结构性 DOM 节点：

- 原生类名运行时从注入的 CSS Module（`style[data-plugin-css="…"]`）里解析，宿主升级换哈希也不影响。
- 结构样式用到的类名单独解析：解析不到只跳过那几条规则，窄栏与余额照常工作；缺失项会写到 `<html data-dsh-rail-degraded="…">`，方便升级后排查。
- 会话数只写在行自己的 `data` 属性上，由 CSS `content: attr()` 渲染，不插节点；卸载时逐个删掉。
- 卸载时移除自己注入的样式表、监听器、`title` 属性与计数属性，全部还原。

## 兼容与边界

- 声明范围 `engines.dsh >= 0.2.2-rc.1 <0.5.0-0`；当前 0.7.x 在 `0.4.0-rc.1` 上验证。
- **0.2.2-rc.2 起宿主换了侧栏结构**：两列网格从侧栏根节点挪进内层 `scrollArea`，面板行外面多包了一层 `panelEntry`，选中类由 `panelActive` 改名为 `panelEntryActive`。插件在运行时探测这些类名，新宿主按新结构挂网格，旧宿主仍走原路径——两边都不用改配置。
- 侧栏折叠成 56px 时，宿主自己会隐藏整个底部区，余额条跟着隐藏——这是原生行为，本插件不去覆盖。
- 线条用「主文字色 + alpha」叠色，深色主题下取值更高，因为同样的 alpha 在深底上更难认。
- **没有做工作区吸顶**：`position: sticky` 要求行与滚动容器之间没有 `overflow` 裁剪，而宿主的行容器不受本插件控制；做了会出现「有时吸、有时不吸」，比不做更糟。
- 与修改侧栏结构或全局主题的其他皮肤插件可能互相覆盖样式。
- 与繁界（fanframe）同属侧栏外观类插件，建议二选一。

## 更新记录

- **0.7.3** —— 修复启动时侧栏/会话列表晚于首屏挂载导致已保存的图标栏偏好没有生效的问题；启动就绪探测改为持续监听 body DOM 变化并附带 2 秒兜底轮询，布局就绪后停止，不再受 6 秒重画窗口限制；补充延迟挂载回归测试。
- **0.7.2** —— 验证 DSH 0.4.0-rc.1 兼容；将 `engines.dsh` 上限限制到 0.4.x。
- **0.7.1** —— 工作区竖横线、会话发丝线和选中/焦点强调条均交回官方默认样式；余额条拆成同级原生按钮修复嵌套交互；`_smoke.mjs` 出现 FAIL 时非零退出；类名解析缺失写入 `data-dsh-rail-degraded`；新增 `pollSeconds` / `layout` / `showCounts` 配置。
- **0.3.6** —— 金额改为「分」位取整，消掉浮点尾巴；币种切换（CNY↔USD）时重开记账窗口；今日消费标注「其中赠金」；新增漂移检测：平台总额与两项之和差 ≥0.02 会在悬浮里标出。
- **0.3.5** —— 适配 DSH 0.2.2-rc.2：网格改挂到内层 `scrollArea`，图标列与工作区重新并排；压掉宿主为滚动条留的两行占位与 4px 槽。
- **0.3.4** —— 适配 rc.2 新增的 `panelEntry` 包裹层与「宽行」38px 内边距；选中强调条跟随改名后的 `panelEntryActive`。
- **0.3.3** —— 累计消费无论有无历史都常显在余额栏（`余额 │ 今日 x.xx  累计 y.xx`）。
- **0.2.2** —— 余额条点击改为**打开平台充值页**（地址取自宿主账号状态），Shift + 点击保留「立即刷新」。
- **0.2.1** —— 今日花费改成**累计消费**：充值不再把数字冲成负数或让它消失；充值额单独记录并在悬停里显示。
- **0.2.0** —— 侧栏层次（组间 / 会话间分隔线、组竖线、选中条、键盘焦点条）、工作区会话数、余额状态圆点与今日净变化；修复 Key 兜底请求无超时会让余额条永久停在「读取中」。
- **0.1.0** —— 图标窄栏、会话标题层次、滚动条边距、余额条。

## 开发

```
node --check client.js        # 客户端语法
node _smoke.mjs               # 假 ctx 跑一遍 apply，检查最终注入的 CSS；有 FAIL 时非零退出
node _test-degrade.mjs        # 退化路径 / 装饰线已移除
node _test-counts.mjs         # 四种 DOM 形状下的会话计数
node _smoke-host.mjs          # Host 半边取数、配置与今日花费
npm pack                      # 生成可分发的 tarball
```

币种阈值在 `client.js` 的 `THRESHOLDS` 里（CNY 50/10，USD 7/1.5）；窄栏宽度在 `railCss()` 里。

## License

MIT

---

# dsh-rail (English)

A small sidebar plugin for DeepSeek Harness: panel icons move into a narrow 40px rail so the session list gets the whole width, workspaces and sessions gain a quiet visual hierarchy, and a DeepSeek balance line sits just above the sidebar footer.

- **Icon rail.** Two-column grid (40px icon column + content column). Panel icons stack vertically; brand, new session, workspaces and the session list keep the full right column. Icons get a native `title` tooltip, and the active panel gets a 2px accent bar. No structural DOM is added, moved or replaced.
- **Sidebar hierarchy.** No extra workspace vertical guide, workspace divider, session hairline, or selected/focus accent bar is drawn; group spacing and row backgrounds use the host defaults. Session counts, 500-weight workspace titles, folder-icon contrast, and title contrast levels are kept.
- **Session count.** Each workspace row ends with how many sessions sit under it — hidden while hovering so the row actions have room.
- **Title hierarchy.** Idle sessions use the secondary label token; selected, hovered and keyboard-focused rows use the primary token; the selected row gains one weight step.
- **Balance line.** Above the footer: a status dot, `¥ 23.41`, and today's net change. The dot is neutral when healthy, amber below 50, red below 10, grey when signed out. Click to refresh now; polls every 60 seconds and on window focus.
- **Themed.** No literal colours — only `--dsw-alias-*` tokens, alpha layering included, so light and dark follow the host.

Where the session count comes from: expanded workspaces are counted from the rows actually on screen; collapsed ones reuse the last value seen while expanded (`localStorage`, key `dsh-rail:session-counts:v2`). Nothing is shown for a workspace that has never been expanded in this profile — the plugin does not guess and does not read host internals.

Today's spend is computed only from per-wallet balance snapshots (top-up and grant wallets separately); the old `DSH_HOME/dsh-usage/usage-ledger.json` path has been removed. Baselines and running totals persist at `DSH_HOME/dsh-rail/day-spend.json`, so a restart on the same day keeps counting. A decrease counts as spending today; an increase is top-up/grant credited and never offsets spending.

The balance comes from the host's `deepseekAccount` service (no API key needed when signed in), falling back to `DEEPSEEK_API_KEY` with a 10 second timeout. Credentials never reach the browser; the client reads a pre-computed JSON document over an exact `connection` fetch route.

### Configuration

Optional fields on the `dsh-rail` row in `cordis.patch.yml`:

```yaml
- id: dsh-rail
  config:
    pollSeconds: 60    # 15-3600; auto-refresh interval in seconds
    layout: rail       # rail | full; used when no layout choice is stored in this browser
    showCounts: true   # show the session count at the end of each workspace row
```

The host validates these values and sends them to the client as the `ui` field of `/api/dsh-rail/balance`. A layout chosen with the toggle button (stored at `dsh-rail:layout`) takes precedence over `layout`.

Requires DSH `>= 0.2.2-rc.1 <0.5.0-0`; version 0.7.3 is verified on `0.4.0-rc.1`. DSH `0.2.2-rc.2` moved the sidebar two-column grid onto a nested `scrollArea`, wrapped every panel row in a new `panelEntry`, and renamed `panelActive` to `panelEntryActive`; the plugin detects those class names at runtime, so both structures render correctly. When the sidebar collapses to its 56px rail the host hides the footer, so the balance line hides with it. Sticky workspace headers are deliberately not implemented: `position: sticky` needs no `overflow` clipping between the row and the scroll container, and the host's row container is outside this plugin's control.

If the rail styles stop resolving after a DSH upgrade, inspect `<html data-dsh-rail-degraded>`: it lists the CSS-module keys that were not found.

MIT.
