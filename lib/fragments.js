/**
 * dsh-hone — fragment pool.
 *
 * Append-only JSONL: one fragment per line, written only by the program
 * (tool schema), read only by the program (counting, listing). NEVER injected
 * into context — the snapshot only surfaces "candidates" (tags with enough
 * entries).
 *
 * Entry: {time, cwd, tag, kind, phenomenon, condition}
 *   kind ∈ {knowledge, experience, method} — the fragment's development
 *   direction (knowledge→doc, experience→skill, method→tool), fixed at write
 *   time so accumulation can carry it through to placement.
 * @module dsh-hone/fragments
 */

import { dirname } from 'node:path'
import { randomBytes } from 'node:crypto'
import { readJsonl, withLock, writeJsonl } from './store.js'

const FRAGMENT_ID = /^f-[0-9a-f]{8}$/

/** Whether a value is a stable fragment id (not a 1-based display position). */
export function isFragmentId(value) {
  return FRAGMENT_ID.test(String(value ?? ''))
}

/**
 * Parse one fragment reference: `#12` / `12` = current pool position,
 * `f-1a2b3c4d` = stable id.
 * @returns {{kind: 'index'|'id', value: number|string}|null}
 */
export function parseFragmentRef(raw) {
  const text = String(raw ?? '').trim()
  if (/^#?\d+$/.test(text)) {
    const value = Number(text.replace(/^#/, ''))
    return Number.isSafeInteger(value) && value > 0 ? { kind: 'index', value } : null
  }
  return isFragmentId(text) ? { kind: 'id', value: text } : null
}

/** Unique 8-hex stable id with an `f-` prefix (never confused with #N). */
function newId(entries) {
  const used = new Set(entries.map((entry) => entry.id))
  let id
  do { id = `f-${randomBytes(4).toString('hex')}` } while (used.has(id))
  return id
}

/** cwd visibility rule for pool reads and listing. */
export function visibleIn(entry, cwd) {
  // 不带 cwd = 全局视角，不过滤（归纳/归档是跨项目的）；带 cwd = 全局碎片 + 该项目碎片。
  if (cwd == null) return true
  return !entry.cwd || entry.cwd === cwd
}

/** The fragment pool (FRAGMENTS.jsonl beside FRAGMENTS-expired.jsonl). */
export class FragmentPool {
  /**
   * @param {string} file - the pool file path.
   */
  constructor(file) {
    this.file = file
    this.expiredFile = file.replace(/\.jsonl$/, '-expired.jsonl')
    try {
      this.ensureIds()
    } catch (error) {
      // A broken storage directory must not prevent the plugin from loading;
      // the affected operation will report its own failure later.
      console.warn('[dsh-hone] fragment id migration skipped:', error?.message ?? error)
    }
  }

  /**
   * One-time additive migration: old entries have no id. Assign one in place;
   * keep existing valid ids and never touch their content.
   */
  ensureIds() {
    return withLock(dirname(this.file), () => {
      const entries = this.read()
      const used = new Set()
      let changed = 0
      for (const entry of entries) {
        if (!isFragmentId(entry.id) || used.has(entry.id)) {
          entry.id = newId(entries)
          changed += 1
        }
        used.add(entry.id)
      }
      if (changed > 0) writeJsonl(this.file, entries)
      return { ok: true, changed, count: entries.length }
    })
  }

  /**
   * 碎片 TTL：孤立太久又没被归纳的碎片自动移出池子。
   *
   * 池子滚到 150+ 条时，「待归纳」这条提示就永远挂着、永远没有信息量——而
   * 里面很多是几周前就没再复现过一次性的观察。过期不是删除：挪进
   * FRAGMENTS-expired.jsonl，留作痕迹，需要时能捞回来。
   * @param {number} maxAgeDays - 0/非正数 = 不清理。
   * @param {number} [nowMs]
   * @returns {{ok: boolean, moved: number}}
   */
  expire(maxAgeDays, nowMs = Date.now()) {
    if (!Number.isFinite(maxAgeDays) || maxAgeDays <= 0) return { ok: true, moved: 0 }
    const cutoff = nowMs - maxAgeDays * 24 * 60 * 60 * 1000
    return withLock(dirname(this.file), () => {
      const entries = this.read()
      const kept = []
      const expired = []
      for (const entry of entries) {
        const lastActive = entry.lastRecalledAt ?? entry.time
        const at = Date.parse(String(lastActive ?? ''))
        if (Number.isFinite(at) && at < cutoff) expired.push({ ...entry, expiredAt: new Date(nowMs).toISOString() })
        else kept.push(entry)
      }
      if (expired.length === 0) return { ok: true, moved: 0 }
      writeJsonl(this.file, kept)
      writeJsonl(this.expiredFile, [...readJsonl(this.expiredFile), ...expired])
      return { ok: true, moved: expired.length }
    })
  }

  /** All entries (no filter). */
  read() {
    return readJsonl(this.file)
  }

  /**
   * Append one fragment. The program stamps `time`; cwd may be null.
   * `kind` is the fragment's development direction, fixed at write time.
   * @param {{phenomenon: string, condition: string, tag: string, kind?: string, cwd?: string|null}} fragment
   * @returns {{ok: boolean, count: number}}
   */
  append({ phenomenon, condition, tag, kind, cwd, ttlDays }) {
    return withLock(dirname(this.file), () => {
      // 写碎片时顺带做一次 TTL 清理：低频、池子小，不需要单独的后台任务。
      this.expire(ttlDays ?? 0)
      const entries = this.read()
      const entry = {
        id: newId(entries),
        time: new Date().toISOString(),
        cwd: cwd ?? null,
        tag: String(tag).trim(),
        kind: String(kind ?? '').trim() || null,
        phenomenon: String(phenomenon).trim(),
        condition: String(condition).trim(),
      }
      entries.push(entry)
      writeJsonl(this.file, entries)
      return { ok: true, id: entry.id, count: entries.filter((e) => e.tag === entry.tag && visibleIn(e, cwd)).length }
    })
  }

  /**
   * Rewrite one fragment in place by its 1-based pool position. The position
   * is from one recall batch; deleting an earlier entry shifts later positions.
   * `cwd` is preserved; `time` is refreshed because the content is new.
   * No TTL cleanup runs here: expiring rows would move the target position.
   * @param {number} index - 1-based pool position.
   * @param {{phenomenon: string, condition: string, tag: string, kind?: string}} fragment
   * @returns {{ok: boolean, updated: number}}
   */
  updateByIndex(index, { phenomenon, condition, tag, kind }) {
    if (!Number.isInteger(index) || index <= 0) return { ok: false, updated: 0 }
    return withLock(dirname(this.file), () => {
      const entries = this.read()
      const at = index - 1
      if (at >= entries.length) return { ok: false, updated: 0 }
      entries[at] = {
        ...entries[at],
        id: entries[at].id || newId(entries),
        time: new Date().toISOString(),
        tag: String(tag).trim(),
        kind: String(kind ?? '').trim() || null,
        phenomenon: String(phenomenon).trim(),
        condition: String(condition).trim(),
      }
      writeJsonl(this.file, entries)
      return { ok: true, updated: 1 }
    })
  }

  /**
   * Rewrite one fragment by its stable id. The id and cwd survive the rewrite;
   * `time` is refreshed because the content is new.
   * @param {string} id - stable f-xxxxxxxx id.
   */
  updateById(id, { phenomenon, condition, tag, kind }) {
    if (!isFragmentId(id)) return { ok: false, updated: 0 }
    return withLock(dirname(this.file), () => {
      const entries = this.read()
      const at = entries.findIndex((entry) => entry.id === id)
      if (at < 0) return { ok: false, updated: 0 }
      entries[at] = {
        ...entries[at],
        time: new Date().toISOString(),
        tag: String(tag).trim(),
        kind: String(kind ?? '').trim() || null,
        phenomenon: String(phenomenon).trim(),
        condition: String(condition).trim(),
      }
      writeJsonl(this.file, entries)
      return { ok: true, updated: 1 }
    })
  }

  /**
   * Visible fragments, optionally filtered by tag.
   * @param {{tag?: string, cwd?: string}} [opts]
   * @returns {Array<{index: number, entry: object}>} index is the pool's
   *   1-based position (stable while the pool is append-only).
   */
  list({ tag, cwd } = {}) {
    return this.read()
      .map((entry, i) => ({ entry, index: i + 1 }))
      .filter(({ entry }) => visibleIn(entry, cwd) && (tag === undefined || entry.tag === tag))
  }

  /**
   * Record that these fragments were returned by a live recall. Only the
   * displayed page is counted (not the whole pool), so the count means
   * “shown on demand”, not “valuable”.
   * @param {string[]} ids - stable fragment ids.
   * @param {number} [nowMs]
   * @returns {{ok: boolean, updated: number}}
   */
  noteRecalls(ids, nowMs = Date.now()) {
    const wanted = new Set(Array.isArray(ids) ? ids.filter((id) => isFragmentId(id)) : [])
    if (wanted.size === 0) return { ok: true, updated: 0 }
    try {
      return withLock(dirname(this.file), () => {
        const entries = this.read()
        const now = new Date(nowMs).toISOString()
        let updated = 0
        for (const entry of entries) {
          if (!wanted.has(entry.id)) continue
          entry.recallCount = (entry.recallCount ?? 0) + 1
          entry.lastRecalledAt = now
          updated += 1
        }
        if (updated > 0) writeJsonl(this.file, entries)
        return { ok: true, updated }
      })
    } catch (error) {
      console.warn('[dsh-hone] fragment recall usage skipped:', error?.message ?? error)
      return { ok: false, updated: 0 }
    }
  }

  /**
   * Delete all visible entries of one tag (no archive kept).
   * @param {string} tag
   * @param {{cwd?: string}} [opts]
   * @returns {{ok: boolean, moved: number}}
   */
  removeByTag(tag, { cwd } = {}) {
    return withLock(dirname(this.file), () => {
      const entries = this.read()
      const kept = []
      let moved = 0
      for (const entry of entries) {
        if (entry.tag === tag && visibleIn(entry, cwd)) moved += 1
        else kept.push(entry)
      }
      if (moved === 0) return { ok: true, moved: 0 }
      writeJsonl(this.file, kept)
      return { ok: true, moved }
    })
  }

  /**
   * Delete fragments by their 1-based pool position (no archive kept).
   *
   * 归纳是跨 tag 的语义归并：一次 `induct`（不带 tag）返回全池碎片后，AI 可能
   * 把分属 5 个 tag 的碎片合成同一条判据。按 tag 删除要求连调 5 次，序号一次
   * 到位才是与「读取」对齐的协议。序号来自同一批次 list() 的位置，删除后池子
   * 会重排，所以调用方必须在读完的同一批次里用这些序号。
   * @param {number[]} indices - 1-based pool positions.
   * @returns {{ok: boolean, moved: number}}
   */
  removeByIndices(indices) {
    const wanted = new Set(indices)
    if (wanted.size === 0) return { ok: false, moved: 0 }
    return withLock(dirname(this.file), () => {
      const entries = this.read()
      const kept = []
      let moved = 0
      entries.forEach((entry, i) => {
        if (wanted.has(i + 1)) moved += 1
        else kept.push(entry)
      })
      if (moved === 0) return { ok: true, moved: 0 }
      writeJsonl(this.file, kept)
      return { ok: true, moved }
    })
  }

  /**
   * Delete fragments by stable ids or mixed parsed references.
   * @param {Array<{kind: 'id'|'index', value: string|number}>} refs
   * @returns {{ok: boolean, moved: number}}
   */
  removeByRefs(refs) {
    if (!Array.isArray(refs) || refs.length === 0) return { ok: false, moved: 0 }
    const ids = new Set(refs.filter((ref) => ref.kind === 'id').map((ref) => ref.value))
    const indices = new Set(refs.filter((ref) => ref.kind === 'index').map((ref) => ref.value))
    return withLock(dirname(this.file), () => {
      const entries = this.read()
      const kept = []
      let moved = 0
      entries.forEach((entry, i) => {
        if (ids.has(entry.id) || indices.has(i + 1)) moved += 1
        else kept.push(entry)
      })
      if (moved === 0) return { ok: true, moved: 0 }
      writeJsonl(this.file, kept)
      return { ok: true, moved }
    })
  }
}
