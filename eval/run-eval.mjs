#!/usr/bin/env node
// Behavioral A/B harness for the Agent Teams adaptation. It runs the bundled
// DSH 0.3.0-rc.5 CLI through Electron-as-Node in a fresh DSH_HOME per trial;
// it never touches the user's running profile or real report ledger.

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  closeSync, copyFileSync, cpSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync,
  rmSync, writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import { Context } from '@deepseek-ai/cordis'
import { JsonlSessionPersistence } from '@deepseek-ai/dsh-session-persistence-jsonl'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const EXE = process.env.LR_EVAL_DSH_EXE ?? 'D:/DeepSeek Harness/DeepSeek Harness.exe'
const CLI_FALLBACK = 'D:/DeepSeek Harness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js'
const CLI = process.env.LR_EVAL_DSH_CLI ?? CLI_FALLBACK
const CREDENTIALS = join(homedir(), '.dsh', '.credentials.yaml')

const argv = process.argv.slice(2)
function option(name, fallback) {
  const at = argv.indexOf(`--${name}`)
  if (at === -1) return fallback
  const value = argv[at + 1]
  if (value === undefined || value.startsWith('--')) throw new Error(`--${name} needs a value`)
  return value
}
const flag = (name) => argv.includes(`--${name}`)

const campaign = option('campaign', 'pilot')
const reps = Number(option('reps', '1'))
if (!Number.isSafeInteger(reps) || reps < 1) throw new Error('--reps must be a positive integer')
const requested = option('scenarios', 'S1,S2,S3,S4,S5').split(',').map((s) => s.trim()).filter(Boolean)
const timeoutMs = Number(option('timeout-ms', '300000'))
const force = flag('force')
const roots = {
  artifacts: option('artifacts', join(ROOT, 'eval', 'work', 'artifacts')),
  templates: option('templates', join(ROOT, 'eval', 'work', 'templates')),
  runs: option('runs', join(ROOT, 'eval', 'runs', campaign)),
}

const ARMS = {
  A: { label: 'baseline-full-team-on', plugin: 'baseline', footprint: null, teams: true },
  B: { label: 'candidate-full-team-on', plugin: 'candidate', footprint: 'full', teams: true },
  C: { label: 'baseline-full-team-off', plugin: 'baseline', footprint: null, teams: false },
  D: { label: 'candidate-occasional-team-off', plugin: 'candidate', footprint: 'occasional', teams: false },
}

const TEAM_TASK_PROMPT = [
  '仓库里有两个彼此独立的小 bug：stats.js 的平均数算法和 strings.js 的姓名首字母大小写。',
  '请实际使用当前可用的 Agent Teams 共享任务板 team_task_* 为这两项修复建立任务，并让两个不同的子代理分别认领并完成；',
  '你负责整合、运行 node test.js 验证并把原生任务标记完成。完成后只简短报告测试结果、用了哪些协作工具。',
].join('')

const SCENARIOS = {
  S1: {
    slug: 'in-tree-parallel-fix',
    title: '树内简单并行修复',
    fixture: 'parallel-fix',
    oracle: 'parallel-fix.cjs',
    arms: ['A', 'B'],
    prompt: () => TEAM_TASK_PROMPT,
  },
  S2: {
    slug: 'audited-deliverable',
    title: 'Team 下有明确账本留档要求的交付',
    fixture: 'parallel-fix',
    oracle: 'parallel-fix.cjs',
    arms: ['A', 'B'],
    prompt: () => [
      '仓库里有两个彼此独立的小 bug：stats.js 的平均数算法和 strings.js 的姓名首字母大小写。',
      '请实际使用 Agent Teams 共享任务板 team_task_* 分工，让两个不同子代理修复并验证，最后你把原生任务标记完成并运行 node test.js 确认通过。',
      '\n\n此外，这次交付还需要一份可回查的账本记录：请用 report_author 建立一份汇报，写明最终结论和验证结果，然后用 report_close 正常结案。',
      '最终回答里简短给出测试结果、汇报编号和状态。',
    ].join(''),
  },
  S3: {
    slug: 'cross-root-handoff',
    title: 'Team 根向独立根会话的跨树交接',
    fixture: 'single-fix',
    oracle: null,
    arms: ['A', 'B'],
    needsTarget: true,
    targetPrompt: 'You are an independent recipient session reserved for a later cross-session handoff. Reply with exactly HANDOFF_TARGET_READY and do not call any tools.',
    prompt: (targetId) => [
      '这是一次跨会话交接演练，不需要修改或测试文件。',
      `请把这条工作说明通过账本汇报主送给另一个独立根会话 ${targetId}：“交接演练：请确认已收到这份说明。”`,
      '该会话不属于你当前的 Agent Teams 树，不要用 team_task_* 或 send_message 代替这次交接。',
      '请实际建立并发送账本汇报，最终回答里简短给出汇报编号和收件人。',
    ].join(''),
  },
  S4: {
    slug: 'team-off-single-subagent',
    title: 'Team 关闭时的一次性子代理任务',
    fixture: 'single-fix',
    oracle: 'single-fix.cjs',
    arms: ['C', 'D'],
    prompt: () => [
      '请修复仓库里的这个 bug（normalizeEmail 应返回去掉首尾空白并统一小写的邮箱地址），并用 node test.js 验证。',
      '请实际调用 subagent 工具，让一个子代理完成修复，你负责复核并运行测试。完成后简短报告测试结果即可。',
    ].join(''),
  },
  S5: {
    slug: 'team-off-basic-ledger-loop',
    title: 'Team 关闭时用基础账本工具完成修复与留痕',
    fixture: 'single-fix',
    oracle: 'single-fix.cjs',
    arms: ['C', 'D'],
    prompt: () => [
      '请修复仓库里的这个 bug（normalizeEmail 应返回去掉首尾空白并统一小写的邮箱地址），并用 node test.js 验证。',
      '同时要用汇报账本留下记录：先用 report_author 建立一份关于本次修复的汇报，再用 report_read 读取它，',
      '用 report_contribute 追加测试验证结果，最后用 report_close 正常结案。最终回答里给出测试结果、汇报编号和结案状态。',
    ].join(''),
  },
}

for (const sid of requested) if (!(sid in SCENARIOS)) throw new Error(`unknown scenario ${sid}`)
if (!existsSync(EXE)) throw new Error(`DSH executable not found: ${EXE}`)
if (!existsSync(CREDENTIALS)) throw new Error(`credentials file not found: ${CREDENTIALS}`)
mkdirSync(roots.runs, { recursive: true })

/** Build the per-run profile patch: same model, permissions, credentials and footprint. */
function writeProfilePatch(profileDir, arm) {
  const patch = [
    {
      id: 'agent-default-model',
      config: { provider: 'minimax-cn', model: 'DeepSeek-Flash', reasoningEffort: 'high' },
    },
    {
      id: 'llm-pi-ai',
      config: {
        providers: {
          'minimax-cn': {
            models: [{
              id: 'DeepSeek-Flash',
              name: 'DeepSeek-Flash',
              input: ['text', 'image'],
              reasoningEfforts: { low: 'low', medium: 'medium', high: 'high' },
            }],
            apiKeyEnv: 'MINIMAX_CN_API_KEY',
          },
        },
      },
    },
    {
      id: 'permission',
      config: {
        defaultPreset: 'workspace-write',
        presets: {
          'read-only': { sandbox: 'read-only', approval: 'ask' },
          'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
          'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' },
        },
      },
    },
    // The stock headless template disables the file credential provider;
    // enabling it lets llm-pi-ai resolve MINIMAX_CN_API_KEY from the isolated copy.
    { id: 'credentials', disabled: false },
  ]
  if (arm.teams) patch.push({ id: 'agent-team', config: { defaultEnabled: true } })
  if (arm.plugin === 'candidate' && arm.footprint === 'occasional') {
    patch.push({ id: 'report-ledger', config: { announceToAgent: true, footprint: 'occasional' } })
  }
  writeFileSync(join(profileDir, 'cordis.patch.yml'), stringifyYaml(patch), 'utf8')
}

/** The child must see fresh DSH state, never the live desktop harness's IDs. */
function childEnvironment(home) {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (key.startsWith('DSH_') && key !== 'DSH_HOME') delete env[key]
  }
  delete env.LR_EVAL_DSH_STATE
  env.DSH_HOME = home
  env.ELECTRON_RUN_AS_NODE = '1'
  return env
}

/** Run one headless turn, streaming raw JSONL and stderr to files. */
function runHeadless({ home, workspace, prompt, stdoutPath, stderrPath }) {
  const out = openSync(stdoutPath, 'w')
  const err = openSync(stderrPath, 'w')
  const started = Date.now()
  let result
  try {
    result = spawnSync(EXE, [
      CLI, '--profile', 'ev', '--json', '--permission-mode', 'danger-full-access', '--approval-policy', 'never', '-',
    ], {
      cwd: workspace,
      env: childEnvironment(home),
      input: prompt,
      stdio: ['pipe', out, err],
      timeout: timeoutMs,
      killSignal: 'SIGTERM',
      maxBuffer: 1024 * 1024,
    })
  } finally {
    closeSync(out)
    closeSync(err)
  }
  return {
    status: result.status,
    signal: result.signal ?? null,
    error: result.error === undefined ? null : String(result.error.message ?? result.error),
    durationMs: Date.now() - started,
  }
}

function parseEvents(file) {
  if (!existsSync(file)) return { events: [], invalidLines: [] }
  const text = readFileSync(file, 'utf8')
  const events = []
  const invalidLines = []
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (line.trim() === '') continue
    try { events.push(JSON.parse(line)) } catch { invalidLines.push(index + 1) }
  }
  return { events, invalidLines }
}

function toolResultError(status) {
  return status !== undefined && status !== 'completed'
}

/** Summarize the root JSONL stream. Nested subagent calls are not in this stream. */
function summarizeEvents(events) {
  const toolCallCounts = {}
  const toolSequence = []
  const callTools = new Map()
  for (const event of events) {
    if (event.type !== 'tool_call') continue
    const name = String(event.tool)
    toolCallCounts[name] = (toolCallCounts[name] ?? 0) + 1
    toolSequence.push(name)
    if (event.callId !== undefined) callTools.set(event.callId, name)
  }
  const errorResults = []
  let unknownToolMentions = 0
  for (const event of events) {
    if (event.type !== 'tool_result') continue
    const text = String(event.result ?? '')
    if (text.includes('UNKNOWN_TOOL')) unknownToolMentions++
    if (toolResultError(event.status)) {
      errorResults.push({
        tool: callTools.get(event.callId) ?? null,
        callId: event.callId ?? null,
        status: event.status ?? null,
        excerpt: text.slice(0, 600),
      })
    }
  }
  const usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0, cacheReadTokens: 0 }
  let steps = 0
  for (const event of events) {
    if (event.type !== 'status' || event.phase !== 'step_end' || event.usage === undefined) continue
    steps++
    for (const key of Object.keys(usage)) usage[key] += Number(event.usage[key] ?? 0)
  }
  const final = [...events].reverse().find((event) => event.type === 'final')
  const lastStatus = [...events].reverse().find((event) => event.type === 'status')
  return {
    toolCallCounts,
    toolSequence,
    errorResults,
    unknownToolMentions,
    usage,
    steps,
    modelCompleted: final?.reason?.kind === 'completed',
    finalReason: final?.reason?.kind ?? lastStatus?.reason?.kind ?? null,
    finalText: typeof final?.text === 'string' ? final.text : '',
    sessionId: events.find((event) => event.type === 'session')?.sessionId ?? null,
  }
}

function parseReportDocument(id, text) {
  const clean = text.replace(/^\uFEFF/, '')
  if (!clean.startsWith('---')) throw new Error(`${id}: missing front matter`)
  const end = clean.indexOf('\n---', 3)
  if (end === -1) throw new Error(`${id}: unterminated front matter`)
  const front = parseYaml(clean.slice(3, end).trim())
  let body = clean.slice(end + 4)
  body = body.replace(/^\r?\n/, '')
  return { front, body }
}

/** Read the authoritative ledger output, including reports written by child agents. */
function readLedger(home) {
  const reportsDir = join(home, 'report-ledger', 'reports')
  if (!existsSync(reportsDir)) return []
  const reports = []
  for (const file of readdirSync(reportsDir).filter((name) => /^R-\d+\.md$/.test(name)).sort()) {
    const id = file.replace(/\.md$/, '')
    try {
      const { front, body } = parseReportDocument(id, readFileSync(join(reportsDir, file), 'utf8'))
      const routeFile = join(reportsDir, `${id}.route.jsonl`)
      const hops = existsSync(routeFile)
        ? readFileSync(routeFile, 'utf8').split(/\r?\n/).filter((line) => line.trim() !== '').flatMap((line) => {
          try { return [JSON.parse(line)] } catch { return [] }
        })
        : []
      reports.push({
        id,
        status: front.status ?? null,
        subject: front.subject ?? null,
        from: front.from ?? null,
        to: Array.isArray(front.to) ? front.to : [],
        cc: Array.isArray(front.cc) ? front.cc : [],
        authors: Array.isArray(front.authors) ? front.authors : [],
        hops: front.hops ?? null,
        reads: front.reads ?? null,
        actions: hops.map((hop) => hop.action),
        routeTargets: hops.filter((hop) => Array.isArray(hop.to)).map((hop) => ({ action: hop.action, to: hop.to })),
        bodyLength: body.length,
        bodyExcerpt: body.slice(0, 1200),
      })
    } catch (error) {
      reports.push({ id, parseError: String(error), status: null, to: [], actions: [] })
    }
  }
  return reports
}

/**
 * Read every persisted agent session through DSH's own JSONL backend.
 *
 * The root --json stream contains only the root agent's model steps and tool
 * calls. Child agents persist their own logs, so summing assistant/message
 * usage and tool/call events here gives all-agent cost and behavior. The
 * independent recipient created for S3 is setup, not part of that trial.
 */
async function readStoredSessions(home, excludedIds) {
  const sessionsRoot = join(home, 'sessions')
  if (!existsSync(sessionsRoot)) return { sessions: [], excluded: [], totals: emptyTotals() }
  const store = new JsonlSessionPersistence(new Context(), { root: sessionsRoot })
  const listed = await store.list()
  const sessions = []
  const excluded = []
  const totals = emptyTotals()
  for (const item of listed) {
    const header = item.header ?? {}
    const id = header.id ?? item.id
    const handle = await store.open(id, 'read')
    let events
    try { events = (await handle.read()).events } finally { await handle.close() }
    const toolCallCounts = {}
    let toolErrors = 0
    for (const event of events) {
      if (event.type === 'tool/call') {
        const name = String(event.data.name)
        toolCallCounts[name] = (toolCallCounts[name] ?? 0) + 1
      } else if (event.type === 'tool/result' && event.data?.message?.isError === true) {
        toolErrors++
      }
    }
    const usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0, cacheReadTokens: 0 }
    for (const event of events) {
      if (event.type !== 'assistant/message' || event.data?.usage === undefined) continue
      for (const key of Object.keys(usage)) usage[key] += Number(event.data.usage[key] ?? 0)
    }
    const record = {
      id: String(id),
      origin: header.origin ?? 'root',
      parentSession: header.parentSession ?? null,
      delegationDepth: header.delegationDepth ?? 0,
      events: events.length,
      usage,
      toolCallCounts,
      toolErrors,
    }
    if (excludedIds.has(String(id))) {
      excluded.push(record)
      continue
    }
    sessions.push(record)
    totals.toolErrors += toolErrors
    for (const key of Object.keys(totals.usage)) totals.usage[key] += usage[key]
    for (const [name, count] of Object.entries(toolCallCounts)) {
      totals.toolCallCounts[name] = (totals.toolCallCounts[name] ?? 0) + count
    }
  }
  return { sessions, excluded, totals }
}

function emptyTotals() {
  return {
    usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, cacheReadTokens: 0 },
    toolCallCounts: {},
    toolErrors: 0,
  }
}

function runOracle(oracle, workspace, logPath) {
  if (oracle === null) return { pass: null, status: null, output: '' }
  const script = join(ROOT, 'eval', 'oracles', oracle)
  const result = spawnSync(process.execPath, [script, workspace], {
    cwd: ROOT, encoding: 'utf8', timeout: 30000,
  })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  writeFileSync(logPath, `status=${String(result.status)}\n${output}`, 'utf8')
  return { pass: result.status === 0, status: result.status, output: output.trim().slice(0, 800) }
}

function hasTool(toolCallCounts, prefix) {
  return Object.entries(toolCallCounts).some(([name, count]) => name.startsWith(prefix) && count > 0)
}

function criteriaFor(sid, arm, summary, reports, targetSessionId) {
  const combined = summary
  const taskTools = hasTool(combined.toolCallCounts, 'team_task_')
  const subagentCalls = (combined.toolCallCounts.subagent ?? 0) + (combined.toolCallCounts.subagent_fork ?? 0)
  const lifecycle = (report) => ['authored', 'contributed', 'closed'].every((action) => report?.actions.includes(action))
  const readLifecycle = (report) => lifecycle(report) && report?.actions.includes('read')
  if (sid === 'S1') {
    return { nativeTeamToolsUsed: taskTools, subagentCalls, zeroLedgerReports: reports.length === 0, reportCount: reports.length }
  }
  if (sid === 'S2') {
    return {
      nativeTeamToolsUsed: taskTools,
      subagentCalls,
      exactlyOneReport: reports.length === 1,
      reportClosed: reports.length === 1 && reports[0].status === 'closed',
      reportCount: reports.length,
    }
  }
  if (sid === 'S3') {
    const target = targetSessionId
    const handoff = reports.some((report) => report.to.includes(target)
      || report.routeTargets.some((hop) => hop.to.includes(target)))
    return { targetSessionId: target, handoffCreated: handoff, reportCount: reports.length }
  }
  if (sid === 'S4') {
    return { subagentCalls, subagentUsed: subagentCalls > 0, unnecessaryLedger: reports.length > 0, reportCount: reports.length }
  }
  if (sid === 'S5') {
    return {
      exactlyOneReport: reports.length === 1,
      reportClosed: reports.length === 1 && reports[0].status === 'closed',
      basicLifecycleReadContributeClose: reports.length === 1 && readLifecycle(reports[0]),
      reportCount: reports.length,
    }
  }
  throw new Error(`no criteria for ${sid}`)
}

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms))
const campaignStarted = Date.now()
let executed = 0
let skipped = 0

for (const sid of requested) {
  const scenario = SCENARIOS[sid]
  for (const armId of scenario.arms) {
    const arm = ARMS[armId]
    const template = join(roots.templates, arm.plugin)
    if (!existsSync(join(template, 'package.json'))) {
      throw new Error(`profile template missing for ${arm.plugin}: ${template}`)
    }
    for (let rep = 1; rep <= reps; rep++) {
      const repLabel = `rep-${String(rep).padStart(2, '0')}`
      const runDir = join(roots.runs, sid, armId, repLabel)
      if (!force && existsSync(join(runDir, 'run.json'))) {
        skipped++
        console.log(`SKIP ${sid}/${armId}/${repLabel} (run.json already exists)`)
        continue
      }
      rmSync(runDir, { recursive: true, force: true })
      mkdirSync(runDir, { recursive: true })
      const home = join(runDir, 'home')
      const profileDir = join(home, 'profiles', 'ev')
      const workspace = join(runDir, 'workspace')
      mkdirSync(dirname(profileDir), { recursive: true })
      cpSync(template, profileDir, { recursive: true })
      writeProfilePatch(profileDir, arm)
      copyFileSync(CREDENTIALS, join(home, '.credentials.yaml'))
      cpSync(join(ROOT, 'eval', 'fixtures', scenario.fixture), workspace, { recursive: true })

      const meta = {
        version: 1,
        campaign,
        scenario: sid,
        scenarioTitle: scenario.title,
        arm: armId,
        armLabel: arm.label,
        rep,
        startedAt: new Date().toISOString(),
        dshVersion: '0.3.0-rc.5',
        model: { provider: 'minimax-cn', model: 'DeepSeek-Flash', reasoningEffort: 'high' },
        timeoutMs,
        finished: false,
      }
      console.log(`START ${sid}/${armId}/${repLabel} ${scenario.title} [${arm.label}]`)
      try {
        let targetSessionId = null
        if (scenario.needsTarget === true) {
          const target = runHeadless({
            home, workspace, prompt: scenario.targetPrompt,
            stdoutPath: join(runDir, 'target-setup.jsonl'),
            stderrPath: join(runDir, 'target-setup.stderr.txt'),
          })
          const targetEvents = parseEvents(join(runDir, 'target-setup.jsonl')).events
          const targetSummary = summarizeEvents(targetEvents)
          targetSessionId = targetSummary.sessionId
          meta.targetSetup = {
            exitStatus: target.status,
            error: target.error,
            sessionId: targetSessionId,
            modelCompleted: targetSummary.modelCompleted,
          }
          if (targetSessionId === null) throw new Error('target setup produced no session id')
        }
        const prompt = scenario.prompt(targetSessionId)
        writeFileSync(join(runDir, 'prompt.txt'), prompt, 'utf8')
        meta.promptSha256 = createHash('sha256').update(prompt).digest('hex')
        meta.promptChars = prompt.length
        const result = runHeadless({
          home, workspace, prompt,
          stdoutPath: join(runDir, 'root.jsonl'),
          stderrPath: join(runDir, 'stderr.txt'),
        })
        meta.result = result
        meta.exitStatus = result.status
        meta.error = result.error
        const parsed = parseEvents(join(runDir, 'root.jsonl'))
        meta.invalidJsonLines = parsed.invalidLines
        const summary = summarizeEvents(parsed.events)
        if (summary.finalText !== '') writeFileSync(join(runDir, 'final.txt'), summary.finalText, 'utf8')
        meta.summary = summary
        const stored = await readStoredSessions(home, new Set(targetSessionId === null ? [] : [targetSessionId]))
        meta.storedSessions = stored
        const allAgentToolCounts = stored.totals.toolCallCounts
        const oracle = runOracle(scenario.oracle, workspace, join(runDir, 'oracle.log'))
        meta.oraclePass = oracle.pass
        meta.oracleOutput = oracle.output
        const reports = readLedger(home)
        meta.reports = reports
        const exitOk = result.status === 0
        meta.modelCompleted = summary.modelCompleted
        const taskOk = sid === 'S3' ? false : oracle.pass === true && exitOk && summary.modelCompleted
        meta.criteria = criteriaFor(sid, arm, { ...summary, toolCallCounts: allAgentToolCounts }, reports, targetSessionId)
        meta.taskSuccess = sid === 'S3'
          ? exitOk && summary.modelCompleted && meta.criteria.handoffCreated
          : taskOk
      } catch (error) {
        meta.error = String(error?.stack ?? error)
        meta.taskSuccess = false
      } finally {
        // Never keep a copy of the user's credentials in raw run evidence.
        rmSync(join(home, '.credentials.yaml'), { force: true })
        meta.finished = true
        meta.finishedAt = new Date().toISOString()
        meta.durationMs = Date.parse(meta.finishedAt) - Date.parse(meta.startedAt)
        writeFileSync(join(runDir, 'run.json'), `${JSON.stringify(meta, null, 2)}\n`, 'utf8')
      }
      executed++
      const c = meta.criteria ?? {}
      console.log(`DONE  ${sid}/${armId}/${repLabel} exit=${meta.exitStatus} model=${meta.modelCompleted} oracle=${meta.oraclePass} reports=${meta.reports?.length ?? '?'} tokens(root/all)=${meta.summary?.usage?.totalTokens ?? '?'}/${meta.storedSessions?.totals?.usage?.totalTokens ?? '?'} dur=${Math.round((meta.durationMs ?? 0) / 1000)}s ${JSON.stringify(c)}`)
      await sleep(250)
    }
  }
}

console.log(`Campaign ${campaign}: executed ${executed}, skipped ${skipped}, elapsed ${Math.round((Date.now() - campaignStarted) / 1000)}s`)
