/**
 * dsh-hone — handwritten python usage journal（手写 py 调用流水）.
 *
 * 只记账，不判断相似性：每次真正执行过的手写 py（.py 文件或 python / python -c
 * 内联代码）原样记一条。按天分片（SCRIPTS/YYYY-MM-DD.jsonl），默认不自动清理——
 * 只有 AI/用户显式 memory forget 才删；当天没来得及分析，次日仍可 recall 回看；归类和「是否重复/值得工具化」由 LLM
 * 读原始样本后语义判断（memory recall target=scripts → action=work）。
 *
 * Entry: {time, cwd, kind: 'script', path, command}
 *      | {time, cwd, kind: 'inline', excerpt, size, command}
 *
 * @module dsh-hone/scripts
 */

import { mkdirSync, readdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { clip, readJsonl, todayStamp, withLock, writeJsonl } from './store.js'
import { dayOffset } from './pwsh.js'

// Full inline source is kept so read-all-script can return the whole code in one
// huge recall; only absurdly large payloads are capped.
const EXCERPT_MAX = 200000
const DAY_FILE = /^\d{4}-\d{2}-\d{2}\.jsonl$/

/** Keep source layout (newlines/indentation) for read-all-script. */
function clipCode(text, max) {
  const body = String(text ?? '').trim()
  return body.length > max ? `${body.slice(0, max)}…` : body
}

/** Raw handwritten-python journal, sharded by local day. */
export class ScriptStore {
  /**
   * @param {string} dir - the hone dir.
   * @param {{retentionDays?: number}} [options] - 0 (default) = never auto-prune
   */
  constructor(dir, { retentionDays = 0 } = {}) {
    this.dir = join(dir, 'SCRIPTS')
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

  /** Entries across retained shards (optionally a since/until day range), oldest first. */
  read({ since, until } = {}) {
    const from = String(since ?? '').trim()
    const to = String(until ?? '').trim()
    const days = this.days().filter((day) => (from === '' || day >= from) && (to === '' || day <= to))
    const rows = []
    for (const day of days) {
      for (const row of readJsonl(this.fileOf(day))) {
        if (row !== null && typeof row === 'object' && typeof row.time === 'string') rows.push(row)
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

  /** Append one entry to today's shard. */
  append(entry) {
    try {
      return withLock(dirname(this.dir), () => {
        mkdirSync(this.dir, { recursive: true })
        const file = this.fileOf(todayStamp())
        const rows = readJsonl(file)
        rows.push(entry)
        writeJsonl(file, rows)
        this.pruneLocked()
        return { ok: true, count: this.list().length }
      }, { timeoutMs: 500 })
    } catch (error) {
      console.warn('[dsh-hone] script journal dropped one record:', error?.message ?? error)
      return { ok: false, count: this.read().length }
    }
  }

  /**
   * Record one executed `.py` run.
   * @param {{path: string, cwd?: string, command?: string}} run
   */
  recordRun({ path, cwd, command }) {
    const file = String(path ?? '').trim()
    if (file === '') return { ok: false, count: this.read().length }
    return this.append({
      time: new Date().toISOString(),
      cwd: cwd ?? null,
      kind: 'script',
      path: file,
      command: clip(String(command ?? ''), 300),
    })
  }

  /**
   * Record one executed inline snippet (`python` code / `python -c`).
   * @param {{code: string, cwd?: string, command?: string}} run
   */
  recordInline({ code, cwd, command }) {
    const text = String(code ?? '').trim()
    if (text === '') return { ok: false, count: this.read().length }
    return this.append({
      time: new Date().toISOString(),
      cwd: cwd ?? null,
      kind: 'inline',
      excerpt: clipCode(text, EXCERPT_MAX),
      size: text.length,
      command: clip(String(command ?? ''), 300),
    })
  }

  /** Newest first, filtered by a plain substring; optional since/until day range. */
  list({ filter, since, until } = {}) {
    let rows = this.read({ since, until })
    const q = String(filter ?? '').trim().toLowerCase()
    if (q !== '') {
      rows = rows.filter((entry) => `${entry.path ?? ''} ${entry.cwd ?? ''} ${entry.excerpt ?? ''} ${entry.command ?? ''}`.toLowerCase().includes(q))
    }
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
      console.warn('[dsh-hone] script journal trim skipped:', error?.message ?? error)
      return { ok: false, removed: 0, remaining: this.count() }
    }
  }

  /** Day-shard journals are history: no file-existence pruning. */
  pruneMissing() {
    return { ok: true, removed: 0, remaining: this.count() }
  }

  /** Remove rows matching plain substrings across retained shards. */
  forget({ match } = {}) {
    const q = String(match ?? '').trim().toLowerCase()
    if (q === '') return { ok: false, removed: 0, remaining: this.count() }
    try {
      return withLock(dirname(this.dir), () => {
        let removed = 0
        for (const day of this.days()) {
          const file = this.fileOf(day)
          const rows = readJsonl(file)
          const kept = rows.filter((entry) => !`${entry.path ?? ''} ${entry.cwd ?? ''} ${entry.excerpt ?? ''} ${entry.command ?? ''}`.toLowerCase().includes(q))
          if (kept.length !== rows.length) {
            removed += rows.length - kept.length
            if (kept.length > 0) writeJsonl(file, kept)
            else rmSync(file, { force: true })
          }
        }
        return { ok: true, removed, remaining: this.count() }
      }, { timeoutMs: 2000 })
    } catch (error) {
      console.warn('[dsh-hone] script journal forget skipped:', error?.message ?? error)
      return { ok: false, removed: 0, remaining: this.count() }
    }
  }
}
