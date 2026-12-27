import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildExtractPrompt, extractCompactionMemory, parseExtract } from '../lib/compact-memory.js'
import { FragmentPool } from '../lib/fragments.js'
import { MemoryStore } from '../lib/store.js'
import { apply } from '../lib/index.js'

const ANSWER = JSON.stringify({
  fragments: [
    { phenomenon: '按 area.x-panelW 摆窗口直接摆没', condition: '自绘窗口依赖宿主坐标时', tag: 'imgui-layout', kind: 'experience' },
    { phenomenon: 'x', condition: 'y', tag: 'bogus', kind: 'decision' },
  ],
  facts: [
    { tag: 'GT版本', content: 'GT 当前交付 1.0.177' },
  ],
})

function fakeLlm(answer) {
  return {
    calls: [],
    stream(options) {
      this.calls.push(options)
      return (async function* () {
        yield { type: 'text-delta', text: answer.slice(0, 20) }
        yield { type: 'text-delta', text: answer.slice(20) }
        yield { type: 'finish', reason: 'completed' }
      })()
    },
  }
}

test('parseExtract: fences, caps, invalid kinds dropped, malformed -> empty', () => {
  const parsed = parseExtract('```json\n' + ANSWER + '\n```')
  assert.equal(parsed.fragments.length, 1, 'invalid kind dropped')
  assert.equal(parsed.fragments[0].tag, 'imgui-layout')
  assert.equal(parsed.facts.length, 1)
  assert.deepEqual(parseExtract('not json at all'), { fragments: [], facts: [] })
  assert.deepEqual(parseExtract(''), { fragments: [], facts: [] })
  const many = JSON.stringify({
    fragments: Array.from({ length: 9 }, (_, i) => ({ phenomenon: `p${i}`, condition: 'c', tag: `t${i}`, kind: 'method' })),
    facts: Array.from({ length: 9 }, (_, i) => ({ tag: `f${i}`, content: 'x' })),
  })
  const capped = parseExtract(many)
  assert.equal(capped.fragments.length, 3)
  assert.equal(capped.facts.length, 2)
})

test('buildExtractPrompt carries the checkpoint and known tags', () => {
  const text = buildExtractPrompt('X'.repeat(100), { tags: ['alpha', 'beta'] })
  assert.ok(text.includes('<checkpoint>'))
  assert.ok(text.includes('alpha、beta'))
})

test('extractCompactionMemory writes fragments + facts, dedupes on the second run', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hone-cme-'))
  try {
    const pool = new FragmentPool(join(dir, 'FRAGMENTS.jsonl'))
    const store = new MemoryStore(dir)
    const agent = { id: 's-1', session: { header: { cwd: 'D:/p' } } }
    const llm = fakeLlm(ANSWER)
    const summary = '这是一个足够长的会话检查点摘要'.repeat(12)
    const first = await extractCompactionMemory({
      llm, summary, provider: 'p', model: 'm', sessionId: 's-1', cwd: 'D:/p', pool, store, agent, ttlDays: 60,
    })
    assert.equal(first.ok, true)
    assert.equal(first.fragments, 1)
    assert.equal(first.facts, 1)
    assert.equal(first.skipped, 0)
    assert.equal(pool.list().length, 1)
    assert.equal(store.entriesOf('facts', agent).length, 1)
    assert.ok(store.entriesOf('facts', agent)[0].includes('[tag:GT版本] GT 当前交付 1.0.177'))
    // the call reused the summarizer route, as a hand-built one-shot
    assert.equal(llm.calls.length, 1)
    assert.equal(llm.calls[0].provider, 'p')
    assert.equal(llm.calls[0].model, 'm')
    assert.equal(llm.calls[0].purpose, 'dsh-hone-memory-extract')
    // second run: same tags already exist -> nothing new
    const second = await extractCompactionMemory({
      llm, summary, provider: 'p', model: 'm', sessionId: 's-1', cwd: 'D:/p', pool, store, agent, ttlDays: 60,
    })
    assert.equal(second.fragments, 0)
    assert.equal(second.facts, 0)
    assert.equal(second.skipped, 2)
    assert.equal(pool.list().length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('extractCompactionMemory is best-effort: llm failure and short summaries do nothing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hone-cme2-'))
  try {
    const pool = new FragmentPool(join(dir, 'FRAGMENTS.jsonl'))
    const store = new MemoryStore(dir)
    const broken = { stream() { throw new Error('boom') } }
    const r1 = await extractCompactionMemory({ llm: broken, summary: 'x'.repeat(200), provider: 'p', model: 'm', sessionId: 's', cwd: 'D:/p', pool, store })
    assert.equal(r1.ok, false)
    const r2 = await extractCompactionMemory({ llm: fakeLlm(ANSWER), summary: 'too short', provider: 'p', model: 'm', sessionId: 's', cwd: 'D:/p', pool, store })
    assert.equal(r2.ok, false)
    assert.equal(pool.list().length, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('compaction/end hook runs the extraction with the summarizer route and no agent turn', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hone-cme-hook-'))
  try {
    const listeners = {}
    const llm = fakeLlm(ANSWER)
    const agent = {
      id: 's-1', session: { header: { id: 's-1', cwd: 'D:/p' } }, injected: [],
      inject(message) { this.injected.push(message) },
    }
    const ctx = {
      tools: { register() { return () => {} }, get() { return undefined } },
      systemPrompt: { context() { return () => {} }, section() { return () => {} } },
      effect(fn) { return fn() },
      on(event, listener) { listeners[event] = listener; return () => {} },
      get(name) {
        if (name === 'agents') return { get: (id) => (id === 's-1' ? agent : undefined) }
        if (name === 'llm') return llm
        return undefined
      },
    }
    apply(ctx, { memoryDir: dir })
    const session = { header: { id: 's-1', cwd: 'D:/p' } }
    listeners['session/event'](session, {
      type: 'compaction/summary',
      data: { summary: [{ type: 'text', text: '会话检查点内容'.repeat(30) }], shadowedTokenCount: 12000, provider: 'p', model: 'm' },
    })
    listeners['session/event'](session, { type: 'compaction/end', data: { compactionId: 'c1', turn: 1 } })
    await new Promise((resolve) => setTimeout(resolve, 80))
    assert.equal(llm.calls.length, 1, 'one extraction call fired on compaction/end')
    assert.equal(llm.calls[0].provider, 'p')
    const pool = new FragmentPool(join(dir, 'FRAGMENTS.jsonl'))
    assert.equal(pool.list().length, 1)
    assert.equal(new MemoryStore(dir).entriesOf('facts', agent).length, 1)
    assert.equal(agent.injected.length, 1, 'only the compact nudge was injected; the extraction itself is silent')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
