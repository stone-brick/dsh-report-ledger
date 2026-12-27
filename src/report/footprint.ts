/**
 * Deployment footprint: how much of the report surface this profile pays for
 * by default.
 *
 * This is deliberately a deployment setting, not a per-tree Team setting.
 * Agent Teams changes which coordination tool a session should reach for; it
 * does not change which definitions the host has registered in a plugin scope.
 * `occasional` is the explicit low-frequency alternative for deployments that
 * do not want to enable Agent Teams at all.
 *
 * @module dsh-report-ledger/report/footprint
 */

/** Supported deployment footprints. */
export const FOOTPRINTS = ['full', 'occasional'] as const

/** The deployment footprint selected by the plugin row. */
export type Footprint = (typeof FOOTPRINTS)[number]

/**
 * The only model tools registered by `occasional`.
 *
 * These cover the complete basic hand-off loop: author a report, read it,
 * append to it, acknowledge it, send it to another session, find the report or
 * its recipient again, and close it. `peer_list` is read-only discovery; peer
 * creation and wake-up stay in `full`. Advanced lifecycle tools stay in `full`
 * too; the on-disk ledger and the browser views are unchanged by this selection.
 */
export const OCCASIONAL_TOOLS = [
  'report_author',
  'report_contribute',
  'report_send',
  'report_read',
  'report_list',
  'report_ack',
  'report_close',
  'peer_list',
] as const

/**
 * Validate the configured footprint and any combination that cannot be honoured.
 * @param value - the plugin row's `footprint` value.
 * @param worktreeEnabled - whether the ledger's git checkout feature is on.
 * @returns the resolved footprint (`full` when omitted).
 * @throws when the value is unknown, or `occasional` is combined with worktrees.
 */
export function resolveFootprint(value: unknown, worktreeEnabled = false): Footprint {
  if (value === undefined) return 'full'
  if (value !== 'full' && value !== 'occasional') {
    throw new Error('report-ledger: footprint must be "full" or "occasional"')
  }
  if (value === 'occasional' && worktreeEnabled) {
    throw new Error(
      'report-ledger: footprint "occasional" does not provide the worktree tools; '
      + 'set footprint: full or turn off worktree.enabled',
    )
  }
  return value
}
