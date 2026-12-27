# dsh-report-ledger

**面向 DSH 的多代理长期协作账本。**

减少交接遗漏、状态误判与上下文断裂，让任务跨会话、跨代理、跨上下文之后仍可接续、可核验。

短期任务可以依赖当前对话维持协作状态。任务一旦持续数天、拆给多个代理、经历会话重启和上下文压缩，风险便不再是某一步做错，而是协作事实在多轮交接后逐步失真：

- 已发出的交付，是否因为收件代理暂时离线而无人接续？
- 消息已经送达，是否被误认为对方已经阅读、确认接手或完成工作？
- 完整报告被压缩出上下文后，原始结论、证据和修订历史还能否找回？
- 结案之后又有新进展，状态是否仍停留在“已完成”？
- 参与协作的代理退出或更换后，未结事项和待送达义务由谁继续承担？

**dsh-report-ledger** 为 DSH 增加一层持久化的代理间汇报机制。它将任务交代、结果回传、协作修订与结案写入本机账本：摘要进入模型上下文，完整正文按需读取；每次操作追加到传递路径。协作状态因此不再只依赖某个会话当时的上下文，而可以从记录中恢复、核对和交接。

## 它如何减少长期协作中的差错

| 长期协作中的典型风险 | 插件提供的处理方式 |
|---|---|
| **交付中断**：收件代理暂时离线或会话重启，已发出的交接无法继续 | 汇报先持久化到本机账本；收件方恢复会话后自动补投，未完成的交付继续保持待投递状态；状态由账本重新推导，不依赖进程内临时消息 |
| **状态误判**：把“消息已发出”当成“对方已接手”，把“确认收到”当成“任务完成” | 已送达、已读、已回执、已结案分别记录；回执表示确认收到，结案表示事项结束，二者不能互相替代 |
| **上下文断裂**：上下文压缩、会话休眠或改用新会话后，长报告与先前结论难以找回 | 完整汇报和传递路径保存在本机磁盘；模型上下文只保留有界的摘要，需要细节时按需读取原文 |
| **修订失真**：结论被补充或修正后，无法确认谁改过、改了什么 | 共写以独立章节追加并计入共同作者；修正记录改前改后的字段值，或追加修订段并记入传递路径，不静默改写协作历史 |
| **结案遗漏**：事项过早关闭，后续工作已经开始却无人发现 | 结案是明确的状态而不是锁；结案后出现贡献、主送、抄送、转呈或修正时，自动重开并留下记录 |
| **交接脱节**：代理退出、任务换人或新会话接手时，未结工作和待送达投递失去归属 | 会话退役时可把未结汇报、待送达投递与账本资产整体移交给继任者，不依赖原会话继续存在 |
| **故障不可见**：账本摘要与历史不一致，或投递反复失败却无人察觉 | 只读诊断 `report_check` 核对摘要与传递路径；投递诊断区分未驻留、已到达但未取用、已进入会话历史、记录到达但历史缺失等情况，并列出持续失败的投递 |

这些机制不能替代代理本身的判断，也不能保证协作过程绝不出现错误。它们解决的是另一类问题：**当任务足够长、参与方足够多时，不让遗漏、误判和记忆断层在无人察觉的情况下累积。**

## 一个持续数天的协作场景

父代理将一项代码调查拆给多个子代理。期间一个子代理暂时离线，父代理的上下文经过压缩，另一个子代理完成工作后退出，由新会话接手后续事项。

- 离线子代理的交付先保留在账本中，恢复会话后补投。
- 父代理上下文压缩后，仍可通过摘要定位汇报，并按需展开原始正文与证据。
- 退出子代理名下的未结汇报和待送达投递移交继任者。
- 后续发现某条结论需要修正，修正内容和修订者写入传递路径。
- 所有事项处理完毕后由有权限的代理结案，完整过程仍可复查。

## 安装与入口

运行要求：**DSH ≥ 0.2.3 且 < 0.5.0，Node.js ≥ 20**。

```sh
dsh plugin --profile web add dsh-report-ledger
```

安装后重启 profile。随后可在界面中查看账本：

- **「汇报」标签页**：会话头部的时间线视图，可查看当前会话树或全部汇报的状态、正文与传递路径。
- **汇报画布**：右侧栏的拓扑视图，以卡片和连线展示代理之间的汇报关系。

写操作统一通过模型工具完成，界面只提供只读视图。其他安装方式、卸载与详细边界见下文。

## 安装细节与运行要求

上面的命令将包安装到该 profile 的 `node_modules`。因为包声明了 `dsh.bundle.patch`，`dsh plugin` 会**自动**把它追加进 profile 的 `dsh.profile.bundles`，不需要手工修改配置文件。安装完成后**重启 profile**（`dsh web`）生效。无需启动也可以检查组合配置：

```sh
dsh --profile web --dump-config     # 配置树里应出现 report-ledger 这一行
```

卸载使用同一通道，依赖与该配置层一起移除：

```sh
dsh plugin --profile web remove dsh-report-ledger
```

**要求与边界**

- 要求 **DSH ≥ 0.2.3 且 < 0.5.0**（`0.3.0-rc.3`、`0.3.0-rc.4`、`0.3.0-rc.5`、`0.4.0-rc.1` 已实测，见 [兼容性](docs/dev-build.md#兼容性与依赖契约)）。0.2.2 及更早不再支持：那些宿主忽略路由的 `auth` 声明，HTTP 只读端点会失去宿主准入。运行产物要求 Node ≥ 20。
- 账本是**本机文件**：`$DSH_HOME/report-ledger/`（可用 `DSH_REPORT_LEDGER_ROOT` 覆盖），不上传任何地方。
- 浏览器读数据走三个 **GET 只读端点**：全部声明 `auth: 'required'`，由 DSH 宿主在进入 handler 前要求已认证的宿主 Peer；插件守卫仍只放行 loopback。所有写操作仍然只经模型工具，那是唯一会记录跳的路径。
- `peer_start` 是**发布部署里**唯一会新增活代理的能力，受 `maxPeersPerAgent`（默认 8）约束，每次创建都记进名册日志；开发者模式另有 `dev_agent_start`（只在检出里，同样走这笔额度）。`peer_wake` 只加载**已有**会话，既不新增也不占名额，而且只有开启者能唤。
- 工作区（git 检出）功能**默认关闭**，关闭时不出现 `report_lease` 与各工具的 `worktree` 参数。

### 国内镜像（Gitee）

源码与发行版同步在 [gitee.com/stone_zhan/dsh-report-ledger](https://gitee.com/stone_zhan/dsh-report-ledger)，**不经过 GitHub** 也能装：

```sh
# 预构建产物，不需要构建工具链
dsh plugin --profile web add https://gitee.com/stone_zhan/dsh-report-ledger/releases/download/v0.3.0/dsh-report-ledger-0.3.0.tgz
# 或直接从 Gitee 安装（预构建产物，安装时不构建）
dsh plugin --profile web add git+https://gitee.com/stone_zhan/dsh-report-ledger.git
```

GitHub 每次推送后由 `.github/workflows/mirror-to-gitee.yml` 自动镜像所有分支与 tags。

注意：**npm 安装走的是 npm 镜像站而不是 GitHub**，所以 `npm publish` 之后上面那条一行命令才是国内用户最便捷的方式；Gitee 镜像解决的是「拿不到 GitHub」时的源码与产物可达性。

### English quick start

**dsh-report-ledger** is a persistent collaboration ledger for long-running work across DSH agents. It reduces dropped hand-offs, mistaken status assumptions, and context loss: the front matter digest enters the model's context, the complete report body stays on disk and is read on demand, and every operation is appended to an auditable transfer path. Delivery, reading, acknowledgement, co-authorship, amendment, closure, and handoff remain distinguishable after sessions restart, contexts compact, or agents leave.

The ledger lives in `$DSH_HOME/report-ledger/` and nothing leaves the machine. The host half works in any profile; the web profile additionally provides a **Reports** tab and a topological report canvas in the right sidebar. Requires DSH ≥ 0.2.3 and < 0.5.0 (0.3.0-rc.3 through 0.4.0-rc.1 tested); earlier releases are rejected because they ignore route authentication, which would leave the read endpoints without host admission.

```sh
dsh plugin --profile web add dsh-report-ledger   # install + register the bundle layer
dsh --profile web --dump-config                  # verify: a `report-ledger` row appears
dsh web                                          # restart the profile to load it
```

## 五分钟上手

**开一份汇报**（把活交给下级，或向上回报）：

```
report_author(subject="重构读路径缓存", body="...", to=["<session-id>"], task="read-path")
```

收件方驻留时立刻被唤醒（`steer`）。对方不在线不是错误：投递留在账本里，等它重新驻留时自动送达。但**它不会自己回来**——只有开启它的会话能用 `peer_wake` 把它叫回来（宿主重新加载该会话，账本随即把还欠着的投递送进去），而且只在账本还欠它投递时才有意义；其余情况要靠人或宿主把它恢复。所以派活时把范围切到一轮能交付，或者准备接手（`report_transfer` / `report_handover`）。

**回执 → 共写 → 结案**：

```
report_ack(report="R-0007", note="收到，开始做")          # 我收到了（事情仍在推进）
report_contribute(report="R-0007", body="结论：...")       # 以共写者身份追加一节，互不覆盖
report_send(report="R-0007", to=["<other-session>"])      # 主送更多代理（唤醒）
report_cc(report="R-0007", cc=["<watcher-session>"])      # 抄送，进入上下文但不唤醒
report_close(report="R-0007", note="已合并")               # 这件事结束了
```

**改错了用修正，不要重开一份**：`report_amend` 改主题/任务标签/正文，改动会被逐字记进传递路径（重开会丢掉原有的收件人与路径）。**收件人永远不能在这里改**——它们由跳流派生，唯一途径是再追加一跳。

**在等回答时用 attention**：

```
report_attention(report="R-0007", question="先合哪个 PR？", options=["A", "B"])
report_list({ attention: true })   # 只看还在等回答的汇报
report_attention(report="R-0007")  # 撤回这个问题；结案也会自动撤回
```

任何参与者都能提问或撤回；在已结案的汇报上提问会先重开它。它是派生状态，不阻塞其他活动。

需要纵览时用 `report_list({ task: "read-path" })` 把一次协作跨会话拉到一起，或用 `report_list({ thread: "R-0034" })` 看一份汇报所在的整条线（根、子项与各自状态）；需要知道"还有谁在线、跟我什么关系"用 `peer_list`。

## 与 Agent Teams 的关系

DSH 原生 Agent Teams 的共享任务板负责同一棵 subagent 树内的任务归属、依赖和完成；账本不与它同步，也不把每个子任务都变成汇报。两边各有各的状态：原生任务 `completed` 不等于 `report_close`，账本结案也不改变任务板。

- **Team 开启时**：插件在每次组装提示词时读取可选的原生服务，自动切换到简短的"账本只做补充"协议。树内任务走 `team_task_*`、`send_message` 和原生完成通知；账本只承载跨树或独立会话的交接、需要签收的交付、重要决策和长期可回查的记录。被委派的子代理不再被要求为普通子任务主动建账。关闭 Team 后，下一次组装恢复独立协议，无需重载插件；没有 Agent Teams 的 DSH 版本或读取失败时同样回退到独立协议。
- **Team 未开启时**：账本仍是独立可用的跨轮、跨会话交接工具，不需要为了使用账本打开 Team。
- **偶尔使用多智能体**：在配置里设 `footprint: occasional`。它不依赖 Team，只注册 8 个基础工具（`report_author`、`report_contribute`、`report_send`、`report_read`、`report_list`、`report_ack`、`report_close`、`peer_list`）并使用更短的独立提示词。同伴创建/唤醒、工作区租约、修正、转移和退役移交等高级工具不在这个预设里，需要时改回 `full`。默认是 `full`，现有部署的行为不变；`occasional` 不能与 `worktree.enabled: true` 同用。

`footprint` 是部署级开关，修改后重载插件生效；Team 检测是每次提示词组装读取的，不需要额外配置。两种预设共享同一份磁盘账本、投递机制和只读界面。

## 它是怎么组织的

**汇报是两层结构。**

- **front matter 是缩略**：主题、收发、抄送、共写者、跳数／其中读取数、最后一条因果动作、状态、开放提问。它是唯一进入模型上下文的部分，所以长期协作的上下文开销有界。
- **正文留在账本里**，由 `report_read` 按需打开。正文超过 8000 字符时给的是**大纲 + 头尾摘录**（约 1200 字符的头、2000 字符的尾，中间标出省略的行范围）——只看头会把正在进行的协作最需要的最新一节藏起来；需要某一段就用 `offset`/`limit` 按正文行号取（行号就是大纲列出的那些），或直接用 `read` 读原文件。每次追加的节头都带时间（`### contribution by … at 2026-11-06T09:29:31.908+08:00`），读取结果首行另有 `created=`（首条 `authored` 跳）与 `updated=`——时间都带显式时区偏移，不用心算 UTC。

**传递路径是权威的。** 每次操作都追加一跳（append-only JSONL）：

- `to` / `cc` / `authors` / `hops` / `reads` / `last` 都是从跳流派生的缓存，任何下一条跳都会重新校正它——账本不可能显示历史里没有的收件人；
- `hops` 计全部记录在案的事件，`reads` 是其中「打开过正文」的条数，`last` 取最近一条**因果**跳——「有人看了一眼」不算这份汇报动过。所以「它有多忙」看 `hops − reads`，「谁读过」留在传递路径里；
- **待投递集合同样派生**：被投递过且其后还没有到达的收件人即为待投递，所以这套审计轨迹本身就是那个缺失的持久 mailbox，天然跨重启存活；
- **投递幂等，失败会退避**：摘要的消息 id 由造成欠账的那一跳派生（`report-ledger:<report>:<跳号>`），重试先查收件人 inbox/历史，只记一次到达；`steer` 失败与 `flush` 屏障失败都按 2s→60s 退避，连续 3 次告警一次，30 秒重试扫描只在有失败时运行；
- **会话或网络中断后先对账再继续**：用 `report_list` / `peer_list` 找到最后落下的跳、谁已交付、谁还在线，不要从头重做；重试前先确认动作是否已经落地。

**账本布局**（`$DSH_HOME/report-ledger/`）：

```
reports/R-0001.md            front matter 缩略 + 正文
reports/R-0001.route.jsonl   append-only 传递路径，一行一跳
```

选文件而不是私有数据库，是因为账本是一段协作的长期记忆：它必须可被人直接检查、手工修正，而 front matter 让"只读缩略"不必打开正文。设计动机、取舍与被否掉的替代方案见 [设计](docs/design.md)。

## 工具

| 工具 | 作用 |
|---|---|
| `report_author` | 开一份汇报，可同时主送 `to` 与抄送 `cc`，可用 `parent` 关联上溯汇报 |
| `report_contribute` | 以共同作者身份追加自己的一节（互不覆盖，各自记为独立跳） |
| `report_send` | 主送给更多代理（唤醒）：向上回报、向下派发 |
| `report_cc` | 抄送给更多代理（不唤醒）：让需要知情者持有副本 |
| `report_forward` | 转呈下去，或 `mode:"copy"` 作为参考副本分发 |
| `report_read` | 读缩略 + 完整传递路径（开头一行按动作计数）+ 正文；长正文给派生大纲与头+尾摘录，`offset`/`limit` 按正文行号取任意一段（读取记为 `read`，计入 `hops` 也计入 `reads`，`hops - reads` 才是工作量；不推进 `updated`、不改变列表顺序） |
| `report_list` | 只列缩略，可按 `session`、`status`、`task`、`worktree` 过滤，用 `attention:true` 只看还有开放提问的；用于纵览长期协作；用 `thread=<编号>` 把该汇报所在的整条线（`parent` 上溯到根、`children` 下递）列成缩进树，不读正文也不记跳——"这条线整体完了吗"一次回答。行里带 `authors=N`——回执说明有人确认收到，`authors=1` 说明**没人真的写过东西** |
| `report_check` | 只读诊断：检查缩略与传递路径是否一致（可限定一份），列出 `stored -> derived`；**不写、不记跳**。加 `delivery:true` 再做一次投递诊断：对每个收件人区分 `absent`（未驻留、仍欠着）/ `inbox`（已到达但没被 step 取用）/ `taken`（进入过会话历史）/ `stranded`（账本记了到达、会话里没有）/ `unknown`（部署无会话持久化），并把反复失败的目标（`steer` 抛出或 `flush` 屏障失败）列为 `failing`（次数、下次重试、最后错误）。修复不是工具，仍是人的动作：`pnpm repair`（可 `--dry-run`） |
| `report_ack` | 回执，让发送方看到闭环 |
| `report_attention` | 提出／撤回一份汇报当前在等回答的那个问题（可带选项）；任何参与者可做，结案自动撤回。它是派生状态，不是锁：不影响其他活动；`report_list({ attention: true })` 能找到全部在等回答的汇报 |
| `report_amend` | 修正：改缩略字段或更正正文，仅发起者/共写者可改，改动会被记录 |
| `report_close` | 结案：事情的终结，仅发起者/共写者可关；**从未有过贡献的汇报必须带 `note`**（交代做到了哪，或为什么没写），否则拒绝；同时**交还**它持有的工作区 |
| `report_lease` | 认领一个**已存在**的检出（仅工作区功能开启时暴露） |
| `report_release` | 交还检出占用，检出留在磁盘上原封不动（工作区关闭时调用会说明"本部署未启用工作区"） |
| `report_transfer` | 把一笔**尚未送达**的投递从欠它的会话转给另一个会话——义务仍然存在，只是换了人欠；**不记为送达** |
| `report_handover` | 退役/接管：枚举一个会话名下的一切，能搬的搬、能关的关，并落一份 `task: handover` 记录。它转移的是**账本资产**（未结汇报、检出占用、待送达），**不回收同伴名额** |

另有 `peer_list` / `peer_start` / `peer_wake` 三个同伴工具（发现、创建、唤醒；见 [同伴](docs/peers.md)），以及只由检出里的附加 bundle（`dev/bundle`，不发布）提供的 `dev_*` 三个（见 [开发者模式](docs/dev-agents.md)）。工具背后完整的语义——投递怎么落、修正与结案为什么这样设计、退役怎么转移资产——在 [设计](docs/design.md) 里。

## 状态、修正与交接

三个状态：`open` → `acked` → `closed`。

| 动作 | 谁能做 | 效果 |
|---|---|---|
| `report_ack` | 任何收件人（`to`/`cc`/共写者/发起者）；非收件人会被拒绝并列出可回执的人 | `open` → `acked`。**回执 = "我收到了"，事情仍在推进** |
| `report_close` | **仅发起者或共写者**；被拒绝时会点名该找谁关 | → `closed`。**结案 = "这件事结束了"** |
| 贡献 / 主送 / 抄送 / 转呈 / 修正 | 任何有权限者 | **自动重开**：先记 `reopened` 跳，再落下活动本身那一跳 |

**修正必须被记录，而不是抹掉**：缩略字段（`subject` / `task` / `artifacts`）是**当前状态**，直接替换并把改前改后逐字写进跳里；正文是**人说过的话**，默认追加一段 `### amendment`，`replace_body: true` 才真替换（跳里注明被重写过）。所以一个写错的标题被改正后，落盘是"缩略给当前真相、路径留历史"。

**`closed` 是状态，不是锁**：结案后又有人贡献/主送/抄送/转呈，说明这件事又活了，于是自动重开并记录——否则一份被过早关闭的汇报会静默吞掉后续工作。同理，**不需要单独的"重开"工具：活动本身就是重开**。

**`attention` 与状态正交**：一份汇报可以同时是 `open` 且等待一个问题的回答。问题从跳流派生；结案自动撤回它，在已结案的汇报上提问则会先记 `reopened`。它不影响贡献、主送或结案，`report_list({ attention: true })` 与面板的「等回答」徽标只负责把它显出来。

**"送达"不等于"被看见"**：`delivered` 只证明到达；收件人可能一直没取用、被 cancel 清掉，甚至账本有到达记录而会话里查无此物。`report_check({ delivery: true })` 做只读对照，区分 `absent` / `inbox` / `taken` / `stranded` / `unknown`，并把持续失败的目标列为 `failing`。

一个会话退场时，它名下的未结汇报、待送达的投递与占用的检出可以整体交给继任者（`report_handover`），退役因此是账本里的一个事实，而不是一段缺席。

## 配置

```yaml
- insert:
    - id: report-ledger
      name: 'dsh-report-ledger'
      config:
        announceToAgent: true    # 默认 true；false 则不注入提示词段，也不启用动态上报上下文
        footprint: full          # full（默认）| occasional（偶尔多代理的轻量工具面）
        maxPeersPerAgent: 8      # 一个会话终身的同伴名额
        worktree:
          enabled: false         # 总开关；关闭时相关工具与参数都不出现
```

| 键 | 默认 | 说明 |
|---|---|---|
| `announceToAgent` | `true` | 是否启用向模型展示的账本提示：两段按每次组装求值的 `systemPrompt` 段（协议 + 伙伴契约，随 Team 模式选择全量独立版或团队伴随版）、动态上下文 `plugin:report-ledger:outstanding`，以及后台快照预热/刷新；`false` 全部关闭，工具与投递不受影响（见 [设计](docs/design.md)） |
| `footprint` | `full` | 部署级模型工具面：`full` 保留全部账本／同伴工具；`occasional` 只注册基础发现和汇报工具并使用短版独立提示词（Team 开启时仍使用团队伴随协议），适合不常使用多智能体的部署。不可与 `worktree.enabled: true` 同用；账本文件、投递与只读界面不变 |
| `maxPeersPerAgent` | `8` | `peer_start` 的终身额度；超限是明确的工具错误，不是静默拒绝 |
| `worktree.enabled` | `false` | 开启后一份汇报可拥有自己的 git 检出，见 [工作区](docs/worktree.md) |
| `worktree.root` | 仓库同级 `.dsh-worktrees/<仓库名>/` | 检出根目录 |
| `worktree.onClose` | `keep` | 结案处置：`keep` \| `remove-if-clean` |
| `worktree.maxActive` / `maxRetained` | `4` / `4` | 同时占用上限 / 结案后留在磁盘上的告警阈值（不自动删除） |
| `worktree.relativePaths` | `false` | 启用 `extensions.relativeWorktrees`，会把仓库格式版本抬到 1（旧版 git 直接拒绝访问） |

开启工作区之后，每份汇报可以有自己的 git 检出，但**独立的只有工作目录与索引**：`config`、`hooks`、对象库以及检出之外的一切仍然共享——装一个 hook，会影响所有检出的每一次提交。占用与清理的完整规则见 [工作区](docs/worktree.md)。

## 界面

web profile 里多两处：

- **会话头部的「汇报」标签页**：一条自上而下的时间线，把会话分叉与汇报按时间合并；`本会话树 / 全部汇报` 切换视图范围（后者是磁盘上整本账本，跨会话、跨项目，并带项目列）；状态芯片带数量、搜索框覆盖编号/主题/收件人/任务/检出/等回答的问题，点一行就地展开传递路径、正文与仍在等待的收件人；有开放提问的行带「等回答」徽标，悬停显示问题。
- **右侧栏的画布标签页**：一份汇报画成发起者帧里的一张卡，传递路径画成跨会话的线；点卡片跳到「汇报」标签页读它。交互规则与可见性约束见 [界面](docs/ui.md)；画布的设计与实测记录已归档在 [画布历史记录](docs/archive/ui-canvas.md)。

## 已知限制

- **单进程假设。** 每个汇报的写操作——**包括 `report_read` 记跳与延迟投递泵**——都由进程内按汇报的互斥锁串行化。跨进程共享同一账本需要租约协议，这与 harness 自身延期的工作相同。工作区的**占用判定**另有一把按仓库为键的锁（跨报告抢同一支分支是单报告锁看不见的），但它同样只在本进程内有效。
- **正文并发覆盖。** 跳流 append-only 永不丢跳，**单进程内**整份重写的写入点都已进锁；**两个进程**同时改写同一份正文仍是后写者胜（`report_contribute` 用追加，规避了常见路径）。
- **投递是 at-least-once，不是 exactly-once。** 幂等靠"由跳流派生的消息 id + 收件人 inbox/历史查重"实现，依赖会话持久化；部署没有 `sessionPersistence` 时退化为可能重复投递，历史被 `clear` 或压缩后也可能重复一次。重复的代价是一条摘要，不是数据损坏；`report_check({ delivery: true })` 会写明消费状态无法验证（`unknown`）。
- **投递退避是进程内状态。** 连续失败次数、下次重试时间与告警只活在本进程：重启后欠账仍在（跳流是权威），退避清零意味着可能提前重试一次。`report_check({ delivery: true })` 的 `failing` 同样只反映当前进程；重试扫描每 30 秒一次，且只在确有失败记录时运行。
- **attention 没有“回答”事件，也不参与排序。** 回答就是一次贡献/回执/结案，或显式 `report_attention` 撤回；面板只给徽标与悬停问题，不把「等回答」的行排到前面。消费诊断（`report_check` 的 `delivery`）需要读收件人会话历史，属于冷路径，不适合放进轮询。
- **同伴名额是终身的。** `maxPeersPerAgent`（默认 8）数的是**本会话启动过的不同同伴会话数**（`peers.jsonl` 的行先按 `startedBy` 过滤、再按 `sessionId` 去重，所以重复行不会多占名额），不区分同伴是否还在、是否首轮就死；**没有任何工具能回收名额**——`report_handover` 只搬账本资产，不碰名册行。回收是人工动作：备份后从 `$DSH_HOME/report-ledger/peers.jsonl` 删掉已结束同伴的行。
- **`fromName` 是会话标题**，即"会话名"而非"代理名"。
- **汇报页无法隐藏 composer。** `conversation.view` 的契约没有 composer 可见性维度，外壳在视图下方无条件渲染输入区，所以汇报页底部始终有输入框。视图侧唯一能整块替换它的是 `conversation.composer` 链（审批/提问面板用的同一机制），拿它隐藏属于偏用：该页会同时失去输入、发送、停止、模型/权限控件与队列/待办 dock。等上游给 view 定义提供正式开关后再做。

工作区相关的限制（默认关闭，未开启时都不适用）见 [工作区](docs/worktree.md)。0.2.4 / 0.2.6 发布前审计中记录、有意暂缓的五项问题见 [已知未修问题（2026-11 审计快照）](docs/archive/known-issues-2026-11.md)；它是历史记录，不是当前路线图。

## 文档

正文按读者分开。只想用起来，上面这些就够了；下面这些是「要改它」或「想知道为什么」时才需要的。完整分类（现行入口 / 维护参考 / 评估档案 / 历史归档）见 [文档导航](docs/README.md)。

| 文档 | 什么时候读 |
|---|---|
| [文档导航](docs/README.md) | 全部文档的分层入口，以及评估档案与历史归档说明 |
| [设计](docs/design.md) | 账本布局、读路径的性能模型、修正与生命周期的理由、退役交接、提示词协议 |
| [工作区](docs/worktree.md) | 要用 git 检出隔离，或想知道"独立"到底独立了什么 |
| [界面](docs/ui.md) | 时间线、右侧栏画布的交互规则，数据通路、HTTP 守卫与信任假设 |
| [同伴](docs/peers.md) | `peer_start` 开出来的到底是什么、它落在哪个工作区分组 |
| [开发、构建与验证](docs/dev-build.md) | 构建、测试分层、HMR 开发回路、隔离 profile |
| [开发者模式](docs/dev-agents.md) | 开发期陪跑代理：名单、增减、退役、归档 |
| [发布](docs/publishing.md) | 维护者：产物清单、可信发布、CI 分工、Gitee 镜像 |
| [社区市场上架材料](docs/marketplace/README.md) | 维护者：awesome-dsh-plugin 与 dsh-plugin.shop 的定稿文案、投稿条目、提交与验收清单 |
| [Agent Teams 评估记录](docs/evaluation-agent-teams.md) | 2026-12-27 的评估协议与记录；本次评估记录，不是长期发布门槛 |
| [历史归档](docs/archive/README.md) | 2026-11 审计快照、旧工程约定、Super-agent 笔记与画布设计实测；保留历史原文，不作为现行契约 |

## 开发

```sh
pnpm build        # 三个产物：lib/index.js（宿主半）、lib/client.js（浏览器半）、
                  # dev/bundle/lib/index.js（开发者附加包，不发布）
pnpm test         # 可移植的确定性检查（不需要 DSH，不碰真实账本；套数与断言数以命令输出为准）
pnpm check        # typecheck + test + test:tools；不包含发布边界检查
node scripts/release-boundary-check.ts   # 发布边界检查（打包产物不得携带 dev/）；当前不在 pnpm check 内
```

开发与测试需要 **Node ≥ 22.18**（脚本直接跑 `.ts`，依赖 type stripping；构建依赖链也声明 `^22.18.0 || >=24.11.0`）。`lib/` 随源码提交，所以 clone 下来不用构建也能跑。开发回路、测试为什么分成 `test` 与 `test:tools`、CI 为什么只跑前者，都在 [开发、构建与验证](docs/dev-build.md)。

## 许可

MIT。第三方声明见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。
