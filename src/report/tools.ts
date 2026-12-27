/**
 * The model-facing tools of the report ledger.
 *
 * The `full` footprint registers the `report_*` family — authoring,
 * contributing, addressing (`send` / `cc` / `forward`), reading, listing,
 * checking, acknowledging, asking or withdrawing attention, amending, closing,
 * releasing, transferring and handing over — plus discovery (`peer_list`),
 * creation (`peer_start`) and revival (`peer_wake`). `report_lease` exists only
 * when the worktree feature is enabled, and the `occasional` footprint registers
 * only {@link OCCASIONAL_TOOLS}.
 *
 * `report_transfer` and `report_handover` are the retirement half: a hand-off that
 * would otherwise stay owed forever, and the act of moving a departing session's
 * assets to a successor. Most `report_*` tools record a hop, so the transfer path
 * is a by-product of normal use; `report_check` is the read-only exception.
 *
 * @module dsh-report-ledger/report/tools
 */

import { defineTool } from '@deepseek-ai/dsh-tools'
import { assetsOf, mentions, type SessionAssets } from './assets.ts'
import { OCCASIONAL_TOOLS, type Footprint } from './footprint.ts'
import { listReports, readHops, readReport } from './ledger.ts'
import type { ReportFrontMatter, RouteHop } from './types.ts'
import type { WorktreeRuntime } from './allocate.ts'
import type { PeerService } from './peer.ts'
import { DEFAULT_RECEIPT_MS, type PeerPermission, type PeerReceipt, type WorkspaceRegistration } from './peer.ts'
import type { PreparedWorktree, ReportService, WorktreeOutcome } from './service.ts'
import { renderRow, renderThreadRow, type DeliveryDiagnostics } from './service.ts'
import type { DeliveryOutcome, DeliveryState } from './deliver.ts'

/**
 * The `worktree` parameter a tool advertises, or nothing at all.
 *
 * With the feature off the parameter does not exist, so a model cannot ask for
 * something the deployment will not do. That is a better answer than a parameter
 * that is always refused, and it keeps the promise that a deployment which does
 * not want working trees pays nothing for them.
 * @param runtime - the resolved feature state.
 * @param description - what the parameter does, for this tool.
 * @returns the parameter map to spread into a tool's parameters.
 */
function worktreeParam(runtime: WorktreeRuntime, description: string): Record<string, unknown> {
  return runtime.enabled ? { worktree: { type: 'boolean', description } } : {}
}

/** Provision a checkout, or explain that this deployment does not offer one. */
async function requireWorktree(
  runtime: WorktreeRuntime,
  service: ReportService,
  input: { readonly subject: string; readonly actor: string },
): Promise<{ readonly report: string; readonly prepared: PreparedWorktree }> {
  if (!runtime.enabled) {
    throw new Error(
      'report-ledger: this deployment has not enabled git worktree support, so no checkout can be allocated '
      + '(the composition row sets worktree.enabled)',
    )
  }
  return await service.provision({ subject: input.subject, actor: input.actor, settings: runtime.settings })
}

/**
 * The lines describing a checkout that was just provisioned.
 *
 * The sharing sentence is not boilerplate. "Its own checkout" reads naturally as
 * "its own environment", and the difference becomes real the moment an agent
 * installs a hook or changes a setting — both of which reach every other
 * checkout, because only the working directory and index are private.
 * @param prepared - what provisioning produced.
 * @returns the lines to append to the tool output.
 */
function renderProvision(prepared: PreparedWorktree): string[] {
  const lines = [`worktree=${prepared.binding.path} branch=${prepared.binding.branch}`]
  for (const gone of prepared.stale) {
    lines.push(`recorded that ${gone.report}'s checkout at ${gone.path} was already gone — nothing to remove`)
  }
  lines.push('private: working directory and index. shared: config, hooks, the object store, and everything outside the checkouts.')
  return lines
}

/** The line describing what a mutation did with a checkout on disk. */
function renderWorktreeOutcome(outcome: WorktreeOutcome | undefined, canRemove: boolean): string | undefined {
  if (outcome === undefined) return undefined
  if (outcome.action === 'removed') {
    return outcome.warning === undefined
      ? 'working tree removed'
      : `working tree removed\nwarning: ${outcome.warning}`
  }
  // The hint only names a parameter the caller can actually see and pass; on a
  // deployment with the feature off, `worktree` is not advertised at all.
  if (outcome.action === 'kept') {
    const base = canRemove
      ? 'working tree kept (close with worktree:"remove-if-clean" to remove it)'
      : 'working tree kept'
    return outcome.warning === undefined ? base : `${base}\nwarning: ${outcome.warning}`
  }
  return `working tree NOT removed — git refused: ${outcome.detail ?? 'unknown reason'}`
}

/**
 * Read every report that could concern one session, with its route.
 *
 * The digest decides which reports can matter ({@link mentions}); the hop stream
 * decides what of it is still owed or held. Reading hops for the whole ledger
 * would make a handover proportional to the ledger's history rather than to the
 * assets being handed over.
 * @param session - the session whose assets are wanted.
 * @returns its owned open reports, the checkouts among them, and what it is owed.
 */
async function assetsFor(session: string): Promise<SessionAssets> {
  const pieces: { front: ReportFrontMatter; hops: readonly RouteHop[] }[] = []
  for (const front of await listReports()) {
    if (!mentions(front, session)) continue
    pieces.push({ front, hops: await readHops(front.report) })
  }
  return assetsOf(pieces, session)
}

/** The message of a thrown value, for a report line. */
function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * One line per asset a handover left untouched, so the caller is never told a
 * partial success was complete.
 * @param problems - collected failure lines.
 * @returns the rendering, or undefined when there were none.
 */
function renderProblems(problems: readonly string[]): string | undefined {
  if (problems.length === 0) return undefined
  return `problems (${problems.length}):\n${problems.map((line) => `  ${line}`).join('\n')}`
}

/** The slice of a tool execution these tools read. */
interface ExecLike {
  readonly agent?: { readonly id: string }
}

/** Every tool's output is one compact text rendering of its canonical string value. */
const stringOutput = {
  schema: { type: 'string' as const },
  render: (_args: unknown, value: unknown): { type: 'text'; text: string }[] => [
    { type: 'text', text: String(value) },
  ],
}

/**
 * Read the acting session from a tool execution.
 *
 * A report is always authored by a session, so a call without an owning agent
 * is rejected rather than attributed to nobody.
 * @param exec - the tool run context.
 * @returns the acting session id.
 */
function actorOf(exec: ExecLike): string {
  const agent = exec.agent
  if (agent === undefined || typeof agent.id !== 'string' || agent.id === '') {
    throw new Error('report-ledger: this tool needs an owning agent session')
  }
  return agent.id
}

/** Render a mutation result as a compact model-facing report. */
function renderMutation(front: { report: string; status: string; subject: string; to: readonly string[]; cc: readonly string[]; authors: readonly string[]; hops: number; reads: number }, outcomes: readonly DeliveryOutcome[], prepared?: PreparedWorktree): string {
  const lines = [
    `${front.report} [${front.status}] ${front.subject}`,
    `authors=${front.authors.join(',')} to=${front.to.length === 0 ? '-' : front.to.join(',')} cc=${front.cc.length === 0 ? '-' : front.cc.join(',')} hops=${front.hops} reads=${front.reads}`,
  ]
  if (outcomes.length > 0) {
    const delivered = outcomes.filter((outcome) => outcome.status === 'delivered').map((outcome) => outcome.targetId)
    const queued = outcomes.filter((outcome) => outcome.status === 'queued').map((outcome) => outcome.targetId)
    if (delivered.length > 0) lines.push(`delivered to: ${delivered.join(', ')}`)
    if (queued.length > 0) lines.push(`held for absent recipient (delivered automatically when it becomes resident): ${queued.join(', ')}`)
  }
  if (prepared !== undefined) lines.push(...renderProvision(prepared))
  return lines.join('\n')
}

/** One line of explanation per observed delivery state. */
const DELIVERY_STATE_LABEL: Record<DeliveryState, string> = {
  absent: 'recipient not resident; the hand-off is still held',
  inbox: 'arrived in the inbox, but no step has taken it',
  taken: 'entered the recipient\'s history',
  stranded: 'the ledger recorded an arrival the session has no trace of',
  unknown: 'the host cannot verify consumption',
}

/**
 * Render the read-only delivery diagnostic.
 *
 * The states that need a human are listed by report and recipient; `taken` and
 * `absent` are summed, because one is the healthy end and the other is an
 * ordinary wait, and a listing that repeats them buries the two that are neither.
 * @param result - the scan.
 * @returns lines to append to the check output.
 */
function renderDeliveryDiagnostics(result: DeliveryDiagnostics): string[] {
  const lines: string[] = []
  if (!result.persistence) {
    lines.push('delivery: this host composes no session persistence, so consumption cannot be verified; '
      + 'a delivered hop is still the only arrival record the ledger has')
  }
  if (result.rows.length === 0) {
    lines.push('delivery: no hand-off is outstanding or unacknowledged on the reports scanned')
    return lines
  }
  const byState: Record<DeliveryState, DeliveryDiagnostics['rows'][number][]> = {
    absent: [], inbox: [], taken: [], stranded: [], unknown: [],
  }
  for (const row of result.rows) byState[row.state].push(row)
  lines.push(`delivery: ${result.rows.length} hand-off(s) across ${result.reports} report(s)`)
  for (const state of ['stranded', 'inbox', 'unknown', 'taken', 'absent'] as const) {
    const rows = byState[state]
    if (rows.length === 0) continue
    lines.push(`  ${state} ${rows.length} — ${DELIVERY_STATE_LABEL[state]}`)
    // The healthy and merely-waiting states stay as counts; naming every one of
    // them would turn a diagnostic into a directory.
    if (state === 'taken' || state === 'absent') continue
    // Rows with a current failure are detailed in their own section below; naming
    // them here too would say the same thing twice.
    const detailed = rows.filter((row) => row.failing === undefined)
    for (const row of detailed.slice(0, 12)) {
      lines.push(`    ${row.report} -> ${row.target}${row.pending ? ' (still owed)' : ''}`)
    }
    if (detailed.length > 12) lines.push(`    … and ${detailed.length - 12} more`)
  }
  const failing = result.rows.filter((row) => row.failing !== undefined)
  if (failing.length > 0) {
    lines.push(`  failing ${failing.length} — a delivery attempt failed at the host boundary; automatic retries back off up to a minute`)
    for (const row of failing.slice(0, 12)) {
      const failure = row.failing
      if (failure === undefined) continue
      const wait = Math.max(0, Math.round((failure.nextAttemptAt - Date.now()) / 1000))
      lines.push(`    ${row.report} -> ${row.target}: ${failure.attempts} failure(s), next retry in ~${wait}s — ${failure.lastError}`)
    }
    if (failing.length > 12) lines.push(`    … and ${failing.length - 12} more`)
  }
  return lines
}

/** Derive a concise report subject from a task description. */
function subjectFrom(task: string, name: string | undefined): string {
  const firstLine = task.split('\n').find((line) => line.trim() !== '')?.trim() ?? task.trim()
  const trimmed = firstLine.length > 72 ? `${firstLine.slice(0, 71)}…` : firstLine
  return name === undefined ? trimmed : `${name}: ${trimmed}`
}

/**
 * Render what was observed about a peer's first turn.
 *
 * A delivery certifies one thing only: the digest reached a live agent. It says
 * nothing about whether a turn opened, and a turn that dies at step 1 — an
 * unresolvable prompt variable, no model route, no composition — leaves exactly
 * the same `delivered` hop and the same `live` roster row as a peer that is hard
 * at work. This line is the difference between those two, and it exists because
 * the difference cost a real caller a long, silent wait.
 * @param receipt - the observation, or `undefined` when the host could not make one.
 * @param windowMs - the observation window the receipt was bounded by.
 * @returns one line for the tool output, or `undefined` when there is nothing to say.
 */
function describeReceipt(receipt: PeerReceipt | undefined, windowMs: number): string | undefined {
  if (receipt === undefined) return undefined
  if (receipt.kind === 'running') return `the peer's first turn is running (observed for ${windowMs} ms after the assignment landed)`
  if (receipt.kind === 'failed') {
    return `⚠ the peer's first turn FAILED before doing any work: ${receipt.error ?? receipt.reason ?? 'unknown error'}`
  }
  if (receipt.kind === 'unstarted') {
    return "⚠ the assignment is in the peer's inbox but no turn opened — nothing is working on it"
  }
  if (receipt.reason === 'completed') {
    return `the peer's first turn completed within ${windowMs} ms — read the report for its answer`
  }
  return `the peer's first turn ended within ${windowMs} ms (${receipt.reason ?? 'settled'}) — nothing is working on it now`
}

/**
 * Render where the new peer landed in the workspace browser.
 *
 * This is the group the caller will find the peer under, so it is worth one
 * line: a peer with no group is not broken, but an agent that goes looking for
 * it in the wrong place — or a human who never sees it appear at all — is
 * looking at a bookkeeping fact this line states in advance. `no-workspace`
 * covers both "this deployment has no groups" and "this directory is not a
 * registered workspace", which is why it is phrased as an absence rather than a
 * problem; only a failed registration is flagged, and it names the reason.
 * @param registration - what the host reported, or `undefined` when the host
 * implements no registration at all.
 * @returns one line for the tool output, or `undefined` when there is nothing to say.
 */
function renderWorkspace(registration: WorkspaceRegistration | undefined): string | undefined {
  if (registration === undefined) return undefined
  if (registration.outcome === 'registered') return `workspace group: ${registration.workspace ?? 'registered'}`
  if (registration.outcome === 'failed') {
    return `⚠ the peer was created but could not be listed under its workspace: ${registration.warning ?? 'unknown error'}`
  }
  return undefined
}

/**
 * Render the permission state the new peer inherited.
 *
 * One line, and deliberately not a warning: inheriting is the correct behaviour
 * and the line exists to be checkable, not alarming. It earns its place because
 * the failure it exposes is otherwise invisible from the caller's side — a peer
 * pinned to the deployment default answers every question correctly except the
 * one about authority, and the first symptom is an approval prompt in a session
 * nobody is watching. Reporting the inherited knobs here makes that visible in
 * the transcript the agent and the human already read.
 * @param permission - what the host captured, or `undefined` when it captured nothing.
 * @returns one line for the tool output, or `undefined` when there is nothing to say.
 */
function renderPeerPermission(permission: PeerPermission | undefined): string | undefined {
  if (permission === undefined) return undefined
  const parts = [
    permission.sandbox === undefined ? undefined : `sandbox=${permission.sandbox}`,
    permission.approval === undefined ? undefined : `approval=${permission.approval}`,
    permission.preset === undefined ? undefined : `preset=${permission.preset}`,
  ].filter((part): part is string => part !== undefined)
  if (parts.length === 0) return undefined
  return `permissions inherited from this session: ${parts.join(', ')}`
}

/**
 * Start a peer whose task is an existing report.
 *
 * The alternative to authoring an assignment stub, and it exists because the stub
 * duplicates a report the caller already wrote: one collaboration where each
 * implementation line had its own report produced four assignment reports whose
 * only content was "here is the report you should read". Handing the report over
 * directly says the same thing in one hop, and — the part the old workaround could
 * not express at all — the peer starts in **that report's checkout** instead of in
 * the caller's directory.
 *
 * The peer contract travels in the hop note, never in the body. The body is
 * somebody else's report: contributing to it would make the caller a co-author and
 * therefore an owner (able to close and amend it), while the note is part of the
 * transfer path every recipient reads on `report_read`. A peer that is handed a
 * report is still told what it is and how to answer, without quietly acquiring
 * authority over the report it was given.
 * @param deps - the peer and report services.
 * @param input - the caller, the report to hand over, the task, and an optional display name.
 * @returns the model-facing account of what was started.
 */
async function startPeerOnReport(
  deps: { peers: PeerService; service: ReportService },
  input: { actor: string; target: string; task: string; name?: string },
): Promise<string> {
  const existing = await readReport(input.target)
  if (existing === undefined) {
    throw new Error(`report-ledger: ${input.target} does not exist, so there is nothing to hand over`)
  }
  if (existing.front.status === 'closed') {
    throw new Error(
      `report-ledger: ${input.target} is closed, and addressing it would reopen it. Contribute to it first so the `
      + 'reopen is deliberate, or hand over a report that is still open',
    )
  }
  // The checkout belongs to the report, not to the call: if the caller already
  // authored the line report with worktree:true, that is where the peer works.
  const cwd = existing.front.worktree?.path
  const started = await deps.peers.start(input.actor, {
    task: input.task,
    ...(input.name === undefined ? {} : { name: input.name }),
    // No name given, so the session is titled after the assignment it was handed:
    // the subject is what the session list can show, and an untitled row would make
    // the peer the one session its starter cannot find again.
    title: input.name ?? existing.front.subject,
    ...(cwd === undefined ? {} : { cwd }),
  })
  const note = [
    `由 ${input.actor} 开启的同伴会话：你有自己的生命周期，是同伴而不是下属。`,
    ...(cwd === undefined
      ? []
      : [`你的工作目录是这份汇报绑定的检出：${cwd}；独立的是工作目录与索引，config、hooks、对象库与其它检出共享。`]),
    '要回复或继续这个话题，用 report_contribute 追加到本汇报——它会成为我们之间的线程。',
    `先做：${input.task}`,
  ].join(' ')
  let delivered: Awaited<ReturnType<ReportService['send']>>
  try {
    delivered = await deps.service.send(input.target, input.actor, [started.sessionId], note)
  } catch (error) {
    // The peer is already live and charged against the lifetime budget, so the
    // failure is reported with what the caller still owns rather than compensated.
    throw new Error(
      `report-ledger: peer ${started.sessionId} exists, but ${input.target} could not be addressed to it `
      + `(${reasonOf(error)}). The assignment was NOT delivered — hand it over with report_send `
      + `(report="${input.target}", to=["${started.sessionId}"]).`,
    )
  }
  let receipt: string | undefined
  try {
    receipt = describeReceipt(await deps.peers.receipt(started.sessionId, DEFAULT_RECEIPT_MS), DEFAULT_RECEIPT_MS)
  } catch (error) {
    receipt = `⚠ could not observe the peer's first turn: ${reasonOf(error)}`
  }
  return [
    `opened peer ${started.sessionId}${started.name === undefined ? '' : ` (name=${started.name})`}`,
    started.title === undefined ? '' : `session title: ${started.title}`,
    started.cwd === undefined ? '' : `cwd=${started.cwd}`,
    renderPeerPermission(started.permission),
    `peers you have started: ${started.started}`,
    `assignment: ${input.target} — handed over as it is; nothing new was authored`,
    renderMutation(delivered.front, delivered.outcomes),
    receipt === undefined ? '' : receipt,
    renderWorkspace(started.workspace),
    `Address this peer later with report_send / report_cc to=${started.sessionId}, or see everyone with peer_list.`,
  ].filter((line) => line !== '').join('\n')
}

/**
 * Register the report and peer tools on the tools registry.
 * @param ctx - the plugin context (`tools` injected).
 * @param service - the report service backing the tools.
 * @param peers - the peer service backing discovery and creation.
 * @param worktree - resolved working-tree deployment support.
 * @param footprint - deployment footprint; `occasional` registers only the basic
 *   report loop and omits advanced lifecycle, peer and worktree tools.
 * @returns a disposer removing every registration.
 */
export function registerReportTools(
  ctx: { tools: { register(definition: unknown): () => void } },
  service: ReportService,
  peers: PeerService,
  worktree: WorktreeRuntime,
  footprint: Footprint = 'full',
): () => void {
  const disposers: (() => void)[] = []
  const occasional = footprint === 'occasional'
  const register = (definition: { name: string }): (() => void) => {
    if (occasional && !(OCCASIONAL_TOOLS as readonly string[]).includes(definition.name)) {
      return () => {}
    }
    return ctx.tools.register(definition)
  }

  disposers.push(register(defineTool({
    name: 'report_author',
    description: occasional
      ? 'Use this when the work you hand to another session spans turns — the recipient must acknowledge it, take over, or someone must be able to trace it later: write the report first, then delegate with `subagent`, taking the recipient session id from `peer_list` or the session context. For a one-shot sub-task whose result you just need back, `subagent` alone is the right tool and no report is needed. A report carries a front-matter digest (subject, recipients, authors, hop count) that travels cheaply, while its body stays in the ledger and is opened on demand. Use this instead of a bare message whenever the content should still be findable later: a long task, a hand-off to a teammate, a status the requester will want to trace. `to` addresses recipients (they are woken); `cc` copies them quietly. Set `parent` to the report you are answering so the two are linked.'
      : 'Use this when the work you hand to another session spans turns — the recipient must acknowledge it, take over, or someone must be able to trace it later: write the report first, then delegate with `subagent` / `peer_start`, taking recipient ids from `peer_list`. For a one-shot sub-task whose result you just need back, `subagent` alone is the right tool and no report is needed. A report carries a front-matter digest (subject, recipients, authors, hop count) that travels cheaply, while its body stays in the ledger and is opened on demand. Use this instead of a bare message whenever the content should still be findable later: a long task, a hand-off to a teammate, a status the requester will want to trace. `to` addresses recipients (they are woken); `cc` copies them quietly. Set `parent` to the report you are answering so the two are linked.',
    parameters: {
      subject: { type: 'string', required: true, description: 'One line naming what this report is about.' },
      body: { type: 'string', required: true, description: 'The report content — findings, decisions, evidence, and what you need next.' },
      to: { type: 'array', items: { type: 'string' }, description: 'Session ids to address. They are woken if resident, otherwise the hand-off is held and delivered when they return.' },
      cc: { type: 'array', items: { type: 'string' }, description: 'Session ids to copy quietly: they receive the digest as context without being woken.' },
      task: { type: 'string', description: 'Label grouping the reports of one collaboration.' },
      artifacts: { type: 'array', items: { type: 'string' }, description: 'Paths, commits, or report ids this report refers to.' },
      parent: { type: 'string', description: 'Report id this one answers, linking it into the thread.' },
      ...worktreeParam(worktree, 'Allocate this report its own git checkout, on a branch named after the report. Only the working directory and index are private; config, hooks and the object store are shared with every other checkout.'),
    },
    output: stringOutput,
    execute: async (args, exec) => {
      const input = args as {
        subject: string
        body: string
        to?: string[]
        cc?: string[]
        task?: string
        artifacts?: string[]
        parent?: string
        worktree?: boolean
      }
      const actor = actorOf(exec as ExecLike)
      const provisioned = input.worktree === true
        ? await requireWorktree(worktree, service, { subject: input.subject, actor })
        : undefined
      try {
        const result = await service.author({
          subject: input.subject,
          body: input.body,
          actor,
          ...(input.to === undefined ? {} : { to: input.to }),
          ...(input.cc === undefined ? {} : { cc: input.cc }),
          ...(input.task === undefined ? {} : { task: input.task }),
          ...(input.artifacts === undefined ? {} : { artifacts: input.artifacts }),
          ...(input.parent === undefined ? {} : { parent: input.parent }),
          ...(provisioned === undefined
            ? {}
            : { reportId: provisioned.report, worktree: provisioned.prepared.binding }),
        })
        return renderMutation(result.front, result.outcomes, provisioned?.prepared)
      } catch (error) {
        // The report was never authored, so nothing references the checkout that
        // was made for it. Leaving it would be litter no report could explain.
        if (provisioned !== undefined) await service.rollbackProvision(provisioned)
        throw error
      }
    },
  })))

  disposers.push(register(defineTool({
    name: 'report_contribute',
    description: 'Use this when a report already exists — someone else opened it, or you opened it earlier — and you need to add a section of your own. Every round of a multi-round discussion belongs here: each contributor appends without overwriting the others, and the contribution is recorded as a hop so the path shows who wrote what and when. Open a new report only for a milestone that starts a new stage.',
    parameters: {
      report: { type: 'string', required: true, description: 'Report id to contribute to, e.g. R-0007.' },
      body: { type: 'string', required: true, description: 'Your section of the report.' },
      note: { type: 'string', description: 'Short note recorded on the hop.' },
    },
    output: stringOutput,
    execute: async (args, exec) => {
      const input = args as { report: string; body: string; note?: string }
      const result = await service.contribute(input.report, actorOf(exec as ExecLike), input.body, input.note)
      return renderMutation(result.front, result.outcomes)
    },
  })))

  disposers.push(register(defineTool({
    name: 'report_send',
    description: 'Use this when an existing report must reach more agents and wake them — reporting upward to the agent that asked for it, or dispatching downward to one that must act on it. A recipient that is not currently resident is not an error: the hand-off is held in the ledger and delivered automatically when that session becomes resident again.',
    parameters: {
      report: { type: 'string', required: true, description: 'Report id to send.' },
      to: { type: 'array', required: true, items: { type: 'string' }, description: 'Session ids to address.' },
      note: { type: 'string', description: 'Short note recorded on the hop, e.g. why it is being sent now.' },
    },
    output: stringOutput,
    execute: async (args, exec) => {
      const input = args as { report: string; to: string[]; note?: string }
      const result = await service.send(input.report, actorOf(exec as ExecLike), input.to, input.note)
      return renderMutation(result.front, result.outcomes)
    },
  })))

  disposers.push(register(defineTool({
    name: 'report_cc',
    description: 'Copy a report to further recipients without waking them. Use it to keep a peer, a sibling agent, or an upstream owner informed about work they are not being asked to act on. The copy is recorded on the transfer path, so the ledger always shows who holds a copy of what.',
    parameters: {
      report: { type: 'string', required: true, description: 'Report id to copy.' },
      cc: { type: 'array', required: true, items: { type: 'string' }, description: 'Session ids to copy.' },
      note: { type: 'string', description: 'Short note recorded on the hop.' },
    },
    output: stringOutput,
    execute: async (args, exec) => {
      const input = args as { report: string; cc: string[]; note?: string }
      const result = await service.carbonCopy(input.report, actorOf(exec as ExecLike), input.cc, input.note)
      return renderMutation(result.front, result.outcomes)
    },
  })))

  disposers.push(register(defineTool({
    name: 'report_forward',
    description: 'Pass an existing report onward to another agent, or duplicate it into another thread. `mode: "forward"` addresses the new recipients and wakes them, keeping the original author and history intact; `mode: "copy"` records a duplication to recipients who should hold it as reference without being woken. Both record the onward hop, so the full route including copies stays auditable.',
    parameters: {
      report: { type: 'string', required: true, description: 'Report id to pass on.' },
      to: { type: 'array', required: true, items: { type: 'string' }, description: 'Session ids to forward or copy to.' },
      mode: { type: 'string', required: true, enum: ['forward', 'copy'], description: 'forward = addressed onward transfer (wakes); copy = duplication as reference (quiet).' },
      note: { type: 'string', description: 'Short note recorded on the hop.' },
    },
    output: stringOutput,
    execute: async (args, exec) => {
      const input = args as { report: string; to: string[]; mode: 'forward' | 'copy'; note?: string }
      const result = await service.forward(input.report, actorOf(exec as ExecLike), input.to, input.mode, input.note)
      return renderMutation(result.front, result.outcomes)
    },
  })))

  disposers.push(register(defineTool({
    name: 'report_read',
    description: 'Use this when a digest told you a report exists and you need the substance before acting — never act on a digest alone. Read one report: its digest, its COMPLETE transfer path (every hop with actor and time, any recipient the report is still owed to, and who holds a copy), and its body. A body over 8000 characters comes back as a head-and-tail excerpt with a derived outline (line-numbered headings, newest sections included) instead of a head that hides them; pass offset/limit to fetch any range by body line, which is the unit the outline prints. Reading is itself recorded — as a `read` hop, counted in `reads` as well as in `hops`; a look is an audit fact and not activity, so the work signal is `hops - reads` and `last` never lands on a glance. The path opens with a per-action tally, so "how much of this was reading" never needs a pass over the ledger by hand.',
    parameters: {
      report: { type: 'string', required: true, description: 'Report id to read, e.g. R-0007.' },
      offset: { type: 'integer', description: 'Body line to start at (1-based, counted inside the body — the lines the outline prints). Omit for the default view: the whole body, or a head-and-tail excerpt when it is long.' },
      limit: { type: 'integer', description: 'Body lines to return, default 120, capped at 400 (and 20000 characters).' },
    },
    output: stringOutput,
    execute: async (args, exec) => {
      const input = args as { report: string; offset?: number; limit?: number }
      return service.read(input.report, actorOf(exec as ExecLike), {
        ...(input.offset === undefined ? {} : { offset: input.offset }),
        ...(input.limit === undefined ? {} : { limit: input.limit }),
      })
    },
  })))

  disposers.push(register(defineTool({
    name: 'report_list',
    description: 'Use this when you need a report id, or to check whether another session is already working on the same thing (filter by `task` or `worktree`) before you start. It lists report digests only — no bodies — so it is the cheap way to survey a long-running collaboration. Filter by `session` to see every report that touches one agent (authored, addressed, copied, or contributed to), by `status`, or by `task` to pull up one collaboration across every session it touched. The task label is matched case-insensitively and partially, so "payments" finds "payments-rework". `worktree` matches a working tree the report is or was bound to, by branch or path — a binding outlives a release, so this includes former leases. `attention: true` keeps only reports with an open question (someone is waiting on an answer). Pass `thread` with a report id instead to list the report\'s whole line — the root found by following `parent`, then every descendant by `children` — indented, with the requested report marked; that is the one call that answers "is this piece of work finished as a whole". `thread` is a selector, not a filter: call it alone. Use the listing to find the report id you need before reading it, or to check what a teammate is still waiting on.',
    parameters: {
      session: { type: 'string', description: 'Only reports touching this session id.' },
      status: { type: 'string', enum: ['open', 'acked', 'closed'], description: 'Only reports in this state.' },
      task: { type: 'string', description: 'Only reports carrying this collaboration label (partial match, case-insensitive).' },
      worktree: { type: 'string', description: 'Only reports bound to a working tree whose branch or path contains this text (partial match, case-insensitive).' },
      attention: { type: 'boolean', description: 'Only reports with an open question waiting for an answer.' },
      thread: { type: 'string', description: 'Report id anywhere in a line: list its root and every descendant as an indented tree. Cannot be combined with session/status/task/worktree/attention/limit.' },
      limit: { type: 'integer', description: 'Maximum rows (default 50, capped at 200). Not used with thread.' },
    },
    output: stringOutput,
    execute: async (args) => {
      const input = args as { session?: string; status?: string; task?: string; worktree?: string; attention?: boolean; thread?: string; limit?: number }
      if (input.thread !== undefined) {
        const anchor = input.thread.trim()
        if (anchor === '') return 'report_list: thread= needs a report id'
        // A tree and a flat filter ask different questions, and honouring one of
        // them silently would answer the other: a filtered tree hides exactly the
        // rows that show whether the line is closed.
        if (input.session !== undefined || input.status !== undefined || input.task !== undefined
          || input.worktree !== undefined || input.attention !== undefined || input.limit !== undefined) {
          return 'report_list: thread= is a selector, not another filter — call it alone to see one line as a tree; '
            + 'use session/status/task/worktree/attention to filter across lines'
        }
        const listing = await service.thread(anchor)
        if (listing === undefined) return `no report ${JSON.stringify(anchor)} in the ledger`
        const where = listing.root === anchor ? '' : `; requested from ${anchor}`
        const lines = [
          `thread ${listing.root} (${listing.rows.length} report(s)${where})`,
          ...listing.rows.map(renderThreadRow),
        ]
        if (listing.note !== undefined) lines.push(`note: ${listing.note}`)
        return lines.join('\n')
      }
      const rows = await service.list({
        ...(input.session === undefined ? {} : { session: input.session }),
        ...(input.status === undefined ? {} : { status: input.status }),
        ...(input.task === undefined ? {} : { task: input.task }),
        ...(input.worktree === undefined ? {} : { worktree: input.worktree }),
        ...(input.attention === undefined ? {} : { attention: input.attention }),
        ...(input.limit === undefined ? {} : { limit: input.limit }),
      })
      if (rows.length === 0) {
        // Name the filter that emptied the result. "no reports match" after a
        // worktree filter reads as "nothing is bound anywhere", which is a
        // different and much stronger claim than "nothing matched this text".
        if (input.worktree !== undefined && input.worktree.trim() !== '') {
          return `no reports are bound to a working tree matching ${JSON.stringify(input.worktree)}`
        }
        if (input.attention === true) return 'no report has an open question waiting for an answer'
        return input.task === undefined ? 'no reports match' : `no reports carry a task matching ${JSON.stringify(input.task)}`
      }
      const lines = [`${rows.length} report(s):`, ...rows.map(renderRow)]
      // A task rollup answers the question the filter was asked for: how much of
      // this collaboration is still live, rather than how many rows came back.
      const taskFilter = input.task?.trim()
      if (taskFilter !== undefined && taskFilter !== '') {
        let open = 0
        let acked = 0
        let closed = 0
        for (const row of rows) {
          if (row.status === 'open') open += 1
          else if (row.status === 'acked') acked += 1
          else if (row.status === 'closed') closed += 1
        }
        lines.push(`task ${JSON.stringify(taskFilter)}: ${open} open, ${acked} acked, ${closed} closed`)
      }
      return lines.join('\n')
    },
  })))

  disposers.push(register(defineTool({
    name: 'report_check',
    description: 'Check whether each report\'s digest still agrees with its transfer path — read-only: nothing is written and no hop is recorded. The front matter is a cache of the append-only path, so a crash between a hop and the digest rewrite, a hand edit, or a version that changed what the digest derives can leave a report whose counters, recipients or co-authors no longer match its history. Omit `report` to sweep the whole ledger (one stat plus one sidecar read per report); pass it to check one. Each disagreement is printed as `stored -> derived`; a record that cannot be parsed or read is reported as `could not be checked` rather than silently omitted. `status` is state, not a projection of the transfer path (an ack after a close does not reopen), so this check does not compare it. `delivery: true` adds a second, read-only pass over the recipients\' own inboxes and session histories: absent (not resident, still held), inbox (arrived but no step has taken it), taken (in the history), stranded (the ledger recorded an arrival the session has no trace of), or unknown (no session persistence to verify with); a recipient whose delivery keeps failing at the host boundary is also listed as `failing`, with its attempt count, next retry and last error. Repair is deliberately NOT a tool: a sweep rewrites every digest, so it stays with the human who can see whether the ledger is being written right now (`pnpm repair`, optionally `--dry-run`).',
    parameters: {
      report: { type: 'string', description: 'Check this report only. Omit to sweep the whole ledger.' },
      delivery: { type: 'boolean', description: 'Also report what became of each hand-off, from the recipients\' inboxes and session histories. Read-only; needs session persistence to verify consumption.' },
    },
    output: stringOutput,
    execute: async (args) => {
      const input = args as { report?: string; delivery?: boolean }
      const repairs = await service.repairDigests({
        dryRun: true,
        ...(input.report === undefined ? {} : { report: input.report }),
      })
      if (input.report !== undefined && repairs.length === 0) {
        return `no report ${JSON.stringify(input.report)} in the ledger`
      }
      const lines: string[] = []
      const stale = repairs.filter((repair) => repair.changed)
      const skipped = repairs.filter((repair) => repair.skipped !== undefined)
      if (stale.length === 0 && skipped.length === 0) {
        lines.push(`${repairs.length} report(s) checked; every digest agrees with its transfer path`)
      } else {
        lines.push(`${repairs.length} report(s) checked;`)
        if (stale.length > 0) lines.push(`${stale.length} digest(s) disagree with their transfer path:`)
        lines.push(...stale.map((repair) => [
          `  ${repair.report}  ${repair.stored}  ->  ${repair.derived}`,
          ...(repair.skipped === undefined ? [] : [`    left alone: ${repair.skipped}`]),
        ].join('\n')))
        if (skipped.length > 0) {
          lines.push(`${skipped.length} record(s) could not be checked:`)
          lines.push(...skipped.map((repair) => `  ${repair.report}  ${repair.skipped ?? 'skipped'}`))
        }
        if (stale.some((repair) => repair.skipped === undefined)) {
          lines.push('repair with `pnpm repair` (optionally --dry-run).')
        }
      }
      if (input.delivery === true) {
        lines.push(...renderDeliveryDiagnostics(await service.deliveryDiagnostics(
          input.report === undefined ? {} : { report: input.report },
        )))
      }
      return lines.join('\n')
    },
  })))

  disposers.push(register(defineTool({
    name: 'report_ack',
    description: 'Use this when you receive a report and want the sender to see that it landed — acknowledged, with an optional note — while the matter is still running. The hop is added to the transfer path and the report moves to `acked`, so the sender sees the loop closed rather than guessing whether the hand-off landed. This is not a conclusion: that is report_close.',
    parameters: {
      report: { type: 'string', required: true, description: 'Report id to acknowledge.' },
      note: { type: 'string', description: 'What you are doing about it, or why no action is needed.' },
    },
    output: stringOutput,
    execute: async (args, exec) => {
      const input = args as { report: string; note?: string }
      const result = await service.acknowledge(input.report, actorOf(exec as ExecLike), input.note)
      return renderMutation(result.front, result.outcomes)
    },
  })))

  disposers.push(register(defineTool({
    name: 'report_attention',
    description: 'Ask or withdraw the one question a report is waiting on — "方案 A 还是 B", "这段能不能合并", "谁负责 X". Any participant may do it (originator, co-author, addressed or copied recipient); a bystander may not. The question is derived state, not a lock: the report may keep moving, `report_list({ attention: true })` finds open ones, and closing the report withdraws it automatically (the question stays in the transfer path). Asking on a closed report reopens it. Omit `question` to withdraw the open one; supply `options` only when the asker wants to name the acceptable answers.',
    parameters: {
      report: { type: 'string', required: true, description: 'Report id to put the question on.' },
      question: { type: 'string', description: 'The one-line question. Omit (alone) to withdraw the open one.' },
      options: { type: 'array', items: { type: 'string' }, description: 'Answer choices, at most 8. Only meaningful with a question.' },
    },
    output: stringOutput,
    execute: async (args, exec) => {
      const input = args as { report: string; question?: string; options?: string[] }
      const result = await service.attention(input.report, actorOf(exec as ExecLike), {
        ...(input.question === undefined ? {} : { question: input.question }),
        ...(input.options === undefined ? {} : { options: input.options }),
      })
      const lines = [renderMutation(result.front, result.outcomes)]
      const attention = result.front.attention
      lines.push(attention === undefined
        ? 'no open question'
        : `waiting on an answer from anyone: ${attention.question}`
          + (attention.options === undefined ? '' : ` (options: ${attention.options.join(' | ')})`))
      return lines.join('\n')
    },
  })))

  disposers.push(register(defineTool({
    name: 'report_close',
    description: 'Use this when the matter is actually finished and the ledger should stop treating it as live work. Closing is the OWNER\'s act, not a reader\'s: only the agent that opened the report or one of its co-authors may close it, and a refusal names who to ask. A report that never received a contribution cannot be closed without a note: the ending has to say what was done and how it was verified, or why nothing was written, because a silent close is exactly where work disappears. This is different from acknowledging: report_ack says "I have taken this in" while the matter is still running. Closing is not a lock — if anyone later contributes to, sends, copies, forwards, or amends a closed report it reopens automatically and records that, so a prematurely closed report can never silently swallow new work.',
    parameters: {
      report: { type: 'string', required: true, description: 'Report id to close.' },
      note: { type: 'string', description: 'Why it is finished, or what concluded it. Recorded on the hop.' },
      ...(worktree.enabled
        ? {
          worktree: {
            type: 'string',
            enum: ['keep', 'remove-if-clean'],
            description: 'What to do with a bound git checkout. keep (the default) leaves it exactly as it is; '
              + 'remove-if-clean deletes it only if it has no uncommitted work (ignored files and empty untracked directories are still deleted; the result names how many), and reports git\'s refusal otherwise.',
          },
        }
        : {}),
    },
    output: stringOutput,
    execute: async (args, exec) => {
      const input = args as { report: string; note?: string; worktree?: 'keep' | 'remove-if-clean' }
      const result = await service.close(input.report, actorOf(exec as ExecLike), input.note, {
        // The deployment's default, overridable per close. `keep` is the safest
        // thing a deployment can be configured to do and the only thing it does
        // by default: a report ending is not a licence to delete a directory.
        worktree: input.worktree ?? worktree.onClose,
      })
      return [
        renderMutation(result.front, result.outcomes),
        renderWorktreeOutcome(result.worktree, worktree.enabled),
        'closed — a later contribution, send, copy, forward or amendment reopens it automatically; a receipt does not',
      ].filter((line): line is string => line !== undefined).join('\n')
    },
  })))

  disposers.push(register(defineTool({
    name: 'report_release',
    description: 'Hand back a report\'s claim on its git checkout without concluding the report. Use it when the work in that checkout is done but the conversation is not: the checkout stays on disk exactly as you left it, and the claim — which is what stops another agent from taking the same branch — ends. A claim is released once; closing a report releases it too, so this is only needed while the report stays open.',
    parameters: {
      report: { type: 'string', required: true, description: 'Report id whose checkout claim should end.' },
      note: { type: 'string', description: 'Why the claim is being handed back. Recorded on the hop.' },
    },
    output: stringOutput,
    execute: async (args, exec) => {
      const input = args as { report: string; note?: string }
      let result: Awaited<ReturnType<ReportService['release']>>
      try {
        result = await service.release(input.report, actorOf(exec as ExecLike), input.note)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        // With the feature off, no report here can hold a checkout, so "not
        // bound" is not a user error to chase: name the deployment fact that
        // explains it instead of leaving the caller guessing.
        const aboutBinding = message.includes('not bound to a working tree') || message.includes('does not currently hold')
        if (!worktree.enabled && aboutBinding) {
          throw new Error(
            `${message} — note: this deployment has not enabled git worktree support (the composition row sets `
            + 'worktree.enabled), so no report here can hold a checkout and there is nothing to release',
          )
        }
        throw error
      }
      const binding = result.front.worktree
      return [
        renderMutation(result.front, result.outcomes),
        binding === undefined
          ? 'claim released'
          : `claim released; the checkout at ${binding.path} is untouched and stays traceable to ${result.front.report}`,
        ...(result.warning === undefined ? [] : [`warning: ${result.warning}`]),
      ].join('\n')
    },
  })))

  if (worktree.enabled) {
    disposers.push(register(defineTool({
      name: 'report_lease',
      description: 'Claim an EXISTING git checkout for a report — the counterpart to report_release. Use it to pick up a checkout that already exists: one a human made, one a previous report left behind, or one a report released earlier. A branch is held by exactly one live report at a time, so a competing claim is refused and the refusal names the holder and its authors. The branch is read from the checkout itself, so pass one only to require it.',
      parameters: {
        report: { type: 'string', required: true, description: 'Report id that will hold the checkout. Only its owners may claim on its behalf.' },
        path: { type: 'string', required: true, description: 'Absolute path of the checkout to claim.' },
        branch: { type: 'string', description: 'The branch the checkout must be on. Omit to take whichever branch it is really on.' },
      },
      output: stringOutput,
      execute: async (args, exec) => {
        const input = args as { report: string; path: string; branch?: string }
        const result = await service.lease(input.report, actorOf(exec as ExecLike), {
          path: input.path,
          ...(input.branch === undefined ? {} : { branch: input.branch }),
        })
        const binding = result.front.worktree
        return [
          renderMutation(result.front, result.outcomes),
          binding === undefined
            ? 'claimed'
            : `claimed ${binding.branch ?? '(detached HEAD)'} at ${binding.path}${binding.head === undefined ? '' : ` @ ${binding.head.slice(0, 12)}`}`,
        ].join('\n')
      },
    })))
  }

  disposers.push(register(defineTool({
    name: 'report_transfer',
    description: 'Move one hand-off the ledger is still holding from the session that owes it to another session. Use it when a recipient will never come back and the obligation must not sit unpaid forever: the delivery is still owed afterwards, just by someone else, and the transfer is recorded as a hop so the path shows both the session that handed it on and the one that took it. It is NOT itself an arrival: it moves the obligation, and the delivery is then attempted for the new holder (held if that session is absent). It does not invent an obligation that the path does not already hold. Authority: the report\'s owners, or the session that is currently owed the hand-off (nobody else can pre-empt a delivery that already arrived).',
    parameters: {
      report: { type: 'string', required: true, description: 'Report id whose outstanding hand-off should move.' },
      from: { type: 'string', required: true, description: 'The session that currently owes the hand-off — the one listed as still owed.' },
      to: { type: 'string', required: true, description: 'The session that takes the obligation over.' },
      note: { type: 'string', description: 'Short note recorded on the hop, e.g. why it is being moved.' },
    },
    output: stringOutput,
    execute: async (args, exec) => {
      const input = args as { report: string; from: string; to: string; note?: string }
      const result = await service.transfer(input.report, actorOf(exec as ExecLike), input.from, input.to, input.note)
      // The obligation moved and a delivery was attempted for the new holder. A
      // fixed "nobody has received it yet" would contradict the delivery line
      // above it, so the outcome decides which of the two true statements is
      // printed. Neither claims the transfer hop itself was an arrival.
      const arrived = result.outcomes.some((outcome) => outcome.status === 'delivered')
      return [
        renderMutation(result.front, result.outcomes),
        arrived
          ? `moved ${input.report}'s hand-off: ${input.from} no longer owes it, ${input.to} does — the transfer hop is not an arrival; the delivery above is a separate, recorded arrival`
          : `moved ${input.report}'s hand-off: ${input.from} no longer owes it, ${input.to} does — nobody has received it yet; the transfer hop is not an arrival`,
      ].join('\n')
    },
  })))

  disposers.push(register(defineTool({
    name: 'report_handover',
    description: 'Hand a session\'s ledger assets to a successor, as one recorded act, when that session is retiring or has already gone. It first enumerates what the session holds — open reports it owns, checkouts its ownership is keeping alive, and hand-offs it was addressed with but never received — then moves what it can and reports exactly what it left. Two modes, chosen by who calls it: when SOURCE is the caller, the departing session performs the handover (it may close the reports it lists in `close`, transfer every unpaid hand-off, and release its checkout claims; the successor then claims or continues). When SOURCE is another session, the caller is the successor taking over: it becomes a co-author of each of that session\'s open reports — co-authorship is the only way authority is acquired here, and it is always a recorded hop — and then moves the unpaid hand-offs it can. Either way it records one `task: handover` report listing what was found and what was done, so a retirement is a fact in the ledger rather than an absence. Checkouts are never deleted: a released claim leaves the directory on disk exactly as it was.',
    parameters: {
      successor: { type: 'string', required: true, description: 'Session id that takes the assets over.' },
      source: { type: 'string', description: 'Session being retired; defaults to the caller. Pass it to take over a session that is already gone.' },
      close: { type: 'array', items: { type: 'string' }, description: 'Report ids the departing session concludes as finished (retire mode only). Anything not listed stays open for the successor.' },
      checkouts: { type: 'string', enum: ['release', 'keep'], description: 'What a retiring session does with the checkouts it still holds. release (the default) frees the branch so the successor can claim it; keep leaves the claim in place. The directory is never removed either way.' },
    },
    output: stringOutput,
    execute: async (args, exec) => {
      const input = args as { successor: string; source?: string; close?: string[]; checkouts?: 'release' | 'keep' }
      const actor = actorOf(exec as ExecLike)
      const successor = input.successor.trim()
      if (successor === '') throw new Error('report-ledger: report_handover needs a successor session id')
      const source = input.source?.trim() ?? actor
      if (source === '') throw new Error('report-ledger: report_handover needs a source session id')
      if (successor === source) {
        throw new Error('report-ledger: a handover needs two sessions — the one handing over and the one taking over')
      }
      const retiring = source === actor
      const assets = await assetsFor(source)
      const done: string[] = []
      const problems: string[] = []
      const warnings: string[] = []
      const closedNow = new Set<string>()

      if (retiring) {
        for (const id of input.close ?? []) {
          try {
            const closed = await service.close(id, actor, `closed during a handover to ${successor}`)
            closedNow.add(id)
            done.push(`closed ${id}`)
            if (closed.worktree?.warning !== undefined) warnings.push(`${id}: ${closed.worktree.warning}`)
          } catch (error) {
            problems.push(`could not close ${id}: ${reasonOf(error)}`)
          }
        }
        for (const owed of assets.owed) {
          if (closedNow.has(owed.report)) {
            problems.push(
              `${owed.report} was closed in this handover but still owes a delivery to ${source}; moving it would `
              + 'reopen the report, so it was left untouched — use report_transfer by hand if it is really unfinished',
            )
            continue
          }
          if (owed.status === 'closed') {
            problems.push(
              `${owed.report} is closed but still owes a delivery to ${source}; moving it would reopen the report — `
              + 'decide that by hand with report_transfer if it is really unfinished',
            )
            continue
          }
          try {
            await service.transfer(owed.report, actor, source, successor, `handover: ${source} -> ${successor}`)
            done.push(`moved ${owed.report}'s unpaid hand-off to ${successor}`)
          } catch (error) {
            problems.push(`could not move ${owed.report}'s hand-off: ${reasonOf(error)}`)
          }
        }
        if ((input.checkouts ?? 'release') === 'release') {
          for (const id of assets.checkouts) {
            // close() already released a claim held by a report it just closed;
            // releasing it again only produces a false "does not currently hold".
            if (closedNow.has(id)) continue
            try {
              const released = await service.release(id, actor, 'claim released during a handover')
              done.push(`released ${id}'s claim (the checkout stays on disk for ${successor} to claim)`)
              if (released.warning !== undefined) warnings.push(`${id}: ${released.warning}`)
            } catch (error) {
              problems.push(`could not release ${id}'s claim: ${reasonOf(error)}`)
            }
          }
        }
      } else {
        // Taking over a session that can no longer act. Authority is acquired the
        // only way this ledger allows — by contributing, which is a recorded hop —
        // so the takeover is visible in every report it touches.
        for (const id of assets.owned) {
          try {
            await service.contribute(
              id,
              actor,
              `### handover\n\n${source} is being retired. ${actor} takes this report over.`,
              `handover: ${source} -> ${actor}`,
            )
            done.push(`became a co-author of ${id}`)
          } catch (error) {
            problems.push(`could not take over ${id}: ${reasonOf(error)}`)
          }
        }
        for (const owed of assets.owed) {
          if (owed.status === 'closed') {
            problems.push(
              `${owed.report} is closed but still owes a delivery to ${source}; transferring it would reopen the `
              + 'report, so it was left for its owners to decide',
            )
            continue
          }
          try {
            await service.transfer(owed.report, actor, source, actor, `handover: ${source} -> ${actor}`)
            done.push(`moved ${owed.report}'s unpaid hand-off to ${actor}`)
          } catch (error) {
            // Deliberately not routed around: a hand-off on a report this session
            // does not own is the owners' to move, and saying so is more useful
            // than acquiring co-authorship just to redirect a digest.
            problems.push(`could not move ${owed.report}'s hand-off: ${reasonOf(error)}`)
          }
        }
      }

      // Recomputed rather than inferred: the mutations above are the truth, and a
      // "still open" list assembled from the pre-state would contradict them.
      const after = await assetsFor(source)
      const left: string[] = []
      for (const id of after.owned) {
        if (closedNow.has(id)) continue
        left.push(retiring
          ? `${id} stays open; ${successor} must contribute to it before it can close or amend it`
          : `${id} is co-owned by ${actor} now; close it when the work is finished`)
      }
      if (after.checkouts.length > 0) {
        left.push(`still holding a claim: ${after.checkouts.join(', ')} — ${
          retiring
            ? 'left in place on purpose (checkouts:"keep")'
            : 'release it with report_release, or report_lease it to keep working in that checkout'
        }`)
      }
      if (after.owed.length > 0) {
        left.push(`still owed to ${source}: ${after.owed.map((owed) => owed.report).join(', ')}`)
      }

      const subject = `handover ${source} -> ${successor}`
      const body = [
        '## handover',
        '',
        `- from: ${source}`,
        `- to: ${successor}`,
        `- mode: ${retiring ? 'retire — the departing session performed the handover' : 'takeover — the successor performed it'}`,
        `- run by: ${actor}`,
        '',
        '### assets found',
        `- open reports it owned: ${assets.owned.length === 0 ? '(none)' : assets.owned.join(', ')}`,
        `- checkouts it was holding: ${assets.checkouts.length === 0 ? '(none)' : assets.checkouts.join(', ')}`,
        `- hand-offs it never received: ${assets.owed.length === 0 ? '(none)' : assets.owed.map((owed) => `${owed.report} (${owed.status})`).join(', ')}`,
        '',
        '### performed',
        ...(done.length === 0 ? ['- nothing needed moving'] : done.map((line) => `- ${line}`)),
        '',
        '### left for the successor',
        ...(left.length === 0 ? ['- nothing'] : left.map((line) => `- ${line}`)),
        ...(warnings.length === 0 ? [] : ['', '### warnings', ...warnings.map((line) => `- ${line}`)]),
        ...(problems.length === 0 ? [] : ['', '### problems', ...problems.map((line) => `- ${line}`)]),
      ].join('\n')

      let recorded: string | undefined
      try {
        const authored = await service.author({
          subject,
          body,
          actor,
          ...(retiring ? { to: [successor] } : {}),
          task: 'handover',
          artifacts: [...new Set([...assets.owned, ...assets.owed.map((owed) => owed.report), ...assets.checkouts])],
        })
        recorded = authored.front.report
      } catch (error) {
        problems.push(`the handover itself could not be recorded: ${reasonOf(error)}`)
      }

      return [
        `handover ${source} -> ${successor} (${retiring ? 'retire' : 'takeover'})`,
        `assets: ${assets.owned.length} open report(s), ${assets.checkouts.length} checkout claim(s), ${assets.owed.length} unpaid hand-off(s)`,
        done.length === 0 ? 'moved: nothing' : `moved (${done.length}):\n${done.map((line) => `  ${line}`).join('\n')}`,
        left.length === 0 ? 'left: nothing' : `left (${left.length}):\n${left.map((line) => `  ${line}`).join('\n')}`,
        warnings.length === 0 ? undefined : `warnings (${warnings.length}):\n${warnings.map((line) => `  ${line}`).join('\n')}`,
        renderProblems(problems),
        recorded === undefined ? 'NOT recorded: no handover report was written' : `recorded: ${recorded} (task "handover")`,
      ].filter((line): line is string => line !== undefined).join('\n')
    },
  })))

  disposers.push(register(defineTool({
    name: 'report_amend',
    description: 'Correct a report you own — fix a wrong subject, retag the collaboration, or amend the body — instead of opening a replacement report and losing the original transfer path. Correcting is the OWNER\'s act: only the originator or a co-author may amend, and a refusal names who to ask. What can change is deliberately narrow. The digest fields (subject, task, artifacts) are current state and are replaced, with the hop recording the old and new values verbatim. The body is a record of what agents actually said, so by default your text is APPENDED as an amendment section rather than rewriting anyone\'s words; set replace_body: true to rewrite it outright, and the hop records that you did. Recipients, co-authorship, and thread links can never be edited here — they come from the transfer path itself, so the only way to change them is another send/cc/contribute. Amending a closed report reopens it. Amending with values that already match is refused rather than reported as a successful no-op, so the record never gains an empty correction.',
    parameters: {
      report: { type: 'string', required: true, description: 'Report id to correct.' },
      subject: { type: 'string', description: 'Replacement subject. An empty value is refused, since a report must keep a title.' },
      task: { type: 'string', description: 'Replacement collaboration label; an empty value clears the label.' },
      artifacts: { type: 'array', items: { type: 'string' }, description: 'Replacement artifact list — the WHOLE list, not additions to it.' },
      body: { type: 'string', description: 'New body text: appended as an amendment section, or used to replace the body when replace_body is true.' },
      replace_body: { type: 'boolean', description: 'Rewrite the body instead of appending. Requires body, and is recorded on the hop so later readers know the text was rewritten.' },
      note: { type: 'string', description: 'Extra note appended to the recorded change summary.' },
    },
    output: stringOutput,
    execute: async (args, exec) => {
      const input = args as {
        report: string
        subject?: string
        task?: string
        artifacts?: string[]
        body?: string
        replace_body?: boolean
        note?: string
      }
      const result = await service.amend(input.report, actorOf(exec as ExecLike), {
        ...(input.subject === undefined ? {} : { subject: input.subject }),
        ...(input.task === undefined ? {} : { task: input.task }),
        ...(input.artifacts === undefined ? {} : { artifacts: input.artifacts }),
        ...(input.body === undefined ? {} : { body: input.body }),
        ...(input.replace_body === undefined ? {} : { replaceBody: input.replace_body }),
        ...(input.note === undefined ? {} : { note: input.note }),
      })
      return `${renderMutation(result.front, result.outcomes)}\nthe correction is recorded as a hop; changed digest fields carry their before and after values verbatim`
    },
  })))

  disposers.push(register(defineTool({
    name: 'peer_list',
    description: 'List the agents you can work with, and how each one relates to you: your parent and ancestors, the agents you delegated to, your siblings, the peers you started, and the agents the ledger shows you have exchanged reports with. Each row tells you whether that agent is resident right now — a resident one receives a report immediately, an absent one has the hand-off held for it. Use this to find the session id you need before addressing a report, instead of guessing or giving up because you do not know who is around.',
    parameters: {
      scope: { type: 'string', enum: ['related', 'live', 'all'], description: 'related (default) = lineage, peers you started, and ledger contacts; live = every agent resident right now, whatever the relation; all = every known session.' },
      limit: { type: 'integer', description: 'Maximum rows (default 40, capped at 200).' },
    },
    output: stringOutput,
    execute: async (args, exec) => {
      const input = args as { scope?: 'related' | 'live' | 'all'; limit?: number }
      const rows = await peers.roster(actorOf(exec as ExecLike), {
        ...(input.scope === undefined ? {} : { scope: input.scope }),
        ...(input.limit === undefined ? {} : { limit: input.limit }),
      })
      if (rows.length === 0) return 'no agents match; nothing to address yet'
      return [
        `${rows.length} agent(s):`,
        ...rows.map((row) => {
          const parts = [
            `${row.relation.padEnd(10)}`,
            row.live ? 'live   ' : 'absent ',
            row.sessionId,
            `reports=${row.reports}`,
          ]
          if (row.name !== undefined) parts.push(`name=${row.name}`)
          if (row.title !== undefined) parts.push(`title=${row.title}`)
          if (row.depth !== undefined) parts.push(`depth=${row.depth}`)
          return parts.join(' ')
        }),
      ].join('\n')
    },
  })))

  disposers.push(register(defineTool({
    name: 'peer_start',
    description: 'Use this when the work needs a partner that outlives this turn — a peer, not a subordinate: a root session with its own lifecycle. For a bounded subtask, delegate with `subagent` instead. A peer can keep its own context across days, so it is the right move when the work is long-running or when a task should not be nested under you. This creates the session, records that you started it (which is what later lets you address it directly), and hands it the task as a REPORT — so the assignment is durable and traceable, and the peer can answer by contributing to that same report. Pass `report` to hand over a report you already wrote instead: nothing new is authored, and the peer starts in that report\'s checkout when it has one — the alternative to the duplicate assignment stub. Pass `parent` to hang a new assignment report under an existing one. It also names the session it creates — after `name`, or after the assignment subject when no name was given — because the harness titles sessions from human prompts only, and without this the peer would stay untitled in the session list. The peer inherits your composition, model route, and current permission state (sandbox mode, approval policy, preset), and the output reports the permission state it actually got. The output also reports what became of the peer\'s first turn (running, already ended, or failed): a delivered digest proves only that the peer is resident, never that work started. Do not use this as a cheaper subagent. It only creates; it cannot wake an existing session (that is peer_wake).',
    parameters: {
      task: { type: 'string', required: true, description: 'What this peer is for and what it should do first. It becomes the opening report body, or the task line of the hand-off when `report` is given.' },
      name: { type: 'string', description: 'Optional short display name for the peer (60 characters or fewer). It is also the session title the session list shows; without one the assignment subject is used instead.' },
      report: { type: 'string', description: 'Hand this existing report over as the peer\'s assignment instead of authoring a new one. The peer is addressed to it (one `sent` hop) and starts in its checkout when it has one; a closed report is refused, because addressing it would reopen it.' },
      parent: { type: 'string', description: 'When a new assignment report is authored, hang it under this report id — a tree instead of a thread. Ignored when `report` is given, and the two together are refused.' },
      ...worktreeParam(worktree, 'Give the peer its own git checkout, on a branch named after the assignment report, and start it there instead of in your directory. Only the working directory and index are private; config, hooks and the object store are shared with every other checkout.'),
    },
    output: stringOutput,
    execute: async (args, exec) => {
      const input = args as { task: string; name?: string; report?: string; parent?: string; worktree?: boolean }
      const actor = actorOf(exec as ExecLike)
      // The name is normalized here as well as in PeerService because the
      // subject is derived from it: a whitespace-only name would otherwise turn
      // into a bare ": " prefix on the report title.
      const name = input.name?.trim() || undefined
      const target = input.report?.trim() || undefined
      const parent = input.parent?.trim() || undefined
      if (target !== undefined && parent !== undefined) {
        throw new Error(
          'report-ledger: peer_start takes either `report` (hand an existing report over) or `parent` '
          + '(hang the new assignment under one), never both — a report that already exists is not a new tree node',
        )
      }
      if (target !== undefined) {
        if (input.worktree === true) {
          throw new Error(
            `report-ledger: ${target} already decides its own checkout — the peer starts in it when it has one. `
            + 'To give it one, author the report with worktree:true (or claim a checkout with report_lease) and then '
            + 'hand it over without worktree',
          )
        }
        return await startPeerOnReport({ peers, service }, { actor, target, task: input.task, ...(name === undefined ? {} : { name }) })
      }
      const subject = subjectFrom(input.task, name)
      // The checkout has to exist before the peer does, because the peer's
      // working directory is the checkout's path and a session is born with the
      // directory it will keep. That ordering is the whole reason report ids can
      // be claimed in advance.
      const provisioned = input.worktree === true
        ? await requireWorktree(worktree, service, { subject, actor })
        : undefined
      let started: Awaited<ReturnType<PeerService['start']>>
      try {
        started = await peers.start(actor, {
          task: input.task,
          ...(name === undefined ? {} : { name }),
          // With no name to use, the session is titled after the assignment it is
          // about to receive: the subject names what the peer is for, and an
          // untitled session is one the caller cannot find again in the session list.
          title: name ?? subject,
          ...(provisioned === undefined ? {} : { cwd: provisioned.prepared.binding.path }),
        })
      } catch (error) {
        // A peer may already exist when the failure is the roster write: `start`
        // tags that case. Only a failure before creation leaves the checkout
        // unreferenced and safe to roll back.
        const peerExists = (error as { peerCreated?: boolean } | null | undefined)?.peerCreated === true
        if (provisioned !== undefined && !peerExists) await service.rollbackProvision(provisioned)
        throw error
      }
      // From here the peer is live and already charged against this session's
      // lifetime peer budget, so a later failure is reported rather than
      // compensated: rolling the checkout back would strand a working partner in
      // a deleted directory, and swallowing the session id would leave the
      // caller unable to address what it has already paid for.
      let result: Awaited<ReturnType<ReportService['author']>>
      try {
        result = await service.author({
          subject,
          body: [
            `本会话由 ${actor} 开启，你是它的**同伴**而非下属：你有自己的生命周期，会比这一轮活得更久。`,
            ...(provisioned === undefined
              ? []
              : [
                '',
                `你的工作目录是一个**独立的 git 检出**：${provisioned.prepared.binding.path}（分支 ${provisioned.prepared.binding.branch}）。`,
                '独立的是工作目录与索引；config、hooks、对象库与其它检出共享，所以装 hook 或改配置会影响所有检出。',
              ]),
            '',
            `要回复或继续这个话题，用 report_contribute 追加到本汇报——它会成为我们之间的线程；需要直接交代新事情时用 report_author 并 to=[${actor}]。`,
            '',
            '## 任务',
            input.task,
          ].join('\n'),
          actor,
          to: [started.sessionId],
          task: started.name,
          ...(parent === undefined ? {} : { parent }),
          ...(provisioned === undefined
            ? {}
            : { reportId: provisioned.report, worktree: provisioned.prepared.binding }),
        })
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        throw new Error(
          `report-ledger: peer ${started.sessionId} exists, but its assignment report could not be written (${reason}). `
          + 'The assignment was NOT delivered. The peer is alive and counted against this session\'s lifetime peer '
          + 'budget; assign it later by authoring a report with report_author and sending it with report_send '
          + `(to=${started.sessionId}).`
          + (provisioned === undefined
            ? ''
            : ` Its checkout at ${provisioned.prepared.binding.path} was kept rather than rolled back: a report can `
              + 'adopt it later with report_lease.'),
        )
      }
      // Observe the first turn before answering. The assignment has just been
      // delivered, so this is the only moment where "did it start?" is cheap to
      // answer — and the answer is the difference between a hand-off and a hope.
      // The observation is a courtesy, not part of the hand-off: a host that
      // cannot answer must not turn a completed hand-off into an error.
      let receipt: string | undefined
      try {
        receipt = describeReceipt(await peers.receipt(started.sessionId, DEFAULT_RECEIPT_MS), DEFAULT_RECEIPT_MS)
      } catch (error) {
        receipt = `⚠ could not observe the peer's first turn: ${error instanceof Error ? error.message : String(error)}`
      }
      return [
        `opened peer ${started.sessionId}${started.name === undefined ? '' : ` (name=${started.name})`}`,
        started.title === undefined ? '' : `session title: ${started.title}`,
        started.cwd === undefined ? '' : `cwd=${started.cwd}`,
        renderPeerPermission(started.permission),
        `peers you have started: ${started.started}`,
        `assignment report: ${result.front.report}`,
        ...(provisioned === undefined ? [] : renderProvision(provisioned.prepared)),
        renderMutation(result.front, result.outcomes),
        receipt === undefined ? '' : receipt,
        renderWorkspace(started.workspace),
        `Address this peer later with report_send / report_cc to=${started.sessionId}, or see everyone with peer_list.`,
      ].filter((line) => line !== '').join('\n')
    },
  })))

  disposers.push(register(defineTool({
    name: 'peer_wake',
    description: 'Use this when a peer you started has gone non-resident while the ledger still owes it a hand-off: the session is resumed through the host, then every held hand-off is delivered, so the work continues instead of sitting in a durable inbox until someone opens that session by hand. Only the session that started the peer may wake it (peer_list shows the ones you started), and the wake spends no peer budget. It refuses when nothing is owed — loading a partner to deliver nothing spends its context and demonstrates nothing — and when the resume itself fails it says so instead of queueing silently: the hand-offs stay owed, and report_transfer / report_handover are how to take them over.',
    parameters: {
      session: { type: 'string', required: true, description: 'Session id of the peer to wake — the id peer_list shows for a peer you started.' },
    },
    output: stringOutput,
    execute: async (args, exec) => {
      const input = args as { session: string }
      const actor = actorOf(exec as ExecLike)
      const target = input.session.trim()
      // Settlement before side effects: authority and residency are answered
      // without resuming anything, because whether a wake is warranted at all
      // depends on what the ledger still owes that session. The order matters —
      // nothing un-resumes a session, so a conditional wake cannot be done after
      // the resume.
      const found = await peers.wake(actor, target, { resume: false })
      const owed = await service.pendingFor(target)
      if (owed.length === 0) {
        throw new Error(
          `report-ledger: nothing is owed to ${target}, so a wake would load a session with nothing to do. `
          + (found.resident
            ? 'It is resident already, so report_send addresses it directly.'
            : 'Address it with report_send first — the hand-off is held until it is resident again — or leave it absent.'),
        )
      }
      // The dry run above answered "may I" and "is it here"; this is the wake that
      // acts. A resident peer is not resumed again — there is nothing to load.
      const woke = found.resident ? found : await peers.wake(actor, target)
      // Naming is its own step because it answers a different question: a peer
      // started before this plugin titled sessions reads as an "untitled" row until
      // something writes its title, and the wake is when the caller is looking right
      // at it. The host keeps any title the session already has, so this never
      // overwrites a human rename, and it is a courtesy: a false answer is not an error.
      await peers.ensureTitle(actor, target)
      const outcomes = await service.flushForAgent(target)
      // Re-read rather than infer: a delivery sweep is exactly the place where
      // "asked for" and "landed" can differ, and the caller must not be told a
      // hand-off was delivered because a call returned without throwing.
      const left = await service.pendingFor(target)
      const leftIds = new Set(left.map((one) => one.report))
      const delivered = owed.map((one) => one.report).filter((report) => !leftIds.has(report))
      // A carbon copy is delivered without opening a turn, so the receipt would
      // report "nothing is working on it" as a warning for something working as
      // designed. Ask only when the hand-off actually requested a turn.
      const asked = owed.some((one) => one.mode === 'wakeup')
      const gone = outcomes.filter((outcome) => outcome.status === 'queued').map((outcome) => outcome.targetId)
      let receipt: string | undefined
      if (asked) {
        try {
          receipt = describeReceipt(await peers.receipt(target, DEFAULT_RECEIPT_MS), DEFAULT_RECEIPT_MS)
        } catch (error) {
          receipt = `⚠ could not observe the peer's first turn: ${reasonOf(error)}`
        }
      }
      return [
        woke.resumed
          ? `woke ${target}${woke.name === undefined ? '' : ` (name=${woke.name})`}: it was not resident, and the host resumed it`
          : `${target}${woke.name === undefined ? '' : ` (name=${woke.name})`}: already resident, so there was nothing to resume`,
        delivered.length === 0
          ? `the ledger owed it ${owed.length} hand-off(s), but none of them landed`
          : `delivered (${delivered.length}): ${delivered.join(', ')}`,
        ...(left.length === 0
          ? []
          : [`still held (${left.length}): ${left.map((one) => one.report).join(', ')} — the delivery did not land`]),
        ...(gone.length === 0 ? [] : [`⚠ the session was gone again before its delivery: ${gone.join(', ')}`]),
        ...(asked
          ? [receipt]
          : ['the held hand-off was a carbon copy, so no turn was opened — a quiet copy does not wake anyone']),
        'waking spends no peer budget; address it later with report_send or report_cc',
      ].filter((line): line is string => line !== undefined).join('\n')
    },
  })))

  return () => {
    for (const dispose of disposers.splice(0)) dispose()
  }
}
