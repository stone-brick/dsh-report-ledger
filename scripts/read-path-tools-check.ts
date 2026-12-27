// A module, not a global script: the sibling checks share the global scope
// otherwise, and `captured`/`check` would collide with another script.
export {}
/**
 * The model-facing half of the read path — the thread renderer on `report_list`.
 *
 * This lives in `test:tools`, not `pnpm test`, for the same reason every other
 * script that imports `src/report/tools.ts` does: the module has a value import of
 * `@deepseek-ai/dsh-tools`, which only the DSH profile provides. The portable
 * `pnpm test` subset must stay runnable on a bare Linux runner with only `yaml`
 * installed. Keeping the service-level thread tests in `read-path-check` and the
 * renderer here is the split that keeps both true.
 *
 * Run: node scripts/read-path-tools-check.ts
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OCCASIONAL_TOOLS } from '../src/report/footprint.ts'

const root = await mkdtemp(join(tmpdir(), 'report-ledger-read-path-tools-'))
process.env.DSH_HOME = root
process.env.DSH_REPORT_LEDGER_ROOT = join(root, 'report-ledger')

const { ReportService } = await import('../src/report/service.ts')
const { registerReportTools } = await import('../src/report/tools.ts')

const checks: [string, boolean, string][] = []
const check = (label: string, ok: boolean, detail = ''): void => { checks.push([label, ok, detail]) }

try {
  const service = new ReportService({
    getAgent: () => undefined,
    describe: async (sessionId) => `name-of-${sessionId}`,
  })

  // The same four-report line `read-path-check` builds for the service-level
  // tests: a root, two children and one grandchild.
  const threadRoot = await service.author({ subject: 'thread root', body: 'root body', actor: 'session-a' })
  const lineA = await service.author({
    subject: 'line A', body: 'a', actor: 'session-a', parent: threadRoot.front.report,
  })
  const lineB = await service.author({
    subject: 'line B', body: 'b', actor: 'session-a', parent: threadRoot.front.report,
  })
  const lineADetail = await service.author({
    subject: 'line A detail', body: 'g', actor: 'session-a', parent: lineA.front.report,
  })
  // Kept alive on purpose: the tool renders every child, including line B.
  void lineB

  const captured = new Map<string, { name: string; description: string; execute(args: unknown, exec: unknown): Promise<string> }>()
  const fakeCtx = {
    tools: {
      register(definition: unknown): () => void {
        const entry = definition as { name: string; description: string; execute(args: unknown, exec: unknown): Promise<string> }
        captured.set(entry.name, entry)
        return () => {}
      },
    },
  }
  registerReportTools(fakeCtx, service, {} as never, { enabled: false } as never)
  const callTool = async (name: string, args: unknown): Promise<string> => {
    const entry = captured.get(name)
    if (entry === undefined) throw new Error(`tool ${name} was not registered`)
    return await entry.execute(args, {} as never)
  }

  const ids = {
    root: threadRoot.front.report,
    a: lineA.front.report,
    b: lineB.front.report,
    aDetail: lineADetail.front.report,
  }
  /** The rendered row for one report id; the header line names the root too, so match the row's own id. */
  const rowOf = (text: string, id: string): string | undefined =>
    text.split('\n').find((row) => new RegExp(`^\\s*${id}\\s`).test(row))
  /** Leading indentation of one rendered row. */
  const indentOf = (text: string, id: string): number => {
    const row = rowOf(text, id)
    return row === undefined ? -1 : row.length - row.trimStart().length
  }

  const toolTree = await callTool('report_list', { thread: lineADetail.front.report })
  check('report_list renders every report in the thread line',
    [ids.root, ids.a, ids.b, ids.aDetail].every((id) => rowOf(toolTree, id) !== undefined), toolTree)
  const threadRows: [string, string][] = [
    [ids.root, 'thread root'], [ids.a, 'line A'], [ids.b, 'line B'], [ids.aDetail, 'line A detail'],
  ]
  check('the thread rows show each report subject and status',
    threadRows.every(([id, subject]) => {
      const row = rowOf(toolTree, id)
      return row !== undefined && row.includes(subject) && row.includes('open')
    }), toolTree)
  check('the thread indents children under the root and grandchildren under their parent',
    indentOf(toolTree, ids.root) >= 0
      && indentOf(toolTree, ids.root) < indentOf(toolTree, ids.a)
      && indentOf(toolTree, ids.a) === indentOf(toolTree, ids.b)
      && indentOf(toolTree, ids.a) < indentOf(toolTree, ids.aDetail),
    `${indentOf(toolTree, ids.root)}/${indentOf(toolTree, ids.a)}/${indentOf(toolTree, ids.b)}/${indentOf(toolTree, ids.aDetail)}`)

  const combined = await callTool('report_list', { thread: threadRoot.front.report, status: 'closed' })
  check('thread= refuses to be combined with a flat filter',
    combined.length > 0 && [ids.root, ids.a, ids.b, ids.aDetail].every((id) => !combined.includes(id)), combined)
  const missingThread = await callTool('report_list', { thread: 'R-9999' })
  check('thread= on a missing report names the missing id',
    missingThread.includes('R-9999') && !missingThread.includes(ids.root), missingThread)
  const onRoot = await callTool('report_list', { thread: threadRoot.front.report })
  const markedRow = rowOf(toolTree, ids.aDetail)
  const plainRow = rowOf(onRoot, ids.aDetail)
  check('a thread requested from the middle marks the requested report distinctly',
    markedRow !== undefined && plainRow !== undefined && markedRow !== plainRow
      && markedRow.includes(ids.aDetail) && plainRow.includes(ids.aDetail)
      && indentOf(toolTree, ids.aDetail) === indentOf(onRoot, ids.aDetail),
    `${String(markedRow)} vs ${String(plainRow)}`)
  check('a thread requested from its root marks the root row and leaves the other rows unchanged',
    [ids.a, ids.b].every((id) => rowOf(onRoot, id) !== undefined && rowOf(onRoot, id) === rowOf(toolTree, id))
      && rowOf(onRoot, ids.root) !== undefined && rowOf(onRoot, ids.root) !== rowOf(toolTree, ids.root)
      && plainRow !== markedRow,
    onRoot)

  // ---- the occasional footprint is a deployment-level tool gate ------------
  const lightCaptured = new Map<string, { name: string; description: string }>()
  const lightCtx = {
    tools: {
      register(definition: unknown): () => void {
        const entry = definition as { name: string; description: string }
        lightCaptured.set(entry.name, entry)
        return () => {}
      },
    },
  }
  registerReportTools(lightCtx, service, {
    roster: async () => {
      throw new Error('fixture: occasional must not hide discovery behind a registry call')
    },
  } as never, { enabled: false } as never, 'occasional')
  const lightNames = [...lightCaptured.keys()].sort()
  const fullNames = [...captured.keys()].sort()
  const expectedOccasional: string[] = [...OCCASIONAL_TOOLS].sort()
  check('occasional registers exactly the tools its footprint lists',
    lightNames.join() === expectedOccasional.join(), lightNames.join())
  const omittedFromFull = fullNames.filter((name) => !expectedOccasional.includes(name))
  check('occasional is the full surface minus the tools its footprint omits',
    omittedFromFull.length > 0 && omittedFromFull.every((name) => !lightNames.includes(name))
      && lightNames.every((name) => fullNames.includes(name)),
    `leaked=${omittedFromFull.filter((name) => lightNames.includes(name)).join(',')}`)
  const lightDescriptions = [...lightCaptured.values()].map((entry) => entry.description).join('\n')
  const referencedInDescriptions = [...new Set(lightDescriptions.match(/(?:report|peer)_[a-z_]+/g) ?? [])]
  check('occasional tool descriptions name no tool the footprint hides',
    referencedInDescriptions.every((name) => expectedOccasional.includes(name)),
    referencedInDescriptions.filter((name) => !expectedOccasional.includes(name)).join(','))
  check('occasional report_author still explains how to find a recipient',
    (lightCaptured.get('report_author')?.description ?? '').includes('peer_list'))
  check('peer_list remains registered as occasional discovery with a description',
    lightCaptured.has('peer_list') && (lightCaptured.get('peer_list')?.description ?? '').trim().length > 0)
  // The retained tools still execute through their original definitions.
  const lightRead = lightCaptured.get('report_read') as unknown as { execute(args: unknown, exec: unknown): Promise<string> }
  const lightBody = await lightRead.execute({ report: threadRoot.front.report }, { agent: { id: 'session-a' } } as never)
  check('a retained occasional read tool still returns the report', lightBody.includes('root body'), lightBody)
  check('omitting footprint keeps the pre-existing full tool surface', fullNames.includes('report_amend')
    && fullNames.includes('peer_start') && fullNames.includes('report_cc'))
} finally {
  try {
    await rm(root, { recursive: true, force: true })
  } catch {
    // A leftover fixture directory is not a finding.
  }
}

let failed = 0
for (const [label, ok, detail] of checks) {
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok || detail === '' ? '' : `  <- ${detail}`}`)
}
console.log('')
console.log(`${checks.length - failed}/${checks.length} checks passed`)
process.exit(failed === 0 ? 0 : 1)
