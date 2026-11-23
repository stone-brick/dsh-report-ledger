// `export {}` keeps this file a module, like its siblings: without it the
// top-level names would collide across check scripts.
export {}
/**
 * Cold-start notice check.
 *
 * A session that becomes resident may already owe receipts for reports delivered
 * before it existed. The ledger cannot make a fresh context remember them, so
 * `noticeForAgent` names them once, at creation, and this suite pins the four
 * rules that keep that notice from becoming noise:
 *
 *  - only an addressed recipient is told (a cc is context, not a debt);
 *  - a report already receipted by this session is never named again;
 *  - nothing is injected when nothing is owed, or when the session is absent;
 *  - the identical set is not injected twice for one creation.
 *
 * The notice is a prompt, not a ledger fact: it must not add a hop.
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

interface Injected {
  id: string
  source: { kind: string; form: string }
  text: string
}

const live = new Set<string>(['session-a', 'session-b', 'session-c'])
const names = new Map<string, string>([['session-a', '文档管理']])
const injected = new Map<string, Injected[]>()
/** Digest deliveries, kept apart from notices: the notice must never ride this path. */
const steered: string[] = []

/** The text of every notice injected for one session, ignoring digest deliveries.
 *  A quiet copy uses the same `inject` entry, so the two are told apart by id —
 *  which is also the only way to assert the notice never rides the digest path. */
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
  // ---- an addressed report is named, with its sender's display name ---------
  const first = await service.author({
    subject: '文档与现状不一致清单',
    body: '核对结果见正文。',
    actor: 'session-a',
    to: ['session-b'],
  })
  const beforeNotice = (await readHops(first.front.report)).length
  const injectedFirst = await service.noticeForAgent('session-b')
  const afterNotice = (await readHops(first.front.report)).length
  const firstText = texts('session-b')[0] ?? ''
  check('a resident session with an unanswered report is told once', injectedFirst && texts('session-b').length === 1,
    JSON.stringify(texts('session-b')))
  check('the notice names the report id and its sender', firstText.includes(first.front.report) && firstText.includes('文档管理'), firstText)
  check('the notice tells the session how to answer', firstText.includes('report_ack') && firstText.includes('report_read'))
  check('the notice says who the reader is', firstText.includes('session-b'), firstText)
  check('the notice is injected as ledger context, not delivered as a digest',
    (injected.get('session-b')?.[0]?.source.kind ?? '') === 'plugin:report-ledger'
    && (injected.get('session-b')?.[0]?.id ?? '').startsWith('report-ledger:notice:'))
  check('the notice is not recorded as a hop', afterNotice === beforeNotice, `${beforeNotice} -> ${afterNotice}`)

  // ---- the identical set is not pushed twice --------------------------------
  const again = await service.noticeForAgent('session-b')
  check('the same unacked set is not injected twice', again === false && texts('session-b').length === 1)

  // ---- a receipt removes the report from later notices ----------------------
  await service.acknowledge(first.front.report, 'session-b')
  const second = await service.author({
    subject: '第二轮核对',
    body: '新的一轮。',
    actor: 'session-a',
    to: ['session-b'],
  })
  const injectedSecond = await service.noticeForAgent('session-b')
  const secondText = texts('session-b')[1] ?? ''
  check('a new hand-off produces a new notice', injectedSecond && texts('session-b').length === 2)
  check('the receipted report is not named again',
    secondText.includes(second.front.report) && !secondText.includes(first.front.report), secondText)
  check('the notice counts only what is still owed', secondText.includes('有 1 份'), secondText)
  check('the notice never arrives as a digest delivery',
    steered.every((id) => !id.includes(':notice:')) && steered.length >= 1, steered.join())

  // ---- a carbon copy is context, not a debt ---------------------------------
  await service.author({ subject: '抄送备查', body: '仅供知情。', actor: 'session-a', cc: ['session-c'] })
  const ccNotice = await service.noticeForAgent('session-c')
  check('a carbon copy alone produces no notice', ccNotice === false && texts('session-c').length === 0,
    `${String(ccNotice)} ${JSON.stringify(texts('session-c'))}`)
  check('the carbon copy still reaches the session as context',
    (injected.get('session-c') ?? []).some((entry) => entry.id.startsWith('report-ledger:R-')), '')

  // ---- a concluded report asks for nothing ----------------------------------
  const third = await service.author({ subject: '已经做完', body: '结论。', actor: 'session-a', to: ['session-c'] })
  await service.close(third.front.report, 'session-a', '已完成并验证。')
  check('a closed report produces no notice', (await service.noticeForAgent('session-c')) === false)

  // ---- the reader's own dispatch is not a debt ------------------------------
  await service.author({ subject: '自己记一笔', body: '留给自己的交接说明。', actor: 'session-a', to: ['session-a'] })
  check('a report you sent to yourself is not a debt', (await service.noticeForAgent('session-a')) === false)

  // ---- an absent session is told nothing ------------------------------------
  const ghost = await service.author({ subject: '给不在线的会话', body: '等它回来。', actor: 'session-a', to: ['session-gone'] })
  check('an absent session is not injected', (await service.noticeForAgent('session-gone')) === false)
  check('the hand-off to an absent session is still owed',
    ghost.outcomes.every((outcome) => outcome.status === 'queued'))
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
