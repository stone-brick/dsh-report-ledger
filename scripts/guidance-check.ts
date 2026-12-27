// A module, not a global script: without an import/export this file shares the
// global scope with its siblings, so top-level names like `checks` collide
// across scripts and `filter` silently resolves to the DOM's window.filter.
// Emitted as nothing; it exists so `tsc` treats the file as its own module.
export {}

import { readFileSync } from 'node:fs'
/**
 * Deterministic checks for the role-aware prompt sections.
 *
 * Role detection decides whether a delegated agent learns it is a long-lived
 * partner and receives its parent's session id — the piece that makes upward
 * reporting possible at all. It is a pure function of the session header, so it
 * can be pinned exactly here rather than inferred from a model's self-report.
 *
 * Run: node scripts/guidance-check.ts
 */

const {
  PROTOCOL,
  DELEGATED_HEADING,
  partnershipText,
  protocolText,
  roleOf,
  parentOf,
} = await import('../src/report/guidance.ts')
const { OCCASIONAL_TOOLS, resolveFootprint } = await import('../src/report/footprint.ts')

const checks: [string, boolean, string][] = []
const check = (label: string, ok: boolean, detail = ''): void => { checks.push([label, ok, detail]) }

/** Build a fake assembly context whose only meaningful field is the session header. */
const ctxWith = (header: Record<string, unknown> | undefined): never =>
  ({ agent: header === undefined ? { session: undefined } : { session: { header } } }) as never

const root = ctxWith({ delegationDepth: 0 })
const child = ctxWith({ origin: 'subagent', delegationDepth: 1, parentSession: 'session-parent' })
const childByDepth = ctxWith({ delegationDepth: 2, parentSession: 'session-grandparent' })
const orphanChild = ctxWith({ origin: 'subagent', delegationDepth: 1 })
const noAgent = ({}) as never
const noSession = ctxWith(undefined)

const rootText = partnershipText(root)
const childText = partnershipText(child)

// The capability catalogue moved into the tool descriptions, which the model
// reads on every request and which cannot go stale against the code. Two facts
// that used to live only in the protocol therefore move their assertion here:
// read the source as text, because importing `tools.ts` needs the host package
// layer (`test:tools`), and this suite must stay portable.
const toolsSource = readFileSync(new URL('../src/report/tools.ts', import.meta.url), 'utf8')

// ---- the protocol opens with decision rules, not with capabilities --------
// The ordering is the fix: a model picks a tool from the situation in front of
// it, so the situations have to come before anything that reads like a manual.
const decisionAt = PROTOCOL.indexOf('## 什么时候用')
const conventionsAt = PROTOCOL.indexOf('六条行为约定')
check('protocol has a decision section', decisionAt >= 0)
check('the decision section comes before the conventions',
  decisionAt >= 0 && conventionsAt > decisionAt)
// The boundary against the native delegation tool is the rule the old text never
// stated, and the one the observed sessions got wrong.
check('the decision section draws the subagent boundary',
  PROTOCOL.includes('不必建账') && PROTOCOL.includes('`subagent`'))
check('the decision section covers two sessions on the same checkout',
  PROTOCOL.includes('同一仓库') && PROTOCOL.includes('`report_list` 查'))
check('the decision section covers an arriving digest',
  PROTOCOL.includes('[report R-xxxx — addressed to you]'))
check('the decision section hands within-tree task tracking to Agent Teams',
  PROTOCOL.includes('team_task_*') && PROTOCOL.includes('同一 subagent 树内')
    && PROTOCOL.includes('跨会话/跨树的交接'))
// Cross-references into the conventions are by number; a renumber that misses
// them would leave the decision section pointing at nothing.
for (const n of ['3. ', '4. ', '6. ']) check(`convention ${n.trim()} exists`, PROTOCOL.includes(`\n${n}`))
check('the decision section points at the conventions it relies on',
  PROTOCOL.includes('约定 3、4') && PROTOCOL.includes('约定 6'))
// The catalogue must not grow back: every tool name is now an index entry (one
// line), and the whole section stays small enough to be read rather than skimmed.
check('the protocol stays a short read', PROTOCOL.split('\n').length <= 32)

// ---- the protocol names every tool ---------------------------------------
for (const tool of [
  'report_author', 'report_contribute', 'report_send', 'report_cc',
  'report_forward', 'report_read', 'report_list', 'report_check', 'report_ack', 'report_attention', 'report_amend', 'report_close',
  'report_release', 'report_lease', 'report_transfer', 'report_handover',
  'peer_list', 'peer_start', 'peer_wake',
]) {
  check(`protocol documents ${tool}`, PROTOCOL.includes(tool))
}

// ---- the working-tree contract is stated, including what is NOT isolated --
check('protocol names the worktree option', PROTOCOL.includes('worktree:true'))
check('protocol says only the directory and index are private',
  PROTOCOL.includes('工作目录与索引'))
check('protocol warns that hooks and config are shared', PROTOCOL.includes('装一个 hook 或改一项配置'))
check('protocol frames the branch as a lock', PROTOCOL.includes('只能被一个检出占用'))
check('protocol says closing releases the claim', PROTOCOL.includes('结案会自动交还'))
check('protocol states both directions of the claim', PROTOCOL.includes('认领已有检出') && PROTOCOL.includes('交还'))

// ---- the protocol is deployment-aware about working trees ----------------
// The tool schema list is the real gate, but a model that only reads the prose
// would probe `report_lease` and get a bare `unknown tool`; so the text says
// what a deployment without the feature actually offers.
const worktreeOn = protocolText(true)
const worktreeOff = protocolText(false)
check('an enabled deployment gets the shared protocol', worktreeOn === PROTOCOL)
check('a worktree-off deployment is told report_lease does not exist',
  worktreeOff.includes('本部署未启用工作区') && worktreeOff.includes('`report_lease` 不存在'))
check('a worktree-off deployment is not told to pass worktree:true', !worktreeOff.includes('worktree:true'))
check('the enabled-only worktree paragraph is replaced, not doubled',
  !worktreeOff.includes('工作区（若本部署启用）'))
check('the behavior conventions survive the swap',
  worktreeOff.includes('六条行为约定') && worktreeOff.includes('先对账再继续'))

// ---- the correction rule is stated ---------------------------------------
check('protocol points at report_amend instead of re-authoring', PROTOCOL.includes('不要重开一份新汇报'))
check('protocol says only owners may amend', PROTOCOL.includes('只有发起者或共写者'))
check('protocol distinguishes append from replace for the body', PROTOCOL.includes('replace_body'))
check('protocol tells the agent not to fear leaving a correction trail', PROTOCOL.includes('别怕留痕'))
// The one activity a reader of the close line would otherwise miss: an amendment
// reopens a concluded report exactly like a contribution does, and a caller that
// only retitled a report left it open without being told.
check('protocol says an amendment reopens a closed report', PROTOCOL.includes('只改摘要字段'))
check('protocol says a reopened report must be concluded again', PROTOCOL.includes('路径上多一条 reopened'))

// ---- the lifecycle distinction is stated ---------------------------------
check('protocol separates a receipt from a conclusion', PROTOCOL.includes('是两件事'))
check('protocol restricts closing to owners', PROTOCOL.includes('只有发起者或共写者'))
check('protocol says a closed report reopens on activity', PROTOCOL.includes('自动重开'))
// The close line enumerates what reopens a report; an omission there is what
// makes a retitled-but-reopened report invisible to a reader who trusted it.
check('protocol lists an amendment among the activities that reopen', PROTOCOL.includes('转呈／修正'))
// Closing without accounting for the work is the failure mode a zero-contribution
// conclusion hides; the requirement is stated here so it travels with the tool.
check('protocol requires a closing note to account for the work',
  PROTOCOL.includes('结案时在 note 里交代'))
// The requirement is enforced by report_close, so the protocol has to say so: a
// model that learns about the refusal after the fact has already spent a round.
check('protocol says a silent zero-contribution close is refused',
  PROTOCOL.includes('这种结案会被直接拒绝'))

// ---- the conversation framing is stated ----------------------------------
check('protocol frames a co-written report as the conversation thread',
  PROTOCOL.includes('就是你们之间的对话线程'))
// Two shapes are legitimate — accumulate into one report, or a tree of reports
// linked by parent — and a protocol that recommends both without a rule leaves
// the choice to chance.
check('protocol gives the thread-versus-tree decision rule', PROTOCOL.includes('跨阶段的里程碑'))
check('protocol gives a contribution granularity', PROTOCOL.includes('每完成一个可验收项'))
check('protocol tells the agent an absent recipient is not a refusal',
  PROTOCOL.includes('收件方不在线不是错误'))
// A wake is the one capability that can end the wait, so the protocol has to say
// who holds it and what makes it worth doing. The old text promised the opposite —
// that no tool could bring an absent session back — which is now false.
check('protocol says only the starter can wake a peer',
  PROTOCOL.includes('只有开启它的会话能用 peer_wake'))
check('protocol says a wake is only meaningful while the ledger owes it something',
  PROTOCOL.includes('仅当账本还欠它投递'))
check('protocol names who else can make it resident again', PROTOCOL.includes('人或宿主把它恢复'))
// Both facts now live in the tool descriptions rather than in the protocol: a
// model reads them on every request, and the description is the place a reader
// looks when deciding whether to call the tool at all.
check('peer_wake says a wake spends no peer budget',
  toolsSource.includes('the wake spends no peer budget'))
check('peer_start says it cannot wake an existing session',
  toolsSource.includes('cannot wake an existing session'))
check('protocol says an absent recipient means smaller scope or a takeover',
  PROTOCOL.includes('切到一轮能交付'))
check('protocol says untracked word-of-mouth never enters the path',
  PROTOCOL.includes('绕过工具的口信不会进入路径'))
check('protocol announces six behavior conventions', PROTOCOL.includes('六条行为约定'))
check('protocol says to reconcile after an interruption', PROTOCOL.includes('先对账再继续'))
check('protocol says not to redo completed work', PROTOCOL.includes('不要从头重做'))
check('protocol says to verify a retried action already landed', PROTOCOL.includes('是否已经落地'))
check('the shared contract points at peer_list instead of guessing',
  rootText.includes('peer_list'))
check('the shared contract frames peer_start as a partner, not a subordinate',
  rootText.includes('会比你活得更久'))

// ---- the worktree tools are deployment-dependent --------------------------
// The protocol text is chosen per deployment; the per-assembly partnership
// section states the same fact again, so an agent still sees it when only the
// contract is reread.
check('the contract says the worktree tools are deployment-dependent', rootText.includes('部署相关'))
check('the contract says report_lease may not exist', rootText.includes('report_lease') && rootText.includes('根本不存在'))
check('the contract says report_release may have nothing to release', rootText.includes('没有对象可交还'))

// ---- the partnership contract states the requirement, unconditionally -----
check('partnership rejects the one-shot-tool framing', rootText.includes('不是「做完一项任务就可以终止的工具」'))
check('partnership says a settled task is not the end of the relationship', rootText.includes('逗号而不是句号'))

// ---- role detection -------------------------------------------------------
check('no assembly agent resolves to root', roleOf(noAgent) === 'root')
check('an agent with no session resolves to root', roleOf(noSession) === 'root')
check('a top-level agent resolves to root', roleOf(root) === 'root')
check('origin:subagent resolves to delegated', roleOf(child) === 'delegated')
check('a non-zero depth alone resolves to delegated', roleOf(childByDepth) === 'delegated')

// ---- the branch itself ----------------------------------------------------
check('a root agent never sees the delegated heading', !rootText.includes(DELEGATED_HEADING))
check('a delegated agent sees the delegated heading', childText.includes(DELEGATED_HEADING))
check('a delegated agent is told its session is durable', childText.includes('你的会话是持久的'))
check('a delegated agent is told to report proactively', childText.includes('主动汇报，不要默默结束'))
check('depth-only child is detected too', partnershipText(childByDepth).includes(DELEGATED_HEADING))

// ---- the parent session id is actually delivered --------------------------
check('the parent session id reaches the child', childText.includes('session-parent'))
check('the depth-only child gets its parent id', partnershipText(childByDepth).includes('session-grandparent'))
check('a child without a recorded parent degrades to a pointer', parentOf(orphanChild) === undefined
  && partnershipText(orphanChild).includes('父会话 id 见你的运行上下文'))
check('root agent is never given a parent id', parentOf(root) === undefined)

// ---- prefix stability: the shared block must be byte-identical ------------
check('the shared contract is a prefix of the delegated text', childText.startsWith(partnershipText(root)))

// ---- no templating or coercion leaks -------------------------------------
for (const [label, text] of [['protocol', PROTOCOL], ['root partnership', rootText], ['child partnership', childText]] as [string, string][]) {
  check(`${label} has no unresolved placeholder`, !text.includes('{{'))
  check(`${label} has no coerced undefined`, !text.includes('undefined'))
}

// ---- deployment footprints ------------------------------------------------
const occasionalProtocol = protocolText(false, { footprint: 'occasional' })
const occasionalRoot = partnershipText(root, { footprint: 'occasional' })
const occasionalChild = partnershipText(child, { footprint: 'occasional' })
const occasionalOrphan = partnershipText(orphanChild, { footprint: 'occasional' })
const occasionalTools = new Set<string>(OCCASIONAL_TOOLS)
const ledgerNames = (text: string): string[] => [...new Set(text.match(/(?:report|peer)_[a-z_]+/g) ?? [])]

check('an omitted footprint stays full', resolveFootprint(undefined) === 'full')
check('full and occasional are both accepted', resolveFootprint('full') === 'full' && resolveFootprint('occasional') === 'occasional')
check('an unknown footprint is refused', (() => {
  try { resolveFootprint('minimal'); return false } catch { return true }
})())
check('occasional with worktrees is refused explicitly', (() => {
  try { resolveFootprint('occasional', true); return false } catch (error) {
    return error instanceof Error && error.message.includes('worktree')
  }
})())
check('a non-occasional footprint never changes the existing protocol',
  protocolText(false) === protocolText(false, { footprint: 'full' }))
check('the occasional protocol is a distinct compact text', occasionalProtocol !== protocolText(false))
check('the occasional protocol names only tools it registers',
  ledgerNames(occasionalProtocol).every((name) => occasionalTools.has(name)), ledgerNames(occasionalProtocol).join(','))
check('the occasional protocol is less than half the full protocol',
  occasionalProtocol.length * 2 < protocolText(false).length,
  `${occasionalProtocol.length}/${protocolText(false).length}`)
check('the occasional protocol keeps the one-shot subagent boundary',
  occasionalProtocol.includes('`subagent`') && occasionalProtocol.includes('不建账'))
check('the occasional protocol keeps the arriving-digest read rule',
  occasionalProtocol.includes('`report_read`') && occasionalProtocol.includes('不要只看摘要'))
check('the occasional protocol separates receipt from conclusion', occasionalProtocol.includes('回执不是结案'))
check('the occasional protocol keeps the offline delivery rule', occasionalProtocol.includes('收件方不在线不是错误'))
check('the occasional protocol does not advertise peer creation or worktrees',
  !occasionalProtocol.includes('peer_start') && !occasionalProtocol.includes('report_lease'))
check('the occasional root contract omits the delegated branch', !occasionalRoot.includes(DELEGATED_HEADING))
check('the occasional child contract keeps only the basic tool names',
  ledgerNames(occasionalChild).every((name) => occasionalTools.has(name)), ledgerNames(occasionalChild).join(','))
check('the occasional child still gets its parent id', occasionalChild.includes('session-parent'))
check('the occasional orphan still gets a parent pointer', occasionalOrphan.includes('父会话 id 见你的运行上下文'))

// ---- native Agent Teams companion mode -----------------------------------
const teamProtocol = protocolText(false, { teams: true })
const teamRoot = partnershipText(root, { teams: true })
const teamChild = partnershipText(child, { teams: true })
const teamOrphan = partnershipText(orphanChild, { teams: true })

check('Team mode selects a compact companion protocol', teamProtocol.length * 2 < protocolText(false).length,
  `${teamProtocol.length}/${protocolText(false).length}`)
check('Team guidance hands in-tree tasks to native team_task_*',
  teamProtocol.includes('`team_task_*`') && teamProtocol.includes('不要把普通子任务改写成账本汇报'))
check('Team guidance keeps cross-tree and durable work in the ledger',
  teamProtocol.includes('跨树或独立会话') && teamProtocol.includes('`report_author`') && teamProtocol.includes('`report_send`'))
check('Team guidance still says to read a digest before acting',
  teamProtocol.includes('`report_read`') && teamProtocol.includes('先 `report_read` 正文'))
check('Team guidance separates native completion from ledger conclusion',
  teamProtocol.includes('原生任务 completed 不等于账本结案') && teamProtocol.includes('账本结案也不改变原生任务'))
check('Team guidance mentions no tool the occasional footprint hides',
  ledgerNames(teamProtocol).every((name) => occasionalTools.has(name)), ledgerNames(teamProtocol).join(','))
check('Team partnership is the same for root and child until the child branch',
  teamChild.startsWith(teamRoot))
check('the native Team root gets no delegated heading', !teamRoot.includes(DELEGATED_HEADING))
check('the native Team child gets the dedicated delegated branch', teamChild.includes(DELEGATED_HEADING))
check('the old proactive-ledger-report instruction is removed for Team children',
  !teamChild.includes('主动汇报，不要默默结束'))
check('a Team child is told not to open a report for an ordinary subtask',
  teamChild.includes('不要为普通子任务主动建账'))
check('a Team child still gets its parent id for a genuine ledger hand-off',
  teamChild.includes('session-parent') && teamChild.includes('report_send'))
check('a Team child without a parent degrades to the same ledger pointer',
  teamOrphan.includes('父会话 id 见你的运行上下文'))
check('the worktree caveat appears only in a worktree-enabled Team text',
  !teamProtocol.includes('report_lease') && protocolText(true, { teams: true }).includes('`report_lease`'))
check('Team companion text is independent of footprint for the shared tools',
  teamProtocol === protocolText(false, { footprint: 'occasional', teams: true }))
check('Team companion text is deterministic for the same inputs',
  protocolText(false, { teams: true }) === teamProtocol && partnershipText(child, { teams: true }) === teamChild)
for (const [label, text] of [
  ['occasional protocol', occasionalProtocol],
  ['occasional root partnership', occasionalRoot],
  ['occasional child partnership', occasionalChild],
  ['Team protocol', teamProtocol],
  ['Team root partnership', teamRoot],
  ['Team child partnership', teamChild],
] as [string, string][]) {
  check(`${label} has no unresolved placeholder`, !text.includes('{{'))
  check(`${label} has no coerced undefined`, !text.includes('undefined'))
}

let failed = 0
for (const [label, ok, detail] of checks) {
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok || detail === '' ? '' : `  <- ${detail}`}`)
}
console.log('')
console.log(`${checks.length - failed}/${checks.length} checks passed`)
process.exit(failed === 0 ? 0 : 1)
