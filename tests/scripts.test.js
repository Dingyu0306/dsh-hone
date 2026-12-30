import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/index.js'
import { ScriptStore } from '../lib/scripts.js'
import { dayOffset } from '../lib/pwsh.js'
import { todayStamp } from '../lib/store.js'

const CWD = 'D:/p'

function makeEnv(overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'hone-scripts-'))
  const state = { listeners: {}, tool: null }
  const ctx = {
    tools: { register(tool) { if (tool.name === 'memory') state.tool = tool; return () => {} }, get() { return {} } },
    systemPrompt: { context() { return () => {} }, section() { return () => {} } },
    effect(fn) { return fn() },
    on(event, listener) { state.listeners[event] = listener; return () => {} },
    get() { return undefined },
  }
  apply(ctx, { memoryDir: dir, branchFilter: false, ...overrides })
  return { dir, state, scripts: new ScriptStore(dir) }
}
const execOf = (agent, name, args = {}) => ({ name, arguments: args, agent, signal: { aborted: false } })
const ok = { isError: false, value: {} }
const fail = { isError: true, error: { message: 'boom', info: { code: 'E' } } }

test('inline and script runs append one raw row each — no fingerprint grouping or run counts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hone-scripts-raw-'))
  try {
    const store = new ScriptStore(dir)
    store.recordInline({ code: 'print(1)', cwd: CWD, command: 'python' })
    store.recordInline({ code: 'print(1)', cwd: CWD, command: 'python' })
    store.recordRun({ path: 'D:/p/a.py', cwd: CWD, command: 'python a.py' })
    store.recordRun({ path: 'D:/p/a.py', cwd: CWD, command: 'python a.py' })
    const rows = store.read()
    assert.equal(rows.length, 4, 'identical snippets stay separate raw rows — similarity is left to the LLM')
    assert.deepEqual(rows.map((r) => r.kind), ['inline', 'inline', 'script', 'script'])
    assert.ok(!('runs' in rows[0]) && !('key' in rows[0]), 'no counter/fingerprint fields')
    const newest = store.list()
    assert.equal(newest[0].kind, 'script', 'newest first')
    assert.equal(store.list({ filter: 'a.py' }).length, 2)
    assert.equal(store.list({ filter: 'print(1)' }).length, 2, 'excerpt substring filter')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('day shards keep yesterday’s samples; legacy aggregated rows are ignored; forget matches substrings', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hone-scripts-retain-'))
  try {
    writeFileSync(join(dir, 'SCRIPTS.jsonl'), `${JSON.stringify({ kind: 'inline', key: 'abc', runs: 9, excerpt: 'legacy' })}\n`, 'utf8')
    const store = new ScriptStore(dir, { retentionDays: 2 })
    assert.equal(store.count(), 0, 'legacy root-level aggregated rows are not read')
    mkdirSync(store.dir, { recursive: true })
    writeFileSync(store.fileOf(dayOffset(-3)), `${JSON.stringify({ time: new Date().toISOString(), cwd: CWD, kind: 'inline', excerpt: 'old', command: 'python' })}\n`, 'utf8')
    writeFileSync(store.fileOf(dayOffset(-1)), `${JSON.stringify({ time: new Date().toISOString(), cwd: CWD, kind: 'inline', excerpt: 'print(9)', command: 'python' })}\n`, 'utf8')
    store.recordInline({ code: 'print(1)', cwd: CWD, command: 'python' })
    assert.deepEqual(store.days(), [dayOffset(-1), todayStamp()], 'old shard pruned, yesterday kept')
    assert.equal(store.list({ filter: 'old' }).length, 0)
    assert.equal(store.list({ filter: 'print(9)' }).length, 1, 'yesterday is still reviewable today')
    assert.equal(store.list({ since: dayOffset(-1), until: dayOffset(-1) }).length, 1, 'since/until selects one day')
    const out = store.forget({ match: 'print(9)' })
    assert.equal(out.ok, true)
    assert.equal(out.removed, 1)
    assert.equal(store.count(), 1)
    assert.equal(store.forget({ match: '' }).ok, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('pwsh python -c, python inline and python file all land in the script journal; failures do not', () => {
  const env = makeEnv()
  try {
    const agent = { id: 'a', session: { header: { cwd: CWD } }, inject() {} }
    env.state.listeners['tools/result'](execOf(agent, 'pwsh', { command: 'python -c "print(1)"' }), ok)
    env.state.listeners['tools/result'](execOf(agent, 'python', { code: 'print(2)' }), ok)
    env.state.listeners['tools/result'](execOf(agent, 'python', { file: 'D:/p/a.py' }), ok)
    env.state.listeners['tools/result'](execOf(agent, 'python', { code: 'print(3)' }), fail)
    env.state.listeners['tools/result'](execOf(agent, 'python', { code: 'print(4)' }), { isError: false, value: { ok: false, exit_code: 1 } })
    env.state.listeners['tools/result'](execOf(agent, 'pwsh', { command: 'Get-Date' }), ok)
    const rows = env.scripts.read()
    assert.equal(rows.length, 3)
    assert.deepEqual(rows.map((r) => r.kind), ['inline', 'inline', 'script'])
    assert.equal(rows[0].command, 'python -c "print(1)"')
    assert.equal(rows[1].command, 'python')
    assert.ok(rows[2].command.startsWith('python file:'))
    assert.ok(rows[2].path.endsWith('a.py'))
  } finally {
    rmSync(env.dir, { recursive: true, force: true })
  }
})
