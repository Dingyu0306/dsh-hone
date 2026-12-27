/**
 * dsh-hone — handwritten python usage journal（手写 py 调用流水）.
 *
 * 只记账，不判断相似性：每次真正执行过的手写 py（.py 文件或 run_py / python -c
 * 内联代码）原样追加一条，超过上限淘汰最旧。哪些脚本/片段其实是同一类工作、
 * 是否值得沉淀成工具，由 LLM 读原始样本后语义判断（recall target=scripts →
 * action=work），程序不做指纹归类也不数「重复次数」。
 *
 * Entry: {time, cwd, kind: 'script', path, command}
 *      | {time, cwd, kind: 'inline', excerpt, size, command}
 *
 * @module dsh-hone/scripts
 */

import { dirname, join } from 'node:path'
import { clip, readJsonl, withLock, writeJsonl } from './store.js'

const EXCERPT_MAX = 300

/** Raw handwritten-python journal. */
export class ScriptStore {
  /**
   * @param {string} dir - the hone dir.
   * @param {{limit?: number}} [options]
   */
  constructor(dir, { limit = Infinity } = {}) {
    this.file = join(dir, 'SCRIPTS.jsonl')
    this.limit = limit
  }

  /** Entries as stored (oldest first); legacy aggregated rows are ignored. */
  read() {
    return readJsonl(this.file).filter((row) => row !== null && typeof row === 'object' && typeof row.time === 'string')
  }

  /** Append one journal entry and apply the cap. */
  append(entry) {
    try {
      return withLock(dirname(this.file), () => {
        const rows = this.read()
        rows.push(entry)
        const kept = Number.isFinite(this.limit) && this.limit > 0 ? rows.slice(-this.limit) : rows
        writeJsonl(this.file, kept)
        return { ok: true, count: kept.length }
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
      command: clip(String(command ?? ''), 400),
    })
  }

  /**
   * Record one executed inline snippet (`run_py` code / `python -c`).
   * @param {{code: string, cwd?: string, command?: string}} run
   */
  recordInline({ code, cwd, command }) {
    const text = String(code ?? '').trim()
    if (text === '') return { ok: false, count: this.read().length }
    return this.append({
      time: new Date().toISOString(),
      cwd: cwd ?? null,
      kind: 'inline',
      excerpt: clip(text, EXCERPT_MAX),
      size: text.length,
      command: clip(String(command ?? ''), 400),
    })
  }

  /** Newest first, filtered by a plain substring. */
  list({ filter } = {}) {
    let rows = this.read()
    const q = String(filter ?? '').trim().toLowerCase()
    if (q !== '') {
      rows = rows.filter((entry) => `${entry.path ?? ''} ${entry.cwd ?? ''} ${entry.excerpt ?? ''} ${entry.command ?? ''}`.toLowerCase().includes(q))
    }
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
      console.warn('[dsh-hone] script journal trim skipped:', error?.message ?? error)
      return { ok: false, removed: 0, remaining: this.count() }
    }
  }

  /** Journal rows are historical evidence: no file-existence pruning. */
  pruneMissing() {
    return { ok: true, removed: 0, remaining: this.count() }
  }

  /** Remove rows matching plain substrings. */
  forget({ match } = {}) {
    const q = String(match ?? '').trim().toLowerCase()
    if (q === '') return { ok: false, removed: 0, remaining: this.count() }
    try {
      return withLock(dirname(this.file), () => {
        const rows = this.read()
        const kept = rows.filter((entry) => !`${entry.path ?? ''} ${entry.cwd ?? ''} ${entry.excerpt ?? ''} ${entry.command ?? ''}`.toLowerCase().includes(q))
        const removed = rows.length - kept.length
        if (removed > 0) writeJsonl(this.file, kept)
        return { ok: true, removed, remaining: kept.length }
      }, { timeoutMs: 2000 })
    } catch (error) {
      console.warn('[dsh-hone] script journal forget skipped:', error?.message ?? error)
      return { ok: false, removed: 0, remaining: this.count() }
    }
  }
}
