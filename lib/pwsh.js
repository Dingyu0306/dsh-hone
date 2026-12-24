/**
 * dsh-hone — pwsh command ledger（PowerShell 命令账本）.
 *
 * 收集「我在命令行里反复做什么」这个能力实体：监听 pwsh 工具的成功调用，
 * 按「命令形状」聚合打次数。脚本账本（scripts.js）收的是真正跑过的 .py /
 * inline python 工作，这条收的是其余反复执行的操作——两者的目的同一个：
 * 攒够重复就提炼成工具/脚本/技能。
 *
 * 为什么按形状聚合而不是存原文：pwsh 是最高频的工具（每轮数次），命令里的
 * 路径/数字/引号内容几乎每次不同，逐条存原文必然爆炸且全是唯一键。把值抽象
 * 掉、只留骨架，重复才浮得出来——重复正是「该工具化」的唯一信号。
 *
 * 但引号里不都是「每次会变的参数」：node -e / python -c 的代码本体就在
 * 引号里。把它也抹成 "" 会把所有 inline 代码合成一条假重复；这类代码参数
 * 按归一化后的代码指纹保留身份。Python 工作另由 scripts 账本记，不再进这里。
 *
 * Entry: {shape, count, firstSeen, lastSeen, cwd, sample, samples}
 *   shape  — 归一化骨架（≤160），聚合键
 *   sample — 最近一次的原文（≤400），供看清具体在干什么
 *   samples — 最多 3 个不同的原文样本，供判断同形状是否真是同类工作
 *
 * @module dsh-hone/pwsh
 */

import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { clip, readJsonl, withLock, writeJsonl } from './store.js'

const INLINE_FLAG_RE = /^--?(?:c|e|r|eval|command|cmd|encodedcommand)$/i

/** Stable short fingerprint for inline code (whitespace-insensitive). */
function codeToken(text) {
  const normalized = text.replace(/\s+/g, ' ').trim()
  return createHash('sha1').update(normalized).digest('hex').slice(0, 10)
}

/**
 * Replace quoted values with the normalised empty placeholder — except when
 * the quote carries a code argument (e.g. `node -e "..."`) or spans lines
 * (here-string). Those keep a short content fingerprint so different code
 * does not collapse into one fake repeated shape.
 * @param {string} text
 * @param {'"'|"'"} quote
 */
function replaceQuoted(text, quote) {
  const re = quote === '"' ? /"(?:[^"]|"")*"/g : /'(?:[^']|'')*'/g
  return text.replace(re, (raw, offset) => {
    const before = text.slice(0, offset).trimEnd()
    const prev = before.match(/\S+$/)?.[0] ?? ''
    const body = raw.slice(1, -1)
    if (INLINE_FLAG_RE.test(prev) || /[\r\n]/.test(body)) {
      return `${quote}<code:${codeToken(body)}>${quote}`
    }
    return quote === '"' ? '""' : "''"
  })
}

/**
 * 归一化成「命令形状」：抹掉每次都会变的值，留下可重复识别的骨架。
 *   引号内容 → ""（普通参数）；代码参数 / 多行 here-string → <code:指纹>
 *   裸盘符路径 → <path>
 *   数字字面量 → <n>（同一操作换参数，形状不变）
 *   空白折叠 → 多行脚本压成一行
 * @param {string} command
 * @param {number} [max] - 骨架长度上限。
 * @returns {string}
 */
export function shapeOf(command, max = 160) {
  let text = String(command ?? '')
  if (text.trim() === '') return ''
  text = replaceQuoted(text, '"')
  text = replaceQuoted(text, "'")
  text = text.replace(/\b[A-Za-z]:\\[^\s"';|)]*/g, '<path>')
  text = text.replace(/<code:[0-9a-f]+>|\b\d+(?:\.\d+)?\b/g, (token) => (
    token.startsWith('<code:') ? token : '<n>'
  ))
  text = text.replace(/\s+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max)}…` : text
}

/**
 * Bound the ledger without dropping the evidence that matters: entries that
 * already reached the repeat threshold stay; only the oldest non-candidates
 * are evicted to make room. A genuine overload of candidates remains visible.
 */
function trimEntries(entries, limit, hotMin) {
  if (!Number.isFinite(limit) || entries.length <= limit) return entries
  const hot = entries.filter((entry) => (entry.count ?? 0) >= hotMin)
  const room = Math.max(0, limit - hot.length)
  const others = entries
    .filter((entry) => (entry.count ?? 0) < hotMin)
    .sort((a, b) => String(a.lastSeen ?? '').localeCompare(String(b.lastSeen ?? '')))
  const drop = new Set(others.slice(0, Math.max(0, others.length - room)))
  return entries.filter((entry) => !drop.has(entry))
}

/** The pwsh command ledger (one entry per command shape). */
export class PwshStore {
  /**
   * @param {string} dir - the hone dir.
   * @param {{limit?: number, hotMin?: number}} [options]
   */
  constructor(dir, { limit = Infinity, hotMin = 5 } = {}) {
    this.file = join(dir, 'PWSH.jsonl')
    this.limit = limit
    this.hotMin = Math.max(1, hotMin)
  }

  /** All entries. */
  read() {
    return readJsonl(this.file)
  }

  /** Total distinct shapes. */
  count() {
    return this.read().length
  }

  /**
   * Record one pwsh call, merged by shape: the same shape increments its count
   * and refreshes lastSeen/sample; a new shape starts at 1.
   * @param {{command: string, cwd?: string}} call
   * @returns {{ok: boolean, count: number}}
   */
  record({ command, cwd }) {
    const shape = shapeOf(command)
    if (!shape) return { ok: false, count: this.read().length }
    const now = new Date().toISOString()
    const current = clip(command, 400)
    try {
      // 监听器跑在工具结果回调里：短锁（500ms），争不到就丢这一次统计，
      // 绝不让同步锁等待拖慢工具结果派发。
      return withLock(dirname(this.file), () => {
        const entries = this.read()
        const hit = entries.find((entry) => entry.shape === shape)
        if (hit) {
          hit.count = (hit.count ?? 0) + 1
          hit.lastSeen = now
          const seen = [...(Array.isArray(hit.samples) ? hit.samples : []), hit.sample, current]
            .filter((value) => typeof value === 'string' && value !== '')
          const distinct = [...new Set(seen)]
          hit.samples = distinct.length <= 3 ? distinct : [distinct[0], ...distinct.slice(-2)]
          hit.sample = current
          hit.cwd = cwd ?? hit.cwd
        } else {
          entries.push({
            shape,
            count: 1,
            firstSeen: now,
            lastSeen: now,
            cwd: cwd ?? null,
            sample: current,
            samples: [current],
          })
        }
        const kept = trimEntries(entries, this.limit, this.hotMin)
        writeJsonl(this.file, kept)
        return { ok: true, count: kept.length }
      }, { timeoutMs: 500 })
    } catch (error) {
      console.warn('[dsh-hone] pwsh ledger dropped one record:', error?.message ?? error)
      return { ok: false, count: this.read().length }
    }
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
      console.warn('[dsh-hone] pwsh ledger trim skipped:', error?.message ?? error)
      return { ok: false, removed: 0, remaining: this.count() }
    }
  }

  /**
   * Entries, filtered by shape/sample/cwd substring, most-used first.
   * @param {{filter?: string}} [opts]
   * @returns {Array<object>}
   */
  list({ filter } = {}) {
    let rows = this.read()
    const q = String(filter ?? '').trim().toLowerCase()
    if (q) {
      rows = rows.filter((entry) => `${entry.shape} ${entry.sample ?? ''} ${entry.cwd ?? ''}`.toLowerCase().includes(q))
    }
    return rows.sort((a, b) => (b.count ?? 0) - (a.count ?? 0))
  }

  /**
   * The tool-ification candidates: shapes repeated at least `min` times.
   * @param {{min?: number, limit?: number}} [opts]
   * @returns {Array<object>}
   */
  hot({ min = 5, limit = 3 } = {}) {
    return this.list().filter((entry) => (entry.count ?? 0) >= min).slice(0, limit)
  }

  /**
   * Number of shapes repeated at least `min` times.
   * @param {{min?: number}} [opts]
   * @returns {number}
   */
  hotCount({ min = 5 } = {}) {
    return this.read().filter((entry) => (entry.count ?? 0) >= min).length
  }

  /**
   * Remove exactly one repeated-work candidate's ledger row. Do not use the
   * substring matcher for retirements: it may take unrelated shapes with it.
   * @param {string} shape
   */
  removeShape(shape) {
    try {
      return withLock(dirname(this.file), () => {
        const entries = this.read()
        const kept = entries.filter((entry) => entry.shape !== shape)
        const removed = entries.length - kept.length
        if (removed > 0) writeJsonl(this.file, kept)
        return { ok: true, removed, remaining: kept.length }
      }, { timeoutMs: 2000 })
    } catch (error) {
      console.warn('[dsh-hone] pwsh ledger shape remove skipped:', error?.message ?? error)
      return { ok: false, removed: 0, remaining: this.count() }
    }
  }

  /**
   * Drop entries whose shape contains `match`（已工具化/已处置后的清除）.
   * @param {string} match
   * @returns {{ok: boolean, removed: number, remaining: number}}
   */
  forget(match) {
    const q = String(match ?? '').trim().toLowerCase()
    if (!q) return { ok: false, removed: 0, remaining: this.count() }
    try {
      return withLock(dirname(this.file), () => {
        const entries = this.read()
        const kept = entries.filter((entry) => !String(entry.shape ?? '').toLowerCase().includes(q))
        const removed = entries.length - kept.length
        if (removed > 0) writeJsonl(this.file, kept)
        return { ok: true, removed, remaining: kept.length }
      }, { timeoutMs: 500 })
    } catch (error) {
      console.warn('[dsh-hone] pwsh ledger forget skipped:', error?.message ?? error)
      return { ok: false, removed: 0, remaining: this.count() }
    }
  }
}
