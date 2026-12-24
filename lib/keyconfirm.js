/**
 * Deferred key-memory confirmation.
 *
 * The memory tool queues key-track writes during a turn and returns at once;
 * dsh-hone flushes the queue when the turn is about to close
 * (`agent/turn-stopping`), after the model's reply has been delivered. The
 * user is asked once for all pending writes of that turn; approved entries
 * are written, declined ones dropped, typed answers are requeued until they
 * can be handed to the agent as a notice, and an aborted/failed ask stays
 * queued for the next turn end.
 *
 * @module dsh-hone/keyconfirm
 */

import { clip, entryIdFor, stripEntrySummary } from './store.js'
import { getLocale, t } from './i18n.js'

/** Per-Agent queue of key-track writes awaiting the end-of-turn confirmation. */
export class PendingKeyQueue {
  constructor() {
    this.pending = new WeakMap()
  }

  /** Queue one write; a same-id rewrite later in the turn replaces it. */
  add(agent, item) {
    let list = this.pending.get(agent)
    if (list === undefined) {
      list = []
      this.pending.set(agent, list)
    }
    if (item.id !== undefined) {
      const at = list.findIndex((queued) => queued.id === item.id)
      if (at >= 0) {
        list[at] = item
        return
      }
    }
    list.push(item)
  }

  /** Remove and return the Agent's pending writes. */
  take(agent) {
    const list = this.pending.get(agent)
    if (list !== undefined) this.pending.delete(agent)
    return list ?? []
  }

  /** Keep unconfirmed writes for a later turn end (ask aborted or failed). */
  putBack(agent, items) {
    if (items.length === 0) return
    const current = this.pending.get(agent) ?? []
    this.pending.set(agent, [...items, ...current])
  }

  sizeOf(agent) {
    return this.pending.get(agent)?.length ?? 0
  }
}

/**
 * Ask once for every queued write and apply the answers.
 * @param {object} deps
 * @param {PendingKeyQueue} deps.queue
 * @param {object} deps.store - MemoryStore
 * @param {object} deps.userQuestions - service with ask()
 * @param {object} deps.agent
 * @param {AbortSignal} [deps.signal]
 * @param {function(object, string, string): void} [deps.notify] - deliver a
 *   notice to the agent; omitted means typed answers are requeued.
 * @returns {Promise<{asked: number, written: number, declined: number, failed: number, feedback: number}>}
 */
export async function flushPendingKeys({ queue, store, userQuestions, agent, signal, notify }) {
  const result = { asked: 0, written: 0, declined: 0, failed: 0, feedback: 0 }
  if (!agent || typeof userQuestions?.ask !== 'function') return result
  const items = queue.take(agent)
  if (items.length === 0) return result
  if (signal?.aborted === true) {
    queue.putBack(agent, items)
    return result
  }

  const locale = getLocale()
  const msg = (key, params) => t(`msg.${key}`, params, locale)
  const approve = msg('keyConfirmApprove')
  const reject = msg('keyConfirmReject')
  const questions = items.map((item, index) => ({
    id: `key-${index}`,
    header: msg('keyConfirmHeader'),
    question: item.id !== undefined ? msg('keyConfirmReplaceQuestion') : msg('keyConfirmQuestion'),
    detail: clip(stripEntrySummary(item.content), 2000),
    options: [
      { label: approve, description: msg('keyConfirmApproveDesc') },
      { label: reject, description: msg('keyConfirmRejectDesc') },
    ],
  }))
  const request = { agent, questions }
  if (signal !== undefined) request.signal = signal

  let answer
  try {
    answer = await userQuestions.ask(request)
  } catch (error) {
    queue.putBack(agent, items)
    console.warn('[dsh-hone] key confirmation failed:', error instanceof Error ? error.message : error)
    result.failed = items.length
    return result
  }

  result.asked = items.length
  const feedback = []
  for (let index = 0; index < items.length; index++) {
    const item = items[index]
    const response = Array.isArray(answer?.answers)
      ? answer.answers.find((entry) => entry?.id === `key-${index}`)
      : undefined
    const selected = Array.isArray(response?.selected) ? response.selected : []
    const custom = typeof response?.custom === 'string' ? response.custom.trim() : ''
    if (custom !== '') {
      feedback.push({ item, custom })
      continue
    }
    if (!selected.includes(approve)) {
      result.declined += 1
      continue
    }
    const existing = item.id === undefined
      ? undefined
      : store.entriesOf('key', agent).find((entry) => entryIdFor(entry) === item.id)
    const outcome = existing !== undefined
      ? store.replaceById('key', item.id, item.content, agent)
      : store.add('key', item.content, agent)
    if (outcome?.ok === true) {
      result.written += 1
    } else {
      result.failed += 1
      console.warn('[dsh-hone] key write failed:', outcome?.message ?? 'write failed')
    }
  }

  if (feedback.length > 0) {
    result.feedback = feedback.length
    const text = [
      msg('keyConfirmFeedbackHeader', { count: feedback.length }),
      ...feedback.map(({ item, custom }) => msg('keyConfirmFeedbackItem', {
        custom: clip(custom, 2000),
        content: clip(stripEntrySummary(item.content), 2000),
      })),
    ].join('\n\n')
    const summary = msg('keyConfirmFeedbackSummary', { count: feedback.length })
    try {
      if (typeof notify !== 'function') throw new Error('key feedback notifier unavailable')
      notify(agent, text, summary)
    } catch (error) {
      queue.putBack(agent, feedback.map(({ item }) => item))
      result.failed += feedback.length
      console.warn('[dsh-hone] key feedback notice failed:', error instanceof Error ? error.message : error)
    }
  }

  return result
}
