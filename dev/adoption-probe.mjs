#!/usr/bin/env node
/**
 * Adoption probe — what an agent actually called, read from DSH's own session logs.
 *
 * The ledger records what was written; this reads what was *chosen*. Each session
 * log has one `tool/call` event per call and one `system/message` per step, so the
 * two questions that matter are answerable without a model in the loop:
 *
 *  - did the session ever call a `report_*` / `peer_*` tool at all;
 *  - what was its FIRST tool call (the single strongest signal for tool choice),
 *    and did the ledger appear before the native delegation tools or after them.
 *
 * It also reads the prompt marker, so a change to `src/report/guidance.ts` can be
 * told apart from a change in behaviour: `new` means the session was assembled
 * with the decision-rule protocol, `old` means it ran the capability catalogue.
 *
 * Usage:
 *   node dev/adoption-probe.mjs                 # every session under $DSH_HOME
 *   node dev/adoption-probe.mjs --since 2026-11-23T17:00
 *   node dev/adoption-probe.mjs --json
 *
 * `--since` filters on a session's LAST activity, not its creation: a resumed
 * session was created long before the cohort it took part in.
 *
 * Session logs are multi-frame zstd: Node's `zstdDecompressSync` stops after the
 * first frame, which is why a naive read sees exactly one event (the header).
 * Frames are split on the zstd magic instead.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
const REPORT_TOOLS = /^(report|peer)_/
const DELEGATION_TOOLS = new Set(['subagent', 'subagent_fork'])

/** Every persisted session log under one root, newest last. */
function discover(root) {
  const files = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.name.endsWith('.zstd')) files.push(path)
    }
  }
  walk(root)
  return files
}

/** All events of one log, across every frame. */
function events(file) {
  const raw = readFileSync(file)
  const out = []
  for (let at = 0; at < raw.length;) {
    const next = raw.indexOf(MAGIC, at + 1)
    let frame
    try {
      frame = zstdDecompressSync(raw.subarray(at, next < 0 ? raw.length : next))
    } catch {
      at = next < 0 ? raw.length : next
      continue
    }
    for (const line of frame.toString('utf8').split('\n')) {
      if (line === '') continue
      try {
        out.push(JSON.parse(line))
      } catch {
        // A half-written trailing line during a live session: skip it.
      }
    }
    at = next < 0 ? raw.length : next
  }
  return out
}

/** The text of the first user message, trimmed for a table cell. */
function firstUser(list) {
  for (const event of list) {
    if (event.type !== 'user/message') continue
    const content = event.data?.content
    if (!Array.isArray(content)) continue
    const text = content.filter((part) => part?.type === 'text').map((part) => part.text).join(' ')
    if (text !== '') return text.replace(/\s+/g, ' ').slice(0, 70)
  }
  return ''
}

/**
 * Which protocol the session was assembled with, from its LAST system prompt.
 *
 * A resumed session keeps the prompt stored in its history (`request/context` says
 * `systemPromptUpdate: in-history`), so a session created before a prompt change
 * still reports `old` after a restart. That is the reason this reads the last
 * system message and not the first: the marker is what assigns a session to a
 * cohort, and it is more truthful than the creation date.
 */
function promptOf(list) {
  let marker = 'none'
  for (const event of list) {
    if (event.type !== 'system/message') continue
    const content = event.data?.message?.content
    if (!Array.isArray(content)) continue
    const text = content.filter((part) => part?.type === 'text').map((part) => part.text).join('\n')
    if (!text.includes('dsh-report-ledger')) continue
    if (text.includes('## 什么时候用')) marker = 'new'
    else if (text.includes('- report_author ——')) marker = 'old'
    else marker = 'other'
  }
  return marker
}

const argv = process.argv.slice(2)
const asJson = argv.includes('--json')
const sinceAt = argv.indexOf('--since')
const since = sinceAt >= 0 ? new Date(argv[sinceAt + 1]).getTime() : 0
const root = argv.includes('--root') ? argv[argv.indexOf('--root') + 1] : join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'sessions')

const rows = []
for (const file of discover(root)) {
  const list = events(file)
  const header = list.find((event) => event.type === 'session')
  if (!header) continue
  // Activity, not creation: a resumed session is created long before it takes part
  // in a cohort.
  const lastAt = list.reduce((at, event) => (typeof event.time === 'number' && event.time > at ? event.time : at), 0)
  if (lastAt < since) continue
  const calls = list.filter((event) => event.type === 'tool/call').map((event) => event.data?.name).filter((name) => typeof name === 'string')
  const report = calls.filter((name) => REPORT_TOOLS.test(name)).length
  const delegation = calls.filter((name) => DELEGATION_TOOLS.has(name)).length
  const firstReport = calls.findIndex((name) => REPORT_TOOLS.test(name))
  const firstDelegation = calls.findIndex((name) => DELEGATION_TOOLS.has(name))
  rows.push({
    created: new Date(header.createdAt).toISOString().slice(0, 16).replace('T', ' '),
    last: lastAt === 0 ? '' : new Date(lastAt).toISOString().slice(0, 16).replace('T', ' '),
    id: header.id.slice(0, 17),
    depth: header.delegationDepth ?? 0,
    seeded: header.isSeeded === true,
    prompt: promptOf(list),
    calls: calls.length,
    report,
    delegation,
    ledgerBeforeDelegation: firstReport >= 0 && (firstDelegation < 0 || firstReport < firstDelegation),
    firstTool: calls[0] ?? '',
    firstUser: firstUser(list),
  })
}

if (asJson) {
  console.log(JSON.stringify(rows, null, 2))
} else {
  const header = ['created', 'last', 'id', 'd', 'seed', 'prompt', 'calls', 'report', 'deleg', 'firstTool']
  console.log(header.join('\t'))
  for (const row of rows) {
    console.log([row.created, row.last, row.id, row.depth, row.seeded ? 'y' : '', row.prompt, row.calls, row.report, row.delegation, row.firstTool].join('\t'))
  }
  const tally = (pick) => rows.filter(pick).length
  console.log('')
  console.log(`sessions: ${rows.length}`)
  console.log(`  with ledger calls: ${tally((row) => row.report > 0)}`)
  console.log(`  with delegation calls: ${tally((row) => row.delegation > 0)}`)
  console.log(`  ledger before delegation: ${tally((row) => row.ledgerBeforeDelegation)}`)
  for (const prompt of ['new', 'old', 'other', 'none']) {
    const cohort = rows.filter((row) => row.prompt === prompt)
    if (cohort.length === 0) continue
    const used = cohort.filter((row) => row.report > 0).length
    console.log(`  prompt=${prompt}: ${cohort.length} sessions, ${used} used the ledger (${((used / cohort.length) * 100).toFixed(0)}%)`)
  }
}
