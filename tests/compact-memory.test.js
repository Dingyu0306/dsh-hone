import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildExtractPrompt, extractCompactionMemory, parseExtract } from '../lib/compact-memory.js'
import { FragmentPool } from '../lib/fragments.js'
import { MemoryStore } from '../lib/store.js'
import { SignalStore } from '../lib/signals.js'
import { apply } from '../lib/index.js'

const ANSWER = JSON.stringify({
  fragments: [
    { background: '给 MFC 控件加了透明扩展样式后按钮点不动', conclusion: '样式让点击穿透到下层；去掉样式并复核资源后恢复', experience: '子控件点不动先查扩展样式再查层级与门控' },
    { background: 'x', conclusion: 'y' },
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

test('parseExtract: fences, caps, invalid fragments dropped, malformed -> empty', () => {
  const parsed = parseExtract('```json\n' + ANSWER + '\n```')
  assert.equal(parsed.fragments.length, 1, 'fragment missing experience dropped')
  assert.equal(parsed.fragments[0].background, '给 MFC 控件加了透明扩展样式后按钮点不动')
  assert.equal(parsed.fragments[0].conclusion, '样式让点击穿透到下层；去掉样式并复核资源后恢复')
  assert.equal(parsed.fragments[0].experience, '子控件点不动先查扩展样式再查层级与门控')
  assert.equal(parsed.facts.length, 1)
  assert.equal(parseExtract('not json at all').verdict, 'invalid')
  assert.equal(parseExtract('').verdict, 'none')
  for (const raw of ['None', 'null', '```\nNone\n```', '{"fragments":[],"facts":[]}']) {
    const empty = parseExtract(raw)
    assert.equal(empty.verdict, 'none', raw)
    assert.equal(empty.fragments.length, 0)
    assert.equal(empty.facts.length, 0)
  }
  const many = JSON.stringify({
    fragments: Array.from({ length: 9 }, (_, i) => ({ background: `b${i}`, conclusion: `c${i}`, experience: `e${i}` })),
    facts: Array.from({ length: 9 }, (_, i) => ({ tag: `f${i}`, content: 'x' })),
  })
  const capped = parseExtract(many)
  assert.equal(capped.fragments.length, 2)
  assert.equal(capped.facts.length, 2)
})

test('buildExtractPrompt teaches the three-part shape and default None', () => {
  const text = buildExtractPrompt('X'.repeat(100))
  assert.ok(text.includes('<checkpoint>'))
  assert.ok(text.includes('background'))
  assert.ok(text.includes('conclusion'))
  assert.ok(text.includes('experience'))
  assert.ok(text.includes('只输出 None'), 'asks the model to answer None when nothing is worth keeping')
  assert.ok(!text.includes('phenomenon'), 'old field names are gone')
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
    assert.equal(first.status, 'written')
    assert.equal(first.fragments, 1)
    assert.equal(first.facts, 1)
    assert.equal(first.skipped, 0)
    assert.equal(pool.list().length, 1)
    assert.equal(pool.read()[0].background, '给 MFC 控件加了透明扩展样式后按钮点不动')
    assert.equal(store.entriesOf('facts', agent).length, 1)
    assert.ok(store.entriesOf('facts', agent)[0].includes('[tag:GT版本] GT 当前交付 1.0.177'))
    assert.equal(llm.calls.length, 1)
    assert.equal(llm.calls[0].provider, 'p')
    assert.equal(llm.calls[0].model, 'm')
    assert.equal(llm.calls[0].purpose, 'dsh-hone-memory-extract')
    const second = await extractCompactionMemory({
      llm, summary, provider: 'p', model: 'm', sessionId: 's-1', cwd: 'D:/p', pool, store, agent, ttlDays: 60,
    })
    assert.equal(second.fragments, 0)
    assert.equal(second.facts, 0)
    assert.equal(second.skipped, 2)
    assert.equal(second.status, 'skipped')
    assert.equal(second.reason, 'all-duplicates-or-skipped')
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
    assert.equal(r1.status, 'error')
    assert.equal(r1.reason, 'boom')
    const r2 = await extractCompactionMemory({ llm: fakeLlm(ANSWER), summary: 'too short', provider: 'p', model: 'm', sessionId: 's', cwd: 'D:/p', pool, store })
    assert.equal(r2.ok, false)
    assert.equal(r2.status, 'skipped')
    assert.equal(r2.reason, 'short-summary')
    const r3 = await extractCompactionMemory({ llm: fakeLlm('None'), summary: 'x'.repeat(200), provider: 'p', model: 'm', sessionId: 's', cwd: 'D:/p', pool, store })
    assert.equal(r3.ok, true)
    assert.equal(r3.status, 'none')
    assert.equal(r3.raw, 'None')
    assert.equal(r3.fragments + r3.facts, 0)
    const r4 = await extractCompactionMemory({ llm: fakeLlm('not json at all'), summary: 'x'.repeat(200), provider: 'p', model: 'm', sessionId: 's', cwd: 'D:/p', pool, store })
    assert.equal(r4.ok, true)
    assert.equal(r4.status, 'unparsed')
    assert.equal(r4.raw, 'not json at all')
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
    await new Promise((resolve) => setTimeout(resolve, 150))
    assert.equal(llm.calls.length, 1, 'one extraction call fired on compaction/end')
    assert.equal(llm.calls[0].provider, 'p')
    const pool = new FragmentPool(join(dir, 'FRAGMENTS.jsonl'))
    assert.equal(pool.list().length, 1)
    assert.equal(new MemoryStore(dir).entriesOf('facts', agent).length, 1)
    assert.equal(agent.injected.length, 1, 'only the compact nudge was injected; the extraction itself is silent')
    const signals = new SignalStore(dir).list()
    assert.deepEqual(signals.map((row) => row.kind), ['compact-extract', 'compact'])
    assert.equal(signals[0].detail, 'written')
    assert.ok(signals[0].note.includes('写入 碎片 1 / facts 1'))
    assert.ok(signals[0].excerpt.includes('"fragments"'), 'raw model reply is kept for inspection')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('compaction hook records a literal None reply and discards it without writing memory', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hone-cme-none-'))
  try {
    const listeners = {}
    const llm = fakeLlm('None')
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
    listeners['session/event'](session, { type: 'compaction/end', data: { compactionId: 'c2', turn: 2 } })
    await new Promise((resolve) => setTimeout(resolve, 150))
    assert.equal(llm.calls.length, 1)
    assert.equal(new FragmentPool(join(dir, 'FRAGMENTS.jsonl')).list().length, 0)
    assert.equal(new MemoryStore(dir).entriesOf('facts', agent).length, 0)
    const rows = new SignalStore(dir).list()
    const extract = rows.find((row) => row.kind === 'compact-extract')
    assert.ok(extract, 'None attempt must be visible in the signal ledger')
    assert.equal(extract.detail, 'none')
    assert.equal(extract.excerpt, 'None')
    assert.ok(extract.note.includes('自动丢弃'))
    assert.equal(agent.injected.length, 1, 'extraction stays out of the chat')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
