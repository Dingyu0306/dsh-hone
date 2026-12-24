import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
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
    assert.equal(store.record({ tool: 'run_py', outcome: 'aborted' }).count, 1)
    assert.equal(store.record({ tool: '   ' }).ok, false)

    const rows = store.list()
    assert.deepEqual(rows.map((row) => row.tool), ['grep', 'run_py'])
    assert.deepEqual(
      { count: rows[0].count, ok: rows[0].ok, failed: rows[0].failed, aborted: rows[0].aborted },
      { count: 3, ok: 2, failed: 1, aborted: 0 },
    )
    assert.equal(rows[1].aborted, 1)
    assert.equal(rows[0].count, rows[0].ok + rows[0].failed + rows[0].aborted)
    assert.ok(rows[0].firstSeen <= rows[0].lastSeen)

    const reread = new ToolUsageStore(dir).list({ filter: 'RUN' })
    assert.equal(reread.length, 1)
    assert.equal(reread[0].tool, 'run_py')
    assert.equal(readFileSync(join(dir, 'TOOL_USAGE.jsonl'), 'utf8').trim().split('\n').length, 2,
      'one persisted row per tool, not per call')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
