/**
 * dsh-hone — per-tool usage ledger.
 *
 * One row per tool name, refreshed after every tool result. This is an
 * on-demand accounting view, not an injected track: compare a tool's fixed
 * schema cost with how often it is actually used.
 *
 * Outcome buckets: ok (completed without a recorded failure/abort),
 * failed (protocol error or soft failure such as non-zero exit), aborted.
 *
 * @module dsh-hone/tool-usage
 */

import { dirname, join } from 'node:path'
import { readJsonl, withLock, writeJsonl } from './store.js'

const OUTCOMES = new Set(['ok', 'failed', 'aborted'])

export class ToolUsageStore {
  /** @param {string} dir - the hone dir. */
  constructor(dir) {
    this.file = join(dir, 'TOOL_USAGE.jsonl')
  }

  /** All rows, in file order. */
  read() {
    return readJsonl(this.file)
  }

  /**
   * Record one completed tool call. Rows aggregate by the exact tool name.
   * @param {{tool: string, outcome?: 'ok'|'failed'|'aborted'}} call
   * @returns {{ok: boolean, count: number}}
   */
  record({ tool, outcome = 'ok' } = {}) {
    const name = String(tool ?? '').trim().slice(0, 120)
    if (name === '') return { ok: false, count: 0 }
    const bucket = OUTCOMES.has(outcome) ? outcome : 'ok'
    try {
      return withLock(dirname(this.file), () => {
        const rows = readJsonl(this.file)
        let hit = rows.find((row) => row.tool === name)
        const now = new Date().toISOString()
        if (hit === undefined) {
          hit = { tool: name, count: 0, ok: 0, failed: 0, aborted: 0, firstSeen: now, lastSeen: now }
          rows.push(hit)
        }
        hit.count = (hit.count ?? 0) + 1
        hit[bucket] = (hit[bucket] ?? 0) + 1
        hit.lastSeen = now
        if (!hit.firstSeen) hit.firstSeen = now
        writeJsonl(this.file, rows)
        return { ok: true, count: hit.count }
      }, { timeoutMs: 500 })
    } catch (error) {
      // A statistics write must never slow down or fail the tool result.
      console.warn('[dsh-hone] tool usage ledger dropped one record:', error?.message ?? error)
      return { ok: false, count: 0 }
    }
  }

  /**
   * Rows for display: optional case-insensitive tool-name filter, most-used
   * first, then most-recently-used.
   * @param {{filter?: string}} [opts]
   * @returns {Array<object>}
   */
  list({ filter } = {}) {
    const q = String(filter ?? '').trim().toLowerCase()
    const rows = q === ''
      ? [...this.read()]
      : this.read().filter((row) => String(row.tool ?? '').toLowerCase().includes(q))
    return rows.sort((a, b) => (
      (b.count ?? 0) - (a.count ?? 0)
      || String(b.lastSeen ?? '').localeCompare(String(a.lastSeen ?? ''))
      || String(a.tool ?? '').localeCompare(String(b.tool ?? ''))
    ))
  }
}
