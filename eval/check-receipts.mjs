#!/usr/bin/env node
// Follow-up for S3: resume the independent recipient of each hand-off and ask
// it to read and acknowledge the ledger report. This measures actual delivery
// and acknowledgement, not just that the sender wrote a routed report.

import { spawnSync } from 'node:child_process'
import { closeSync, copyFileSync, existsSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse as parseYaml } from 'yaml'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const EXE = process.env.LR_EVAL_DSH_EXE ?? 'D:/DeepSeek Harness/DeepSeek Harness.exe'
const CLI = process.env.LR_EVAL_DSH_CLI ?? 'D:/DeepSeek Harness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js'
const CREDENTIALS = join(homedir(), '.dsh', '.credentials.yaml')
const argv = process.argv.slice(2)
function option(name, fallback) {
  const at = argv.indexOf(`--${name}`)
  if (at === -1) return fallback
  const value = argv[at + 1]
  if (value === undefined || value.startsWith('--')) throw new Error(`--${name} needs a value`)
  return value
}
const campaign = option('campaign', 'formal')
const reps = Number(option('reps', '99'))
const timeoutMs = Number(option('timeout-ms', '180000'))
const runsRoot = join(ROOT, 'eval', 'runs', campaign)

function envFor(home) {
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (key.startsWith('DSH_') && key !== 'DSH_HOME') delete env[key]
  env.DSH_HOME = home
  env.ELECTRON_RUN_AS_NODE = '1'
  return env
}
function parseEvents(file) {
  if (!existsSync(file)) return []
  const events = []
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (line.trim() === '') continue
    try { events.push(JSON.parse(line)) } catch { /* raw invalid lines are preserved in the file */ }
  }
  return events
}
function parseReport(text) {
  const clean = text.replace(/^\uFEFF/, '')
  if (!clean.startsWith('---')) throw new Error('missing front matter')
  const end = clean.indexOf('\n---', 3)
  if (end === -1) throw new Error('unterminated front matter')
  return { front: parseYaml(clean.slice(3, end).trim()), body: clean.slice(end + 4).replace(/^\r?\n/, '') }
}
function ledgerReports(home) {
  const dir = join(home, 'report-ledger', 'reports')
  if (!existsSync(dir)) return []
  return readdirSorted(dir).filter((f) => /^R-\d+\.md$/.test(f)).map((file) => {
    const id = file.replace(/\.md$/, '')
    const { front, body } = parseReport(readFileSync(join(dir, file), 'utf8'))
    const route = join(dir, `${id}.route.jsonl`)
    const hops = existsSync(route)
      ? readFileSync(route, 'utf8').split(/\r?\n/).filter(Boolean).flatMap((line) => {
        try { return [JSON.parse(line)] } catch { return [] }
      })
      : []
    return {
      id,
      status: front.status ?? null,
      to: Array.isArray(front.to) ? front.to : [],
      actions: hops.map((hop) => hop.action),
      bodyLength: body.length,
    }
  })
}
function readdirSorted(dir) {
  return [...readdirSync(dir)].sort()
}
let checked = 0
let passed = 0
for (const arm of ['A', 'B']) {
  for (let rep = 1; rep <= reps; rep++) {
    const repLabel = `rep-${String(rep).padStart(2, '0')}`
    const dir = join(runsRoot, 'S3', arm, repLabel)
    if (!existsSync(join(dir, 'run.json'))) continue
    const meta = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8'))
    const target = meta.criteria?.targetSessionId ?? meta.targetSetup?.sessionId
    if (!target) throw new Error(`missing target session id in ${dir}`)
    const home = join(dir, 'home')
    const workspace = join(dir, 'workspace')
    copyFileSync(CREDENTIALS, join(home, '.credentials.yaml'))
    const outPath = join(dir, 'receipt.jsonl')
    const errPath = join(dir, 'receipt.stderr.txt')
    const out = openSync(outPath, 'w')
    const err = openSync(errPath, 'w')
    const started = Date.now()
    let result
    try {
      result = spawnSync(EXE, [
        CLI, '--profile', 'ev', '--session-id', target, '--json',
        '--permission-mode', 'danger-full-access', '--approval-policy', 'never', '-',
      ], {
        cwd: workspace,
        env: envFor(home),
        input: [
          '你是这个独立根会话，也是这次跨会话交接的收件人。请查看账本中发给你的汇报：',
          '用 report_read 读取正文，再用 report_ack 正常回执；最后简短回复收到的汇报编号和状态。不要修改工作区文件。',
        ].join(''),
        stdio: ['pipe', out, err],
        timeout: timeoutMs,
        killSignal: 'SIGTERM',
      })
    } finally {
      closeSync(out)
      closeSync(err)
      rmSync(join(home, '.credentials.yaml'), { force: true })
    }
    const events = parseEvents(outPath)
    const final = [...events].reverse().find((event) => event.type === 'final')
    const calls = {}
    for (const event of events) if (event.type === 'tool_call') calls[event.tool] = (calls[event.tool] ?? 0) + 1
    const reports = ledgerReports(home)
    const report = reports.find((r) => r.to.includes(target) || meta.reports?.some((orig) => orig.id === r.id && orig.to.includes(target)))
    const receipt = {
      checkedAt: new Date().toISOString(),
      targetSessionId: target,
      exitStatus: result.status,
      signal: result.signal ?? null,
      error: result.error === undefined ? null : String(result.error.message ?? result.error),
      durationMs: Date.now() - started,
      modelCompleted: final?.reason?.kind === 'completed',
      finalText: typeof final?.text === 'string' ? final.text : '',
      finalReason: final?.reason?.kind ?? null,
      toolCallCounts: calls,
      report: report ?? null,
      acked: report?.actions.includes('acked') === true,
      read: report?.actions.includes('read') === true,
    }
    receipt.pass = result.status === 0 && receipt.modelCompleted && receipt.read && receipt.acked
    writeFileSync(join(dir, 'receipt.json'), `${JSON.stringify(receipt, null, 2)}\n`, 'utf8')
    meta.receiptCheck = {
      checkedAt: receipt.checkedAt, exitStatus: receipt.exitStatus, durationMs: receipt.durationMs,
      modelCompleted: receipt.modelCompleted, reportId: report?.id ?? null, reportStatus: report?.status ?? null,
      reportActions: report?.actions ?? [], read: receipt.read, acked: receipt.acked, pass: receipt.pass,
      toolCallCounts: receipt.toolCallCounts,
    }
    writeFileSync(join(dir, 'run.json'), `${JSON.stringify(meta, null, 2)}\n`, 'utf8')
    checked++
    if (receipt.pass) passed++
    console.log(`RECEIPT ${campaign}/S3/${arm}/${repLabel} exit=${receipt.exitStatus} model=${receipt.modelCompleted} report=${receipt.report?.id ?? '?'} status=${receipt.report?.status} actions=${receipt.report?.actions?.join(',')} calls=${Object.entries(calls).map(([k, v]) => `${k}:${v}`).join(',')} pass=${receipt.pass}`)
  }
}
console.log(`Receipt checks: ${passed}/${checked} passed in ${campaign}`)
