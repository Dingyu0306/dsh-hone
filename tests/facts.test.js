import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryStore, entryIdFor } from '../lib/store.js'
import { FragmentPool } from '../lib/fragments.js'
import { FailureStore } from '../lib/failures.js'
import { ScriptStore } from '../lib/scripts.js'
import { PwshStore } from '../lib/pwsh.js'
import { memoryTool } from '../lib/tool.js'
import { PendingKeyQueue, flushPendingKeys } from '../lib/keyconfirm.js'
import { renderSnapshot } from '../lib/snapshot.js'
import { collectConditions, renderAttention } from '../lib/attention.js'
import { resolveConfig } from '../lib/config.js'

const CWD = 'D:/p'

function setup(overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'hone-facts-'))
  const config = resolveConfig({ memoryDir: dir, branchFilter: false, ...overrides })
  const store = new MemoryStore(dir)
  const pool = new FragmentPool(join(dir, 'FRAGMENTS.jsonl'))
  const failures = new FailureStore(dir)
  const scripts = new ScriptStore(dir)
  const pwsh = new PwshStore(dir)
  const keyQueue = new PendingKeyQueue()
  let askAnswer = { answers: [{ id: 'key-0', selected: ['采纳'] }] }
  const userQuestions = { async ask() { return askAnswer } }
  const tool = memoryTool(config, { store, pool, failures, scripts, pwsh, userQuestions, keyQueue })
  const agent = { id: 'a', session: { header: { cwd: CWD } } }
  const exec = { agent, signal: { aborted: false } }
  const confirmPending = () => flushPendingKeys({
    queue: keyQueue, store, userQuestions, agent,
  })
  return {
    dir, config, store, pool, failures, scripts, pwsh, tool, agent, exec, confirmPending,
    setAskAnswer(a) { askAnswer = a },
  }
}

function cleanup(dir) {
  rmSync(dir, { recursive: true, force: true })
}

test('facts are a tagged quick-reference: add, upsert by tag, recall, forget by id', async () => {
  const env = setup()
  try {
    const missingTag = await env.tool.execute({ action: 'remember', target: 'facts', content: 'slope x100' }, env.exec)
    assert.equal(missingTag.ok, false)
    const first = await env.tool.execute({ action: 'remember', target: 'facts', content: 'slope x100', tag: '斜率' }, env.exec)
    assert.equal(first.ok, true, first.message)
    const second = await env.tool.execute({ action: 'remember', target: 'facts', content: 'slope x200', tag: '斜率' }, env.exec)
    assert.equal(second.ok, true, second.message)
    assert.equal(env.store.entriesOf('facts', env.agent).length, 1)
    const all = await env.tool.execute({ action: 'recall', target: 'facts' }, env.exec)
    assert.equal(all.entries.length, 1)
    assert.ok(all.entries[0].includes('[tag:斜率]'))
    assert.ok(all.entries[0].includes('slope x200'))
    const filtered = await env.tool.execute({ action: 'recall', target: 'facts', filter: '斜率' }, env.exec)
    assert.equal(filtered.entries.length, 1)
    const none = await env.tool.execute({ action: 'recall', target: 'facts', filter: '温箱' }, env.exec)
    assert.equal(none.entries.length, 0)
    const id = entryIdFor(env.store.entriesOf('facts', env.agent)[0])
    const removed = await env.tool.execute({ action: 'forget', target: 'facts', ids: id }, env.exec)
    assert.equal(removed.ok, true, removed.message)
    assert.equal(env.store.entriesOf('facts', env.agent).length, 0)
  } finally {
    cleanup(env.dir)
  }
})

test('facts are project-scoped and not injected into the snapshot', async () => {
  const env = setup()
  try {
    await env.tool.execute({ action: 'remember', target: 'facts', content: 'A only', tag: '斜率' }, env.exec)
    const other = { agent: { id: 'b', session: { header: { cwd: 'D:/other' } } }, signal: { aborted: false } }
    const listB = await env.tool.execute({ action: 'recall', target: 'facts' }, other)
    assert.equal(listB.ok, true)
    assert.equal(listB.entries.length, 0)
    const snapshot = renderSnapshot(env.config, { store: env.store }, env.agent)
    assert.ok(!snapshot.includes('A only'), 'facts is a quick-reference track, not an injected track')
  } finally {
    cleanup(env.dir)
  }
})

test('facts need a session cwd', async () => {
  const env = setup()
  try {
    const anon = { agent: { id: 'anon', session: { header: {} } }, signal: { aborted: false } }
    const add = await env.tool.execute({ action: 'remember', target: 'facts', content: 'x', tag: 't' }, anon)
    assert.equal(add.ok, false)
    assert.ok(add.message.includes('cwd'))
    const recall = await env.tool.execute({ action: 'recall', target: 'facts' }, anon)
    assert.equal(recall.ok, false)
  } finally {
    cleanup(env.dir)
  }
})

test('facts over limit trigger an attention condition with a facts-specific brief', async () => {
  const env = setup({ limit: { facts: 2, memory: 50, user: 50, key: 50 }, compressTarget: { facts: 1, memory: 25, user: 25, key: 25 } })
  try {
    for (let i = 0; i < 3; i++) {
      await env.tool.execute({ action: 'remember', target: 'facts', content: `state ${i}`, tag: `t${i}` }, env.exec)
    }
    const conditions = collectConditions({ config: env.config, store: env.store, pool: env.pool, failures: env.failures, scripts: env.scripts, pwsh: env.pwsh, agent: env.agent, keys: ['track:facts'] })
    assert.equal(conditions.length, 1)
    assert.equal(conditions[0].facts, true)
    const rendered = renderAttention({ conditions, locale: 'zh' })
    assert.ok(rendered.text.includes('产品状态速查：触发容量条件'))
    assert.ok(rendered.text.includes('memory recall target=facts'))
    assert.ok(rendered.text.includes('hone:protocol'))
    // The event carries only the pointer; the inventory is read on demand.
    assert.ok(!rendered.text.includes('可落位物件'))
  } finally {
    cleanup(env.dir)
  }
})

test('promoting a lasting fact to key still goes through native confirmation', async () => {
  const env = setup()
  try {
    await env.tool.execute({ action: 'remember', target: 'facts', content: 'slope unit is x100', tag: '斜率' }, env.exec)
    const factId = entryIdFor(env.store.entriesOf('facts', env.agent)[0])
    env.setAskAnswer({ answers: [{ id: 'key-0', selected: ['拒绝'] }] })
    const rejected = await env.tool.execute({ action: 'remember', target: 'key', content: '斜率单位 ×100', summary: 'slope unit' }, env.exec)
    assert.equal(rejected.ok, true, rejected.message)
    assert.equal((await env.confirmPending()).declined, 1)
    assert.equal(env.store.entriesOf('key', env.agent).length, 0)
    env.setAskAnswer({ answers: [{ id: 'key-0', selected: ['采纳'] }] })
    const accepted = await env.tool.execute({ action: 'remember', target: 'key', content: '斜率单位 ×100', summary: 'slope unit' }, env.exec)
    assert.equal(accepted.ok, true, accepted.message)
    assert.equal((await env.confirmPending()).written, 1)
    assert.equal(env.store.entriesOf('key', env.agent).length, 1)
    // the user-confirmed promotion is complete; the stale fact is removed explicitly.
    const removed = await env.tool.execute({ action: 'forget', target: 'facts', ids: factId }, env.exec)
    assert.equal(removed.ok, true)
    assert.equal(env.store.entriesOf('facts', env.agent).length, 0)
  } finally {
    cleanup(env.dir)
  }
})
