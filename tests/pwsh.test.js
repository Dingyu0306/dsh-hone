import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/index.js'
import { dayOffset, PwshStore } from '../lib/pwsh.js'
import { todayStamp } from '../lib/store.js'
import { ScriptStore } from '../lib/scripts.js'

const CWD = 'D:/p'

function makeEnv(overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'hone-pwsh-'))
  const state = { listeners: {}, tool: null }
  const ctx = {
    tools: { register(tool) { if (tool.name === 'memory') state.tool = tool; return () => {} }, get() { return {} } },
    systemPrompt: { context() { return () => {} }, section() { return () => {} } },
    effect(fn) { return fn() },
    on(event, listener) { state.listeners[event] = listener; return () => {} },
    get() { return undefined },
  }
  apply(ctx, { memoryDir: dir, branchFilter: false, ...overrides })
  return { dir, state, pwsh: new PwshStore(dir), scripts: new ScriptStore(dir) }
}
const execOf = (agent, name, args = {}) => ({ name, arguments: args, agent, signal: { aborted: false } })
const ok = { isError: false, value: {} }
const err = { isError: true, error: { message: 'boom', info: { code: 'E' } } }

test('raw journal: one row per call, newest first, substring filter, no shape merging', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hone-pwsh-raw-'))
  try {
    const store = new PwshStore(dir)
    store.record({ command: 'node --test "a.js"', cwd: CWD })
    store.record({ command: 'node --test "b.js"', cwd: CWD })
    const rows = store.read()
    assert.equal(rows.length, 2, 'two similar commands stay two raw rows — no code-side normalization')
    assert.ok(rows[0].command.includes('"a.js"') && rows[1].command.includes('"b.js"'))
    assert.ok(typeof rows[0].time === 'string')
    const newest = store.list()
    assert.ok(newest[0].command.includes('"b.js"'), 'newest first')
    assert.equal(store.list({ filter: 'a.js' }).length, 1, 'filter is a plain substring, not similarity')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('day shards keep yesterday’s samples; shards older than the retention window are pruned; forget matches substrings', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hone-pwsh-retain-'))
  try {
    const store = new PwshStore(dir, { retentionDays: 2 })
    mkdirSync(store.dir, { recursive: true })
    const row = (command) => `${JSON.stringify({ time: new Date().toISOString(), cwd: CWD, command })}\n`
    writeFileSync(store.fileOf(dayOffset(-3)), row('Get-Old'), 'utf8')
    writeFileSync(store.fileOf(dayOffset(-1)), row('Get-Yesterday'), 'utf8')
    store.record({ command: 'Get-Date', cwd: CWD })
    assert.deepEqual(store.days(), [dayOffset(-1), todayStamp()], 'older-than-retention shard pruned, yesterday kept')
    assert.equal(store.list({ filter: 'Get-Old' }).length, 0)
    assert.equal(store.list({ filter: 'Get-Yesterday' }).length, 1, 'yesterday is still reviewable today')
    assert.equal(store.list({ since: dayOffset(-1), until: dayOffset(-1) }).length, 1, 'since/until selects one day')
    const forgotten = store.forget('Get-Yesterday')
    assert.equal(forgotten.ok, true)
    assert.equal(forgotten.removed, 1)
    assert.equal(store.list({ filter: 'Get-Yesterday' }).length, 0)
    assert.equal(store.list({ filter: 'Get-Date' }).length, 1)
    assert.equal(store.forget('').ok, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('pwsh results are recorded raw; failures, python work and non-pwsh calls are not', () => {
  const env = makeEnv()
  try {
    const agent = { id: 'a', session: { header: { cwd: CWD } }, inject() {} }
    env.state.listeners['tools/result'](execOf(agent, 'pwsh', { command: 'Get-Date' }), ok)
    env.state.listeners['tools/result'](execOf(agent, 'pwsh', { command: 'Get-ChildItem' }), err)
    env.state.listeners['tools/result'](execOf(agent, 'pwsh', { command: 'python -c "print(1)"' }), ok)
    env.state.listeners['tools/result'](execOf(agent, 'read', { file_path: 'D:/p/a.py' }), ok)
    const rows = env.pwsh.read()
    assert.equal(rows.length, 1)
    assert.equal(rows[0].command, 'Get-Date')
    assert.equal(env.scripts.count(), 1, 'python work goes to the script journal instead')
    assert.equal(env.scripts.read()[0].kind, 'inline')
  } finally {
    rmSync(env.dir, { recursive: true, force: true })
  }
})

test('default retention is 0: old day shards are never auto-pruned, only memory forget removes rows', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hone-pwsh-keep-'))
  try {
    const store = new PwshStore(dir)
    assert.equal(store.retentionDays, 0)
    mkdirSync(store.dir, { recursive: true })
    writeFileSync(store.fileOf(dayOffset(-400)), `${JSON.stringify({ time: new Date().toISOString(), cwd: CWD, command: 'Get-VeryOld' })}\n`, 'utf8')
    store.record({ command: 'Get-Date', cwd: CWD })
    assert.equal(store.list({ filter: 'Get-VeryOld' }).length, 1, '400-day-old shard is still there — no automatic cleanup')
    store.trim()
    assert.equal(store.list({ filter: 'Get-VeryOld' }).length, 1, 'trim() with retention 0 is a no-op')
    store.forget('Get-VeryOld')
    assert.equal(store.list({ filter: 'Get-VeryOld' }).length, 0, 'only an explicit forget removes it')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
