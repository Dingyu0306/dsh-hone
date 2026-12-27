/**
 * dsh-hone — the `memory` tool: one tool, a few decisions.
 *
 *   recall    read entries / full text / fragments / ledgers / artifacts
 *   remember  record a stable fact OR a lesson (target=fragments)
 *   forget    delete an entry, remove a placed source, or clear a ledger row
 *   work      write a repeated-work proposal and record the user's decision
 *   feedback  report a problem in dsh-hone itself to the maintenance session
 *
 * Everything procedural lives in the program: scripts, thresholds, ledgers,
 * candidate selection, and the native key-memory confirmation. The model only
 * supplies the semantic content and the judgment.
 *
 * @module dsh-hone/tool
 */

import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  autoSummary, clip, entryIdFor, parseEntryBranches, parseEntryKind, parseEntrySummary,
  sessionIdOf, stripEntrySummary,
} from './store.js'
import { noteUsage } from './usage.js'
import { listArtifacts } from './artifacts.js'
import { formatArtifacts, isSubagent } from './attention.js'
import { getLocale, t } from './i18n.js'
import { PendingKeyQueue } from './keyconfirm.js'
import { activeWorkCandidates, retireWorkEvidence, WORK_STATES } from './work.js'
import { parseFragmentRef } from './fragments.js'
import { ShapeUsageStore } from './shape-usage.js'

const ACTIONS = ['recall', 'remember', 'forget', 'work', 'feedback']
const STABLE_TRACKS = ['memory', 'user', 'key', 'session', 'facts']
const FRAGMENT_TARGET = 'fragments'
const ALL_TARGETS = ['memory', 'user', 'key', 'session', 'facts', 'fragments', 'failures', 'scripts', 'pwsh', 'artifacts', 'work', 'tools', 'signals']
const REMEMBER_TARGETS = [...STABLE_TRACKS, FRAGMENT_TARGET]
const RECALL_TARGETS = ALL_TARGETS
const FORGET_TARGETS = ALL_TARGETS.filter((target) => !['artifacts', 'work', 'tools', 'signals'].includes(target))

// add 的 kind：条目性质（decision 永不进陈尸提示）。
const ADD_KINDS = ['decision', 'knowledge', 'experience']
// fragment 的 kind：碎片发育方向（knowledge→文档 / experience→技能 / method→工具），必填。
const FRAGMENT_KINDS = ['knowledge', 'experience', 'method']
// schema enum：并集。
const KINDS = ['decision', 'knowledge', 'experience', 'method']

const DEFAULT_LIMIT = { track: 30, fragments: 20, ledger: 20 }

/** Comma-separated ids (entry ids or fragment #N). */
function parseIds(raw) {
  return String(raw ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
}

/** Fragment refs: stable f-ids or legacy #N positions; null on an invalid token. */
function parseFragmentRefs(raw) {
  const parts = parseIds(raw)
  if (parts.length === 0) return []
  const refs = parts.map(parseFragmentRef)
  if (refs.some((ref) => ref === null)) return null
  return refs
}

function fragmentLine(index, entry, full) {
  const date = String(entry.time ?? '').slice(0, 10)
  const recall = entry.recallCount
    ? `已召回 ${entry.recallCount} 次（最近 ${String(entry.lastRecalledAt ?? '').slice(0, 10)}）`
    : '未召回'
  const head = `#${index} [${entry.id}] [${entry.tag}] [${entry.kind ?? '未标'}] ${date} · ${recall}`
  return full
    ? `${head} · 现象：${entry.phenomenon}／条件：${entry.condition}`
    : `${head} · ${clip(entry.phenomenon, 72)}`
}

function sanitizeSummary(raw) {
  return String(raw ?? '').replace(/[\n\r\t\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)
}

function sanitizeTag(raw) {
  return String(raw ?? '').replace(/[\n\r\t\]]/g, ' ').replace(/\s+/g, ' ').trim()
}

/** Render one tool outcome as text. */
function renderOutcome(value) {
  const lines = [String(value?.message ?? '')]
  if (Array.isArray(value?.entries) && value.entries.length > 0) {
    value.entries.forEach((entry, i) => lines.push(`${i + 1}. ${entry}`))
  }
  return lines.join('\n')
}

/**
 * Build the `memory` tool definition.
 * @param {object} config - resolved config.
 * @param {object} deps - stores + optional userQuestions/artifacts providers.
 * @returns {object} the tool definition.
 */
export function memoryTool(config, deps) {
  const { store, pool, failures, scripts, pwsh, work, toolUsage, feedback, signals } = deps
  const artifactsProvider = typeof deps.artifacts === 'function'
    ? deps.artifacts
    : (cwd) => listArtifacts({ cwd })
  const userQuestions = () => (typeof deps.userQuestions === 'function' ? deps.userQuestions() : deps.userQuestions)
  const keyQueue = deps.keyQueue ?? new PendingKeyQueue()
  const shapeUsage = new ShapeUsageStore(config.memoryDir)
  const locale = getLocale()
  const msg = (key, params) => t(`msg.${key}`, params, locale)
  const trackLabel = (track) => t(`track.${track}`, {}, locale)

  /** Validate a placement target before deleting the source. */
  const verifyGraduation = (spec) => {
    const text = String(spec ?? '').trim()
    if (!text) return { ok: true }
    const cut = text.indexOf(':')
    if (cut < 0) return { ok: false, message: msg('graduationFormat') }
    const kind = text.slice(0, cut).trim().toLowerCase()
    const value = text.slice(cut + 1).trim()
    if (!value) return { ok: false, message: msg('graduationMissing') }
    if (kind === 'none') return { ok: true }
    if (kind === 'file') {
      return existsSync(value)
        ? { ok: true }
        : { ok: false, message: msg('graduationFileMissing', { path: value }) }
    }
    if (kind === 'skill') {
      const skillFile = join(homedir(), '.agents', 'skills', value, 'SKILL.md')
      return existsSync(skillFile)
        ? { ok: true }
        : { ok: false, message: msg('graduationSkillMissing', { path: skillFile }) }
    }
    return { ok: false, message: msg('graduationKind', { kind }) }
  }

  /**
   * Build the tagged entry text. Tag order mirrors the store's canonical head:
   * `[date] [kind] [branch] [summary] body`. On replace, omitted kind/branch/
   * facts-tag inherit the old entry so the model does not have to restate
   * metadata to rewrite a line.
   * @returns {{ok: boolean, message?: string, content?: string}}
   */
  const buildContent = (target, args, existing) => {
    const content = String(args.content ?? '').trim()
    if (!content) return { ok: false, message: msg('emptyContent') }
    const lines = content.split('\n').length
    const summary = args.summary === undefined ? '' : sanitizeSummary(args.summary)
    if (lines > 2 && summary === '') return { ok: false, message: msg('summaryRequired') }

    if (target === 'facts') {
      const tag = args.tag !== undefined
        ? sanitizeTag(args.tag)
        : (() => {
          const match = /\[tag:([^\]]*)\]/.exec(String(existing ?? ''))
          return match ? sanitizeTag(match[1]) : ''
        })()
      if (!tag) return { ok: false, message: msg('factsNeedsTag') }
      return { ok: true, content: `[tag:${tag}] ${content}` }
    }

    let kind
    if (args.kind !== undefined) {
      const raw = String(args.kind).trim()
      if (raw !== '' && !ADD_KINDS.includes(raw)) return { ok: false, message: msg('kindInvalid') }
      kind = raw
    } else {
      kind = existing === undefined ? '' : (parseEntryKind(existing) ?? '')
    }

    let branches = ''
    if (target === 'key') {
      if (args.branches !== undefined) {
        branches = String(args.branches)
          .split(',')
          .map((b) => b.replace(/[\n\r\t\]]/g, ' ').trim())
          .filter(Boolean)
          .join(',')
      } else if (existing !== undefined) {
        branches = (parseEntryBranches(existing) ?? []).join(',')
      }
    }

    let text = content
    if (summary !== '') text = `[summary:${summary}] ${text}`
    if (target === 'key' && branches !== '') text = `[branch:${branches}] ${text}`
    if (kind !== '') text = `[kind:${kind}] ${text}`
    return { ok: true, content: text }
  }

  const ensureTrackReady = (target, agent) => {
    if (target === 'session') return sessionIdOf(agent) ? null : msg('sessionNeedsId')
    if (target !== 'key' && target !== 'facts') return null
    return agent?.session?.header?.cwd ? null : msg('keyNeedsCwd')
  }

  const findEntry = (target, id, agent) => {
    const entries = store.entriesOf(target, agent)
    const found = entries.find((entry) => entryIdFor(entry) === id)
    return found
  }

  /**
   * Write one entry: rewrite when an existing entry was located, otherwise
   * append. One failure shape for every track branch.
   */
  const writeEntry = (target, content, existing, agent) => {
    const outcome = existing !== undefined
      ? store.replaceById(target, entryIdFor(existing), content, agent)
      : store.add(target, content, agent)
    if (outcome.ok !== true) {
      return { ok: false, message: msg('operationFailed', { error: String(outcome.message ?? 'write failed') }), target }
    }
    return { ok: true, outcome }
  }

  /** Clear one simple ledger by substring; missing store / failed report share one error shape. */
  const clearLedger = (target, ledger, label, run, messageKey, filter) => {
    if (!ledger) return { ok: false, message: msg('operationFailed', { error: `${label} ledger unavailable` }), target }
    const report = run()
    if (report.ok !== true) {
      return { ok: false, message: msg('operationFailed', { error: 'forget failed' }), target }
    }
    return {
      ok: true,
      message: msg(messageKey, { filter, removed: report.removed, remaining: report.remaining }),
      target,
      remaining: report.remaining,
    }
  }

  /**
   * Key-track writes are queued during the turn and confirmed at
   * `agent/turn-stopping` (see keyconfirm.js) so the ask never blocks the
   * model mid-work. The queue only accepts writes when a confirmation
   * channel exists and the caller is a root session.
   */
  const keyQueueReady = (agent) => {
    if (isSubagent(agent)) return { ok: false, message: msg('keySubagent'), target: 'key' }
    const uq = userQuestions()
    if (!uq || typeof uq.ask !== 'function') return { ok: false, message: msg('keyAskUnavailable'), target: 'key' }
    return { ok: true }
  }

  const pageOf = (rawLimit, rawOffset, fallback) => {
    const limit = Number.isFinite(Number(rawLimit)) && Number(rawLimit) > 0
      ? Math.floor(Number(rawLimit))
      : fallback
    const offset = Number.isFinite(Number(rawOffset)) && Number(rawOffset) > 0
      ? Math.floor(Number(rawOffset))
      : 0
    return { limit, offset }
  }

  const countMessage = (label, shown, total) => (
    shown === total
      ? msg('recallCount', { track: label, shown })
      : msg('recallCountPaged', { track: label, shown, total })
  )

  /** Page one program ledger and attach its on-demand method. */
  const ledgerPage = (target, rows, args, methodKey, mapEntry) => {
    const { limit, offset } = pageOf(args.limit, args.offset, DEFAULT_LIMIT.ledger)
    const page = rows.slice(offset, offset + limit)
    return {
      ok: true,
      message: `${countMessage(trackLabel(target), page.length, rows.length)}\n\n${t(methodKey, {}, locale)}\n\n${t('method.skillRefs', {}, locale)}`,
      target,
      entries: page.map(mapEntry),
      total: rows.length,
    }
  }

  return {
    name: config.toolName,
    get description() {
      return t('memory.desc', {}, locale)
    },
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ACTIONS,
          get description() { return t('param.action', {}, locale) },
        },
        target: {
          type: 'string',
          enum: ALL_TARGETS,
          get description() { return t('param.target', {}, locale) },
        },
        id: { type: 'string', get description() { return t('param.id', {}, locale) } },
        ids: { type: 'string', get description() { return t('param.ids', {}, locale) } },
        filter: { type: 'string', get description() { return t('param.filter', {}, locale) } },
        detail: {
          type: 'string',
          enum: ['index', 'full'],
          get description() { return t('param.detail', {}, locale) },
        },
        since: { type: 'string', get description() { return t('param.since', {}, locale) } },
        until: { type: 'string', get description() { return t('param.until', {}, locale) } },
        limit: { type: 'integer', get description() { return t('param.limit', {}, locale) } },
        offset: { type: 'integer', get description() { return t('param.offset', {}, locale) } },
        content: { type: 'string', get description() { return t('param.content', {}, locale) } },
        state: {
          type: 'string',
          enum: WORK_STATES,
          get description() { return t('param.state', {}, locale) },
        },
        summary: { type: 'string', get description() { return t('param.summary', {}, locale) } },
        kind: {
          type: 'string',
          enum: KINDS,
          get description() { return t('param.kind', {}, locale) },
        },
        tag: { type: 'string', get description() { return t('param.tag', {}, locale) } },
        branches: { type: 'string', get description() { return t('param.branches', {}, locale) } },
        phenomenon: { type: 'string', get description() { return t('param.phenomenon', {}, locale) } },
        condition: { type: 'string', get description() { return t('param.condition', {}, locale) } },
        graduated_to: { type: 'string', get description() { return t('param.graduatedTo', {}, locale) } },
      },
      required: ['action'],
      // 模型生成参数时就能看到条件必填：记住碎片必须四件套齐，不能拿 content/summary 顶替。
      allOf: [
        {
          if: {
            properties: { action: { const: 'remember' }, target: { const: 'fragments' } },
            required: ['action', 'target'],
          },
          then: { required: ['phenomenon', 'condition', 'tag', 'kind'] },
        },
        {
          // recall 不允许只给 filter/tag 探路：必须指明 target，或只给 id 取单条全文。
          if: { properties: { action: { const: 'recall' } }, required: ['action'] },
          then: { anyOf: [{ required: ['target'] }, { required: ['id'] }] },
        },
      ],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          message: { type: 'string' },
          target: { type: 'string' },
          entries: { type: 'array', items: { type: 'string' } },
          total: { type: 'integer' },
          remaining: { type: 'integer' },
        },
        required: ['ok', 'message'],
      },
      render: (_args, value) => [{ type: 'text', text: renderOutcome(value) }],
    },
    async execute(args, exec) {
      const action = args.action
      const target = args.target
      const agent = exec?.agent
      const cwd = agent?.session?.header?.cwd

      if (!ACTIONS.includes(action)) return { ok: false, message: msg('unknownAction', { action }) }

      try {
        // ── recall ──────────────────────────────────────────────────────
        if (action === 'recall') {
          const id = String(args.id ?? '').trim()
          if (id !== '') {
            if (target === FRAGMENT_TARGET) {
              const ref = parseFragmentRef(id)
              if (ref === null) return { ok: false, message: msg('fragmentBadId', { id }), target }
              const listed = pool.list()
              const hit = ref.kind === 'id'
                ? listed.find(({ entry }) => entry.id === ref.value)
                : (ref.value <= listed.length ? listed[ref.value - 1] : undefined)
              if (hit === undefined) {
                return {
                  ok: false,
                  message: ref.kind === 'id'
                    ? msg('fragmentStableNotFound', { id: ref.value })
                    : msg('fragmentIdNotFound', { index: ref.value }),
                  target,
                }
              }
              pool.noteRecalls?.([hit.entry.id])
              return {
                ok: true,
                message: msg('recallCount', { track: trackLabel(target), shown: 1 }),
                target,
                entries: [fragmentLine(hit.index, hit.entry, true)],
              }
            }
            if (target !== undefined && !STABLE_TRACKS.includes(target)) {
              return { ok: false, message: msg('recallIdTargetInvalid'), target: String(target) }
            }
            const tracks = target === undefined ? STABLE_TRACKS : [target]
            for (const track of tracks) {
              const noCwd = ensureTrackReady(track, agent)
              if (noCwd !== null) continue
              let entries
              try {
                entries = store.entriesOf(track, agent)
              } catch {
                continue
              }
              const found = entries.find((entry) => entryIdFor(entry) === id)
              if (found !== undefined) {
                noteUsage(config.memoryDir, id)
                return {
                  ok: true,
                  message: msg('recallCount', { track: trackLabel(track), shown: 1 }),
                  target: track,
                  entries: [stripEntrySummary(found)],
                }
              }
            }
            return { ok: false, message: msg('recallNotFound', { id }) }
          }

          if (target === undefined) return { ok: false, message: msg('recallNoTarget') }
          if (!RECALL_TARGETS.includes(target)) return { ok: false, message: msg('recallTargetInvalid', { target: String(target) }) }

          if (STABLE_TRACKS.includes(target)) {
            const noCwd = ensureTrackReady(target, agent)
            if (noCwd !== null) return { ok: false, message: noCwd, target }
            const entries = store.entriesOf(target, agent)
            const q = String(args.filter ?? '').trim().toLowerCase()
            const matched = q === '' ? entries : entries.filter((entry) => entry.toLowerCase().includes(q))
            const { limit, offset } = pageOf(args.limit, args.offset, DEFAULT_LIMIT.track)
            const page = matched.slice(offset, offset + limit)
            const summary = countMessage(trackLabel(target), page.length, matched.length)
            return {
              ok: true,
              message: matched.length === 0
                ? `${summary}\n${msg('recallEmptyHint', { target })}`
                : summary,
              target,
              entries: page.map((entry) => `[${entryIdFor(entry)}] ${parseEntrySummary(entry) || autoSummary(entry)}`),
              total: matched.length,
            }
          }

          if (target === FRAGMENT_TARGET) {
            const detail = String(args.detail ?? 'index').trim()
            if (!['index', 'full'].includes(detail)) return { ok: false, message: msg('fragmentDetailInvalid'), target }
            const rawIds = parseIds(args.ids)
            if (rawIds.length > 0) {
              const listed = pool.list()
              const byId = new Map(listed.map((row) => [row.entry.id, row]))
              const found = [...new Set(rawIds)].map((value) => byId.get(value)).filter(Boolean)
              const missing = rawIds.filter((value) => !byId.has(value))
              if (found.length === 0) {
                return { ok: false, message: msg('fragmentStableNotFound', { id: rawIds.join(', ') }), target }
              }
              pool.noteRecalls?.(found.map(({ entry }) => entry.id))
              return {
                ok: true,
                message: `${msg('recallCount', { track: trackLabel(target), shown: found.length })}${missing.length ? `（未找到：${missing.join(', ')}）` : ''}`,
                target,
                entries: found.map(({ index, entry }) => fragmentLine(index, entry, true)),
                total: found.length,
              }
            }
            const q = String(args.filter ?? '').trim().toLowerCase()
            const kind = String(args.kind ?? '').trim()
            const tag = String(args.tag ?? '').trim()
            const since = String(args.since ?? '').trim()
            const until = String(args.until ?? '').trim()
            const rows = pool.list().filter(({ entry }) => {
              if (kind !== '' && String(entry.kind ?? '').trim() !== kind) return false
              if (tag !== '' && String(entry.tag ?? '').trim() !== tag) return false
              const day = String(entry.time ?? '').slice(0, 10)
              if (since !== '' && day < since) return false
              if (until !== '' && day > until) return false
              if (q === '') return true
              return [entry.tag, entry.kind, entry.phenomenon, entry.condition]
                .some((value) => String(value ?? '').toLowerCase().includes(q))
            })
            const { limit, offset } = pageOf(args.limit, args.offset, DEFAULT_LIMIT.fragments)
            const page = rows.slice(offset, offset + limit)
            pool.noteRecalls?.(page.map(({ entry }) => entry.id))
            const listing = detail === 'index'
              ? `${countMessage(trackLabel(target), page.length, rows.length)}\n${t('msg.fragmentIndexHint', {}, locale)}`
              : countMessage(trackLabel(target), page.length, rows.length)
            return {
              ok: true,
              message: rows.length === 0
                ? `${listing}\n${msg('recallEmptyHint', { target })}`
                : `${listing}\n\n${t('method.fragmentWrite', {}, locale)}`,
              target,
              entries: page.map(({ index, entry }) => fragmentLine(index, entry, detail === 'full')),
              total: rows.length,
            }
          }

          if (target === 'signals') {
            if (!signals) return { ok: false, message: msg('operationFailed', { error: 'signal ledger unavailable' }), target }
            return ledgerPage('signals', signals.list({ filter: args.filter }), args, 'method.signals',
              (entry) => {
                const head = `[${String(entry.time ?? '').slice(0, 16).replace('T', ' ')}] [${entry.kind}]`
                const bits = [entry.note, entry.excerpt].filter((value) => typeof value === 'string' && value !== '')
                const tail = entry.tokens ? `${entry.tokens} tok` : ''
                return [head, ...bits, tail].filter((value) => value !== '').join(' ｜ ')
              })
          }

          if (target === 'failures') {
            if (!failures) return { ok: false, message: msg('operationFailed', { error: 'failure ledger unavailable' }), target }
            return ledgerPage('failures', failures.list({ cwd, filter: args.filter }), args, 'attention.failuresHow',
              (entry) => `[${entry.tool}] [${entry.code}] ×${entry.count} ｜ 最近 ${String(entry.lastSeen ?? '').slice(0, 16)} ｜ 示例：${clip(entry.example ?? '', 120)}`)
          }

          if (target === 'pwsh') {
            if (!pwsh) return { ok: false, message: msg('operationFailed', { error: 'pwsh ledger unavailable' }), target }
            const threshold = config.pwshRepeatThreshold
            const page = ledgerPage('pwsh', pwsh.list({ filter: args.filter }), args, 'method.coverage',
              (entry) => {
                const mark = (entry.count ?? 0) >= threshold ? ' ★' : ''
                const sample = entry.sample && entry.sample !== entry.shape ? ` ｜ 例：${clip(entry.sample, 160)}` : ''
                return `×${entry.count}${mark} ${entry.shape}${sample}`
              })
            page.message = `${t('msg.pwshUsage', { today: shapeUsage.today('pwsh'), ledger: pwsh.read().length, limit: config.pwshLimit }, locale)}\n${page.message}`
            return page
          }

          if (target === 'scripts') {
            if (!scripts) return { ok: false, message: msg('operationFailed', { error: 'script ledger unavailable' }), target }
            const page = ledgerPage('scripts', scripts.byRuns({ filter: args.filter }), args, 'method.coverage',
              (entry) => {
                const label = entry.path ?? '(inline)'
                const viaRunPy = String(entry.lastCommand ?? '').startsWith('run_py')
                const head = `[运行 ${entry.runs ?? 0} 次${viaRunPy ? ' · run_py' : ''}] ${label}（${entry.size} 字）`
                const hint = String(entry.excerpt ?? '').split('\n')[0].slice(0, 80)
                return hint ? `${head} — ${hint}` : head
              })
            page.message = `${t('msg.scriptsUsage', { today: shapeUsage.today('py'), ledger: scripts.read().length, limit: config.scriptsLimit }, locale)}\n${page.message}`
            return page
          }

          if (target === 'work') {
            if (!work) return { ok: false, message: msg('operationFailed', { error: 'work candidate store unavailable' }), target }
            const active = activeWorkCandidates({ pwsh, scripts, config, work })
            const rowsById = new Map(active.map((candidate) => [candidate.id, candidate]))
            for (const record of work.read()) {
              if (!rowsById.has(record.id)) rowsById.set(record.id, record)
            }
            let rows = [...rowsById.values()]
            const q = String(args.filter ?? '').trim().toLowerCase()
            if (q !== '') {
              rows = rows.filter((row) => [
                row.id, row.kind, row.title, row.state, row.proposal, row.artifact,
              ].join(' ').toLowerCase().includes(q))
            }
            rows.sort((a, b) => (
              (b.count ?? 0) - (a.count ?? 0)
              || String(b.lastSeen ?? b.updatedAt ?? '').localeCompare(String(a.lastSeen ?? a.updatedAt ?? ''))
            ))
            const { limit, offset } = pageOf(args.limit, args.offset, DEFAULT_LIMIT.ledger)
            const page = rows.slice(offset, offset + limit)
            return {
              ok: true,
              message: `${countMessage(trackLabel('work'), page.length, rows.length)}\n\n${t('method.coverage', {}, locale)}\n\n${t('method.skillRefs', {}, locale)}`,
              target,
              total: rows.length,
              entries: page.map((row) => {
                const state = t(`work.state.${row.state ?? 'open'}`, {}, locale)
                const kind = t(`work.kind.${row.kind}`, {}, locale)
                const first = String(row.firstSeen ?? '').slice(0, 10)
                const last = String(row.lastSeen ?? '').slice(0, 10)
                const dates = first && last && first !== last ? `${first}→${last}` : (first || last)
                const parts = [`[${row.id}] [${state}] ${kind} ${row.title} ×${row.count ?? 0}${dates ? `（${dates}）` : ''}`]
                if (row.proposal) parts.push(`提案：${clip(row.proposal, 160)}`)
                if (row.artifact) parts.push(`落位：${row.artifact}`)
                const examples = [...new Set((Array.isArray(row.samples) && row.samples.length > 0
                  ? row.samples
                  : [row.example]).map((value) => String(value ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean))]
                  .filter((value) => value !== row.title)
                examples.slice(0, 2).forEach((example, i) => parts.push(`例${i + 1}：${clip(example, 160)}`))
                return parts.join(' ｜ ')
              }),
            }
          }

          if (target === 'tools') {
            if (!toolUsage) return { ok: false, message: msg('operationFailed', { error: 'tool usage ledger unavailable' }), target }
            const result = ledgerPage('tools', toolUsage.list({ filter: args.filter }), args, 'method.tools',
              (entry) => {
                const seen = entry.count === 0
                  ? `未调用 · 登记 ${String(entry.registeredAt ?? entry.firstSeen ?? '').slice(0, 16)}`
                  : `最近 ${String(entry.lastSeen ?? '').slice(0, 16)}`
                const absent = entry.available === false ? ' · 不在当前工具面' : ''
                return `×${entry.count ?? 0} [${entry.tool}] 成功 ${entry.ok ?? 0} · 失败 ${entry.failed ?? 0} · 中止 ${entry.aborted ?? 0} ｜ ${seen}${absent}`
              })
            const days = config.toolUsageReviewDays ?? 1
            const calls = config.toolUsageLowCalls ?? 1
            const q = String(args.filter ?? '').trim().toLowerCase()
            const low = toolUsage.lowUse({ maxCalls: calls, minAgeMs: days * 24 * 60 * 60 * 1000 })
              .filter((row) => q === '' || row.tool.toLowerCase().includes(q))
            result.message += `\n\n${t('method.toolsReview', { days, calls }, locale)}`
            if (low.length > 0) result.message += `\n${low.map((row) => `${row.tool} ×${row.count ?? 0}`).join(' · ')}`
            return result
          }

          if (target === 'artifacts') {
            const inventory = artifactsProvider(cwd) || {}
            return {
              ok: true,
              message: msg('recallArtifacts'),
              target,
              entries: formatArtifacts(inventory, locale, { includePaths: true, max: 0 }),
            }
          }

          return { ok: false, message: msg('recallTargetInvalid', { target: String(target) }) }
        }

        // ── work ────────────────────────────────────────────────────────
        if (action === 'work') {
          if (!work) return { ok: false, message: msg('operationFailed', { error: 'work candidate store unavailable' }), target: 'work' }
          const id = String(args.id ?? '').trim()
          const state = String(args.state ?? '').trim()
          if (!WORK_STATES.includes(state)) return { ok: false, message: msg('workStateInvalid'), target: 'work' }
          const candidate = activeWorkCandidates({ pwsh, scripts, config, work }).find((row) => row.id === id)
          if (!candidate) return { ok: false, message: msg('workMissing', { id }), target: 'work' }

          const now = new Date().toISOString()
          const patch = { ...candidate, state }
          if (state === 'proposed') {
            const proposal = String(args.content ?? '').trim()
            if (!proposal) return { ok: false, message: msg('workProposalRequired'), target: 'work' }
            patch.proposal = clip(proposal, 600)
            patch.proposedAt = now
          } else if (state === 'accepted') {
            patch.acceptedAt = now
          } else if (state === 'built') {
            const artifact = String(args.graduated_to ?? '').trim()
            if (!artifact || /^none\s*:/i.test(artifact)) {
              return { ok: false, message: msg('workBuiltNeedsPlacement'), target: 'work' }
            }
            const graduation = verifyGraduation(artifact)
            if (graduation.ok !== true) return { ok: false, message: graduation.message, target: 'work' }
            patch.artifact = artifact
            patch.builtAt = now
            patch.retiredAt = now
          } else if (state === 'rejected') {
            patch.rejectedAt = now
            patch.retiredAt = now
          }

          const written = work.upsert(id, patch)
          if (written.ok !== true) {
            return { ok: false, message: msg('workUpdateFailed', { error: 'write failed' }), target: 'work' }
          }
          let removed = 0
          if (state === 'built' || state === 'rejected') {
            removed = retireWorkEvidence(candidate, { pwsh, scripts }).removed ?? 0
          }
          if (state === 'proposed') return { ok: true, message: msg('workProposed', { id }), target: 'work' }
          if (state === 'accepted') return { ok: true, message: msg('workAccepted', { id }), target: 'work' }
          if (state === 'built') {
            return { ok: true, message: msg('workBuilt', { id, removed, artifact: patch.artifact }), target: 'work' }
          }
          return { ok: true, message: msg('workRejected', { id, removed }), target: 'work' }
        }

        // ── feedback ────────────────────────────────────────────────────
        if (action === 'feedback') {
          if (typeof feedback?.submit !== 'function') {
            return { ok: false, message: msg('feedbackUnavailable') }
          }
          const outcome = await feedback.submit({ agent, content: args.content, signal: exec?.signal })
          if (outcome?.ok === true) {
            return { ok: true, message: msg('feedbackSent', { id: outcome.id, target: outcome.target }) }
          }
          if (outcome?.reason === 'empty') return { ok: false, message: msg('feedbackEmpty') }
          if (outcome?.reason === 'no-session') return { ok: false, message: msg('feedbackNoSession') }
          if (outcome?.reason === 'no-target') return { ok: false, message: msg('feedbackNoTarget') }
          if (outcome?.reason === 'self') return { ok: false, message: msg('feedbackSelf') }
          if (outcome?.reason === 'unavailable') return { ok: false, message: msg('feedbackUnavailable') }
          if (outcome?.reason === 'delivery') {
            return {
              ok: false,
              message: msg('feedbackDeliveryFailed', { id: outcome.id, error: outcome.error }),
            }
          }
          return { ok: false, message: msg('operationFailed', { error: String(outcome?.error ?? 'feedback failed') }) }
        }

        // ── remember ────────────────────────────────────────────────────
        if (action === 'remember') {
          if (target === undefined) return { ok: false, message: msg('missingTarget') }
          if (!REMEMBER_TARGETS.includes(target)) return { ok: false, message: msg('rememberTargetInvalid', { target: String(target) }) }
          const noCwd = ensureTrackReady(target, agent)
          if (noCwd !== null) return { ok: false, message: noCwd, target }

          if (target === FRAGMENT_TARGET) {
            const rawId = String(args.id ?? '').trim()
            const ref = rawId === '' ? null : parseFragmentRef(rawId)
            if (rawId !== '' && ref === null) {
              return { ok: false, message: msg('fragmentBadId', { id: rawId }), target }
            }
            const phenomenon = String(args.phenomenon ?? '').trim()
            const condition = String(args.condition ?? '').trim()
            const tag = sanitizeTag(args.tag)
            const kind = String(args.kind ?? '').trim()
            if (!phenomenon || !condition || !tag || !kind) return { ok: false, message: msg('fragmentMissing') }
            if (!FRAGMENT_KINDS.includes(kind)) return { ok: false, message: msg('fragmentKindInvalid') }
            if (ref !== null) {
              const outcome = ref.kind === 'id'
                ? pool.updateById(ref.value, { phenomenon, condition, tag, kind })
                : pool.updateByIndex(ref.value, { phenomenon, condition, tag, kind })
              if (outcome.ok !== true) {
                return {
                  ok: false,
                  message: ref.kind === 'id'
                    ? msg('fragmentStableNotFound', { id: ref.value })
                    : msg('fragmentIdNotFound', { index: ref.value }),
                  target,
                }
              }
              return {
                ok: true,
                message: ref.kind === 'id'
                  ? msg('fragmentRewrittenStable', { id: ref.value })
                  : msg('fragmentRewritten', { index: ref.value }),
                target,
              }
            }
            const outcome = pool.append({ phenomenon, condition, tag, kind, cwd, ttlDays: config.fragmentTtlDays })
            return { ok: true, message: msg('fragmentAdded', { tag, count: outcome.count }), target }
          }

          const id = String(args.id ?? '').trim()
          let existing
          if (id !== '') {
            existing = findEntry(target, id, agent)
            if (existing === undefined) return { ok: false, message: msg('idNotFound', { id, target: trackLabel(target) }), target }
          } else if (target === 'facts') {
            const wantedTag = sanitizeTag(args.tag)
            if (wantedTag === '') return { ok: false, message: msg('factsNeedsTag'), target }
            existing = store.entriesOf('facts', agent).find((entry) => entry.includes(`[tag:${wantedTag}]`))
          }

          const built = buildContent(target, args, existing)
          if (built.ok !== true) return { ok: false, message: built.message, target }

          if (target === 'key') {
            const ready = keyQueueReady(agent)
            if (ready.ok !== true) return ready
            keyQueue.add(agent, {
              id: existing === undefined ? undefined : entryIdFor(existing),
              content: built.content,
            })
            return { ok: true, message: msg('keyQueued'), target }
          }

          if (target === 'facts') {
            const written = writeEntry('facts', built.content, existing, agent)
            if (written.ok !== true) return written
            const tag = sanitizeTag(args.tag)
              || sanitizeTag((/\[tag:([^\]]*)\]/.exec(String(existing ?? '')) ?? [])[1] ?? '')
            return {
              ok: true,
              message: msg(existing !== undefined ? 'factsUpserted' : 'factsAdded', {
                tag, count: written.outcome.total ?? 0,
              }),
              target,
            }
          }

          const written = writeEntry(target, built.content, existing, agent)
          if (written.ok !== true) return written
          return existing !== undefined
            ? { ok: true, message: msg('rememberReplaced', { track: trackLabel(target), id: written.outcome.id ?? id }), target }
            : { ok: true, message: msg('rememberAdded', { track: trackLabel(target) }), target }
        }

        // ── forget ──────────────────────────────────────────────────────
        if (action === 'forget') {
          if (target === undefined) return { ok: false, message: msg('missingTarget') }
          if (!FORGET_TARGETS.includes(target)) return { ok: false, message: msg('forgetTargetInvalid', { target: String(target) }) }
          const noCwd = ensureTrackReady(target, agent)
          if (noCwd !== null) return { ok: false, message: noCwd, target }

          if (STABLE_TRACKS.includes(target)) {
            const ids = parseIds(args.ids)
            if (ids.length === 0) return { ok: false, message: msg('emptyIds'), target }
            const graduation = verifyGraduation(args.graduated_to)
            if (graduation.ok !== true) return { ok: false, message: graduation.message, target }
            const outcome = store.removeByIds(target, ids, agent)
            if (outcome.ok !== true) {
              if (Array.isArray(outcome.missing) && outcome.missing.length > 0) {
                return { ok: false, message: msg('missingIds', { ids: outcome.missing.join(', ') }), target }
              }
              return { ok: false, message: msg('operationFailed', { error: String(outcome.message ?? 'delete failed') }), target }
            }
            return { ok: true, message: msg('forgetDone', { target: trackLabel(target), count: outcome.removed }), target, total: outcome.total }
          }

          if (target === FRAGMENT_TARGET) {
            const refs = parseFragmentRefs(args.ids)
            if (refs === null) return { ok: false, message: msg('badIds', { ids: String(args.ids ?? '') }), target }
            if (refs.length === 0) return { ok: false, message: msg('emptyIds'), target }
            if (String(args.graduated_to ?? '').trim() === '') {
              return { ok: false, message: msg('forgetGraduatedRequired'), target }
            }
            const graduation = verifyGraduation(args.graduated_to)
            if (graduation.ok !== true) return { ok: false, message: graduation.message, target }
            const outcome = pool.removeByRefs(refs)
            if (outcome.ok !== true || outcome.moved === 0) {
              return { ok: false, message: msg('forgetNoMatch', { filter: String(args.ids ?? '') }), target }
            }
            return { ok: true, message: msg('forgetFragmentsDone', { count: outcome.moved }), target }
          }

          const filter = String(args.filter ?? '').trim()
          if (filter === '') return { ok: false, message: msg('emptyFilter'), target }

          if (target === 'failures') {
            if (!failures) return { ok: false, message: msg('operationFailed', { error: 'failure ledger unavailable' }), target }
            const global = failures.forget(filter, 'global')
            const project = failures.forget(filter, 'project', cwd)
            const removed = (global.removed ?? 0) + (project.removed ?? 0)
            return { ok: true, message: msg('failuresForgotten', { filter, removed }), target }
          }

          if (target === 'pwsh') {
            return clearLedger('pwsh', pwsh, 'pwsh', () => pwsh.forget(filter), 'pwshForgotten', filter)
          }

          if (target === 'scripts') {
            return clearLedger('scripts', scripts, 'script', () => scripts.forget({ match: filter }), 'scriptsForgotten', filter)
          }

          return { ok: false, message: msg('forgetTargetInvalid', { target: String(target) }) }
        }

        return { ok: false, message: msg('unknownAction', { action }) }
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) }
      }
    },
  }
}
