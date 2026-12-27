// A module, not a global script: without an import/export this file shares the
// global scope with its siblings, so top-level names like `checks` collide
// across scripts and `filter` silently resolves to the DOM's window.filter.
// Emitted as nothing; it exists so `tsc` treats the file as its own module.
export {}
/**
 * Semantic checks for the role-aware prompt sections.
 *
 * What matters here is not the exact wording of the guidance but the
 * decisions it has to make for a reader:
 *
 *  - role detection from the durable session header (`origin: 'subagent'` or a
 *    non-zero `delegationDepth`), and delivery of the parent session id;
 *  - selecting the right text for the deployment (standalone, occasional
 *    footprint, native Agent Teams) and for the reader (root vs delegated);
 *  - never naming a tool the selected footprint does not register;
 *  - keeping the worktree paragraph deployment-specific without rewriting the
 *    rest of the shared text;
 *  - leaving no unresolved placeholder in any variant.
 *
 * The exact sentences belong to the prompt authors, not to this suite. A copy
 * edit should only fail a check when it breaks one of the facts above.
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
const orphanText = partnershipText(orphanChild)

/** The report_* / peer_* identifiers a text actually names. */
const ledgerNames = (text: string): string[] => [...new Set(text.match(/(?:report|peer)_[a-z_]+/g) ?? [])]
const registeredOccasional = new Set<string>(OCCASIONAL_TOOLS)
/** Ledger tool names a text mentions that the occasional footprint does not register. */
const unregisteredNames = (text: string): string[] => ledgerNames(text).filter((name) => !registeredOccasional.has(name))
/** Whether every ledger tool a text names is registered by the occasional footprint. */
const namesOnlyOccasionalTools = (text: string): boolean => unregisteredNames(text).length === 0
/** The unregistered names across a set of labelled texts, for a failure detail. */
const unregisteredDetail = (texts: readonly (readonly [string, string])[]): string =>
  texts.flatMap(([label, text]) => unregisteredNames(text).map((name) => `${label}:${name}`)).join(',')
/** Longest prefix two variants share. */
const commonPrefix = (a: string, b: string): string => {
  let index = 0
  while (index < a.length && index < b.length && a[index] === b[index]) index++
  return a.slice(0, index)
}
/** Longest suffix two variants share. */
const commonSuffix = (a: string, b: string): string => {
  let index = 0
  while (index < a.length && index < b.length && a[a.length - 1 - index] === b[b.length - 1 - index]) index++
  return a.slice(a.length - index)
}

// ---- role detection -------------------------------------------------------
check('no assembly agent resolves to root', roleOf(noAgent) === 'root')
check('an agent with no session resolves to root', roleOf(noSession) === 'root')
check('a top-level agent resolves to root', roleOf(root) === 'root')
check('origin:subagent resolves to delegated', roleOf(child) === 'delegated')
check('a non-zero depth alone resolves to delegated', roleOf(childByDepth) === 'delegated')

// ---- the root / delegated split and parent delivery ------------------------
check('a root agent never sees the delegated heading', !rootText.includes(DELEGATED_HEADING))
check('a delegated agent sees the delegated heading', childText.includes(DELEGATED_HEADING))
check('a depth-only child is detected too', partnershipText(childByDepth).includes(DELEGATED_HEADING))
check('the delegated branch extends the shared contract without rewriting it',
  childText.startsWith(rootText) && childText !== rootText)
check('the parent session id reaches the child', childText.includes('session-parent'))
check('the depth-only child gets its parent id',
  partnershipText(childByDepth).includes('session-grandparent'))
check('root is never told its own parent id',
  parentOf(root) === undefined && !rootText.includes('session-parent'))
check('a child with no recorded parent never receives a fabricated id',
  parentOf(orphanChild) === undefined && orphanText.includes(DELEGATED_HEADING)
    && !orphanText.includes('session-parent') && orphanText !== childText)
check('the full orphan branch still points at the hand-off tool',
  orphanText.includes('report_send'))

// ---- no templating or coercion leaks --------------------------------------
const fullTexts: [string, string][] = [
  ['protocol', PROTOCOL],
  ['root partnership', rootText],
  ['child partnership', childText],
  ['orphan partnership', orphanText],
]
for (const [label, text] of fullTexts) {
  check(`${label} has no unresolved placeholder or coerced undefined`,
    !text.includes('{{') && !text.includes('undefined'))
}

// ---- the full standalone protocol still surfaces the decision tools --------
// These are stable tool/protocol identifiers, not prose: they are the handles a
// reader needs in order to choose the native tool or the ledger correctly.
check('the protocol names the native delegation boundary and Agent Teams split',
  PROTOCOL.includes('subagent') && PROTOCOL.includes('team_task_*'))
check('the protocol points at the core ledger decision tools',
  ['report_author', 'report_read', 'report_list', 'report_amend', 'report_close']
    .every((name) => PROTOCOL.includes(name)))
check('the protocol covers peer wake and the hand-off escape hatches',
  ['peer_wake', 'report_transfer', 'report_handover']
    .every((name) => PROTOCOL.includes(name)))
check('the shared contract surfaces peer discovery and peer creation',
  rootText.includes('peer_list') && rootText.includes('peer_start'))

// ---- the worktree deployment, minus the wording ---------------------------
// The tool schema is the real gate; the prompt must not advertise a parameter or
// tool this deployment lacks. What is pinned is that the two variants differ in
// the worktree block while keeping the shared decision rules and conventions.
const worktreeOn = protocolText(true)
const worktreeOff = protocolText(false)
check('an enabled deployment gets the shared full protocol', worktreeOn === PROTOCOL)
check('the worktree-off protocol is a distinct variant', worktreeOff !== worktreeOn)
check('the enabled protocol advertises the worktree option, lease and release',
  worktreeOn.includes('worktree:true') && worktreeOn.includes('report_lease')
    && worktreeOn.includes('report_release'))
check('the worktree-off protocol never advertises worktree:true',
  !worktreeOff.includes('worktree:true'))
check('the worktree-off protocol still names the deployment-dependent tools',
  worktreeOff.includes('report_lease') && worktreeOff.includes('report_release'))
const sharedPrefix = commonPrefix(worktreeOn, worktreeOff)
const sharedSuffix = commonSuffix(worktreeOn, worktreeOff)
check('replacing the worktree block leaves the shared decision block intact',
  ['subagent', 'team_task_*', 'report_author', 'report_read', 'report_list']
    .every((marker) => sharedPrefix.includes(marker)))
check('replacing the worktree block leaves the shared conventions intact',
  ['peer_wake', 'report_transfer', 'report_handover']
    .every((marker) => sharedSuffix.includes(marker)))
check('the worktree option appears only in the deployment-specific part',
  !sharedPrefix.includes('worktree:true') && !sharedSuffix.includes('worktree:true'))

// ---- deployment footprints ------------------------------------------------
check('an omitted footprint stays full', resolveFootprint(undefined) === 'full')
check('full and occasional are both accepted',
  resolveFootprint('full') === 'full' && resolveFootprint('occasional') === 'occasional')
check('an unknown footprint is refused', (() => {
  try { resolveFootprint('minimal'); return false } catch { return true }
})())
check('occasional with worktrees is refused explicitly', (() => {
  try { resolveFootprint('occasional', true); return false } catch { return true }
})())
check('a non-occasional footprint never changes the existing protocol',
  protocolText(false) === protocolText(false, { footprint: 'full' })
  && protocolText(true) === protocolText(true, { footprint: 'full' }))

const occasionalProtocol = protocolText(false, { footprint: 'occasional' })
const occasionalRoot = partnershipText(root, { footprint: 'occasional' })
const occasionalChild = partnershipText(child, { footprint: 'occasional' })
const occasionalOrphan = partnershipText(orphanChild, { footprint: 'occasional' })
const occasionalTexts: [string, string][] = [
  ['occasional protocol', occasionalProtocol],
  ['occasional root partnership', occasionalRoot],
  ['occasional child partnership', occasionalChild],
  ['occasional orphan partnership', occasionalOrphan],
]

check('the occasional protocol is a distinct, shorter text',
  occasionalProtocol !== worktreeOff && occasionalProtocol.length < worktreeOff.length,
  `${occasionalProtocol.length}/${worktreeOff.length}`)
check('the occasional texts name only tools the occasional footprint registers',
  occasionalTexts.every(([, text]) => namesOnlyOccasionalTools(text)),
  unregisteredDetail(occasionalTexts))
check('the occasional protocol keeps the native subagent boundary and digest-read handle',
  occasionalProtocol.includes('subagent') && occasionalProtocol.includes('report_read'))
check('the occasional root contract omits the delegated branch',
  !occasionalRoot.includes(DELEGATED_HEADING))
check('the occasional child contract keeps only registered tools and its parent id',
  occasionalChild.includes(DELEGATED_HEADING) && occasionalChild.includes('session-parent')
    && namesOnlyOccasionalTools(occasionalChild))
check('the occasional delegated branch extends the shared contract without rewriting it',
  occasionalChild.startsWith(occasionalRoot) && occasionalChild !== occasionalRoot
    && occasionalOrphan.startsWith(occasionalRoot) && occasionalOrphan !== occasionalChild)
check('the occasional orphan keeps the delegated heading without a fabricated parent id',
  parentOf(orphanChild) === undefined && occasionalOrphan.includes(DELEGATED_HEADING)
    && !occasionalOrphan.includes('session-parent'))
for (const [label, text] of occasionalTexts) {
  check(`${label} has no unresolved placeholder or coerced undefined`,
    !text.includes('{{') && !text.includes('undefined'))
}

// ---- native Agent Teams companion mode -----------------------------------
const teamProtocol = protocolText(false, { teams: true })
const teamRoot = partnershipText(root, { teams: true })
const teamChild = partnershipText(child, { teams: true })
const teamOrphan = partnershipText(orphanChild, { teams: true })
const teamTexts: [string, string][] = [
  ['Team protocol', teamProtocol],
  ['Team root partnership', teamRoot],
  ['Team child partnership', teamChild],
  ['Team orphan partnership', teamOrphan],
]

check('Team mode selects a distinct, shorter companion protocol',
  teamProtocol !== worktreeOff && teamProtocol !== occasionalProtocol
    && teamProtocol.length < worktreeOff.length,
  `${teamProtocol.length}/${worktreeOff.length}`)
check('the Team texts name only tools the occasional footprint registers',
  teamTexts.every(([, text]) => namesOnlyOccasionalTools(text)),
  unregisteredDetail(teamTexts))
check('Team guidance keeps the native task tool, ledger authoring and digest-read handles',
  teamProtocol.includes('team_task_*') && teamProtocol.includes('report_author')
    && teamProtocol.includes('report_read') && teamProtocol.includes('report_send'))
check('the native Team root gets no delegated heading', !teamRoot.includes(DELEGATED_HEADING))
check('the native Team child gets the dedicated delegated branch and its parent id',
  teamChild.includes(DELEGATED_HEADING) && teamChild.includes('session-parent'))
check('the native Team child differs from the standalone delegated child',
  teamChild !== childText && teamProtocol !== worktreeOff)
check('the Team delegated branch extends the shared Team contract without rewriting it',
  teamChild.startsWith(teamRoot) && teamChild !== teamRoot
    && teamOrphan.startsWith(teamRoot) && teamOrphan !== teamChild)
check('the native Team orphan keeps the delegated heading without a fabricated parent id',
  parentOf(orphanChild) === undefined && teamOrphan.includes(DELEGATED_HEADING)
    && !teamOrphan.includes('session-parent'))
check('the worktree caveat appears only in a worktree-enabled Team text',
  !teamProtocol.includes('report_lease')
    && protocolText(true, { teams: true }).includes('report_lease')
    && protocolText(true, { teams: true }) !== teamProtocol)
check('Team companion text is independent of footprint for the shared tools',
  protocolText(false, { teams: true }) === protocolText(false, { footprint: 'occasional', teams: true })
  && partnershipText(root, { teams: true }) === partnershipText(root, { footprint: 'occasional', teams: true }))
const repeatedFull = protocolText(false)
const repeatedOccasional = protocolText(false, { footprint: 'occasional' })
const repeatedTeamProtocol = protocolText(false, { teams: true })
const repeatedTeamChild = partnershipText(child, { teams: true })
const repeatedDepthChild = partnershipText(childByDepth)
check('every guidance variant is deterministic for the same inputs',
  repeatedFull === worktreeOff && repeatedOccasional === occasionalProtocol
  && repeatedTeamProtocol === teamProtocol && repeatedTeamChild === teamChild
  && repeatedDepthChild === partnershipText(childByDepth))
for (const [label, text] of teamTexts) {
  check(`${label} has no unresolved placeholder or coerced undefined`,
    !text.includes('{{') && !text.includes('undefined'))
}

let failed = 0
for (const [label, ok, detail] of checks) {
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok || detail === '' ? '' : `  <- ${detail}`}`)
}
console.log('')
console.log(`${checks.length - failed}/${checks.length} checks passed`)
process.exit(failed === 0 ? 0 : 1)
