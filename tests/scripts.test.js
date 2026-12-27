import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/index.js'
import { ScriptStore } from '../lib/scripts.js'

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
    store.recordInline({ code: 'print(1)', cwd: CWD, command: 'run_py' })
    store.recordInline({ code: 'print(1)', cwd: CWD, command: 'run_py' })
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

test('cap evicts oldest; legacy aggregated rows are ignored; forget matches substrings', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hone-scripts-cap-'))
  try {
    writeFileSync(join(dir, 'SCRIPTS.jsonl'), `${JSON.stringify({ kind: 'inline', key: 'abc', runs: 9, excerpt: 'legacy' })}\n`, 'utf8')
    const store = new ScriptStore(dir, { limit: 2 })
    assert.equal(store.count(), 0, 'rows without time are legacy and ignored')
    store.recordInline({ code: 'print(1)', cwd: CWD, command: 'run_py' })
    store.recordInline({ code: 'print(2)', cwd: CWD, command: 'run_py' })
    store.recordInline({ code: 'print(3)', cwd: CWD, command: 'run_py' })
    assert.equal(store.count(), 2)
    assert.ok(store.list().every((r) => !r.excerpt.includes('print(1)')), 'oldest evicted')
    const out = store.forget({ match: 'print(2)' })
    assert.equal(out.ok, true)
    assert.equal(out.removed, 1)
    assert.equal(store.count(), 1)
    assert.equal(store.forget({ match: '' }).ok, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('pwsh python -c, run_py inline and run_py file all land in the script journal; failures do not', () => {
  const env = makeEnv()
  try {
    const agent = { id: 'a', session: { header: { cwd: CWD } }, inject() {} }
    env.state.listeners['tools/result'](execOf(agent, 'pwsh', { command: 'python -c "print(1)"' }), ok)
    env.state.listeners['tools/result'](execOf(agent, 'run_py', { code: 'print(2)' }), ok)
    env.state.listeners['tools/result'](execOf(agent, 'run_py', { file: 'D:/p/a.py' }), ok)
    env.state.listeners['tools/result'](execOf(agent, 'run_py', { code: 'print(3)' }), fail)
    env.state.listeners['tools/result'](execOf(agent, 'run_py', { code: 'print(4)' }), { isError: false, value: { ok: false, exit_code: 1 } })
    env.state.listeners['tools/result'](execOf(agent, 'pwsh', { command: 'Get-Date' }), ok)
    const rows = env.scripts.read()
    assert.equal(rows.length, 3)
    assert.deepEqual(rows.map((r) => r.kind), ['inline', 'inline', 'script'])
    assert.equal(rows[0].command, 'python -c "print(1)"')
    assert.equal(rows[1].command, 'run_py')
    assert.ok(rows[2].command.startsWith('run_py file:'))
    assert.ok(rows[2].path.endsWith('a.py'))
  } finally {
    rmSync(env.dir, { recursive: true, force: true })
  }
})
