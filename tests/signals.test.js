import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { classifyUserText, SignalStore } from '../lib/signals.js'
import { memoryTool } from '../lib/tool.js'
import { MemoryStore } from '../lib/store.js'
import { FragmentPool } from '../lib/fragments.js'
import { FailureStore } from '../lib/failures.js'
import { ScriptStore } from '../lib/scripts.js'
import { PwshStore } from '../lib/pwsh.js'
import { WorkStore } from '../lib/work.js'
import { ToolUsageStore } from '../lib/tool-usage.js'
import { resolveConfig } from '../lib/config.js'
import { apply } from '../lib/index.js'

test('signal store: append, newest-first list, filter, invalid kind ignored', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hone-signals-'))
  try {
    const store = new SignalStore(dir, { limit: 20 })
    assert.equal(store.record({ kind: 'compact', note: 'compressed', excerpt: 'summary text', tokens: 12000 }).ok, true)
    assert.equal(store.record({ kind: 'scolded', note: '用户否定/纠正', excerpt: '不对吧' }).ok, true)
    assert.equal(store.record({ kind: 'nonsense' }).ok, false)
    const rows = store.list()
    assert.equal(rows.length, 2)
    assert.equal(rows[0].kind, 'scolded', 'newest first')
    assert.equal(rows[1].tokens, 12000)
    assert.equal(store.list({ filter: '不对' }).length, 1)
    assert.equal(store.list({ filter: 'compact' }).length, 1)
    const capped = new SignalStore(dir, { limit: 10 })
    for (let i = 0; i < 15; i++) capped.record({ kind: 'praised', excerpt: `p${i}` })
    assert.equal(capped.list().length, 10, 'oldest entries drop beyond the cap')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('classifyUserText: explicit rejection and short approval only', () => {
  assert.equal(classifyUserText('不对吧，注入的噪声了V0.25下std还能为0？')?.kind, 'scolded')
  assert.equal(classifyUserText('所有注释他妈的一律用中文')?.kind, 'scolded')
  assert.equal(classifyUserText('为啥1s均值的std居然跟原始序列的std一样大？'), null)
  assert.equal(classifyUserText('不要编译，只改代码'), null)
  assert.equal(classifyUserText('这个改动可以，但不符合语义吧'), null)
  assert.equal(classifyUserText('可以')?.kind, 'praised')
  assert.equal(classifyUserText('好的。')?.kind, 'praised')
  assert.equal(classifyUserText('对，就是这样')?.kind, 'praised')
  assert.equal(classifyUserText('对不起'), null)
  assert.equal(classifyUserText(''), null)
})

test('recall target=signals lists the ledger with its guidance', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hone-signals-tool-'))
  try {
    const config = resolveConfig({ memoryDir: dir, branchFilter: false })
    const signals = new SignalStore(dir)
    signals.record({ kind: 'compact-extract', detail: 'none', note: '模型 m · 返回 None → 自动丢弃，未写入', excerpt: 'None' })
    signals.record({ kind: 'compact', note: '压缩 12k tok → 摘要 800 字', excerpt: 'summary excerpt', tokens: 12000 })
    signals.record({ kind: 'scolded', note: '用户否定/纠正', excerpt: '不对吧' })
    const tool = memoryTool(config, {
      store: new MemoryStore(dir), pool: new FragmentPool(join(dir, 'FRAGMENTS.jsonl')),
      failures: new FailureStore(dir), scripts: new ScriptStore(dir), pwsh: new PwshStore(dir),
      work: new WorkStore(dir), toolUsage: new ToolUsageStore(dir), signals,
    })
    const agent = { id: 'a', session: { header: { cwd: 'D:/p' } } }
    const out = await tool.execute({ action: 'recall', target: 'signals' }, { agent, signal: { aborted: false } })
    assert.equal(out.ok, true, out.message)
    assert.ok(!out.message.includes('程序自动记'), 'recall result carries the rows, not the ledger instructions')
    assert.ok(!out.message.includes('它只是线索'), 'guidance is not repeated on every recall')
    assert.equal(out.entries.length, 3)
    assert.ok(out.entries[0].includes('[scolded]'))
    assert.ok(out.entries[1].includes('12000 tok'))
    assert.ok(out.entries[2].includes('[compact-extract]'))
    assert.ok(out.entries[2].includes('None'))
    const filtered = await tool.execute({ action: 'recall', target: 'signals', filter: 'scolded' }, { agent, signal: { aborted: false } })
    assert.equal(filtered.entries.length, 1)
    const extracts = await tool.execute({ action: 'recall', target: 'signals', filter: 'compact-extract' }, { agent, signal: { aborted: false } })
    assert.equal(extracts.entries.length, 1, 'filter=compact-extract selects only extraction rows')
    assert.ok(!tool.parameters.properties.target.description.includes('100')) // description untouched shape
    assert.ok(tool.parameters.properties.target.enum.includes('signals'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('session event hooks: compaction, interruption, praise and scold become signals + nudges', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hone-signals-hook-'))
  try {
    const listeners = {}
    const agent = {
      id: 's-1',
      session: { header: { id: 's-1', cwd: 'D:/p' } },
      injected: [],
      inject(message) { this.injected.push(message) },
    }
    const ctx = {
      tools: { register() { return () => {} }, get() { return undefined } },
      systemPrompt: { context() { return () => {} }, section() { return () => {} } },
      effect(fn) { return fn() },
      on(event, listener) { listeners[event] = listener; return () => {} },
      get(name) { return name === 'agents' ? { get: (id) => (id === 's-1' ? agent : undefined) } : undefined },
    }
    apply(ctx, { memoryDir: dir })
    const session = { header: { id: 's-1', cwd: 'D:/p' } }
    const emit = (type, data) => listeners['session/event'](session, { type, data })
    const texts = () => agent.injected.map((m) => m.content[0].text)

    emit('compaction/summary', { summary: [{ type: 'text', text: '压缩后的摘要正文' }], shadowedTokenCount: 12000, model: 'm' })
    assert.equal(texts().length, 0, 'no nudge before compaction/end')
    emit('compaction/end', { compactionId: 'c1', turn: 1 })
    assert.equal(texts().length, 1)
    assert.ok(texts()[0].includes('上下文刚压缩完成'))
    assert.ok(texts()[0].includes('12k'))

    emit('turn/end', { turn: 2, reason: { kind: 'aborted', reason: {} } })
    assert.equal(texts().length, 2)
    assert.ok(texts()[1].includes('turn 2'))
    assert.ok(texts()[1].includes('AGENTS 06'))

    emit('user/message', { id: 'm1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '不对吧，你搞错方向了' }] })
    assert.equal(texts().length, 3)
    assert.ok(texts()[2].includes('不对吧'))
    assert.ok(texts()[2].includes('AGENTS 06'))

    emit('user/message', { id: 'm2', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '可以' }] })
    assert.equal(texts().length, 4)
    assert.ok(texts()[3].includes('用户刚认可'))

    // notice-role user messages and synthetic sources must not be classified
    emit('user/message', { id: 'm3', role: 'user', source: { kind: 'dsh-hone' }, content: [{ type: 'text', text: '不对不对' }] })
    emit('user/message', { id: 'm4', role: 'user', source: { kind: 'runtime-context' }, content: [{ type: 'text', text: '不对' }] })
    assert.equal(texts().length, 4)

    const rows = new SignalStore(dir).list()
    assert.deepEqual(rows.map((r) => r.kind), ['praised', 'scolded', 'interrupted', 'compact-extract', 'compact'])
    assert.equal(rows[4].tokens, 12000)
    assert.ok(rows[4].excerpt.includes('压缩后的摘要正文'))
    assert.equal(rows[3].detail, 'skipped', 'without an llm service the extraction attempt is still recorded')
    assert.equal(rows[3].excerpt, 'no-llm')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('automatic cleanup is off by default: unbounded signals, fragment TTL 0, journal retention 0', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hone-nodefaultclean-'))
  try {
    const store = new SignalStore(dir)
    assert.equal(store.limit, Infinity)
    const cfg = resolveConfig({ memoryDir: dir })
    assert.equal(cfg.fragmentTtlDays, 0)
    assert.equal(cfg.shapeRetentionDays, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
