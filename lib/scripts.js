/**
 * dsh-hone — script ledger（手写脚本收集）.
 *
 * 收集「手写 py 干活场景」这个能力实体：从 pwsh 里真正跑起来的 .py（记
 * runs）和 `python -c` 代码（按指纹聚合）。只写没跑的 .py 不算干活场景，
 * 因此不在这里占一条；覆盖度评估的输入是实际执行过的手写 py 工作。
 * 攒到上限时自动淘汰最旧的一次性条目，保留已重复的候选；不注入，只统计
 * + 提示。
 *
 * **不存脚本全文**：账本每轮快照都要被读一次（统计条数），全文入库会让这个
 * 只读统计的代价随脚本体积一起膨胀。存 `excerpt`（前 300 字）足够认出「这是
 * 哪个脚本 / 哪段 inline 代码」，真要看全文直接读原文件——而账本是路径索引，
 * 本来就该指向文件。
 *
 * Entry: {path?, kind?, key?, cwd, size, hash?, excerpt, firstSeen, lastSeen, runs?, lastRun?, lastCommand?}
 *   path 缺省 = inline python 场景（`python -c <code>`），key 是代码指纹。
 *   旧格式（含 content 全文）在 read() 时惰性迁移，不丢已有数据。
 *
 * @module dsh-hone/scripts
 */

import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { clip, readJsonl, withLock, writeJsonl } from './store.js'

const EXCERPT_MAX = 300

/** Bound the ledger: hot candidates survive, oldest one-off work is evicted. */
function trimEntries(entries, limit, hotMin) {
  if (!Number.isFinite(limit) || entries.length <= limit) return entries
  const hot = entries.filter((entry) => (entry.runs ?? 0) >= hotMin)
  const room = Math.max(0, limit - hot.length)
  const others = entries
    .filter((entry) => (entry.runs ?? 0) < hotMin)
    .sort((a, b) => String(a.lastSeen ?? '').localeCompare(String(b.lastSeen ?? '')))
  const drop = new Set(others.slice(0, Math.max(0, others.length - room)))
  return entries.filter((entry) => !drop.has(entry))
}

/** Canonical key for matching a script path (relative paths use the entry's cwd). */
export function pathKey(path, cwd) {
  try {
    return resolve(cwd || process.cwd(), String(path ?? '')).toLowerCase()
  } catch {
    return String(path ?? '').toLowerCase()
  }
}

/** The script ledger (one entry per script path, latest content wins). */
export class ScriptStore {
  /**
   * @param {string} dir - the hone dir.
   * @param {{limit?: number, hotMin?: number}} [options]
   */
  constructor(dir, { limit = Infinity, hotMin = 5 } = {}) {
    this.file = join(dir, 'SCRIPTS.jsonl')
    this.limit = limit
    this.hotMin = Math.max(1, hotMin)
  }

  /**
   * All entries. Old entries that still carry the full `content` are migrated
   * on read (content → excerpt) so an existing ledger shrinks on next write.
   * @returns {Array<object>}
   */
  read() {
    return readJsonl(this.file).map((row) => {
      if (row.content === undefined) return row
      const { content, ...rest } = row
      return {
        ...rest,
        size: rest.size ?? String(content).length,
        excerpt: rest.excerpt ?? clip(content, EXCERPT_MAX),
      }
    })
  }

  /**
   * Record one script write, aggregated by path: the same path refreshes
   * excerpt/lastSeen; a new path starts a fresh entry.
   * @param {{path: string, cwd?: string, content?: string}} write
   * @returns {{ok: boolean, count: number}}
   */
  record({ path, cwd, content }) {
    const filePath = String(path ?? '').trim()
    if (!filePath) return { ok: false, count: this.read().length }
    const text = String(content ?? '')
    const now = new Date().toISOString()
    const hash = createHash('sha1').update(text).digest('hex').slice(0, 12)
    try {
      return withLock(dirname(this.file), () => {
        const entries = this.read()
        const key = pathKey(filePath, cwd)
        const hit = entries.find((entry) => entry.path !== undefined && pathKey(entry.path, entry.cwd ?? cwd) === key)
        if (hit) {
          hit.cwd = cwd ?? hit.cwd
          hit.size = text.length
          hit.hash = hash
          hit.excerpt = clip(text, EXCERPT_MAX)
          hit.lastSeen = now
        } else {
          entries.push({
            path: filePath,
            cwd: cwd ?? null,
            size: text.length,
            hash,
            excerpt: clip(text, EXCERPT_MAX),
            runs: 0,
            firstSeen: now,
            lastSeen: now,
          })
        }
        const kept = trimEntries(entries, this.limit, this.hotMin)
        writeJsonl(this.file, kept)
        return { ok: true, count: kept.length }
      }, { timeoutMs: 500 })
    } catch (error) {
      console.warn('[dsh-hone] script ledger dropped one record:', error?.message ?? error)
      return { ok: false, count: this.read().length }
    }
  }

  /**
   * Record one actual execution of a hand-written py script.
   *
   * 覆盖度评估的输入是「脚本真的干了活」，不是「脚本被写出来」：同一个
   * 脚本可能写过多次，但重复被跑才是该工具化的信号。按 path 聚合，记
   * runs / lastRun；文件不存在也按命令里的路径记（脚本可能刚被删）。
   * @param {{path: string, cwd?: string, command?: string}} run
   * @returns {{ok: boolean, count: number}}
   */
  recordRun({ path, cwd, command }) {
    const filePath = String(path ?? '').trim()
    if (!filePath) return { ok: false, count: this.read().length }
    const now = new Date().toISOString()
    let text = ''
    try { text = readFileSync(filePath, 'utf8') } catch { /* 文件已删/不可读：只记命令 */ }
    const hash = text === '' ? undefined : createHash('sha1').update(text).digest('hex').slice(0, 12)
    const key = pathKey(filePath, cwd)
    try {
      return withLock(dirname(this.file), () => {
        const entries = this.read()
        const hit = entries.find((entry) => entry.path !== undefined && pathKey(entry.path, entry.cwd ?? cwd) === key)
        if (hit) {
          hit.runs = (hit.runs ?? 0) + 1
          hit.lastRun = now
          hit.lastSeen = now
          hit.lastCommand = clip(command ?? '', 400)
          if (cwd) hit.cwd = cwd
          if (text !== '') {
            hit.size = text.length
            hit.hash = hash
            hit.excerpt = clip(text, EXCERPT_MAX)
          }
        } else {
          entries.push({
            path: filePath,
            cwd: cwd ?? null,
            size: text.length,
            ...(hash === undefined ? {} : { hash }),
            excerpt: clip(text !== '' ? text : (command ?? ''), EXCERPT_MAX),
            runs: 1,
            lastRun: now,
            lastCommand: clip(command ?? '', 400),
            firstSeen: now,
            lastSeen: now,
          })
        }
        const kept = trimEntries(entries, this.limit, this.hotMin)
        writeJsonl(this.file, kept)
        return { ok: true, count: kept.length }
      }, { timeoutMs: 500 })
    } catch (error) {
      console.warn('[dsh-hone] script ledger dropped one run:', error?.message ?? error)
      return { ok: false, count: this.read().length }
    }
  }

  /**
   * Record one inline python work scenario (`python -c <code>`).
   *
   * 手写 py 不只是 .py 文件：大量一次性分析是 `python -c "..."` 直接跑的。
   * 按代码指纹聚合，记 runs / lastRun；与脚本条目共用一本账，评估覆盖度时
   * 才能看到「全部手写 py 场景」。
   * @param {{code: string, cwd?: string, command?: string}} run
   * @returns {{ok: boolean, count: number}}
   */
  recordInline({ code, cwd, command }) {
    const text = String(code ?? '').trim()
    if (text === '') return { ok: false, count: this.read().length }
    const now = new Date().toISOString()
    const key = createHash('sha1').update(text).digest('hex').slice(0, 12)
    try {
      return withLock(dirname(this.file), () => {
        const entries = this.read()
        const hit = entries.find((entry) => entry.kind === 'inline' && entry.key === key)
        if (hit) {
          hit.runs = (hit.runs ?? 0) + 1
          hit.lastRun = now
          hit.lastSeen = now
          hit.lastCommand = clip(command ?? '', 400)
          if (cwd) hit.cwd = cwd
        } else {
          entries.push({
            kind: 'inline',
            key,
            cwd: cwd ?? null,
            size: text.length,
            excerpt: clip(text, EXCERPT_MAX),
            runs: 1,
            lastRun: now,
            lastCommand: clip(command ?? '', 400),
            firstSeen: now,
            lastSeen: now,
          })
        }
        const kept = trimEntries(entries, this.limit, this.hotMin)
        writeJsonl(this.file, kept)
        return { ok: true, count: kept.length }
      }, { timeoutMs: 500 })
    } catch (error) {
      console.warn('[dsh-hone] script ledger dropped one inline run:', error?.message ?? error)
      return { ok: false, count: this.read().length }
    }
  }

  /**
   * Entries, filtered by path/cwd/excerpt substring, newest first.
   * @param {{filter?: string}} [opts]
   * @returns {Array<object>}
   */
  list({ filter } = {}) {
    let rows = this.read()
    const q = String(filter ?? '').trim().toLowerCase()
    if (q) {
      rows = rows.filter((entry) => `${entry.path ?? ''} ${entry.cwd ?? ''} ${entry.excerpt ?? ''} ${entry.lastCommand ?? ''}`.toLowerCase().includes(q))
    }
    return rows.sort((a, b) => String(b.lastSeen ?? '').localeCompare(String(a.lastSeen ?? '')))
  }

  /** Total entries. */
  count() {
    return this.read().length
  }

  /** Apply the ledger budget now (startup/cleanup). Hot candidates are kept. */
  trim() {
    try {
      return withLock(dirname(this.file), () => {
        const entries = this.read()
        const kept = trimEntries(entries, this.limit, this.hotMin)
        const removed = entries.length - kept.length
        if (removed > 0) writeJsonl(this.file, kept)
        return { ok: true, removed, remaining: kept.length }
      }, { timeoutMs: 2000 })
    } catch (error) {
      console.warn('[dsh-hone] script ledger trim skipped:', error?.message ?? error)
      return { ok: false, removed: 0, remaining: this.count() }
    }
  }

  /** Entries ordered by run count (most-run first), filtered like list(). */
  byRuns({ filter } = {}) {
    return this.list({ filter }).sort((a, b) => (
      (b.runs ?? 0) - (a.runs ?? 0) || String(b.lastSeen ?? '').localeCompare(String(a.lastSeen ?? ''))
    ))
  }

  /** Scripts executed at least `min` times (toolification candidates). */
  hot({ min = 5, limit = 3 } = {}) {
    return this.byRuns()
      .filter((entry) => (entry.runs ?? 0) >= min)
      .slice(0, limit)
  }

  /** Number of scripts executed at least `min` times. */
  hotCount({ min = 5 } = {}) {
    return this.read().filter((entry) => (entry.runs ?? 0) >= min).length
  }

  /**
   * Remove exactly one work item's ledger row (used when its candidate is
   * retired by a user decision). Does not use substring matching.
   * @param {'script'|'inline'} kind
   * @param {string} key - canonical path key for scripts, code hash for inline.
   */
  removeIdentity(kind, key) {
    try {
      return withLock(dirname(this.file), () => {
        const entries = this.read()
        const kept = entries.filter((entry) => {
          if (kind === 'inline') return !(entry.kind === 'inline' && entry.key === key)
          if (entry.path === undefined) return true
          return pathKey(entry.path, entry.cwd) !== key
        })
        const removed = entries.length - kept.length
        if (removed > 0) writeJsonl(this.file, kept)
        return { ok: true, removed, remaining: kept.length }
      }, { timeoutMs: 2000 })
    } catch (error) {
      console.warn('[dsh-hone] script ledger identity remove skipped:', error?.message ?? error)
      return { ok: false, removed: 0, remaining: this.count() }
    }
  }

  /**
   * Clean the ledger.
   *
   * Delete by path/excerpt/command substring. Ghost cleanup is automatic via
   * {@link ScriptStore.pruneMissing} at session start, so an empty match is
   * refused instead of silently clearing the whole ledger.
   *
   * @param {{match?: string}} [opts]
   * @returns {{ok: boolean, removed: number, remaining: number}}
   */
  forget({ match } = {}) {
    const q = String(match ?? '').trim().toLowerCase()
    if (!q) return { ok: false, removed: 0, remaining: this.count() }
    try {
      return withLock(dirname(this.file), () => {
        const entries = this.read()
        const kept = entries.filter((entry) => !`${entry.path ?? ''} ${entry.excerpt ?? ''} ${entry.lastCommand ?? ''}`.toLowerCase().includes(q))
        const removed = entries.length - kept.length
        if (removed > 0) writeJsonl(this.file, kept)
        return { ok: true, removed, remaining: kept.length }
      }, { timeoutMs: 2000 })
    } catch (error) {
      console.warn('[dsh-hone] script ledger forget skipped:', error?.message ?? error)
      return { ok: false, removed: 0, remaining: this.count() }
    }
  }

  /**
   * Drop never-run ledger rows whose on-disk .py file no longer exists. A
   * script that actually ran is evidence and is kept even if its temporary
   * file was later deleted. Inline rows are never pruned. Runs automatically
   * at session start; no AI call is needed for ghost cleanup.
   * @returns {{ok: boolean, removed: number, remaining: number}}
   */
  pruneMissing() {
    try {
      return withLock(dirname(this.file), () => {
        const entries = this.read()
        const kept = entries.filter((entry) => (
          entry.path === undefined
          || (entry.runs ?? 0) > 0
          || existsSync(String(entry.path))
        ))
        const removed = entries.length - kept.length
        if (removed > 0) writeJsonl(this.file, kept)
        return { ok: true, removed, remaining: kept.length }
      }, { timeoutMs: 2000 })
    } catch (error) {
      console.warn('[dsh-hone] script ledger prune skipped:', error?.message ?? error)
      return { ok: false, removed: 0, remaining: this.count() }
    }
  }

}
