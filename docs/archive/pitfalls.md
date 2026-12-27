# 工程约定：踩过的坑

> **历史归档（2026-12-27 归档，不作为现行契约）**：本文保留历史原文，记录的是过去故障与当时的工程判断；文中“绝不 / 不要”等措辞不是长期禁令。现行导航见[文档导航](../README.md)，归档说明见[归档索引](README.md)。

这些不是风格偏好，每一条都对应一次真实故障：症状、根因与修法都在里面。改这个仓库之前值得通读一遍——违反它们的结果通常是「看起来能用，但在某个场景下静默出错」。

- **绝不新增自定义会话事件类型。** `SessionEventMap` 看起来可扩展，但持久化读取路径 `assertEventsSupported` 只在 `KNOWN_SESSION_EVENT_TYPES` 命中或事件带 `ignorable: true` 时放行，而 `Session.append` 从不设置 `ignorable`；白名单是从仓库内成员生成的字面量。追加新类型会让**该会话日志在重载时不可读**。因此账本走文件，模型可见的摘要走 `source: {kind:'plugin:report-ledger', form:'relay'}`（session format v4 要求生产者自有 kind；旧的 catch-all `plugin` 会被 admission 拒收，那会让接收方的首轮在第 1 步就死掉）。
- **官方包必须保持 external。** 内联 `dsh-tools` 会复制服务注册表、破坏实例同一性。构建只内联真正的第三方依赖（`yaml`）。
- **运行时解析需要 `node_modules/@deepseek-ai` junction。** Node 按 **realpath** 解析模块：插件包经 `~/.dsh/profiles/node_modules/dsh-report-ledger` junction 指向本仓库后，真实路径仍在工作区，因此 `import '@deepseek-ai/dsh-tools'` 只会从本仓库向上查找。工作区里的 `node_modules/@deepseek-ai` → profile 官方包层的 junction 正是为此，与生态里 `link-profile.mjs` 的做法一致。**`pnpm install` 可能清掉它，重装后需重建。**
- **跨插件导入宿主值只允许纯函数，且必须走官方 export。** 首例是 `realpathNormalize`（`@deepseek-ai/dsh-workspace`）：注册表校验会话目录用的是 `realpath` 归一化，用字符串比较替代它就会把同伴挂错组或被注册表拒绝。这类导入的判据是「有没有要被复制的运行时身份」——纯路径函数没有（无注册表、无生命周期、无状态），而任何服务类都**有**（内联一份 `dsh-tools` 会复制服务注册表、破坏实例同一性，见上一条）。这条 import 是**静态**的，因此部署必须能解析到 `@deepseek-ai/dsh-workspace`（CLI 通过 `dsh-web-app` 依赖它，所以实际总在）；可选的是 `workspaceRegistry` **服务**，不是这个包——服务缺席时 `attachToWorkspace` 返回 `no-workspace`。
- **工具参数规范中不能写 `required: false`。** `defineTool` 的 `ParameterSchemaSpec` 只接受 `required: true` 或**整个省略**，写 `false` 会在加载时报 `required must be true when present`。可选参数就是不带 `required` 的字段。
- **投递与账本分层。** `deliver()` 只做传输、绝不碰账本；到达跳由 `ReportService` 统一写入，保证审计的写者唯一。
- **可选服务用 `ctx.inject`，不要用 `ctx.get`——两者对"可能后到的服务"并不等价。** `ctx.get` 读的是**此刻**的注册表，provider 还没激活就返回 `undefined`；服务注入回调则在服务**真正出现时**运行。本项目在 web profile 上因此真实踩坑：`webserver` 行 inject 了 `webStartup`，会晚于我们的行激活，于是路由**被静默跳过**，所有请求落到 `/api` 鉴权栅栏上得到 401，而我们的 handler 从未被执行。之所以不用声明式 `inject: ['webServer']`（那样必然排在后面）：headless profile 根本没有 web server，硬依赖会让整个插件在那里永远等待、什么也不贡献。`ctx.inject(['webServer'], (scoped) => …)` 同时满足两者——可选，且与到达顺序解耦。
- **`ctx.get('webServer')` 的失败是静默的**，所以凡是通过 `ctx.get` 拿可选服务再"可用则注册"的地方，都必须有一个能在真实 profile 里被观测到的验证手段，否则这类 bug 只会在浏览器里表现为一个空标签页。本项目靠独立 web profile 的 HTTP 断言抓到它。
- **每个副作用都必须在 `apply` 的 `ctx.effect` 里注册。** 在**工具执行体内部**直接调用 `ctx.webServer.register(...)` 并把 disposer 存进闭包，是一个真实的陷阱：该副作用不归插件 fiber 所有，`cordis_stop` 与 `cordis_undefine` 都无法回收它，只能靠重启进程清除（本项目在诊断探针上踩到过一次，正式插件的路由因此写在 `ctx.effect` 内）。
- **手改账本不能让记录消失。** YAML 的严格默认会把**重复键**判为错误，而重复键正是手改时最容易出现的情况（追加一个已存在的字段）。那会让整份文档解析失败、汇报从账本里静默消失。所以读取路径用 `uniqueKeys: false`（后者胜），而"无 front matter""未闭合块"这类真正无法解释的输入仍然拒绝。丢失记录远比一个歧义键被可预测地解决严重。
- **锚在列表项上的面板，必须保证那一项存在。** 详情面板原本渲染在汇报**行内部**，于是当目标不在（筛选后的）列表里时，面板无处渲染、连同里面的提示一起消失。修法不是把面板抽出来，而是**为被打开的汇报补一行合成行**——这同时修掉了另一个我还没发现的同类缺陷：**在详情打开时改变筛选，面板原本也会消失**。
- **补出来的那一行要插进它自己的时间位置，不能追加在末尾。** 追加会让 11:12 的汇报显示在 14:30 的汇报下面——偏偏用户正处在「为什么少了一条」的语境里，一个看着像排序坏了的列表比一片空白更误导。落地做法是把排序的比较函数抽出来给插入复用：**排序与插入用同一个比较器**，两份实现一定会漂移。这一条同样钉在测试里（插入后列表仍有序、且新行不是最后一个）。
- **不要把「整行可点」实现成 `role="button"` 的行。** 行里还有一个任务芯片——一个真的 `<button>`，于是构成嵌套交互内容；更糟的是 `role="button"` 的可访问名**由整棵子树计算**，读屏会把一整行 uuid 念一遍、再把任务标签念第二遍。改法是让行回归普通容器（点击保留为鼠标便捷路径），把展开动作交给左侧箭头：真按钮、名字说清它做什么（`展开 R-0001`）、`aria-expanded` + `aria-controls` 指向它打开的面板（面板带 `id`）。这样每行两个 Tab 停靠点是**两个真实动作**（展开、按任务筛选），而不是同一个动作的两次。⚠️ 箭头**必须 `stopPropagation`**：它和行处理的是同一个动作，不拦住就会切换两次，表现成「点了没反应」——这一类 bug 在自动化里显示为 `aria-expanded` 从 false 变回 false，肉眼则完全看不出区别。
- **平台组件的枚举要去 CSS 里确认，不能只按已发布视图的用法推断。** `Tag` 的 tone 在平台代码里只出现了 `solid` 与 `neutral` 两种，照此推断就会以为状态只能用灰阶——而 CSS 里其实定义了 8 个。**能渲染的取值集合由 `[data-tone=…]` / `[data-state=…]` 的样式规则决定**，代码里没用到只是没用到。
- **这些组件不接受 `style`，只接受 `className`，而且落在它们自己的 wrapper 上。** 于是「让搜索框占满工具栏」这件事只能靠一条 CSS 解决，而那条规则的类名必须是**我们自己的**（`report-ledger-search`），不能去写 `_wrap_1g6ru_1` 这类 hash 类名——同一条规则挂在 hash 类名上，就是给自己埋一个随 shell 版本爆的雷。
- **接在早退块里的东西可能要不到。** 上面那个"不在当前树里"的提示原本嵌在线程块的 IIFE 内，而该块在汇报没有上溯/下递时会提前 `return null`——偏偏"树外汇报没有线程链接"正是常见情形。条件渲染里的早退会静默吞掉同一块里其它独立的内容。
- **`whiteSpace: 'nowrap'` 的样式对象不能复用到「长度由数据决定」的单元格上。** `time` 这个样式对象本来只描述时间戳，却被顺手复用到了传递路径的收件人/备注列上；而 `1fr` 网格轨道的自动最小尺寸就是 min-content——对一整行不可断行的文本来说，那就是整行宽度。结果网格宽过自己的面板、整个标签页多出 426px 横向滚动，备注被切在屏幕外，**而那个滚动条只在标签页的最底部才够得着**（容器被外层撑到 1314px，横向滚动条在它自己底部）。同一类问题在 flex 项目上表现为「不写 `min-width: 0` 就永远缩不下去」，于是汇报行的 meta 行、账本路径、待送达列表是同一个毛病的三处实例。修法是分成两个样式：时间戳保持 nowrap，内容一律 `whiteSpace: 'normal'` + `minWidth: 0`；需要保持单行密度的地方用 `overflow: hidden` + `textOverflow: 'ellipsis'`，而不是让它去撑破容器。
- **在浏览器里量，而不是在浏览器里看。** 上面那条缺陷在截图里只是"文字好像被切了"，`getBoundingClientRect` 与 `scrollWidth/clientWidth` 一量就是精确的一句话：网格 1052px、单元格右边缘 1478px、shell 溢出 426px。凡是"布局被内容撑破"这一类，肉眼只能给出怀疑，测量才给出结论。
- **账本读取的成本是 open/close，不是字节。** 200 份汇报、正文 0 与 32 KiB 的列表耗时一样（300 ms 上下），而"20 个会话各扫一遍全库"要 21–31 秒。这个反直觉的比值就是读路径全部设计的依据：前缀读、签名缓存、单趟投递都只在压"打开文件"的次数；按字节优化（例如"只解析 front matter"却仍旧整篇 `readFile`）几乎一点时间也省不下来。诊断这类问题要按**文件次数**分层去量，而不是按数据量猜。
- **进程内缓存必须是派生的，否则它就是第二个权威。** 缩略缓存以文件的 `mtime`/`ctime`/大小为键，本进程的写入直接刷新、追加直接作废，于是"账本内容"始终只有磁盘一份，缓存只是它的一次重建结果。给这种缓存加 TTL 等于承认它可能与磁盘不一致；用 stat 校验让那个窗口不存在（代价是每次列表每个文件一次元数据调用，约为重读的 1/6）。
- **投递幂等键不能是随机 UUID。** 摘要进入 inbox 之后、`delivered` 跳写盘之前崩溃，补投会生成一个新 UUID，同一条摘要进两次收件箱。幂等键必须从跳流派生（`report-ledger:<report>:<跳号>`），重试先查 `agent.inbox` 与会话历史，命中就只补记到达。这一条在真实宿主里用探针验证过：删掉 `delivered` 跳后再 flush，路径只新增一条 `(recovered)` 到达。
- **投递失败必须进入失败表，不能只是保持 pending。** `steer` 抛出与 `flush` 持久化屏障失败都要记一次目标失败；否则欠账虽然还在，但 30 秒重试扫描没有理由启动，`report_check` 的 `failing` 也看不到它。真机验证时 `flush` 失败原先正是这样漏掉的——pending 看起来正常，实际没有任何重试。
- **平台 `Tag` 不转发交互事件，不要拿它当 Tooltip 触发器。** `Tooltip` 需要给子元素挂事件，而 `Tag` 只渲染 span、只吃 `tone`/`className`/`children`，包一层 Tooltip 后悬停不会出现提示。需要悬停文案时用 wrapper `span` 的原生 `title`，或改用 `Pill`；这一条是在隔离 web profile 里实测发现的，静态类型不会报。


---

← 返回 [README](../../README.md) · 文档导航：[docs/README.md](../README.md) · [归档索引](README.md)
