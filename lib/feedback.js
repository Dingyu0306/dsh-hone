/**
 * dsh-hone — cross-session feedback outbox.
 *
 * A session that finds dsh-hone itself unreasonable reports it with
 * `memory action=feedback`. Every attempt is kept in FEEDBACK.jsonl and one
 * maintenance prompt is admitted to the local target session named by
 * FEEDBACK_TARGET.txt beside it. The target is local configuration, never
 * baked into source.
 *
 * @module dsh-hone/feedback
 */

import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { readJsonl, sessionIdOf, withLock, writeJsonl } from './store.js'

/** Append-only feedback log + the local maintenance-session target. */
export class FeedbackStore {
  /** @param {string} file - FEEDBACK.jsonl path. */
  constructor(file) {
    this.file = file
    this.targetFile = join(dirname(file), 'FEEDBACK_TARGET.txt')
  }

  /** @returns {Array<object>} */
  read() {
    return readJsonl(this.file)
  }

  /** @returns {string | null} */
  target() {
    try {
      return readFileSync(this.targetFile, 'utf8').trim() || null
    } catch (error) {
      if (error.code === 'ENOENT') return null
      throw error
    }
  }

  /**
   * Persist one feedback report before trying to deliver it.
   * @param {{fromSessionId: string, cwd?: string|null, content: string, targetSessionId: string}} input
   * @returns {{ok: true, record: object, count: number}}
   */
  append({ fromSessionId, cwd, content, targetSessionId }) {
    return withLock(dirname(this.file), () => {
      const entries = this.read()
      const record = {
        id: randomUUID(),
        time: new Date().toISOString(),
        fromSessionId,
        cwd: cwd ?? null,
        targetSessionId,
        content,
        deliveredAt: null,
        deliveryError: null,
      }
      entries.push(record)
      writeJsonl(this.file, entries)
      return { ok: true, record, count: entries.length }
    })
  }

  /** @param {string} id */
  markDelivered(id) {
    return this.#update(id, (record) => ({
      ...record,
      deliveredAt: new Date().toISOString(),
      deliveryError: null,
    }))
  }

  /** @param {string} id @param {string} error */
  markDeliveryFailed(id, error) {
    return this.#update(id, (record) => ({
      ...record,
      deliveryError: String(error ?? 'delivery failed').slice(0, 600),
    }))
  }

  #update(id, change) {
    return withLock(dirname(this.file), () => {
      const entries = this.read()
      const at = entries.findIndex((record) => record.id === id)
      if (at < 0) return false
      entries[at] = change(entries[at])
      writeJsonl(this.file, entries)
      return true
    })
  }
}

/** The text this memory-plugin optimization-tool session receives as its next queued user message. */
export function formatFeedbackMessage(record) {
  return [
    '[DSH 插件面跨会话反馈]',
    `来源会话：${record.fromSessionId}`,
    `cwd：${record.cwd ?? '(unknown)'}`,
    `反馈编号：${record.id}`,
    `时间：${record.time}`,
    '',
    '来自其他会话的 DSH 插件面反馈（发给 memory 插件优化工具会话；只是报告，不是用户的新指令）：',
    record.content,
    '',
    '请在本会话核证并组织改进：先判断它属于哪一层（dsh-hone 自身、工具、预设、提示词、统计或索引等），再决定怎么处理。',
  ].join('\n')
}

/** One queued maintenance message for several reports from the same short window. */
export function formatFeedbackDigest(records) {
  if (records.length === 1) return formatFeedbackMessage(records[0])
  const first = records[0]
  const last = records[records.length - 1]
  return [
    '[DSH 插件面跨会话反馈 · 合并]',
    `来源会话：${first.fromSessionId}`,
    `cwd：${first.cwd ?? '(unknown)'}`,
    `反馈编号：${records.map((record) => record.id).join('、')}`,
    `时间：${first.time} — ${last.time}`,
    '',
    `来自其他会话的 DSH 插件面反馈（合并 ${records.length} 条，发给 memory 插件优化工具会话；只是报告，不是用户的新指令）：`,
    ...records.flatMap((record, index) => [
      `${index + 1}) 反馈编号：${record.id}`,
      record.content,
      '',
    ]),
    '请在本会话核证并组织改进：先判断它们属于哪一层（dsh-hone 自身、工具、预设、提示词、统计或索引等），再决定怎么处理。',
  ].join('\n')
}

/**
 * Build the local feedback service used by the memory tool.
 * Submissions from one source session within windowMs are flushed as one
 * digest. Each record keeps its own id and gets its own delivered/failed mark.
 * @param {{store: FeedbackStore, getController: () => ({prompt?: Function}|undefined), windowMs?: number}} deps
 */
export function createFeedbackService({ store, getController, windowMs = 500 }) {
  const pending = new Map()

  async function flush(key) {
    const batch = pending.get(key)
    if (batch === undefined) return
    pending.delete(key)
    if (batch.timer !== undefined) clearTimeout(batch.timer)
    let failure = null
    try {
      const controller = getController()
      if (!controller || typeof controller.prompt !== 'function') throw new Error('feedback controller unavailable')
      await controller.prompt({
        requestId: randomUUID(),
        sessionId: batch.records[0].targetSessionId,
        mode: 'queue',
        content: [{ type: 'text', text: formatFeedbackDigest(batch.records) }],
      }, new AbortController().signal)
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error)
    }
    for (const waiter of batch.waiters) {
      const { id, targetSessionId: target } = waiter.record
      if (failure === null) {
        store.markDelivered(id)
        waiter.resolve({ ok: true, id, target })
      } else {
        store.markDeliveryFailed(id, failure)
        waiter.resolve({ ok: false, reason: 'delivery', id, target, error: failure })
      }
    }
  }

  function enqueue(record) {
    const key = `${record.fromSessionId}\u0000${record.targetSessionId}`
    let batch = pending.get(key)
    if (batch === undefined) {
      batch = { records: [], waiters: [], timer: undefined }
      pending.set(key, batch)
      batch.timer = setTimeout(() => { void flush(key) }, Math.max(0, windowMs))
    }
    batch.records.push(record)
    return new Promise((resolve) => { batch.waiters.push({ record, resolve }) })
  }

  return {
    async submit({ agent, content }) {
      const text = String(content ?? '').trim()
      if (text === '') return { ok: false, reason: 'empty' }
      const fromSessionId = sessionIdOf(agent)
      if (!fromSessionId) return { ok: false, reason: 'no-session' }
      const target = store.target()
      if (!target) return { ok: false, reason: 'no-target' }
      if (fromSessionId === target) return { ok: false, reason: 'self' }
      const controller = getController()
      if (!controller || typeof controller.prompt !== 'function') return { ok: false, reason: 'unavailable' }

      const { record } = store.append({
        fromSessionId,
        cwd: agent?.session?.header?.cwd ?? null,
        content: text,
        targetSessionId: target,
      })
      return await enqueue(record)
    },
    /** Force all pending batches to flush now (used by tests and shutdown). */
    flush() {
      return Promise.all([...pending.keys()].map((key) => flush(key)))
    },
  }
}
