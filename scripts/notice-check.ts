// `export {}` keeps this file a module, like its siblings: without it the
// top-level names would collide across check scripts.
export {}
/**
 * Outstanding-report context check.
 *
 * A session that becomes resident may already owe receipts for reports delivered
 * before it existed. The ledger cannot make a fresh context remember them, so
 * the service keeps a synchronous per-session snapshot that the prompt-context
 * provider reads. This suite pins the rules that keep it useful and quiet:
 *
 *  - only an addressed recipient is told (a cc is context, not a debt);
 *  - reports this session authored or already answered are never named;
 *  - nothing is contributed when nothing is owed;
 *  - an offline target's debt is still cached for when it becomes resident;
 *  - a mutation refreshes the snapshot without adding a hop or injecting a
 *    message (context is re-materialized by the host, not delivered).
 *
 * Run: node scripts/notice-check.ts
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = await mkdtemp(join(tmpdir(), 'report-ledger-notice-'))
process.env.DSH_HOME = root
process.env.DSH_REPORT_LEDGER_ROOT = join(root, 'report-ledger')

const { ReportService } = await import('../src/report/service.ts')
const { readHops } = await import('../src/report/ledger.ts')

const checks: [string, boolean, string][] = []
const check = (label: string, ok: boolean, detail = ''): void => { checks.push([label, ok, detail]) }

const waitFor = async (predicate: () => boolean, timeoutMs = 3000): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (predicate()) return true
    if (Date.now() >= deadline) return false
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

interface Injected {
  id: string
  source: { kind: string; form: string }
  text: string
}

const live = new Set<string>(['session-a', 'session-b', 'session-c'])
const names = new Map<string, string>([['session-a', '文档管理']])
const injected = new Map<string, Injected[]>()
const steered: string[] = []

function texts(sessionId: string): string[] {
  return (injected.get(sessionId) ?? [])
    .filter((entry) => entry.id.startsWith('report-ledger:notice:'))
    .map((entry) => entry.text)
}

const service = new ReportService({
  getAgent(sessionId) {
    if (!live.has(sessionId)) return undefined
    return {
      id: sessionId,
      steer(message: { id: string }) {
        steered.push(message.id)
      },
      inject(message: { id: string; content: readonly { type: string; text?: string }[]; source: { kind: string; form: string } }) {
        const list = injected.get(sessionId) ?? []
        list.push({
          id: message.id,
          source: message.source,
          text: message.content.filter((part) => part.type === 'text').map((part) => part.text ?? '').join(''),
        })
        injected.set(sessionId, list)
      },
    }
  },
  async describe(sessionId) {
    return names.get(sessionId)
  },
})

try {
  // ---- an addressed report lands in the context snapshot after a mutation ---
  const first = await service.author({
    subject: '文档与现状不一致清单',
    body: '核对结果见正文。',
    actor: 'session-a',
    to: ['session-b'],
  })
  const arrived = await waitFor(() => service.outstandingNotice('session-b').includes(first.front.report))
  const firstText = service.outstandingNotice('session-b')
  check('a ledger mutation refreshes the outstanding-report snapshot', arrived, firstText)
  check('the context names the report id and its sender', firstText.includes(first.front.report) && firstText.includes('文档管理'), firstText)
  check('the context tells the session how to answer', firstText.includes('report_ack') && firstText.includes('report_read'))
  check('the context says who the reader is', firstText.includes('session-b'), firstText)
  check('the context is not injected as a notice message', texts('session-b').length === 0, JSON.stringify(texts('session-b')))
  check('the notice is not recorded as a hop',
    (await readHops(first.front.report)).every((hop) => !['notice', 'context'].includes(hop.action as string)))

  // ---- a receipt removes the report from the next snapshot ------------------
  const beforeAck = (await readHops(first.front.report)).length
  await service.acknowledge(first.front.report, 'session-b')
  const second = await service.author({
    subject: '第二轮核对',
    body: '新的一轮。',
    actor: 'session-a',
    to: ['session-b'],
  })
  const refreshed = await waitFor(() => {
    const text = service.outstandingNotice('session-b')
    return text.includes(second.front.report) && !text.includes(first.front.report)
  })
  const secondText = service.outstandingNotice('session-b')
  check('a new hand-off produces a new snapshot', refreshed, secondText)
  check('the receipted report is not named again',
    secondText.includes(second.front.report) && !secondText.includes(first.front.report), secondText)
  check('the snapshot counts only what is still owed', secondText.includes('有 1 份'), secondText)
  check('refreshing the snapshot never records a hop',
    (await readHops(first.front.report)).length >= beforeAck
      && (await readHops(second.front.report)).every((hop) => !['notice', 'context'].includes(hop.action as string)))

  // ---- a carbon copy is context, not a debt ---------------------------------
  await service.author({ subject: '抄送备查', body: '仅供知情。', actor: 'session-a', cc: ['session-c'] })
  await service.refreshOutstandingNotices()
  check('a carbon copy alone contributes no outstanding context', service.outstandingNotice('session-c') === '',
    service.outstandingNotice('session-c'))
  check('the carbon copy still reaches the session as a digest',
    steered.length >= 1 || (injected.get('session-c') ?? []).some((entry) => entry.id.startsWith('report-ledger:R-')), '')

  // ---- a concluded report asks for nothing ----------------------------------
  const third = await service.author({ subject: '已经做完', body: '结论。', actor: 'session-a', to: ['session-c'] })
  const thirdSeen = await waitFor(() => service.outstandingNotice('session-c').includes(third.front.report))
  check('an open addressed report appears before it is concluded', thirdSeen, service.outstandingNotice('session-c'))
  await service.close(third.front.report, 'session-a', '已完成并验证。')
  // No manual refresh here: close() flips the digest status after its closed
  // hop, so this pins the automatic snapshot removal all the way through.
  const closedCleared = await waitFor(() => service.outstandingNotice('session-c') === '')
  check('closing a report automatically removes it from the context', closedCleared, service.outstandingNotice('session-c'))

  // ---- the reader's own dispatch is not a debt ------------------------------
  await service.author({ subject: '自己记一笔', body: '留给自己的交接说明。', actor: 'session-a', to: ['session-a'] })
  await service.refreshOutstandingNotices()
  check('a report you sent to yourself is not a debt', service.outstandingNotice('session-a') === '', service.outstandingNotice('session-a'))

  // ---- an offline recipient's debt is cached for its next assembly ----------
  const ghost = await service.author({ subject: '给不在线的会话', body: '等它回来。', actor: 'session-a', to: ['session-gone'] })
  await service.refreshOutstandingNotices()
  check('an offline session still has its debt ready for when it returns',
    service.outstandingNotice('session-gone').includes(ghost.front.report), service.outstandingNotice('session-gone'))
  check('the hand-off to an absent session is still queued',
    ghost.outcomes.every((outcome) => outcome.status === 'queued'))
  check('no notice was injected for any session', [...injected.values()].flat().every((entry) => !entry.id.startsWith('report-ledger:notice:')))

  // ---- announceToAgent:false means no background context refresh either ----
  const quiet = new ReportService({
    getAgent: () => undefined,
    describe: async () => undefined,
  }, { outstandingContext: false })
  await quiet.author({
    subject: '不开上下文时的报告',
    body: '不该自动出现在模型上下文里。',
    actor: 'session-quiet-a',
    to: ['session-quiet-b'],
  })
  await new Promise((resolve) => setTimeout(resolve, 100))
  check('outstandingContext:false disables automatic snapshot refresh',
    quiet.outstandingNotice('session-quiet-b') === '', quiet.outstandingNotice('session-quiet-b'))
} finally {
  await rm(root, { recursive: true, force: true })
}

let failed = 0
for (const [label, ok, detail] of checks) {
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok || detail === '' ? '' : `  <- ${detail}`}`)
}
console.log('')
console.log(`${checks.length - failed}/${checks.length} checks passed`)
process.exit(failed === 0 ? 0 : 1)
