import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ToolUsageStore } from '../lib/tool-usage.js'

test('tool usage aggregates by tool and keeps outcome buckets', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hone-tool-usage-'))
  try {
    const store = new ToolUsageStore(dir)
    assert.equal(store.record({ tool: 'grep' }).count, 1)
    assert.equal(store.record({ tool: 'grep' }).count, 2)
    assert.equal(store.record({ tool: 'grep', outcome: 'failed' }).count, 3)
    assert.equal(store.record({ tool: 'python', outcome: 'aborted' }).count, 1)
    assert.equal(store.record({ tool: '   ' }).ok, false)

    const rows = store.list()
    assert.deepEqual(rows.map((row) => row.tool), ['grep', 'python'])
    assert.deepEqual(
      { count: rows[0].count, ok: rows[0].ok, failed: rows[0].failed, aborted: rows[0].aborted },
      { count: 3, ok: 2, failed: 1, aborted: 0 },
    )
    assert.equal(rows[1].aborted, 1)
    assert.equal(rows[0].count, rows[0].ok + rows[0].failed + rows[0].aborted)
    assert.ok(rows[0].firstSeen <= rows[0].lastSeen)

    const reread = new ToolUsageStore(dir).list({ filter: 'PYT' })
    assert.equal(reread.length, 1)
    assert.equal(reread[0].tool, 'python')
    assert.equal(readFileSync(join(dir, 'TOOL_USAGE.jsonl'), 'utf8').trim().split('\n').length, 2,
      'one persisted row per tool, not per call')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('legacy run_py usage folds into python and keeps its counts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hone-tool-legacy-'))
  try {
    const store = new ToolUsageStore(dir)
    store.record({ tool: 'python' })
    appendFileSync(join(dir, 'TOOL_USAGE.jsonl'), `${JSON.stringify({
      tool: 'run_py', count: 7, ok: 6, failed: 1, aborted: 0,
      firstSeen: '2026-12-01T00:00:00.000Z', lastSeen: '2026-12-02T00:00:00.000Z', available: true,
    })}\n`, 'utf8')
    const rows = store.list()
    assert.equal(rows.length, 1)
    assert.equal(rows[0].tool, 'python')
    assert.equal(rows[0].count, 8)
    assert.equal(rows[0].ok, 7)
    assert.equal(store.record({ tool: 'python' }).count, 9)
    assert.ok(store.read().every((row) => row.tool !== 'run_py'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('registered roster adds zero-use rows and low-use candidates ignore absent tools', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hone-tool-roster-'))
  try {
    const store = new ToolUsageStore(dir)
    store.record({ tool: 'grep' })
    assert.equal(store.observe(['grep', 'read', 'glob']).added, 2)
    const rows = store.list()
    assert.equal(rows.length, 3, 'the complete roster is in the ledger, not only called tools')
    assert.equal(rows.find((row) => row.tool === 'read').count, 0)
    assert.equal(rows.find((row) => row.tool === 'read').lastSeen, null)

    assert.deepEqual(store.lowUse({ maxCalls: 0, minAgeMs: 0 }).map((row) => row.tool), ['glob', 'read'])
    assert.equal(store.lowUse({ maxCalls: 0, minAgeMs: 86400000 }).length, 0, 'a new registration is not low-use yet')
    assert.equal(store.lowUse({ maxCalls: 0, minAgeMs: 86400000, now: Date.now() + 2 * 86400000 }).length, 2)

    assert.equal(store.observe(['grep']).added, 0)
    assert.equal(store.lowUse({ maxCalls: 0, minAgeMs: 0 }).length, 0, 'absent tools do not trigger review')
    assert.equal(store.list().length, 3, 'unavailable history is kept, not deleted')
    store.observe(['grep', 'read', 'glob'])
    assert.equal(store.list().find((row) => row.tool === 'grep').count, 1, 're-observing keeps the call count')
    assert.equal(store.list().find((row) => row.tool === 'read').count, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('low-use and list use the live mounted face, not cross-session availability', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hone-tool-face-'))
  try {
    const store = new ToolUsageStore(dir)
    store.observe(['grep', 'read', 'make_29', 'refactor_start'])
    store.record({ tool: 'grep' })
    const mounted = ['grep', 'read']
    assert.deepEqual(
      store.lowUse({ maxCalls: 0, minAgeMs: 0, mounted }).map((row) => row.tool),
      ['read'],
      'tools outside the current live face are not low-use candidates',
    )
    const rows = store.list({ mounted })
    assert.equal(rows.find((row) => row.tool === 'grep').available, true)
    assert.equal(rows.find((row) => row.tool === 'read').available, true)
    assert.equal(rows.find((row) => row.tool === 'make_29').available, false)
    assert.equal(rows.find((row) => row.tool === 'refactor_start').available, false)
    assert.deepEqual(
      store.lowUse({ maxCalls: 0, minAgeMs: 0, mounted: ['make_29'] }).map((row) => row.tool),
      ['make_29'],
      'another preset face sees only its own mounted tools',
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
