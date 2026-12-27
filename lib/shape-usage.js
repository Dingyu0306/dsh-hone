/**
 * dsh-hone — daily shape-usage counters（手写形状每日用量）.
 *
 * The shape ledgers (PWSH.jsonl / SCRIPTS.jsonl) are bounded working sets:
 * one-off entries are evicted past the cap, and inline python is keyed by an
 * exact code hash, so every bespoke run_py snippet stays at runs=1. Counting
 * calls per day keeps the real volume visible: "how many handwritten pwsh /
 * python shapes did we actually write today?".
 *
 * File: SHAPE_USAGE.json → { days: { 'YYYY-MM-DD': { py: n, pwsh: n } } }
 * Keeps the last 14 days. Not injected; read by attention conditions and by
 * `memory recall target=scripts|pwsh`.
 *
 * @module dsh-hone/shape-usage
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { todayStamp, withLock } from './store.js'

const KINDS = ['py', 'pwsh']
const KEEP_DAYS = 14

/** Per-day counters for handwritten shape usage. */
export class ShapeUsageStore {
  /** @param {string} dir - the hone dir. */
  constructor(dir) {
    this.dir = dir
  }

  /** Absolute path of SHAPE_USAGE.json. */
  get file() {
    return join(this.dir, 'SHAPE_USAGE.json')
  }

  /** Parsed counters; missing/corrupt file reads as empty. */
  read() {
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8'))
      if (parsed !== null && typeof parsed === 'object'
        && parsed.days !== null && typeof parsed.days === 'object') {
        return parsed
      }
    } catch {
      /* first run or unreadable: start empty */
    }
    return { days: {} }
  }

  /**
   * Count one recorded handwritten shape. Best-effort: a lock miss drops the
   * count instead of slowing the tool result.
   * @param {'py'|'pwsh'} kind
   * @returns {{ok: boolean, count: number}}
   */
  bump(kind) {
    const key = KINDS.includes(kind) ? kind : 'py'
    const day = todayStamp()
    try {
      return withLock(dirname(this.file), () => {
        const data = this.read()
        const row = data.days[day] ?? (data.days[day] = { py: 0, pwsh: 0 })
        row[key] = (Number(row[key]) || 0) + 1
        const days = Object.keys(data.days).sort()
        while (days.length > KEEP_DAYS) delete data.days[days.shift()]
        mkdirSync(dirname(this.file), { recursive: true })
        const tmp = `${this.file}.tmp.${process.pid}`
        writeFileSync(tmp, JSON.stringify(data))
        renameSync(tmp, this.file)
        return { ok: true, count: row[key] }
      }, { timeoutMs: 300 })
    } catch (error) {
      console.warn('[dsh-hone] shape usage dropped one count:', error?.message ?? error)
      return { ok: false, count: 0 }
    }
  }

  /** Today's count for one kind (0 when nothing recorded yet). */
  today(kind) {
    const key = KINDS.includes(kind) ? kind : 'py'
    const row = this.read().days[todayStamp()]
    return Number(row?.[key]) || 0
  }

  /** Sum of the last `days` calendar days (today included). */
  recent(kind, days = 7) {
    const key = KINDS.includes(kind) ? kind : 'py'
    const data = this.read()
    return Object.keys(data.days).sort().slice(-days)
      .reduce((sum, day) => sum + (Number(data.days[day]?.[key]) || 0), 0)
  }
}
