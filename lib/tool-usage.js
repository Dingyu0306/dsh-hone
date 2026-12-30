/**
 * dsh-hone — per-tool usage ledger.
 *
 * One row per tool name. Calls create rows, and the live registered-tool
 * roster adds zero-use rows, so every registered tool has a usage count.
 * This is an on-demand accounting view, not an injected track: compare a
 * tool's fixed schema cost with how often it is actually used.
 *
 * Outcome buckets: ok (completed without a recorded failure/abort),
 * failed (protocol error or soft failure such as non-zero exit), aborted.
 *
 * @module dsh-hone/tool-usage
 */

import { dirname, join } from 'node:path'
import { readJsonl, withLock, writeJsonl } from './store.js'

const OUTCOMES = new Set(['ok', 'failed', 'aborted'])
const DAY_MS = 24 * 60 * 60 * 1000

function toolName(value) {
  return String(value ?? '').trim().slice(0, 120)
}

const TOOL_ALIASES = new Map([['run_py', 'python']])

function canonicalTool(value) {
  const name = toolName(value)
  return TOOL_ALIASES.get(name) ?? name
}

/** Fold legacy tool names into their current row without losing counts. */
function normalizedRows(rows) {
  const byTool = new Map()
  for (const row of rows) {
    const name = canonicalTool(row.tool)
    if (name === '') continue
    const existing = byTool.get(name)
    if (existing === undefined) {
      byTool.set(name, { ...row, tool: name })
      continue
    }
    for (const key of ['count', 'ok', 'failed', 'aborted']) {
      existing[key] = (existing[key] ?? 0) + (row[key] ?? 0)
    }
    if (row.firstSeen && (!existing.firstSeen || row.firstSeen < existing.firstSeen)) existing.firstSeen = row.firstSeen
    if (row.lastSeen && (!existing.lastSeen || row.lastSeen > existing.lastSeen)) existing.lastSeen = row.lastSeen
    if (row.registeredAt && (!existing.registeredAt || row.registeredAt < existing.registeredAt)) existing.registeredAt = row.registeredAt
    existing.available = existing.available === true || row.available === true
  }
  return [...byTool.values()]
}

export class ToolUsageStore {
  /** @param {string} dir - the hone dir. */
  constructor(dir) {
    this.file = join(dir, 'TOOL_USAGE.jsonl')
  }

  /** All rows, in file order. */
  read() {
    return normalizedRows(readJsonl(this.file))
  }

  /**
   * Record one completed tool call. Rows aggregate by the exact tool name.
   * @param {{tool: string, outcome?: 'ok'|'failed'|'aborted'}} call
   * @returns {{ok: boolean, count: number}}
   */
  record({ tool, outcome = 'ok' } = {}) {
    const name = canonicalTool(tool)
    if (name === '') return { ok: false, count: 0 }
    const bucket = OUTCOMES.has(outcome) ? outcome : 'ok'
    try {
      return withLock(dirname(this.file), () => {
        const rows = normalizedRows(readJsonl(this.file))
        let hit = rows.find((row) => row.tool === name)
        const now = new Date().toISOString()
        if (hit === undefined) {
          hit = { tool: name, count: 0, ok: 0, failed: 0, aborted: 0, firstSeen: now, lastSeen: now, registeredAt: now, available: true }
          rows.push(hit)
        }
        if (!hit.registeredAt) hit.registeredAt = hit.firstSeen ?? now
        hit.available = true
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
   * Merge the complete registered-tool roster. A newly seen tool gets a zero
   * row; a tool absent from this snapshot is kept in history but marked
   * unavailable so it cannot be mistaken for a current retirement candidate.
   * @param {Iterable<string>} names - the complete current roster.
   * @returns {{ok: boolean, added: number}}
   */
  observe(names) {
    const seen = new Set()
    for (const item of names ?? []) {
      const name = canonicalTool(item)
      if (name !== '') seen.add(name)
    }
    if (seen.size === 0) return { ok: false, added: 0 }
    try {
      return withLock(dirname(this.file), () => {
        const rows = normalizedRows(readJsonl(this.file))
        const now = new Date().toISOString()
        let added = 0
        let changed = false
        for (const name of seen) {
          let hit = rows.find((row) => row.tool === name)
          if (hit === undefined) {
            rows.push({
              tool: name, count: 0, ok: 0, failed: 0, aborted: 0,
              firstSeen: now, lastSeen: null, registeredAt: now, available: true,
            })
            added += 1
            changed = true
            continue
          }
          if (!hit.registeredAt) {
            hit.registeredAt = hit.firstSeen ?? now
            changed = true
          }
          if (hit.available !== true) {
            hit.available = true
            changed = true
          }
        }
        for (const row of rows) {
          if (!seen.has(row.tool) && row.available !== false) {
            row.available = false
            changed = true
          }
        }
        if (changed) writeJsonl(this.file, rows)
        return { ok: true, added }
      }, { timeoutMs: 500 })
    } catch (error) {
      console.warn('[dsh-hone] tool roster skipped:', error?.message ?? error)
      return { ok: false, added: 0 }
    }
  }

  /**
   * Registered tools worth reviewing for removal from the tool surface.
   *
   * `mounted` is the live tool face of the agent being evaluated. When it is
   * supplied, only tools in that face can be candidates: a tool observed in
   * another session/preset must not leak in through the persisted global
   * `available` flag. Without it, fall back to the historical ledger view.
   * @param {{maxCalls?: number, minAgeMs?: number, now?: number, mounted?: Iterable<string>}} [opts]
   * @returns {Array<object>} low-use rows, least-used first.
   */
  lowUse({ maxCalls = 1, minAgeMs = DAY_MS, now = Date.now(), mounted } = {}) {
    const face = mounted === undefined ? null : new Set(mounted)
    return this.read()
      .filter((row) => {
        if (face !== null) {
          if (!face.has(row.tool)) return false
        } else if (row.available !== true) return false
        if ((row.count ?? 0) > maxCalls) return false
        const since = Date.parse(row.registeredAt ?? row.firstSeen ?? '')
        return Number.isFinite(since) && now - since >= minAgeMs
      })
      .sort((a, b) => (a.count ?? 0) - (b.count ?? 0) || a.tool.localeCompare(b.tool))
  }

  /**
   * Rows for display: optional case-insensitive tool-name filter, most-used
   * first, then most-recently-used. With `mounted`, `available` reflects the
   * caller's live tool face rather than the last roster observed anywhere.
   * @param {{filter?: string, mounted?: Iterable<string>}} [opts]
   * @returns {Array<object>}
   */
  list({ filter, mounted } = {}) {
    const q = String(filter ?? '').trim().toLowerCase()
    const face = mounted === undefined ? null : new Set(mounted)
    const rows = (q === ''
      ? [...this.read()]
      : this.read().filter((row) => String(row.tool ?? '').toLowerCase().includes(q)))
      .map((row) => ({ ...row, available: face === null ? row.available : face.has(row.tool) }))
    return rows.sort((a, b) => (
      (b.count ?? 0) - (a.count ?? 0)
      || String(b.lastSeen ?? '').localeCompare(String(a.lastSeen ?? ''))
      || String(a.tool ?? '').localeCompare(String(b.tool ?? ''))
    ))
  }
}
