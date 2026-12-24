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
import { resolveConfig } from '../lib/config.js'

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'hone-key-'))
  const config = resolveConfig({ memoryDir: dir, branchFilter: false })
  const store = new MemoryStore(dir)
  const keyQueue = new PendingKeyQueue()
  const askCalls = []
  let answer = { answers: [] }
  const userQuestions = {
    async ask(request) {
      askCalls.push(request)
      return answer
    },
  }
  const tool = memoryTool(config, {
    store,
    pool: new FragmentPool(join(dir, 'FRAGMENTS.jsonl')),
    failures: new FailureStore(dir),
    scripts: new ScriptStore(dir),
    pwsh: new PwshStore(dir),
    userQuestions,
    keyQueue,
  })
  const agent = { id: 'a', session: { header: { cwd: 'D:/p' } } }
  const exec = { agent, signal: { aborted: false } }
  const flush = (extra = {}) => flushPendingKeys({
    queue: keyQueue, store, userQuestions, agent, ...extra,
  })
  return {
    dir, store, keyQueue, tool, agent, exec, askCalls, flush,
    setAnswer(value) { answer = value },
  }
}

function cleanup(dir) {
  rmSync(dir, { recursive: true, force: true })
}

test('same-turn key writes ask once, after the tool already returned', async () => {
  const ctx = setup()
  try {
    const first = await ctx.tool.execute({ action: 'remember', target: 'key', content: 'one' }, ctx.exec)
    const second = await ctx.tool.execute({ action: 'remember', target: 'key', content: 'two' }, ctx.exec)
    assert.equal(first.ok, true)
    assert.equal(second.ok, true)
    assert.equal(ctx.askCalls.length, 0)
    assert.equal(ctx.store.entriesOf('key', ctx.agent).length, 0)

    ctx.setAnswer({ answers: [
      { id: 'key-0', selected: ['采纳'] },
      { id: 'key-1', selected: ['拒绝'] },
    ] })
    const report = await ctx.flush()
    assert.equal(ctx.askCalls.length, 1)
    assert.equal(ctx.askCalls[0].questions.length, 2)
    assert.equal(report.asked, 2)
    assert.equal(report.written, 1)
    assert.equal(report.declined, 1)
    assert.deepEqual(ctx.store.entriesOf('key', ctx.agent).map((entry) => entry.includes('one')), [true])
  } finally {
    cleanup(ctx.dir)
  }
})

test('an aborted ask keeps the queue for the next turn end', async () => {
  const ctx = setup()
  try {
    await ctx.tool.execute({ action: 'remember', target: 'key', content: 'keep me' }, ctx.exec)
    const aborted = await ctx.flush({ signal: { aborted: true } })
    assert.equal(aborted.asked, 0)
    assert.equal(ctx.askCalls.length, 0)
    assert.equal(ctx.keyQueue.sizeOf(ctx.agent), 1)

    ctx.setAnswer({ answers: [{ id: 'key-0', selected: ['采纳'] }] })
    const report = await ctx.flush()
    assert.equal(report.written, 1)
    assert.equal(ctx.store.entriesOf('key', ctx.agent).length, 1)
    assert.equal(ctx.keyQueue.sizeOf(ctx.agent), 0)
  } finally {
    cleanup(ctx.dir)
  }
})

test('a failed ask requeues the writes instead of dropping them', async () => {
  const ctx = setup()
  try {
    await ctx.tool.execute({ action: 'remember', target: 'key', content: 'retry me' }, ctx.exec)
    const failing = flushPendingKeys({
      queue: ctx.keyQueue,
      store: ctx.store,
      userQuestions: { async ask() { throw new Error('channel down') } },
      agent: ctx.agent,
    })
    const report = await failing
    assert.equal(report.failed, 1)
    assert.equal(ctx.keyQueue.sizeOf(ctx.agent), 1)
    assert.equal(ctx.store.entriesOf('key', ctx.agent).length, 0)
  } finally {
    cleanup(ctx.dir)
  }
})

test('a typed answer goes back to the agent as feedback instead of being dropped', async () => {
  const ctx = setup()
  try {
    await ctx.tool.execute({ action: 'remember', target: 'key', content: 'original proposal' }, ctx.exec)
    ctx.setAnswer({ answers: [{ id: 'key-0', selected: [], custom: 'change it to revised' }] })
    const notices = []
    const report = await ctx.flush({
      notify: (agent, text, summary) => notices.push({ agent, text, summary }),
    })
    assert.equal(report.asked, 1)
    assert.equal(report.written, 0)
    assert.equal(report.feedback, 1)
    assert.equal(report.failed, 0)
    assert.equal(ctx.store.entriesOf('key', ctx.agent).length, 0)
    assert.equal(ctx.keyQueue.sizeOf(ctx.agent), 0)
    assert.equal(notices.length, 1)
    assert.ok(notices[0].text.includes('change it to revised'))
    assert.ok(notices[0].text.includes('original proposal'))
    assert.ok(notices[0].summary.includes('关键记忆未写入'))
  } finally {
    cleanup(ctx.dir)
  }
})

test('a typed answer beside approve is still feedback and never writes the old text', async () => {
  const ctx = setup()
  try {
    await ctx.tool.execute({ action: 'remember', target: 'key', content: 'old text' }, ctx.exec)
    ctx.setAnswer({ answers: [{ id: 'key-0', selected: ['采纳'], custom: 'but use new text' }] })
    const notices = []
    const report = await ctx.flush({ notify: (_agent, text) => notices.push(text) })
    assert.equal(report.written, 0)
    assert.equal(report.feedback, 1)
    assert.equal(ctx.store.entriesOf('key', ctx.agent).length, 0)
    assert.ok(notices[0].includes('but use new text'))
  } finally {
    cleanup(ctx.dir)
  }
})

test('an undeliverable typed answer stays queued', async () => {
  const ctx = setup()
  try {
    await ctx.tool.execute({ action: 'remember', target: 'key', content: 'keep me' }, ctx.exec)
    ctx.setAnswer({ answers: [{ id: 'key-0', selected: [], custom: 'needs revision' }] })
    const report = await ctx.flush({ notify: () => { throw new Error('agent disposed') } })
    assert.equal(report.written, 0)
    assert.equal(report.feedback, 1)
    assert.equal(report.failed, 1)
    assert.equal(ctx.keyQueue.sizeOf(ctx.agent), 1)
    assert.equal(ctx.store.entriesOf('key', ctx.agent).length, 0)
  } finally {
    cleanup(ctx.dir)
  }
})

test('repeated rewrites of one entry in a turn collapse into one ask about the final text', async () => {
  const ctx = setup()
  try {
    ctx.setAnswer({ answers: [{ id: 'key-0', selected: ['采纳'] }] })
    await ctx.tool.execute({ action: 'remember', target: 'key', content: 'v1' }, ctx.exec)
    await ctx.flush()
    const id = entryIdFor(ctx.store.entriesOf('key', ctx.agent)[0])

    await ctx.tool.execute({ action: 'remember', target: 'key', id, content: 'v2' }, ctx.exec)
    await ctx.tool.execute({ action: 'remember', target: 'key', id, content: 'v3' }, ctx.exec)
    const report = await ctx.flush()
    assert.equal(ctx.askCalls[1].questions.length, 1)
    assert.ok(ctx.askCalls[1].questions[0].detail.includes('v3'))
    assert.equal(report.written, 1)
    assert.equal(ctx.store.entriesOf('key', ctx.agent).length, 1)
    assert.ok(ctx.store.entriesOf('key', ctx.agent)[0].includes('v3'))
  } finally {
    cleanup(ctx.dir)
  }
})
