/**
 * dsh-hone — pwsh usage journal（手写 pwsh 调用流水）.
 *
 * 只记账，不判断相似性：每次 pwsh 调用原样记一条（命令截断保存）。
 * 流水按天分片（PWSH/YYYY-MM-DD.jsonl），默认不自动清理（retentionDays 0）：
 * 过了当天不会丢，只有 AI/用户显式 memory forget 才删；次日仍可 recall 回看、由 LLM 做语义归类；哪些调用其实是同一类工作、
 * 是否值得工具化，由 LLM 判断（memory recall target=pwsh → action=work）。
 *
 * Entry: {time, cwd, command}
 *
 * @module dsh-hone/pwsh
 */

import { mkdirSync, readdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { readJsonl, todayStamp, withLock, writeJsonl } from './store.js'

// Keep the complete command for read-all-pwsh / detail=full recall.
const COMMAND_MAX = 200000
const DAY_FILE = /^\d{4}-\d{2}-\d{2}\.jsonl$/

/** Keep command layout (newlines/here-strings) for detail=full. */
function clipCommand(text, max) {
  const body = String(text ?? '').trim()
  return body.length > max ? `${body.slice(0, max)}…` : body
}

/** Local calendar day shifted by `offset` days (negative = past). */
export function dayOffset(offset = 0, base = new Date()) {
  const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset)
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${mm}-${dd}`
}

/** Raw handwritten pwsh command journal, sharded by local day. */
export class PwshStore {
  /**
   * @param {string} dir - the hone dir.
   * @param {{retentionDays?: number}} [options] - 0 (default) = never auto-prune
   */
  constructor(dir, { retentionDays = 0 } = {}) {
    this.dir = join(dir, 'PWSH')
    // 默认 0 = 不自动清理：流水只由 AI/用户的 memory forget 显式删除。
    this.retentionDays = Number(retentionDays) > 0 ? Math.floor(Number(retentionDays)) : 0
  }

  /** Day shards present on disk, oldest first. */
  days() {
    try {
      return readdirSync(this.dir).filter((name) => DAY_FILE.test(name)).map((name) => name.slice(0, 10)).sort()
    } catch {
      return []
    }
  }

  fileOf(day) {
    return join(this.dir, `${day}.jsonl`)
  }

  /** Entries across retained day shards (optionally a since/until day range), oldest first. */
  read({ since, until } = {}) {
    const from = String(since ?? '').trim()
    const to = String(until ?? '').trim()
    const days = this.days().filter((day) => (from === '' || day >= from) && (to === '' || day <= to))
    const rows = []
    for (const day of days) {
      for (const row of readJsonl(this.fileOf(day))) {
        if (row !== null && typeof row === 'object' && typeof row.command === 'string') rows.push(row)
      }
    }
    return rows
  }

  /** Drop day shards older than the retention window (only when retentionDays > 0). Caller holds the lock. */
  pruneLocked() {
    if (this.retentionDays <= 0) return 0
    const cutoff = dayOffset(-(this.retentionDays - 1))
    let removed = 0
    for (const day of this.days()) {
      if (day >= cutoff) continue
      try {
        rmSync(this.fileOf(day), { force: true })
        removed += 1
      } catch { /* best effort */ }
    }
    return removed
  }

  /**
   * Append one raw command to today's shard.
   * @param {{command: string, cwd?: string}} run
   * @returns {{ok: boolean, count: number}}
   */
  record({ command, cwd }) {
    const text = String(command ?? '').trim()
    if (text === '') return { ok: false, count: this.read().length }
    const entry = { time: new Date().toISOString(), cwd: cwd ?? null, command: clipCommand(text, COMMAND_MAX) }
    try {
      return withLock(dirname(this.dir), () => {
        mkdirSync(this.dir, { recursive: true })
        const day = todayStamp()
        const file = this.fileOf(day)
        const rows = readJsonl(file)
        rows.push(entry)
        writeJsonl(file, rows)
        this.pruneLocked()
        return { ok: true, count: this.list().length }
      }, { timeoutMs: 500 })
    } catch (error) {
      console.warn('[dsh-hone] pwsh journal dropped one record:', error?.message ?? error)
      return { ok: false, count: this.read().length }
    }
  }

  /** Newest first, filtered by a plain substring; optional since/until day range. */
  list({ filter, since, until } = {}) {
    let rows = this.read({ since, until })
    const q = String(filter ?? '').trim().toLowerCase()
    if (q !== '') rows = rows.filter((entry) => `${entry.command ?? ''} ${entry.cwd ?? ''}`.toLowerCase().includes(q))
    return rows.reverse()
  }

  /** Total retained entries. */
  count() {
    return this.read().length
  }

  /** Today's entry count. */
  today() {
    return readJsonl(this.fileOf(todayStamp())).length
  }

  /** Prune old day shards now. */
  trim() {
    try {
      return withLock(dirname(this.dir), () => {
        const before = this.count()
        const shards = this.pruneLocked()
        const after = this.count()
        return { ok: true, removed: before - after, remaining: after, shards }
      }, { timeoutMs: 2000 })
    } catch (error) {
      console.warn('[dsh-hone] pwsh journal trim skipped:', error?.message ?? error)
      return { ok: false, removed: 0, remaining: this.count() }
    }
  }

  /** Remove rows whose command/cwd contains `match` (substring only) across retained shards. */
  forget(match) {
    const q = String(match ?? '').trim().toLowerCase()
    if (q === '') return { ok: false, removed: 0, remaining: this.count() }
    try {
      return withLock(dirname(this.dir), () => {
        let removed = 0
        for (const day of this.days()) {
          const file = this.fileOf(day)
          const rows = readJsonl(file)
          const kept = rows.filter((entry) => !`${entry.command ?? ''} ${entry.cwd ?? ''}`.toLowerCase().includes(q))
          if (kept.length !== rows.length) {
            removed += rows.length - kept.length
            if (kept.length > 0) writeJsonl(file, kept)
            else rmSync(file, { force: true })
          }
        }
        return { ok: true, removed, remaining: this.count() }
      }, { timeoutMs: 2000 })
    } catch (error) {
      console.warn('[dsh-hone] pwsh journal forget skipped:', error?.message ?? error)
      return { ok: false, removed: 0, remaining: this.count() }
    }
  }
}
