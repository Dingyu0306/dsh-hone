/**
 * dsh-hone — native session notice.
 *
 * A notice is an ordinary identified user-role message injected through the
 * Agent's inbox (`agent.inject`). The source kind names this plugin and the
 * `notice` form carries the one-line summary the host renders without
 * expanding the row. No new session event type, no parallel notification
 * store: the session log remains the only source of truth.
 *
 * @module dsh-hone/notice
 */

import { randomUUID } from 'node:crypto'
import { clip } from './store.js'

/**
 * Build one model-facing notice message.
 * @param {string} text - full notice text.
 * @param {string} [summary] - one-line account for the host UI (clipped to 120).
 * @returns {object} identified user-role message with a plugin notice source.
 */
export function createNotice(text, summary) {
  const message = {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: String(text) }],
    source: {
      kind: 'dsh-hone',
      form: 'notice',
      summary: clip(String(summary ?? '').replace(/\s+/g, ' ').trim() || 'dsh-hone', 120),
    },
  }
  // createUserMessage deep-freezes too; match that immutability contract.
  message.content = Object.freeze(message.content)
  message.source = Object.freeze(message.source)
  return Object.freeze(message)
}
