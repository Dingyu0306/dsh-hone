/**
 * dsh-hone — pwsh usage journal（手写 pwsh 调用流水）.
 *
 * 只记账，不判断相似性：每次 pwsh 调用原样追加一条（命令截断保存），超过上限
 * 淘汰最旧。哪些调用其实属于同一类工作、是否值得工具化，由 LLM 读原始样本后
 * 做语义判断（memory recall target=pwsh → action=work），程序不替它归类。
 *
 * Entry: {time, cwd, command}
 *
 * @module dsh-hone/pwsh
 */

import { dirname, join } from 'node:path'
import { clip, readJsonl, withLock, writeJsonl } from './store.js'

const COMMAND_MAX = 500

/** Raw handwritten pwsh command journal. */
export class PwshStore {
  /**
   * @param {string} dir - the hone dir.
   * @param {{limit?: number}} [options]
   */
  constructor(dir, { limit = Infinity } = {}) {
    this.file = join(dir, 'PWSH.jsonl')
    this.limit = limit
  }

  /** Entries as stored (oldest first); legacy shape rows without `command` are ignored. */
  read() {
    return readJsonl(this.file).filter((row) => row !== null && typeof row === 'object' && typeof row.command === 'string')
  }

  /**
   * Append one raw command; oldest entries fall off past the cap.
   * @param {{command: string, cwd?: string}} run
   * @returns {{ok: boolean, count: number}}
   */
  record({ command, cwd }) {
    const text = String(command ?? '').trim()
    if (text === '') return { ok: false, count: this.read().length }
    const entry = { time: new Date().toISOString(), cwd: cwd ?? null, command: clip(text, COMMAND_MAX) }
    try {
      return withLock(dirname(this.file), () => {
        const rows = this.read()
        rows.push(entry)
        const kept = Number.isFinite(this.limit) && this.limit > 0 ? rows.slice(-this.limit) : rows
        writeJsonl(this.file, kept)
        return { ok: true, count: kept.length }
      }, { timeoutMs: 500 })
    } catch (error) {
      console.warn('[dsh-hone] pwsh journal dropped one record:', error?.message ?? error)
      return { ok: false, count: this.read().length }
    }
  }

  /** Newest first, filtered by a plain substring (no similarity implied). */
  list({ filter } = {}) {
    let rows = this.read()
    const q = String(filter ?? '').trim().toLowerCase()
    if (q !== '') rows = rows.filter((entry) => `${entry.command ?? ''} ${entry.cwd ?? ''}`.toLowerCase().includes(q))
    return rows.reverse()
  }

  /** Total entries. */
  count() {
    return this.read().length
  }

  /** Apply the ledger budget now. */
  trim() {
    try {
      return withLock(dirname(this.file), () => {
        const rows = this.read()
        const kept = Number.isFinite(this.limit) && this.limit > 0 ? rows.slice(-this.limit) : rows
        const removed = rows.length - kept.length
        if (removed > 0) writeJsonl(this.file, kept)
        return { ok: true, removed, remaining: kept.length }
      }, { timeoutMs: 2000 })
    } catch (error) {
      console.warn('[dsh-hone] pwsh journal trim skipped:', error?.message ?? error)
      return { ok: false, removed: 0, remaining: this.count() }
    }
  }

  /** Remove rows whose command/cwd contains `match` (substring only). */
  forget(match) {
    const q = String(match ?? '').trim().toLowerCase()
    if (q === '') return { ok: false, removed: 0, remaining: this.count() }
    try {
      return withLock(dirname(this.file), () => {
        const rows = this.read()
        const kept = rows.filter((entry) => !`${entry.command ?? ''} ${entry.cwd ?? ''}`.toLowerCase().includes(q))
        const removed = rows.length - kept.length
        if (removed > 0) writeJsonl(this.file, kept)
        return { ok: true, removed, remaining: kept.length }
      }, { timeoutMs: 2000 })
    } catch (error) {
      console.warn('[dsh-hone] pwsh journal forget skipped:', error?.message ?? error)
      return { ok: false, removed: 0, remaining: this.count() }
    }
  }
}
