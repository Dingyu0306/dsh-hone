/**
 * dsh-hone — snapshot renderer.
 *
 * The snapshot is state, not a to-do list: it injects the three long-lived
 * tracks (key → memory → user, nearest first) so the model knows what to
 * remember. All procedural reminders belong to the attention channel and
 * arrive as native session notices only when a condition fires.
 *
 * Section order is fixed so unchanged content stays byte-identical and the
 * prefix cache stays warm.
 *
 * @module dsh-hone/snapshot
 */

import {
  autoSummary, entryIdFor, parseEntrySummary, stripEntrySummary,
} from './store.js'
import { readUsage } from './usage.js'
import { trackEntries } from './tracks.js'
import { getLocale, t } from './i18n.js'
import { INJECTED_TRACKS } from './config.js'

/** The disclosure rule: full text for a small track, id+summary for a large one. */
function shouldInjectFull(config, entries) {
  const mode = config.progressiveDisclosure
  if (mode === 'off') return true
  if (mode === 'on') return false
  const totalChars = entries.reduce((sum, entry) => sum + entry.length, 0)
  return entries.length <= config.fullInjectThreshold && totalChars <= config.fullInjectCharLimit
}

/**
 * Render one injected track as a snapshot section.
 * @returns {string | null} null when the track is empty.
 */
function renderTrack(track, entries, config, usage, locale, branch) {
  if (entries.length === 0) return null

  const head = branch !== undefined
    ? t(`snap.${track}.branchHead`, { branch }, locale)
    : t(`snap.${track}.head`, {}, locale)

  if (shouldInjectFull(config, entries)) {
    // Full mode still carries [id]: replace/forget refer to entries by id.
    const lines = entries.map((entry) => `- [${entryIdFor(entry)}] ${stripEntrySummary(entry)}`)
    return `${head}\n${lines.join('\n')}`
  }

  // Summary mode: most-recently-used first (attention decays downward).
  const sorted = [...entries].sort((a, b) => {
    const ua = String(usage[entryIdFor(a)] ?? '')
    const ub = String(usage[entryIdFor(b)] ?? '')
    return ub.localeCompare(ua)
  })
  const summaryHead = branch !== undefined
    ? t(`snap.${track}.branchSummaryHead`, { branch }, locale)
    : t(`snap.${track}.summaryHead`, {}, locale)
  // 注入轨是索引，不是档案：摘要模式仍必须把每条的检索线索带出来，
  // 否则“另有 N 条”会让一条规则从模型眼前消失。超出总量的情况由容量整理处理。
  const lines = sorted.map((entry) => `- [${entryIdFor(entry)}] ${parseEntrySummary(entry) || autoSummary(entry)}`)
  return `${summaryHead}\n${lines.join('\n')}`
}

/**
 * Render the whole snapshot text for one agent.
 * @param {object} config - resolved config.
 * @param {{store: object}} deps
 * @param {object | undefined} agent - the calling agent (its cwd selects the project).
 * @returns {string}
 */
export function renderSnapshot(config, deps, agent) {
  const { store } = deps
  const locale = getLocale()
  const usage = readUsage(config.memoryDir)
  const parts = []

  for (const track of INJECTED_TRACKS) {
    const { entries, branch } = trackEntries(store, track, config, agent)
    const text = renderTrack(track, entries, config, usage, locale, branch)
    if (text !== null) parts.push(text)
  }

  const text = parts.join('\n\n')

  // 体积硬预算（最后一道防线）：注入面不能无限膨胀。
  const budget = config.maxSnapshotChars
  if (Number.isFinite(budget) && budget > 0 && text.length > budget) {
    const marker = t('snap.snapshotTruncated', { limit: budget }, locale)
    return text.slice(0, Math.max(0, budget - marker.length - 2)) + '\n\n' + marker
  }
  return text
}
