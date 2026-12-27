/**
 * dsh-hone — work decisions（LLM 判定的重复工作）.
 *
 * 相似性/重复是语义判断，归 LLM：程序不再从账本计数里猜「重复工作候选」。
 * LLM 读完原始样本（recall target=pwsh|scripts）后，自己把样本归成同一类工作，
 * 用 action=work 写下判断：proposed（附提案内容）/ accepted / built / rejected。
 * 这里只是这些判断的持久账本，一个 id 一条记录。
 *
 * @module dsh-hone/work
 */

import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { readJsonl, withLock, writeJsonl } from './store.js'

/** States the agent may set. */
export const WORK_STATES = ['proposed', 'accepted', 'built', 'rejected']

/** Stable eight-hex id derived from the proposal text (or a caller-supplied key). */
export function workIdFor(text) {
  return `w-${createHash('sha1').update(String(text ?? '')).digest('hex').slice(0, 8)}`
}

/** A tiny JSONL decision store: one record per work item, upserted by id. */
export class WorkStore {
  /** @param {string} dir - the hone dir. */
  constructor(dir) {
    this.file = join(dir, 'WORK.jsonl')
  }

  read() {
    return readJsonl(this.file)
  }

  find(id) {
    return this.read().find((record) => record.id === id)
  }

  /** Merge a decision into a record (creates it when absent). */
  upsert(id, patch) {
    try {
      return withLock(dirname(this.file), () => {
        const rows = this.read()
        const index = rows.findIndex((row) => row.id === id)
        const now = new Date().toISOString()
        const record = {
          ...(index >= 0 ? rows[index] : { createdAt: now }),
          ...patch,
          id,
          updatedAt: now,
        }
        if (index >= 0) rows[index] = record
        else rows.push(record)
        writeJsonl(this.file, rows)
        return { ok: true, record }
      }, { timeoutMs: 2000 })
    } catch (error) {
      console.warn('[dsh-hone] work decision update skipped:', error?.message ?? error)
      return { ok: false }
    }
  }
}
