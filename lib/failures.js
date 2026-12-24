/**
 * dsh-hone — failure ledger（工具失败统计）.
 *
 * 聚合式账本：按 (tool, code) 合并打次数，回答「哪个工具最容易用出问题」，
 * 供优化工具形状（命名/参数/描述/schema）。不注入，只统计。
 *
 * 分轨：全局工具失败 → FAILURES.jsonl；项目工具失败 →
 * projects/<hash>/FAILURES.jsonl；项目视角合计计数。
 *
 * Entry: {tool, code, count, firstSeen, lastSeen, example, params}
 *
 * @module dsh-hone/failures
 */

import { dirname, join } from 'node:path'
import { clip, projectHash, readJsonl, withLock, writeJsonl } from './store.js'

/** 参数摘要：对象序列化后截断，避免把大参数灌进账本。 */
function paramsDigest(args) {
  if (args === undefined || args === null) return ''
  try {
    const text = typeof args === 'string' ? args : JSON.stringify(args)
    return clip(text, 80)
  } catch {
    return clip(String(args), 80)
  }
}

/** The failure ledger (global + per-project aggregation). */
export class FailureStore {
  /**
   * @param {string} dir - the hone dir.
   */
  constructor(dir) {
    this.dir = dir
  }

  /**
   * File for one scope: 'project' → projects/<hash>/FAILURES.jsonl,
   * anything else → global FAILURES.jsonl.
   * @param {'global'|'project'} scope
   * @param {string|undefined} cwd
   * @returns {string}
   */
  fileOf(scope, cwd) {
    if (scope === 'project' && cwd) {
      return join(this.dir, 'projects', projectHash(cwd), 'FAILURES.jsonl')
    }
    return join(this.dir, 'FAILURES.jsonl')
  }

  /** All entries of one scope. */
  read(scope = 'global', cwd) {
    return readJsonl(this.fileOf(scope, cwd))
  }

  /**
   * Record one failure, merged by (tool, code): the same pair increments its
   * count and refreshes lastSeen/example/params; a new pair starts at 1.
   * @param {{tool: string, code: string, message?: string, params?: unknown, scope?: 'global'|'project', cwd?: string}} failure
   * @returns {{ok: boolean, count: number, scope: string}}
   */
  record({ tool, code, message, params, scope = 'global', cwd }) {
    const name = String(tool ?? '').trim()
    if (!name) return { ok: false, count: 0, scope }
    // 项目工具拿不到 cwd 时退回全局，避免账本落空。
    const effectiveScope = scope === 'project' && !cwd ? 'global' : scope
    const file = this.fileOf(effectiveScope, cwd)
    const key = String(code ?? '').trim() || 'NO_CODE'
    const now = new Date().toISOString()
    try {
      // 监听器跑在工具结果回调里：用短锁（500ms），争不到锁就丢这一次统计，
      // 绝不让同步锁等待拖慢工具结果派发。
      return withLock(dirname(file), () => {
        const entries = readJsonl(file)
        const hit = entries.find((entry) => entry.tool === name && entry.code === key)
        if (hit) {
          hit.count = (hit.count ?? 0) + 1
          hit.lastSeen = now
          if (message) hit.example = clip(message, 100)
          const digest = paramsDigest(params)
          if (digest) hit.params = digest
        } else {
          entries.push({
            tool: name,
            code: key,
            count: 1,
            firstSeen: now,
            lastSeen: now,
            example: clip(message ?? '', 100),
            params: paramsDigest(params),
          })
        }
        writeJsonl(file, entries)
        return { ok: true, count: entries.find((entry) => entry.tool === name && entry.code === key)?.count ?? 1, scope: effectiveScope }
      }, { timeoutMs: 500 })
    } catch (error) {
      console.warn('[dsh-hone] failure ledger dropped one record:', error?.message ?? error)
      return { ok: false, count: 0, scope: effectiveScope }
    }
  }

  /**
   * Project-view snapshot: global + project + merged list (single read).
   * @param {{cwd?: string}} [opts]
   * @returns {{global: Array<object>, project: Array<object>, all: Array<object>}}
   */
  merged({ cwd } = {}) {
    const global = this.read('global')
    const project = cwd ? this.read('project', cwd) : []
    return { global, project, all: [...global, ...project] }
  }

  /**
   * Project-view entries: global + project merged, filtered, sorted by count.
   * @param {{cwd?: string, filter?: string}} [opts]
   * @returns {Array<object>}
   */
  list({ cwd, filter } = {}) {
    let rows = this.merged({ cwd }).all
    const q = String(filter ?? '').trim().toLowerCase()
    if (q) {
      rows = rows.filter((entry) => `${entry.tool} ${entry.code} ${entry.example ?? ''} ${entry.params ?? ''}`.toLowerCase().includes(q))
    }
    return rows.sort((a, b) => (b.count ?? 0) - (a.count ?? 0))
  }

  /**
   * Delete every entry of one tool (工具修好后的清除).
   * @param {string} tool
   * @param {'global'|'project'} [scope]
   * @param {string} [cwd]
   * @returns {{ok: boolean, removed: number, remaining: number}}
   */
  forget(tool, scope = 'global', cwd) {
    const name = String(tool ?? '').trim()
    if (!name) return { ok: false, removed: 0, remaining: 0 }
    const file = this.fileOf(scope, cwd)
    return withLock(dirname(file), () => {
      const entries = readJsonl(file)
      const kept = entries.filter((entry) => entry.tool !== name)
      const removed = entries.length - kept.length
      if (removed > 0) writeJsonl(file, kept)
      return { ok: true, removed, remaining: kept.length }
    })
  }

}
