/**
 * dsh-hone — attention evaluator and renderer.
 *
 * The program decides when a condition becomes true; the model decides what to
 * do after reading current state. A notice is an event, not a snapshot: it
 * carries no ledger counts, candidate lists, or tags. Those change under
 * concurrent sessions and would be stale by the time the message is re-read.
 * The notice names the condition and points at the live query.
 *
 * Delivery (per-condition claims and sharing across sessions) belongs to the
 * plugin entry; this module stays pure.
 *
 * @module dsh-hone/attention
 */

import { gitBranch, projectHash, sessionIdOf } from './store.js'
import { trackEntries } from './tracks.js'
import { t } from './i18n.js'
import { activeWorkCandidates } from './work.js'

/** Tracks that participate in attention conditions (facts has no stale rule). */
const ATTENTION_TRACKS = ['memory', 'key', 'session', 'user', 'facts']
const WORK_LIMIT = 5
const DAY_MS = 24 * 60 * 60 * 1000

/** All condition keys, in display order. */
export const ATTENTION_KEYS = [
  ...ATTENTION_TRACKS.map((track) => `track:${track}`),
  'fragments',
  'pwsh',
  'scripts',
  'work',
  'failures',
  'toolUsage',
]

/** Keys relevant to a memory-tool call (tracks + pool; ledger keys only when forgotten). */
export const MEMORY_KEYS = [...ATTENTION_TRACKS.map((track) => `track:${track}`), 'fragments']

/** Keys relevant after a pwsh / run_py call: work candidates, failures, and usage-shape ledgers. */
export const COVERAGE_KEYS = ['work', 'failures', 'pwsh', 'scripts']

/**
 * A child agent is an executor, not the memory maintainer. Ledgers still
 * record its calls; attention messages stay out of its context.
 * @param {object | undefined} agent
 * @returns {boolean}
 */
export function isSubagent(agent) {
  const header = agent?.session?.header
  if (!header) return false
  return header.origin === 'subagent' || Number(header.delegationDepth ?? 0) > 0
}

/** Join list items with the locale's separator. */
function joinList(items, locale) {
  return items.join(locale === 'en' ? ', ' : '、')
}

/**
 * The data view a condition key is about. Shared scopes get one claim across
 * sessions; a session view is its own scope. Undefined when this agent has no
 * addressable view for that key.
 * @param {object | undefined} agent
 * @param {string} key - condition key, or 'work' for any work candidate.
 * @param {object} config - resolved config.
 * @returns {string | undefined}
 */
export function conditionScope(agent, key, config) {
  const cwd = agent?.session?.header?.cwd
  if (key === 'track:memory' || key === 'track:user' || key === 'fragments'
    || key === 'work' || key.startsWith('work:') || key === 'toolUsage'
    || key === 'pwsh' || key === 'scripts') {
    return 'global'
  }
  if (key === 'track:session') {
    const id = sessionIdOf(agent)
    return id === undefined ? undefined : `session:${id}`
  }
  if (key === 'track:key' || key === 'track:facts' || key === 'failures') {
    if (!cwd) return key === 'failures' ? 'global' : undefined
    const project = `project:${projectHash(cwd)}`
    if (key === 'failures') return `${project}:failures`
    if (key === 'track:key' && config?.branchFilter !== false) {
      const branch = gitBranch(cwd)
      if (branch !== undefined) return `${project}:branch:${branch}`
    }
    return project
  }
  return undefined
}

function trackCondition(track, { config, store, agent }) {
  let entries
  try {
    entries = trackEntries(store, track, config, agent).entries
  } catch {
    return null
  }
  if (entries.length <= config.limit[track]) return null
  return {
    key: `track:${track}`,
    track,
    facts: track === 'facts',
    compressTarget: config.compressTarget[track],
  }
}

function fragmentsCondition({ config, pool }) {
  let count
  try {
    count = pool.list().length
  } catch {
    return null
  }
  if (count < config.fragmentPoolThreshold) return null
  return { key: 'fragments' }
}

/**
 * One condition per repeated work item, keyed `work:<id>` so a new candidate
 * can notify after an older one was handled. Only identity is passed to the
 * notice; counts, state and examples stay behind the recall entry point.
 */
/**
 * pwsh command-shape ledger at capacity. Repeats are the `work` digest's job
 * (it respects a rejected decision); this condition only reports that the
 * ledger is full and one-off shapes are being evicted.
 */
function pwshShapeCondition({ config, pwsh, shapeUsage }) {
  if (!pwsh) return null
  let rows
  try { rows = pwsh.read() } catch { return null }
  if (!Array.isArray(rows)) return null
  const limit = config.pwshLimit
  const full = Number.isFinite(limit) && limit > 0 && rows.length >= limit
  const dailyLimit = config.pwshDailyRuns ?? 500
  let today = 0
  try { today = Number(shapeUsage?.today?.('pwsh')) || 0 } catch { today = 0 }
  const busy = Number.isFinite(dailyLimit) && dailyLimit > 0 && today >= dailyLimit
  return full || busy ? { key: 'pwsh', min: config.pwshRepeatThreshold ?? 5 } : null
}

/**
 * handwritten python shape ledger (run_py / python -c / .py scripts) at capacity.
 * Repeats surface through the `work` digest; this condition reports a full ledger.
 */
function scriptsShapeCondition({ config, scripts, shapeUsage }) {
  if (!scripts) return null
  let rows
  try { rows = scripts.read() } catch { return null }
  if (!Array.isArray(rows)) return null
  const limit = config.scriptsLimit
  const full = Number.isFinite(limit) && limit > 0 && rows.length >= limit
  const dailyLimit = config.scriptsDailyRuns ?? 100
  let today = 0
  try { today = Number(shapeUsage?.today?.('py')) || 0 } catch { today = 0 }
  const busy = Number.isFinite(dailyLimit) && dailyLimit > 0 && today >= dailyLimit
  return full || busy ? { key: 'scripts', min: config.scriptsRepeatThreshold ?? 5 } : null
}

function workConditions({ config, pwsh, scripts, work }) {
  let candidates
  try {
    candidates = activeWorkCandidates({ pwsh, scripts, config, work })
  } catch {
    return []
  }
  // One digest, not N separate interruptions. Rejected candidates stay
  // rejected and do not re-open the condition; proposed/accepted ones are
  // already being acted on.
  const pending = candidates.filter((candidate) => (
    candidate.state === 'open' || candidate.state === 'reappeared'
  ))
  return pending.length === 0 ? [] : [{ key: 'work' }]
}

function failuresCondition({ config, failures, cwd }) {
  if (!failures) return null
  let merged
  try {
    merged = failures.merged({ cwd })
  } catch {
    return null
  }
  if (merged.all.length <= config.failureLimit) return null
  return { key: 'failures' }
}

function toolUsageCondition({ config, toolUsage }) {
  if (!toolUsage) return null
  let low
  try {
    low = toolUsage.lowUse({
      maxCalls: config.toolUsageLowCalls ?? 1,
      minAgeMs: (config.toolUsageReviewDays ?? 1) * DAY_MS,
    })
  } catch {
    return null
  }
  return low.length === 0 ? null : { key: 'toolUsage' }
}

/**
 * Evaluate the requested attention conditions.
 * @param {object} deps - stores + config + agent.
 * @param {string[]} [deps.keys] - condition keys to evaluate; default all.
 * @returns {Array<object>} active conditions in display order.
 */
export function collectConditions({
  config, store, pool, failures, scripts, pwsh, work, toolUsage, shapeUsage, agent, keys = ATTENTION_KEYS,
}) {
  const wanted = new Set(keys)
  const cwd = agent?.session?.header?.cwd
  const conditions = []
  const add = (condition) => {
    if (!condition) return
    conditions.push({ ...condition, scope: conditionScope(agent, condition.key, config) })
  }
  for (const track of ATTENTION_TRACKS) {
    if (!wanted.has(`track:${track}`)) continue
    add(trackCondition(track, { config, store, agent }))
  }
  if (wanted.has('fragments')) add(fragmentsCondition({ config, pool }))
  if (wanted.has('pwsh')) add(pwshShapeCondition({ config, pwsh, shapeUsage }))
  if (wanted.has('scripts')) add(scriptsShapeCondition({ config, scripts, shapeUsage }))
  if (wanted.has('work')) {
    for (const condition of workConditions({ config, pwsh, scripts, work })) add(condition)
  }
  if (wanted.has('failures')) add(failuresCondition({ config, failures, cwd }))
  if (wanted.has('toolUsage')) add(toolUsageCondition({ config, toolUsage }))
  return conditions
}

/**
 * Render the artifact inventory shown by a recall.
 * @param {object} artifacts - listArtifacts() result.
 * @param {'zh'|'en'} locale
 * @param {{includePaths?: boolean, max?: number}} [opts] - max=0 means full list.
 * @returns {string[]} lines without outer bullets.
 */
export function formatArtifacts(artifacts, locale, { includePaths = false, max = 0 } = {}) {
  const skills = Array.isArray(artifacts?.skills) ? [...artifacts.skills] : []
  const plugins = Array.isArray(artifacts?.plugins)
    ? artifacts.plugins.map((plugin) => {
      if (typeof plugin === 'string') return plugin
      const name = String(plugin?.name ?? '')
      return includePaths && plugin?.path ? `${name}(${plugin.path})` : name
    }).filter(Boolean)
    : []
  const rules = Array.isArray(artifacts?.rules) ? [...artifacts.rules] : []
  const cap = (items) => {
    if (max <= 0 || items.length <= max) return items
    return [...items.slice(0, max), '…']
  }
  const skillNames = cap(skills.map((name) => (includePaths ? `${name} (~/.agents/skills/${name}/SKILL.md)` : name)))
  const pluginNames = cap(plugins)
  const ruleNames = cap(rules)
  const lines = []
  lines.push(skills.length > 0
    ? t('attention.skills', { n: skills.length, names: joinList(skillNames, locale) }, locale)
    : t('attention.skillsNone', {}, locale))
  lines.push(plugins.length > 0
    ? t('attention.plugins', { n: plugins.length, names: joinList(pluginNames, locale) }, locale)
    : t('attention.pluginsNone', {}, locale))
  lines.push(rules.length > 0
    ? t('attention.rules', { paths: joinList(ruleNames, locale) }, locale)
    : t('attention.rulesNone', {}, locale))
  if (max > 0 && (skills.length > max || plugins.length > max || rules.length > max)) {
    lines.push(t('attention.artifactsMore', {}, locale))
  }
  return lines
}

function eventLine(condition, locale) {
  if (condition.key === 'work') return t('attention.eventWorkDigest', {}, locale)
  if (condition.work) {
    return t('attention.eventWork', {
      id: condition.work.id,
      kind: t(`work.kind.${condition.work.kind}`, {}, locale),
      title: condition.work.title,
    }, locale)
  }
  if (condition.track !== undefined) {
    const values = {
      track: t(`track.${condition.track}`, {}, locale),
      query: condition.track,
      target: condition.compressTarget,
    }
    return t(condition.facts ? 'attention.eventFacts' : 'attention.eventTrack', values, locale)
  }
  if (condition.key === 'pwsh') return t('attention.eventPwsh', { min: condition.min ?? 5 }, locale)
  if (condition.key === 'scripts') return t('attention.eventScripts', { min: condition.min ?? 5 }, locale)
  if (condition.key === 'fragments') return t('attention.eventFragments', {}, locale)
  if (condition.key === 'toolUsage') return t('attention.eventToolUsage', {}, locale)
  return t('attention.eventFailures', {}, locale)
}

/**
 * Render one attention notice: trigger events plus optional event hints.
 * Counts and candidates are deliberately absent; the recipient re-reads the
 * live entry point before acting.
 * @param {object} input
 * @param {Array<object>} [input.conditions] - freshly-triggered conditions only.
 * @param {string[]} [input.hints] - event hints (failure→success, script ran, skill written).
 * @param {'zh'|'en'} input.locale
 * @returns {{text: string, summary: string} | null}
 */
export function renderAttention({ conditions = [], hints = [], locale }) {
  const blocks = []
  if (hints.length > 0) {
    blocks.push([t('attention.hintHead', {}, locale), ...hints.map((hint) => `- ${hint}`)].join('\n'))
  }
  if (conditions.length > 0) {
    const lines = [t('attention.triggerHead', {}, locale)]
    for (const condition of conditions) lines.push(eventLine(condition, locale))
    lines.push(t('attention.triggerFoot', {}, locale))
    blocks.push(lines.join('\n'))
  }
  if (blocks.length === 0) return null
  blocks.push(t('method.skillRefs', {}, locale))
  const summary = conditions.length > 0
    ? t('attention.summaryTriggered', {}, locale)
    : t('attention.summaryHint', {}, locale)
  return { text: blocks.join('\n\n'), summary }
}
