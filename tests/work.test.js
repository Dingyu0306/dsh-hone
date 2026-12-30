import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/index.js'
import { WorkStore, workIdFor } from '../lib/work.js'

const CWD = 'D:/p'

function makeEnv() {
  const dir = mkdtempSync(join(tmpdir(), 'hone-work-'))
  const state = { listeners: {}, tool: null }
  const ctx = {
    tools: { register(tool) { if (tool.name === 'memory') state.tool = tool; return () => {} }, get() { return {} } },
    systemPrompt: { context() { return () => {} }, section() { return () => {} } },
    effect(fn) { return fn() },
    on(event, listener) { state.listeners[event] = listener; return () => {} },
    get() { return undefined },
  }
  apply(ctx, { memoryDir: dir, branchFilter: false })
  return { dir, state, work: new WorkStore(dir) }
}

test('WorkStore: upsert merges by id, find/read work, ids are stable per content', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hone-work-store-'))
  try {
    const work = new WorkStore(dir)
    const id = workIdFor('proposal text')
    assert.equal(id, workIdFor('proposal text'))
    assert.match(id, /^w-[0-9a-f]{8}$/)
    assert.equal(work.upsert(id, { state: 'proposed', proposal: 'p', source: 'llm' }).ok, true)
    assert.equal(work.upsert(id, { state: 'accepted' }).ok, true)
    const rec = work.find(id)
    assert.equal(rec.state, 'accepted')
    assert.equal(rec.proposal, 'p', 'merge keeps earlier fields')
    assert.equal(work.read().length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('action=work: LLM-authored proposal creates a record; transitions need an existing id and built needs a placement', async () => {
  const env = makeEnv()
  try {
    const exec = { agent: { id: 'a', session: { header: { cwd: CWD } } }, signal: { aborted: false } }
    const proposed = await env.state.tool.execute({ action: 'work', state: 'proposed', content: '同一类分析脚本反复写，可做成 py-analyze 工具' }, exec)
    assert.equal(proposed.ok, true, proposed.message)
    const id = /\[(w-[0-9a-f]{8})\]/.exec(proposed.message)?.[1]
    assert.ok(id)
    const rec = env.work.find(id)
    assert.equal(rec.state, 'proposed')
    assert.equal(rec.source, 'llm')

    const accepted = await env.state.tool.execute({ action: 'work', id, state: 'accepted' }, exec)
    assert.equal(accepted.ok, true, accepted.message)
    const builtNoPlace = await env.state.tool.execute({ action: 'work', id, state: 'built' }, exec)
    assert.equal(builtNoPlace.ok, false, 'built requires graduated_to with an existing file/skill')
    const rejected = await env.state.tool.execute({ action: 'work', id, state: 'rejected' }, exec)
    assert.equal(rejected.ok, true, rejected.message)
    assert.equal(env.work.find(id).state, 'rejected')

    const missing = await env.state.tool.execute({ action: 'work', id: 'w-00000000', state: 'accepted' }, exec)
    assert.equal(missing.ok, false)
    const needsId = await env.state.tool.execute({ action: 'work', state: 'accepted' }, exec)
    assert.equal(needsId.ok, false)
    const noContent = await env.state.tool.execute({ action: 'work', state: 'proposed' }, exec)
    assert.equal(noContent.ok, false, 'a proposal needs content')
    const badState = await env.state.tool.execute({ action: 'work', id, state: 'open' }, exec)
    assert.equal(badState.ok, false)
  } finally {
    rmSync(env.dir, { recursive: true, force: true })
  }
})

test('recall target=work lists only LLM-authored decisions, newest first, with filter', async () => {
  const env = makeEnv()
  try {
    const exec = { agent: { id: 'a', session: { header: { cwd: CWD } } }, signal: { aborted: false } }
    await env.state.tool.execute({ action: 'work', state: 'proposed', content: 'first proposal about tests' }, exec)
    await env.state.tool.execute({ action: 'work', state: 'proposed', content: 'second proposal about reports' }, exec)
    const all = await env.state.tool.execute({ action: 'recall', target: 'work' }, exec)
    assert.equal(all.ok, true, all.message)
    assert.equal(all.entries.length, 2)
    assert.ok(!all.message.includes('LLM'), 'recall result carries entries, not the work-method manual')
    const filtered = await env.state.tool.execute({ action: 'recall', target: 'work', filter: 'reports' }, exec)
    assert.equal(filtered.entries.length, 1)
    assert.ok(filtered.entries[0].includes('reports'))
  } finally {
    rmSync(env.dir, { recursive: true, force: true })
  }
})
