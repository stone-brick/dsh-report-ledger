/**
 * Model-facing guidance for the report ledger.
 *
 * Three blocks, deliberately split:
 *
 *  - {@link PROTOCOL_HEAD} opens with the **decision rules** — the few
 *    situations in which the ledger is the right instrument, each with the
 *    native tool it competes with named. Tool semantics live in the tool
 *    descriptions (the model reads them on every request); repeating them here
 *    as a catalogue was the dilution this rewrite removes.
 *  - {@link PROTOCOL_RULES} keeps the conventions that are not situations to
 *    detect but facts to hold: delivery, authority, reopening, reconciliation.
 *  - {@link partnershipText} is evaluated per assembly because the partnership
 *    contract has to address two different readers: an agent that delegates, and
 *    an agent that was delegated to. It also selects the compact contract for an
 *    `occasional` deployment and for a tree running native Agent Teams.
 *  - {@link protocolText} keeps the full standalone protocol as the default for
 *    every existing deployment. A deployment can opt into the compact
 *    `occasional` tool set, and a root whose native Agent Teams mode is on gets a
 *    short companion contract that hands in-tree task tracking back to the host.
 *
 * Role is decided synchronously from the session header
 * (`origin: 'subagent'` / a non-zero `delegationDepth`), which is durable and
 * present from the first assembly — no lookup, no cache, no async race.
 *
 * @module dsh-report-ledger/report/guidance
 */

import type {} from '@deepseek-ai/dsh-agent'
import type { AssembleContext } from '@deepseek-ai/dsh-system-prompt'
import type { Footprint } from './footprint.ts'

/** Fallback order of the protocol section on hosts without named prompt-section orders. */
export const SECTION_ORDER = 200

/** Fallback order of the partnership section; adjacent to the protocol so they read as one block. */
export const PARTNERSHIP_SECTION_ORDER = 201

/** Heading that opens the delegated-agent branch; also the marker tests assert on. */
export const DELEGATED_HEADING = '## 你当前是被委派的代理'

/**
 * The capability statement: what the ledger is, **when to reach for it**, and the
 * deployment facts that change behaviour. Identical for every agent in one
 * deployment.
 *
 * The opening block is the whole point of this file: a model chooses tools from
 * the situation in front of it, so the ledger has to name the situation — and the
 * native tool it competes with — before it names any capability. The tool index
 * that follows is an index only; semantics live in the tool descriptions, which
 * the model reads on every request and which cannot drift from the code.
 *
 * The working-tree paragraph is the only deployment-dependent part: a
 * deployment with the feature off has no `report_lease` tool and no `worktree`
 * parameter, so listing them unconditionally would advertise capabilities the
 * deployment does not have. {@link protocolText} swaps that paragraph for the
 * fact; everything else — including the stable prefix — stays byte-identical.
 */
const PROTOCOL_HEAD = [
  '本机已安装 dsh-report-ledger 插件（汇报账本）：在代理之间传递工作、结论与决策的持久、可追溯通道。',
  '',
  '## 什么时候用（先读这一节）',
  '',
  '1. 要把工作交给另一个会话，且这件事**跨轮**（对方要回执、要接手、要别人日后能查）→ 先 `report_author` 建账，再用 `subagent` / `peer_start` 派活；收件人 id 从 `peer_list` 取。**一次性拿个结果、不需要留痕 → 直接用 `subagent`，不必建账。**',
  '2. 怀疑另一个会话在同一仓库 / 端口 / 文件上做事 → 先 `report_list` 查（按 `task` 或 `worktree` 过滤）；已有相关汇报就 `report_contribute` 接上，没有就在动手前 `report_author` 留一条交接说明。',
  '3. 收到 `[report R-xxxx — addressed to you]` → 先 `report_read` 读正文，不要只看缩略就动手；之后的回执、追加与结案按约定 3、4 走。',
  '4. 会话或网络中断后继续 → 按约定 6 先对账，不要从头重做。',
  '5. 同一 subagent 树内拆分、认领、跟踪子任务 → 根会话启用 Agent Teams 后，用官方 `team_task_*`；跨会话/跨树的交接、回执与审计仍用本账本。',
  '',
  '其余工具的适用场景写在**各自工具描述的第一句**，命令语义以描述为准；这一节只回答「此刻该不该进账本」。',
  '',
  '结构：front matter 是缩略（主题、收发、抄送、共写者、跳数），进入上下文很便宜；正文留在账本里按需读取。',
  '账本落盘在 $DSH_HOME/report-ledger/，跨会话与项目长期可追溯。',
  '',
  '工具索引（只给一句话，细节见工具描述）：`report_author` 开汇报 · `report_contribute` 追加一节 · `report_send` 主送并唤醒 · `report_cc` 抄送不唤醒 · `report_forward` 转呈 / 复制 · `report_read` 读正文与传递路径 · `report_list` 列缩略 / 线程 / 等回答 · `report_check` 只读自检 · `report_ack` 回执 · `report_attention` 提一个在等的问题 · `report_amend` 修正 · `report_close` 结案 · `report_release` / `report_lease` 交还 / 认领检出 · `report_transfer` 转移未送达的欠账 · `report_handover` 退役 / 接管 · `peer_list` 看谁在场 · `peer_start` 开同伴 · `peer_wake` 叫回同伴。',
].join('\n')

/** What the protocol says about working trees when the deployment has them. */
const WORKTREE_ENABLED = [
  '工作区（若本部署启用）：peer_start / report_author 加 worktree:true，会为该汇报分配一个**独立的 git 检出**，分支名形如 dsh/R-0007-<主题>。',
  '独立的只有**工作目录与索引**；config、hooks、对象库、以及机器上一切检出之外的东西都是**共享**的——装一个 hook 或改一项配置，会影响所有检出里每一次提交。',
  '一个分支同一时刻只能被一个检出占用，所以它同时也是一把锁：认领已有检出用 report_lease，交还用 report_release，结案会自动交还。被占用时会明确告诉你占用者是谁。',
].join('\n')

/** What it says instead on a deployment that offers no working trees. */
const WORKTREE_DISABLED = '本部署未启用工作区：`report_lease` 不存在；`report_release` 仍在，但这里没有检出可交还，调用它只会得到这条部署事实。`peer_start` / `report_author` / `report_close` 也都没有 `worktree` 参数——不要照上面的条目去调它们。'

/**
 * The behavior conventions, identical in both variants.
 *
 * These are kept out of the decision block on purpose: they are not situations to
 * detect but facts that hold whenever the ledger is used at all. Convention
 * numbers 3, 4 and 6 are cross-referenced by the decision block above, so
 * renumbering them means editing both places.
 */
const PROTOCOL_RULES = [
  '六条行为约定：',
  '1. 收件方不在线不是错误。投递由账本持有，等该会话重新驻留时自动送达；不要因为对方此刻不在就放弃交接、或改为自己扛下。但**它不会自己回来**：只有开启它的会话能用 peer_wake（且仅当账本还欠它投递），其余情况要靠人或宿主把它恢复。所以派活时把任务切到一轮能交付，或者准备接手（report_transfer / report_handover）。',
  '2. 传递路径（含每一份抄送与副本）由账本自动记录，不需要你手工维护——但每一步都必须经工具完成，绕过工具的口信不会进入路径。',
  '3. **一份汇报不断累积 contribution 就是你们之间的对话线程。** 多轮交流不必另开通道：把每一轮追加进同一份汇报，共写者与传递路径都会自动记录，日后可完整回放。判定式：同一阶段的来回讨论 → 追加 contribution；跨阶段的里程碑 → 新报告 + parent 挂回。粒度：每完成一个可验收项写一条，别攒到最后。',
  '4. 回执（report_ack）与结案（report_close）是两件事：回执表示"我收到了"，结案表示"这件事结束了"。别用回执代替结案，也别把还在推进的汇报关掉——真关了也安全，任何后续活动（贡献／主送／抄送／转呈／修正）都会自动重开并记录。结案只有发起者或共写者能做，被拒绝时会点名该找谁。结案时在 note 里交代做到了哪、怎么验证、剩什么；一条进展都没写就结案的，写明为什么——这种结案会被直接拒绝，没有 note 就关不掉。',
  '5. **写错了就用 report_amend 修正，不要重开一份新汇报**——重开会丢掉原有的传递路径与收件人。只有发起者或共写者能改，被拒绝时会点名该找谁。正文默认**追加**一段更正，明确要求（replace_body:true）才会整段替换，两种都会在传递路径里留下记录。改错别怕留痕：修正会被记成一跳，附上改前改后的值，这正是账本该有的样子。注意：只改摘要字段（标题／任务标签／产物）也算一次修正，已结案的汇报会被重新打开——status 回到 open，路径上多一条 reopened，所以改完要重新结案。',
  '6. **会话或网络中断后，先对账再继续，不要从头重做。** 用 report_list / peer_list 找到最后落下的跳、谁已交付、谁还在线；把汇报正文、任务标签与传递路径当作检查点。断点若在写操作中间，先读回半完成状态再决定重试或回滚；重试投递或创建前，先确认它是否已经落地。',
].join('\n')

/** The protocol for a deployment whose working-tree feature is on. */
export const PROTOCOL = [PROTOCOL_HEAD, WORKTREE_ENABLED, PROTOCOL_RULES].join('\n\n')

/**
 * The ledger's role when native Agent Teams owns task coordination.
 *
 * This intentionally does not repeat the full standalone protocol. The native
 * `team:policy` already tells every member how the board works; the ledger only
 * has to say what it is still for, and which of its own rules survive there.
 */
const TEAM_PROTOCOL = [
  '## Agent Teams 已开启：账本只做补充',
  '',
  '同一棵 subagent 树内的任务拆分、认领、依赖和完成，用原生 `team_task_*`、`send_message` 与成员完成通知；不要把普通子任务改写成账本汇报，也不要维护第二份任务状态。原生任务板不会主动唤醒成员；需要谁行动就用 `send_message`。',
  '',
  '账本只用于原生任务板和会话日志之外仍需保留的事：跨树或独立会话的交接、需要签收的交付、重要决策、长期可回查的记录，以及明确要求汇报的工作。需要时用 `report_author` 建账、用 `report_send` 交付；收到 `[report R-xxxx — addressed to you]` 摘要先 `report_read` 正文，再按需 `report_ack`、`report_contribute` 或 `report_close`。',
  '',
  '两边状态独立：原生任务 completed 不等于账本结案，账本结案也不改变原生任务。只有发起者或共写者能结案，结案时在 note 说明完成了什么；其他汇报规则仍按各自工具描述执行。收件方不在线不是错误，投递会留在账本。',
].join('\n')

/** The ledger's own worktree rules remain in force only when that feature is on. */
const TEAM_WORKTREE = '账本的 git 工作区不随 Agent Teams 自动分配：仍由 `report_author(worktree:true)` 为一份汇报申请独立检出，用 `report_lease` / `report_release` 认领和交还。Team 成员共享工作目录；独立的只有该汇报检出的工作目录与索引，config、hooks 和对象库仍共享。'

/**
 * The compact standalone protocol for deployments that rarely need more than
 * one agent. It names only tools registered by `occasional`.
 */
const OCCASIONAL_PROTOCOL = [
  '本机已安装 dsh-report-ledger（轻量预设）：为需要跨轮或跨会话留痕的工作提供基础汇报工具。',
  '',
  '## 什么时候用',
  '',
  '1. 只要一次性结果、不需要以后回查 → 直接用原生 `subagent`，不建账。',
  '2. 工作跨轮，或需要对方回执、接手、留痕 → 先用 `peer_list` 找到收件人的 session id，再用 `report_author` 建一份汇报；收到摘要的收件方先 `report_read` 正文，不要只看摘要。',
  '3. 怀疑另一个会话在同一仓库、端口或文件上做事 → 用 `report_list` 查相关汇报；有就用 `report_read` / `report_contribute` 接上，没有就在动手前建账说明。',
  '4. 会话或网络中断后继续 → 先 `report_list` / `report_read` 对账，不要从头重做。',
  '',
  '基本闭环：`report_author` 开账 → `report_read` → `report_ack` 表示收到（事情仍在推进）→ `report_contribute` 追加进展 → 发起者或共写者用 `report_close` 结案（在 note 说明完成了什么、如何验证、还剩什么）。回执不是结案；需要把已有汇报交给另一会话时用 `report_send`。收件方不在线不是错误，投递由账本持有；不要反复重试。',
  '',
  '本预设只提供上述基础汇报工具，不提供同伴创建、工作区租约、移交或其他高级管理操作；不要假设它们存在。',
].join('\n')

/** Shared partnership contract while native Agent Teams owns the task board. */
const TEAM_PARTNERSHIP = [
  '## 你与其他代理的关系',
  '',
  '原生 Agent Teams 已在这棵树开启：任务归属与进展用原生任务板，普通协作消息用 `send_message`。账本不是第二块任务板，只在需要跨树交接、对外签收或长期回查时使用。',
  '',
  '- 收到 `[report R-xxxx — addressed to you]` 是持久交接：先 `report_read`，再按需回执、追加或结案。',
  '- 原生任务完成不等于汇报结案；汇报结案也不会改变任务板。',
].join('\n')

/** Shared partnership contract for the compact standalone deployment. */
const OCCASIONAL_PARTNERSHIP = [
  '## 你与其他代理的关系',
  '',
  '交接用汇报，不要只用口信：汇报留在账本里，可回读、可审计。其他代理的会话可能在你结束本轮后继续存在。收到汇报先读；按需回执、追加或结案。',
  '本部署是轻量预设，只提供基础汇报工具：它负责跨轮留痕，不负责调度成员或维护任务板。一次性结果直接返回即可。',
].join('\n')

/** Modes that can change the text an agent receives without reloading the plugin. */
export interface GuidanceMode {
  /** Deployment tool footprint; defaults to `full`. */
  readonly footprint?: Footprint
  /** Whether native Agent Teams is enabled for this agent's live root tree. */
  readonly teams?: boolean
}

/**
 * The protocol for one deployment.
 *
 * The text depends only on stable facts: the worktree setting, the deployment
 * footprint, and whether the agent's tree has Team mode on. It contains no
 * task counts or other turn-varying state, so every agent in the same mode
 * sees the same bytes and the section remains cache-friendly.
 * @param worktreeEnabled - whether this deployment offers git checkouts.
 * @param mode - footprint and live Agent Teams selection for this assembly.
 * @returns the section text.
 */
export function protocolText(worktreeEnabled: boolean, mode: GuidanceMode = {}): string {
  const footprint = mode.footprint ?? 'full'
  if (mode.teams === true) {
    const parts = [TEAM_PROTOCOL]
    if (worktreeEnabled && footprint === 'full') parts.push(TEAM_WORKTREE)
    return parts.join('\n\n')
  }
  if (footprint === 'occasional') return OCCASIONAL_PROTOCOL
  return [PROTOCOL_HEAD, worktreeEnabled ? WORKTREE_ENABLED : WORKTREE_DISABLED, PROTOCOL_RULES].join('\n\n')
}

/**
 * Describe one assembly's reader.
 *
 * @param context - the assembly context; `agent` is absent on diagnostics.
 * @returns `'delegated'` for a subagent child, `'root'` otherwise.
 */
export function roleOf(context: AssembleContext): 'delegated' | 'root' {
  const agent = context.agent
  if (agent === undefined) return 'root'
  const header = agent.session?.header
  if (header === undefined) return 'root'
  if (header.origin === 'subagent') return 'delegated'
  return (header.delegationDepth ?? 0) > 0 ? 'delegated' : 'root'
}

/**
 * The session this agent reports to, when it is a delegated child.
 * @param context - the assembly context.
 * @returns the parent session id, or `undefined`.
 */
export function parentOf(context: AssembleContext): string | undefined {
  if (roleOf(context) !== 'delegated') return undefined
  const parent = context.agent?.session?.header?.parentSession
  return typeof parent === 'string' && parent !== '' ? parent : undefined
}

/** The part of the contract that does not depend on the reader's role. */
const PARTNERSHIP_COMMON = [
  '## 你与其他代理的关系',
  '',
  '其他代理不是「做完一项任务就可以终止的工具」，而是长期相处的同伴：他们各有持久会话，会记住你交给他们的事，也值得你把上下文交接清楚。',
  '',
  '- 交接用汇报，不要只用一句口信。口信读完即忘；汇报留在账本里，日后可追溯、可抄送、可转呈。',
  '- 派出任务后默认对方会继续存在。一次任务的结束（settlement）是这段关系的逗号而不是句号——你随时可以再派活、追问，或把新结论同步给它。',
  '- 收到汇报就回执（report_ack）。发送方无法从「对方在忙」推断出「对方已知情」，回执是唯一确定的闭环信号。',
  '- 需要让人知情但不必打扰时用 report_cc：它进入对方上下文但不唤醒对方。同伴之间不必只有上下级通信，兄弟代理之间也可以互相抄送。',
  '- 向上说明、向下派发、或把一份汇报转给另一条线时，用 report_send / report_forward，不要重写一份新汇报而丢掉原有的传递路径。',
  '- 工作区那两个工具是**部署相关**的：本部署若没有启用 git 检出支持，`report_lease` 根本不存在，`report_release` 也没有对象可交还——不要把它当成坏掉的工具去反复重试。',
  '- 不必猜谁在场：peer_list 会告诉你有哪些代理、各自与你的关系、以及谁此刻在线。要找一个能长期共事的伙伴（而不是一次性的下属），用 peer_start 开启一个独立会话——它有自己的生命周期，会比你活得更久。',
].join('\n')

/** The branch only a delegated agent needs to read. */
function delegatedBranch(parent: string | undefined): string {
  const parentLine = parent === undefined
    ? '- 你可以把汇报主送（report_send）给你的父代理；父会话 id 见你的运行上下文。'
    : `- 你的父会话 id 是 ${parent}，可以直接 report_send 到它。`
  return [
    DELEGATED_HEADING,
    '',
    '- 你的会话是持久的，不是一次性的函数调用。完成任务后你仍会存在并接受后续消息，所以要把状态与结论留在汇报里，而不是留在即将消失的上下文里。',
    '- 主动汇报，不要默默结束。出现以下任一情况就向上汇报：任务有结论；遇到阻塞或权限不足；发现范围外但你判断重要的风险；需要多份工作汇合。',
    parentLine,
    '  若父代理此刻不在线，投递会被账本持有，等它回来自动送达——不必因此放弃汇报，也不必反复重试。',
    '- 你的权限范围在启动时已固定，无法在会话内自行放宽。需要越界时不要反复重试同一操作，把限制写进汇报交给上级处理。',
  ].join('\n')
}

/** A native Team member does not duplicate ordinary subtasks into the ledger. */
function teamDelegatedBranch(parent: string | undefined): string {
  const ledgerLine = parent === undefined
    ? '- 任务明确要求账本留痕时，可以把结论写进已有汇报或新建汇报；父会话 id 见你的运行上下文。'
    : `- 任务明确要求账本留痕时，可以把结论写进已有汇报，或用 report_send 主送给父会话 ${parent}。`
  return [
    DELEGATED_HEADING,
    '',
    '- 你是原生团队树内的成员：用 team_task_* 认领和完成任务，结果按原生完成通知返回即可，不要为普通子任务主动建账。',
    ledgerLine,
    '- 收到发给你的汇报摘要时，先 report_read，再按汇报的约定处理。',
  ].join('\n')
}

/** The occasional fallback keeps the parent address for genuine ledger hand-offs. */
function occasionalDelegatedBranch(parent: string | undefined): string {
  const parentLine = parent === undefined
    ? '- 需要给父会话留下账本记录时，父会话 id 见你的运行上下文。'
    : `- 需要给父会话留下账本记录时，用 report_send 主送到 ${parent}。`
  return [
    DELEGATED_HEADING,
    '',
    '- 你的会话可继续接受后续消息。普通任务按原生子代理机制返回结果即可；只有结果需要跨轮留存、明确要求汇报，或遇到阻塞与风险时，才用汇报留痕。',
    parentLine,
  ].join('\n')
}

/**
 * Build the partnership section text for one assembly.
 * @param context - the assembly context.
 * @param mode - footprint and live Agent Teams selection for this assembly.
 * @returns the section text: the shared contract, plus the delegated-agent branch when it applies.
 */
export function partnershipText(context: AssembleContext, mode: GuidanceMode = {}): string {
  const footprint = mode.footprint ?? 'full'
  const delegated = roleOf(context) !== 'root'
  if (mode.teams === true) {
    return delegated
      ? `${TEAM_PARTNERSHIP}\n\n${teamDelegatedBranch(parentOf(context))}`
      : TEAM_PARTNERSHIP
  }
  if (footprint === 'occasional') {
    return delegated
      ? `${OCCASIONAL_PARTNERSHIP}\n\n${occasionalDelegatedBranch(parentOf(context))}`
      : OCCASIONAL_PARTNERSHIP
  }
  if (!delegated) return PARTNERSHIP_COMMON
  return `${PARTNERSHIP_COMMON}\n\n${delegatedBranch(parentOf(context))}`
}
