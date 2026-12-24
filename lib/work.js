/**
 * dsh-hone — repeated-work candidates.
 *
 * Raw pwsh / python ledgers answer "what did I run?". This module turns the
 * entries that already crossed their repeat threshold into a work item: one
 * stable id, a readable label, its evidence count, time span, latest example,
 * and the decision state recorded by the agent after talking with the user.
 *
 * It deliberately does not invent a semantic title or a tool name. The model
 * writes the concrete proposal (what repeats, what tool, which steps it
 * replaces) and records it here; the program owns the accounting, the
 * retirement of evidence, and re-detecting work that reappears after a build.
 *
 * @module dsh-hone/work
 */

import { createHash } from 'node:crypto'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { clip, readJsonl, withLock, writeJsonl } from './store.js'
import { pathKey } from './scripts.js'

const DAY_MS = 24 * 60 * 60 * 1000
const MAX_EXAMPLE = 300

/** States the agent may set. `open` / `reappeared` are derived, never stored. */
export const WORK_STATES = ['proposed', 'accepted', 'built', 'rejected']

/** Stable eight-hex id for a work item (independent of its mutable count). */
export function workId(kind, key) {
  return `w-${createHash('sha1').update(`${kind}\0${key}`).digest('hex').slice(0, 8)}`
}

function oneLine(text, max = 100) {
  return String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function spanDays(firstSeen, lastSeen) {
  const a = Date.parse(String(firstSeen ?? '').slice(0, 10))
  const b = Date.parse(String(lastSeen ?? '').slice(0, 10))
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) return 0
  return Math.floor((b - a) / DAY_MS)
}

function displayPath(path, cwd) {
  try {
    const rel = relative(String(cwd ?? ''), String(path))
    if (rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)) return rel
  } catch {
    // fall through to basename
  }
  return basename(String(path))
}

function makeCandidate({ kind, key, title, count, firstSeen, lastSeen, cwd, example }) {
  return {
    id: workId(kind, key),
    kind,
    key,
    title,
    count,
    firstSeen: firstSeen ?? '',
    lastSeen: lastSeen ?? '',
    spanDays: spanDays(firstSeen, lastSeen),
    cwd: cwd ?? null,
    example: clip(String(example ?? ''), MAX_EXAMPLE),
  }
}

/** Build candidate objects from the current raw ledgers (pure; no writes). */
export function collectWorkCandidates({ pwsh, scripts, config }) {
  const out = []
  const pwshMin = config?.pwshRepeatThreshold ?? 5
  const scriptsMin = config?.scriptsRepeatThreshold ?? 5

  for (const row of pwsh?.read?.() ?? []) {
    if ((row.count ?? 0) < pwshMin) continue
    const candidate = makeCandidate({
      kind: 'pwsh',
      key: row.shape,
      title: row.shape,
      count: row.count ?? 0,
      firstSeen: row.firstSeen,
      lastSeen: row.lastSeen,
      cwd: row.cwd,
      example: row.sample,
    })
    candidate.samples = Array.isArray(row.samples) && row.samples.length > 0
      ? row.samples.slice(0, 3)
      : (row.sample ? [row.sample] : [])
    out.push(candidate)
  }

  for (const row of scripts?.read?.() ?? []) {
    if ((row.runs ?? 0) < scriptsMin) continue
    if (row.path !== undefined) {
      const key = pathKey(row.path, row.cwd)
      out.push(makeCandidate({
        kind: 'script',
        key,
        title: displayPath(row.path, row.cwd),
        count: row.runs ?? 0,
        firstSeen: row.firstSeen,
        lastSeen: row.lastSeen,
        cwd: row.cwd,
        example: row.excerpt,
      }))
    } else {
      out.push(makeCandidate({
        kind: 'inline',
        key: row.key,
        title: oneLine(row.excerpt, 100) || 'inline python',
        count: row.runs ?? 0,
        firstSeen: row.firstSeen,
        lastSeen: row.lastSeen,
        cwd: row.cwd,
        example: row.excerpt,
      }))
    }
  }
  return out.sort((a, b) => (
    b.count - a.count || String(b.lastSeen).localeCompare(String(a.lastSeen))
  ))
}

/**
 * Merge current evidence with recorded decisions.
 * `open` = candidate never handled; `reappeared` = it had been built and the
 * same ledger identity crossed the threshold again. A rejected candidate stays
 * rejected: it is visible in recall history but must not re-trigger attention.
 */
export function activeWorkCandidates({ pwsh, scripts, config, work }) {
  const raw = collectWorkCandidates({ pwsh, scripts, config })
  const records = work?.read?.() ?? []
  const byId = new Map(records.map((record) => [record.id, record]))
  return raw.map((candidate) => {
    const record = byId.get(candidate.id)
    if (!record) return { ...candidate, state: 'open' }
    const state = record.state === 'built'
      ? 'reappeared'
      : (record.state ?? 'open')
    return {
      ...candidate,
      state,
      proposal: record.proposal ?? '',
      artifact: record.artifact ?? '',
    }
  })
}

/**
 * Delete exactly the ledger evidence behind a retired candidate.
 * Used when a user rejects the proposal or after a tool/skill is built.
 */
export function retireWorkEvidence(candidate, { pwsh, scripts }) {
  if (candidate?.kind === 'pwsh') return pwsh?.removeShape?.(candidate.key) ?? { removed: 0 }
  if (candidate?.kind === 'script' || candidate?.kind === 'inline') {
    return scripts?.removeIdentity?.(candidate.kind, candidate.key) ?? { removed: 0 }
  }
  return { removed: 0 }
}

/** A tiny JSONL decision store: one record per work candidate, upserted by id. */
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

  /** Merge a decision/snapshot into an existing candidate record. */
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
      console.warn('[dsh-hone] work candidate update skipped:', error?.message ?? error)
      return { ok: false }
    }
  }
}
