#!/usr/bin/env node
// Turn raw run.json evidence into a compact, auditable markdown/JSON summary.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
function option(name, fallback) {
  const at = argv.indexOf(`--${name}`)
  if (at === -1) return fallback
  const value = argv[at + 1]
  if (value === undefined || value.startsWith('--')) throw new Error(`--${name} needs a value`)
  return value
}
const campaigns = option('campaigns', 'pilot').split(',').map((value) => value.trim()).filter(Boolean)
const outPath = option('out', join(ROOT, 'eval', 'reports', `${campaigns.join('+')}.md`))
const runsRoot = join(ROOT, 'eval', 'runs')

const records = []
for (const campaign of campaigns) {
  const campaignDir = join(runsRoot, campaign)
  if (!existsSync(campaignDir)) throw new Error(`campaign not found: ${campaignDir}`)
  for (const sid of ['S1', 'S2', 'S3', 'S4', 'S5']) {
    for (const arm of ['A', 'B', 'C', 'D']) {
      for (let rep = 1; rep <= 99; rep++) {
        const file = join(campaignDir, sid, arm, `rep-${String(rep).padStart(2, '0')}`, 'run.json')
        if (!existsSync(file)) continue
        const record = JSON.parse(readFileSync(file, 'utf8'))
        record.runDir = dirname(file)
        records.push({ campaign, ...record })
      }
    }
  }
}
if (records.length === 0) throw new Error('no run.json files found')

const num = (value) => typeof value === 'number' && Number.isFinite(value) ? value : 0
function median(values) {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle]
}
function rangeText(values) {
  if (values.length === 0) return '—'
  const med = median(values)
  const min = Math.min(...values)
  const max = Math.max(...values)
  return min === max ? `${med}` : `${med} [${min}–${max}]`
}
function sumToolCounts(record) {
  return record.storedSessions?.totals?.toolCallCounts ?? record.summary?.toolCallCounts ?? {}
}
function toolTotal(record, predicate) {
  return Object.entries(sumToolCounts(record)).filter(([name]) => predicate(name)).reduce((sum, [, count]) => sum + count, 0)
}
function usage(record, scope) {
  return scope === 'root'
    ? record.summary?.usage ?? {}
    : record.storedSessions?.totals?.usage ?? {}
}
function isSuccess(record) {
  return record.taskSuccess === true
}
function reportCount(record) {
  return record.reports?.length ?? 0
}
function firstStepUsage(record) {
  const file = join(record.runDir, 'root.jsonl')
  if (!existsSync(file)) return {}
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (line.trim() === '') continue
    const event = JSON.parse(line)
    if (event.type === 'status' && event.phase === 'step_end' && event.usage !== undefined) return event.usage
  }
  return {}
}
function denom(recordsForGroup) {
  return recordsForGroup.length
}
function countIf(recordsForGroup, predicate) {
  return recordsForGroup.filter(predicate).length
}

const groups = new Map()
for (const record of records) {
  const key = `${record.campaign}|${record.scenario}|${record.arm}`
  if (!groups.has(key)) groups.set(key, [])
  groups.get(key).push(record)
}
const rows = [...groups.entries()].map(([key, list]) => {
  const [groupCampaign, sid, arm] = key.split('|')
  list.sort((a, b) => a.rep - b.rep)
  const crit = new Map()
  for (const record of list) {
    const c = record.criteria ?? {}
    const presentKeys = sid === 'S1' ? ['nativeTeamToolsUsed', 'zeroLedgerReports']
      : sid === 'S2' ? ['nativeTeamToolsUsed', 'exactlyOneReport', 'reportClosed']
        : sid === 'S3' ? ['handoffCreated']
          : sid === 'S4' ? ['subagentUsed', 'unnecessaryLedger']
            : ['exactlyOneReport', 'reportClosed', 'basicLifecycleReadContributeClose']
    for (const name of presentKeys) {
      if (!crit.has(name)) crit.set(name, 0)
      if (c[name] === true) crit.set(name, crit.get(name) + 1)
    }
  }
  return {
    key, campaign: groupCampaign, sid, arm, armLabel: list[0].armLabel, title: list[0].scenarioTitle,
    n: list.length,
    completed: countIf(list, (r) => r.modelCompleted === true),
    oracle: list.some((r) => r.oraclePass !== null && r.oraclePass !== undefined)
      ? `${countIf(list, (r) => r.oraclePass === true)}/${list.filter((r) => r.oraclePass !== null && r.oraclePass !== undefined).length}`
      : 'n/a',
    success: countIf(list, isSuccess),
    receipts: countIf(list, (r) => r.receiptCheck?.pass === true),
    reportCounts: list.map(reportCount),
    reports: list.map((r) => reportCount(r)),
    criteria: Object.fromEntries(crit),
    root: {
      input: list.map((r) => num(usage(r, 'root').inputTokens)),
      output: list.map((r) => num(usage(r, 'root').outputTokens)),
      cache: list.map((r) => num(usage(r, 'root').cacheReadTokens)),
      total: list.map((r) => num(usage(r, 'root').totalTokens)),
    },
    all: {
      input: list.map((r) => num(usage(r, 'all').inputTokens)),
      output: list.map((r) => num(usage(r, 'all').outputTokens)),
      cache: list.map((r) => num(usage(r, 'all').cacheReadTokens)),
      total: list.map((r) => num(usage(r, 'all').totalTokens)),
    },
    firstStepTotal: list.map((r) => num(firstStepUsage(r).totalTokens)),
    duration: list.map((r) => Math.round(num(r.durationMs) / 1000)),
    reportCalls: list.map((r) => toolTotal(r, (n) => n.startsWith('report_'))),
    peerCalls: list.map((r) => toolTotal(r, (n) => n.startsWith('peer_'))),
    nativeTaskCalls: list.map((r) => toolTotal(r, (n) => n.startsWith('team_task_'))),
    subagentCalls: list.map((r) => toolTotal(r, (n) => n === 'subagent' || n === 'subagent_fork')),
    childSessions: list.map((r) => (r.storedSessions?.sessions ?? []).filter((s) => s.origin === 'subagent').length),
    toolErrors: list.map((r) => num(r.storedSessions?.totals?.toolErrors)),
    unknownTool: list.map((r) => num(r.summary?.unknownToolMentions)),
  }
})

const lines = []
lines.push(`# 真实模型评估汇总：${campaigns.join(', ')}`)
lines.push('')
lines.push('原始证据为各 run 目录的 `run.json`、`root.jsonl`、`final.txt`、`oracle.log`、`home/report-ledger/` 与会话日志。下表数值均为原始 trial；成本是 DSH 报的 token 字段总和，不是供应商账单。')
lines.push('')
lines.push('## 分组结果')
lines.push('')
lines.push('| 场景 | 组 | N | 模型完成 | oracle 通过 | 任务成功 | 每 trial 汇报数 | 根首步 total tokens | 根 total tokens 中位[范围] | 全树 total tokens 中位[范围] | 秒 中位[范围] |')
lines.push('|---|---|---:|---:|---:|---:|---|---|---|---|---|')
for (const row of rows) {
  lines.push(`| ${row.sid} ${row.title} | ${row.arm} ${row.armLabel} | ${row.n} | ${row.completed}/${row.n} | ${row.oracle} | ${row.success}/${row.n} | ${row.reportCounts.join(', ')} | ${rangeText(row.firstStepTotal)} | ${rangeText(row.root.total)} | ${rangeText(row.all.total)} | ${rangeText(row.duration)} |`)
}
const receiptRows = rows.filter((row) => row.sid === 'S3' && records.some((r) => r.scenario === 'S3' && r.arm === row.arm && r.receiptCheck))
if (receiptRows.length > 0) {
  lines.push('')
  lines.push('## S3 独立收件人回执复核')
  lines.push('')
  lines.push('发送阶段只证明汇报被写给目标根；随后在同一隔离 home 恢复目标会话 B，要求它读取并回执。')
  lines.push('')
  lines.push('| 组 | 收件人复核通过 | 回执后汇报状态 | route 动作 | 复核额外耗时中位[范围] 秒 |')
  lines.push('|---|---:|---|---|---|')
  for (const row of receiptRows) {
    const list = records.filter((r) => r.campaign === row.campaign && r.scenario === 'S3' && r.arm === row.arm && r.receiptCheck)
    const statuses = [...new Set(list.map((r) => r.receiptCheck.reportStatus))].join(', ')
    const actions = [...new Set(list.map((r) => r.receiptCheck.reportActions.join('→')))]
    lines.push(`| ${row.arm} ${row.armLabel} | ${row.receipts}/${row.n} | ${statuses} | ${actions.join(' ; ')} | ${rangeText(list.map((r) => Math.round(num(r.receiptCheck.durationMs) / 1000)))} |`)
  }
}
lines.push('')
lines.push('## 行为与成本明细')
lines.push('')
lines.push('| 场景/组 | 行为判据命中 / N | report_* 调用（每 trial） | peer_* 调用 | team_task_* 调用 | subagent 调用 | 子代理会话数 | 工具错误合计 | 根 input / output / cache | 全树 input / output / cache |')
lines.push('|---|---|---|---|---|---|---|---|---|---|')
for (const row of rows) {
  const crit = Object.entries(row.criteria).map(([name, count]) => `${name}=${count}/${row.n}`).join('; ')
  const sum = (values) => values.reduce((a, b) => a + b, 0)
  lines.push(`| ${row.sid}/${row.arm} | ${crit} | ${row.reportCalls.join(', ')} (Σ${sum(row.reportCalls)}) | ${sum(row.peerCalls)} | ${row.nativeTaskCalls.join(', ')} (Σ${sum(row.nativeTaskCalls)}) | ${row.subagentCalls.join(', ')} (Σ${sum(row.subagentCalls)}) | ${row.childSessions.join(', ')} | ${sum(row.toolErrors)} | ${sum(row.root.input)} / ${sum(row.root.output)} / ${sum(row.root.cache)} | ${sum(row.all.input)} / ${sum(row.all.output)} / ${sum(row.all.cache)} |`)
}
lines.push('')
lines.push('## Trial 明细')
lines.push('')
lines.push('| campaign | 场景 | 组 | rep | exit | 模型完成 | oracle | 任务成功 | 汇报数 | report_* | team_task_* | subagent | 根 tokens | 全树 tokens | 秒 | 工具错误 | 判据 |')
lines.push('|---|---|---|---:|---:|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|')
for (const r of records.sort((a, b) => `${a.campaign}/${a.scenario}/${a.arm}/${a.rep}`.localeCompare(`${b.campaign}/${b.scenario}/${b.arm}/${b.rep}`))) {
  const crit = Object.entries(r.criteria ?? {}).map(([k, v]) => `${k}=${String(v)}`).join('; ')
  lines.push(`| ${r.campaign} | ${r.scenario} | ${r.arm} | ${r.rep} | ${String(r.exitStatus)} | ${String(r.modelCompleted)} | ${String(r.oraclePass)} | ${String(r.taskSuccess)} | ${reportCount(r)} | ${toolTotal(r, (n) => n.startsWith('report_'))} | ${toolTotal(r, (n) => n.startsWith('team_task_'))} | ${toolTotal(r, (n) => n === 'subagent' || n === 'subagent_fork')} | ${num(usage(r, 'root').totalTokens)} | ${num(usage(r, 'all').totalTokens)} | ${Math.round(num(r.durationMs) / 1000)} | ${num(r.storedSessions?.totals?.toolErrors)} | ${crit.replaceAll('|', '/')} |`)
}
lines.push('')
lines.push('## 异常与说明')
lines.push('')
const anomalies = []
for (const r of records) {
  if (r.error) anomalies.push(`${r.campaign}/${r.scenario}/${r.arm}/rep-${r.rep}: meta.error=${String(r.error).slice(0, 220)}`)
  if (r.exitStatus !== 0) anomalies.push(`${r.campaign}/${r.scenario}/${r.arm}/rep-${r.rep}: exit=${String(r.exitStatus)} timeout/signal error=${String(r.result?.error)}`)
  if (r.summary?.errorResults?.length > 0) anomalies.push(`${r.campaign}/${r.scenario}/${r.arm}/rep-${r.rep}: ${r.summary.errorResults.length} root tool error(s): ${r.summary.errorResults.map((e) => `${e.tool}:${e.status}`).join(', ')}`)
  if (num(r.summary?.unknownToolMentions) > 0) anomalies.push(`${r.campaign}/${r.scenario}/${r.arm}/rep-${r.rep}: UNKNOWN_TOOL mentioned ${r.summary.unknownToolMentions} time(s)`)
}
if (anomalies.length === 0) lines.push('- 没有非零退出、超时、工具错误或 UNKNOWN_TOOL 记录。')
else for (const value of anomalies) lines.push(`- ${value}`)
lines.push('- `root` tokens 来自根 `--json` 的 step_end usage；`全树` tokens 来自所有持久化会话（根加子代理）的 `assistant/message` usage，S3 的接收方预备会话已排除。')
lines.push('- `根首步 total tokens` 是根第一个模型步骤报告的总量（含缓存读）；供应商前缀缓存会跨调用命中，单看首步的 cacheRead/input 比例不能直接当成固定提示词大小。固定提示词大小以确定性字符数和工具 schema 为准。')
lines.push('- `taskSuccess`：S1/S2/S4/S5 = oracle 通过且根回合正常完成；S3 = 根回合正常完成且存在发给目标独立根会话的账本汇报。行为判据是独立的，不并入 taskSuccess。')
lines.push('- `reportCount` 是账本磁盘上的实际新汇报数（包含子代理写入）；`report_*` 等工具调用来自全部持久化会话的 `tool/call` 事件。')

const markdown = `${lines.join('\n')}\n`
mkdirSync(dirname(outPath), { recursive: true })
writeFileSync(outPath, markdown, 'utf8')
writeFileSync(outPath.replace(/\.md$/, '.json'), `${JSON.stringify({ campaigns, groups: rows, records }, null, 2)}\n`, 'utf8')
console.log(`wrote ${outPath} (${records.length} trials, ${rows.length} groups)`)
for (const row of rows) {
  console.log(`${row.sid}/${row.arm}: n=${row.n} success=${row.success}/${row.n} reports=${row.reports.join(',')} rootTokens=${row.root.total.join(',')} allTokens=${row.all.total.join(',')} ${JSON.stringify(row.criteria)}`)
}
