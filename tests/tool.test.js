import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryStore, entryIdFor, invalidateJsonl } from '../lib/store.js'
import { FragmentPool } from '../lib/fragments.js'
import { FailureStore } from '../lib/failures.js'
import { ScriptStore } from '../lib/scripts.js'
import { PwshStore } from '../lib/pwsh.js'
import { WorkStore } from '../lib/work.js'
import { ToolUsageStore } from '../lib/tool-usage.js'
import { memoryTool } from '../lib/tool.js'
import { PendingKeyQueue, flushPendingKeys } from '../lib/keyconfirm.js'
import { readUsage } from '../lib/usage.js'
import { resolveConfig } from '../lib/config.js'

function setup(overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'hone-tool-'))
  const config = resolveConfig({ memoryDir: dir, branchFilter: false, ...overrides })
  const store = new MemoryStore(dir)
  const pool = new FragmentPool(join(dir, 'FRAGMENTS.jsonl'))
  const failures = new FailureStore(dir)
  const scripts = new ScriptStore(dir)
  const pwsh = new PwshStore(dir)
  const work = new WorkStore(dir)
  const toolUsage = new ToolUsageStore(dir)
  const keyQueue = new PendingKeyQueue()
  const askCalls = []
  let askAnswer = { answers: [{ id: 'key-0', selected: ['采纳'] }] }
  const userQuestions = {
    async ask(request) {
      askCalls.push(request)
      return askAnswer
    },
  }
  const artifacts = () => ({ skills: ['alpha'], plugins: [{ name: 'dsh-hone', path: 'C:/dsh-hone' }], rules: ['AGENTS.md'] })
  const feedbackCalls = []
  const feedback = {
    async submit(input) {
      feedbackCalls.push(input)
      return { ok: true, id: 'fb-1', target: 'session-maintainer' }
    },
  }
  let mountedToolsFn
  const tool = memoryTool(config, {
    store, pool, failures, scripts, pwsh, work, toolUsage, userQuestions, artifacts, keyQueue, feedback,
    mountedTools: (agent) => (typeof mountedToolsFn === 'function' ? mountedToolsFn(agent) : undefined),
  })
  const agent = { id: 'a', session: { header: { cwd: 'D:/p' } } }
  const exec = { agent, signal: { aborted: false } }
  return {
    dir, config, store, pool, failures, scripts, pwsh, work, toolUsage, tool, agent, exec, askCalls,
    keyQueue, userQuestions, feedbackCalls,
    setAskAnswer(answer) { askAnswer = answer },
    setMountedTools(fn) { mountedToolsFn = fn },
  }
}

function cleanup(dir) {
  rmSync(dir, { recursive: true, force: true })
}

async function call(ctx, args) {
  return ctx.tool.execute(args, ctx.exec)
}

async function confirmPending(ctx) {
  return flushPendingKeys({
    queue: ctx.keyQueue, store: ctx.store, userQuestions: ctx.userQuestions, agent: ctx.agent,
    notify: () => {},
  })
}

test('tool contract: five actions, flat params, clear description', () => {
  const ctx = setup()
  try {
    assert.equal(ctx.tool.name, 'memory')
    assert.deepEqual(ctx.tool.parameters.properties.action.enum, ['recall', 'remember', 'forget', 'work', 'feedback'])
    assert.equal(Object.keys(ctx.tool.parameters.properties).length, 20)
    assert.ok('background' in ctx.tool.parameters.properties && 'conclusion' in ctx.tool.parameters.properties && 'experience' in ctx.tool.parameters.properties)
    assert.ok(ctx.tool.description.includes('记忆'), 'description names the tool domain only')
    assert.ok(!ctx.tool.description.includes('hone:protocol'), 'cross-tool rules stay out of the tool schema')
    const actionDescription = ctx.tool.parameters.properties.action.description
    assert.ok(actionDescription.includes('feedback'))
    assert.ok(actionDescription.includes('DSH 插件面'), 'feedback scope covers all DSH plugin surfaces')
    assert.ok(actionDescription.includes('重付代价'), '反事实问是 remember 准入条件')
    assert.ok(actionDescription.includes('代码/文档查不到'), '非显性问是 remember 准入条件')
    assert.ok(ctx.tool.parameters.properties.action.description.includes('成功后才能说'), '不得在落库前口头称已记下')
    assert.ok(ctx.tool.parameters.properties.id.description.includes('#N'), 'id description explains fragment positions')
    assert.ok(ctx.tool.parameters.properties.id.description.includes('8 位 id'))
    assert.ok(ctx.tool.parameters.properties.content.description.includes('先总结提炼'))
    assert.ok(ctx.tool.parameters.properties.target.description.includes('项目关键'))
    assert.ok(!ctx.tool.parameters.properties.target.description.includes('实验记录'))
    assert.ok(ctx.tool.parameters.properties.summary.description.includes('摘要'))
    assert.ok(ctx.tool.parameters.properties.target.enum.includes('fragments'))
    assert.ok(ctx.tool.parameters.properties.target.enum.includes('artifacts'))
    assert.ok(ctx.tool.parameters.properties.target.enum.includes('work'))
    assert.ok(ctx.tool.parameters.properties.target.enum.includes('tools'))
    assert.deepEqual(ctx.tool.parameters.properties.detail.enum, ['index', 'full'])
    assert.ok(ctx.tool.parameters.properties.since.description.includes('YYYY-MM-DD'))
    assert.deepEqual(ctx.tool.parameters.properties.state.enum, ['proposed', 'accepted', 'built', 'rejected'])
  } finally {
    cleanup(ctx.dir)
  }
})

test('feedback action forwards its content to the feedback service', async () => {
  const ctx = setup()
  try {
    const result = await call(ctx, { action: 'feedback', content: 'the trigger text is unreasonable' })
    assert.equal(result.ok, true, result.message)
    assert.equal(ctx.feedbackCalls.length, 1)
    assert.equal(ctx.feedbackCalls[0].agent, ctx.agent)
    assert.equal(ctx.feedbackCalls[0].content, 'the trigger text is unreasonable')
    assert.ok(result.message.includes('编号 fb-1'))
  } finally {
    cleanup(ctx.dir)
  }
})

test('recall rejects unknown actions and bad targets without throwing', async () => {
  const ctx = setup()
  try {
    const bad = await call(ctx, { action: 'list' })
    assert.equal(bad.ok, false)
    assert.ok(bad.message.includes('未知 action'))
    const noTarget = await call(ctx, { action: 'recall' })
    assert.equal(noTarget.ok, false)
    const badTarget = await call(ctx, { action: 'recall', target: 'nope' })
    assert.equal(badTarget.ok, false)
    const badRemember = await call(ctx, { action: 'remember', target: 'scripts', content: 'x' })
    assert.equal(badRemember.ok, false)
    const badForget = await call(ctx, { action: 'forget', target: 'artifacts', ids: 'x' })
    assert.equal(badForget.ok, false)
  } finally {
    cleanup(ctx.dir)
  }
})

test('remember writes memory/user; recall returns ids + summaries; long entries need summary', async () => {
  const ctx = setup()
  try {
    const one = await call(ctx, { action: 'remember', target: 'memory', content: 'alpha fact' })
    assert.equal(one.ok, true, one.message)
    const long = 'line one\nline two\nline three'
    const refused = await call(ctx, { action: 'remember', target: 'memory', content: long })
    assert.equal(refused.ok, false)
    assert.ok(refused.message.includes('summary'))
    const withSummary = await call(ctx, { action: 'remember', target: 'memory', content: long, summary: 'three lines' })
    assert.equal(withSummary.ok, true)
    const user = await call(ctx, { action: 'remember', target: 'user', content: 'prefers prose' })
    assert.equal(user.ok, true)

    const list = await call(ctx, { action: 'recall', target: 'memory' })
    assert.equal(list.ok, true)
    assert.equal(list.entries.length, 2)
    assert.ok(list.entries.some((line) => line.includes('alpha fact') && /^\[[0-9a-f]{8}\]/.test(line)))
    assert.ok(list.entries.some((line) => line.includes('three lines')))
    assert.ok(!list.entries.some((line) => line.includes('line one')), 'list is an index, not the body')

    const filtered = await call(ctx, { action: 'recall', target: 'memory', filter: 'alpha' })
    assert.equal(filtered.entries.length, 1)
    const paged = await call(ctx, { action: 'recall', target: 'memory', limit: 1 })
    assert.equal(paged.entries.length, 1)
    assert.equal(paged.message.includes('显示 1/2 条'), true)
  } finally {
    cleanup(ctx.dir)
  }
})

test('session track is written and read per session only', async () => {
  const ctx = setup()
  try {
    const saved = await call(ctx, { action: 'remember', target: 'session', content: 'only this chat' })
    assert.equal(saved.ok, true, saved.message)
    const mine = await call(ctx, { action: 'recall', target: 'session' })
    assert.equal(mine.ok, true)
    assert.equal(mine.entries.length, 1)
    assert.ok(mine.entries[0].includes('only this chat'))
    const otherExec = { agent: { id: 'b', session: { header: { cwd: 'D:/p' } } }, signal: { aborted: false } }
    const other = await ctx.tool.execute({ action: 'recall', target: 'session' }, otherExec)
    assert.equal(other.ok, true)
    assert.equal(other.entries.length, 0)
    assert.equal(ctx.store.entriesOf('memory', ctx.agent).length, 0)
    const noSession = await ctx.tool.execute({ action: 'remember', target: 'session', content: 'x' }, { agent: { session: { header: { cwd: 'D:/p' } } } })
    assert.equal(noSession.ok, false)
    assert.ok(noSession.message.includes('会话 id'))
  } finally {
    cleanup(ctx.dir)
  }
})

test('recall id loads the full entry across tracks and records usage', async () => {
  const ctx = setup()
  try {
    await call(ctx, { action: 'remember', target: 'memory', content: 'body of the fact', summary: 'sum' })
    const entries = ctx.store.entriesOf('memory', ctx.agent)
    const id = entryIdFor(entries[0])
    const full = await call(ctx, { action: 'recall', id })
    assert.equal(full.ok, true)
    assert.equal(full.target, 'memory')
    assert.ok(full.entries[0].includes('body of the fact'))
    assert.ok(readUsage(ctx.dir)[id])
    const missing = await call(ctx, { action: 'recall', id: 'deadbeef' })
    assert.equal(missing.ok, false)
    const invalid = await call(ctx, { action: 'recall', target: 'artifacts', id })
    assert.equal(invalid.ok, false)
  } finally {
    cleanup(ctx.dir)
  }
})

test('remember with id rewrites the entry and preserves kind/branch metadata', async () => {
  const ctx = setup()
  try {
    await call(ctx, {
      action: 'remember', target: 'key', content: 'original body',
      summary: 'orig', kind: 'decision', branches: 'main,dev',
    })
    const queued = await confirmPending(ctx)
    assert.equal(queued.written, 1)
    const entry = ctx.store.entriesOf('key', ctx.agent)[0]
    const id = entryIdFor(entry)
    const rewritten = await call(ctx, {
      action: 'remember', target: 'key', id, content: 'new body', summary: 'new',
    })
    assert.equal(rewritten.ok, true, rewritten.message)
    assert.equal((await confirmPending(ctx)).written, 1)
    const after = ctx.store.entriesOf('key', ctx.agent)[0]
    assert.ok(after.includes('new body'))
    assert.ok(after.includes('[kind:decision]'), 'kind carried over')
    assert.ok(after.includes('[branch:main,dev]'), 'branch scope carried over')
    assert.equal(ctx.store.entriesOf('key', ctx.agent).length, 1)

    // Explicit empty branches/kind clears them.
    const cleared = await call(ctx, { action: 'remember', target: 'key', id: entryIdFor(after), content: 'plain', branches: '', kind: '' })
    assert.equal(cleared.ok, true)
    assert.equal((await confirmPending(ctx)).written, 1)
    const plain = ctx.store.entriesOf('key', ctx.agent)[0]
    assert.ok(!plain.includes('[kind:'))
    assert.ok(!plain.includes('[branch:'))

    const missing = await call(ctx, { action: 'remember', target: 'memory', id: 'deadbeef', content: 'x' })
    assert.equal(missing.ok, false)

    // The replacement gets a new content-derived id; the tool result must name it.
    await call(ctx, { action: 'remember', target: 'memory', content: 'memory v1' })
    const oldMemoryId = entryIdFor(ctx.store.entriesOf('memory', ctx.agent)[0])
    const replacedMemory = await call(ctx, { action: 'remember', target: 'memory', id: oldMemoryId, content: 'memory v2' })
    assert.equal(replacedMemory.ok, true, replacedMemory.message)
    const newMemoryId = entryIdFor(ctx.store.entriesOf('memory', ctx.agent)[0])
    assert.notEqual(newMemoryId, oldMemoryId)
    assert.ok(replacedMemory.message.includes(newMemoryId), replacedMemory.message)
  } finally {
    cleanup(ctx.dir)
  }
})

test('key writes queue until turn end; reject, subagent, and unavailable channels never write', async () => {
  const ctx = setup()
  try {
    const approved = await call(ctx, { action: 'remember', target: 'key', content: 'project fact', summary: 'proj' })
    assert.equal(approved.ok, true, approved.message)
    assert.ok(approved.message.includes('排队'))
    assert.equal(ctx.askCalls.length, 0, 'the ask waits for turn end, not the tool call')
    assert.equal(ctx.store.entriesOf('key', ctx.agent).length, 0)
    const flushed = await confirmPending(ctx)
    assert.equal(flushed.written, 1)
    assert.equal(ctx.askCalls.length, 1)
    assert.equal(ctx.askCalls[0].questions[0].header, '关键记忆')
    assert.ok(ctx.askCalls[0].questions[0].detail.includes('project fact'))
    assert.equal(ctx.store.entriesOf('key', ctx.agent).length, 1)

    ctx.setAskAnswer({ answers: [{ id: 'key-0', selected: ['拒绝'] }] })
    const rejected = await call(ctx, { action: 'remember', target: 'key', content: 'nope', summary: 'no' })
    assert.equal(rejected.ok, true, rejected.message)
    const declined = await confirmPending(ctx)
    assert.equal(declined.declined, 1)
    assert.equal(ctx.store.entriesOf('key', ctx.agent).length, 1)

    // a typed reply is not written; it goes back to the agent as feedback
    ctx.setAskAnswer({ answers: [{ id: 'key-0', selected: [], custom: '换个说法' }] })
    const custom = await call(ctx, { action: 'remember', target: 'key', content: 'maybe', summary: 'm' })
    assert.equal(custom.ok, true, custom.message)
    const feedback = await confirmPending(ctx)
    assert.equal(feedback.declined, 0)
    assert.equal(feedback.feedback, 1)
    assert.equal(ctx.store.entriesOf('key', ctx.agent).length, 1)

    // subagent: no ask at all
    const beforeAsks = ctx.askCalls.length
    const subExec = { agent: { id: 'child', session: { header: { cwd: 'D:/p', origin: 'subagent' } } }, signal: { aborted: false } }
    const sub = await ctx.tool.execute({ action: 'remember', target: 'key', content: 'child fact' }, subExec)
    assert.equal(sub.ok, false)
    assert.ok(sub.message.includes('子代理'))
    assert.equal(ctx.askCalls.length, beforeAsks)
    assert.equal(ctx.store.entriesOf('key', ctx.agent).length, 1)

    // no userQuestions provider -> business error, still no write
    const dir = mkdtempSync(join(tmpdir(), 'hone-tool-noask-'))
    try {
      const tool = memoryTool(ctx.config, {
        store: new MemoryStore(dir), pool: new FragmentPool(join(dir, 'FRAGMENTS.jsonl')),
        failures: new FailureStore(dir), scripts: new ScriptStore(dir), pwsh: new PwshStore(dir),
      })
    const r = await tool.execute({ action: 'remember', target: 'key', content: 'x' }, { agent: { session: { header: { cwd: 'D:/p' } } } })
      assert.equal(r.ok, false)
      assert.ok(r.message.includes('用户确认通道'))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  } finally {
    cleanup(ctx.dir)
  }
})

test('facts are tag-upserted; tag required; id rewrite keeps tag', async () => {
  const ctx = setup()
  try {
    const noTag = await call(ctx, { action: 'remember', target: 'facts', content: 'slope x100' })
    assert.equal(noTag.ok, false)
    const added = await call(ctx, { action: 'remember', target: 'facts', content: 'slope x100', tag: '斜率' })
    assert.equal(added.ok, true, added.message)
    const updated = await call(ctx, { action: 'remember', target: 'facts', content: 'slope x200', tag: '斜率' })
    assert.equal(updated.ok, true)
    assert.ok(updated.message.includes('更新'))
    assert.equal(ctx.store.entriesOf('facts', ctx.agent).length, 1)
    assert.ok(ctx.store.entriesOf('facts', ctx.agent)[0].includes('slope x200'))
    assert.ok(ctx.store.entriesOf('facts', ctx.agent)[0].includes('[tag:斜率]'))

    const id = entryIdFor(ctx.store.entriesOf('facts', ctx.agent)[0])
    const rewritten = await call(ctx, { action: 'remember', target: 'facts', id, content: 'slope x300' })
    assert.equal(rewritten.ok, true)
    assert.ok(ctx.store.entriesOf('facts', ctx.agent)[0].includes('[tag:斜率]'))
    assert.ok(ctx.store.entriesOf('facts', ctx.agent)[0].includes('slope x300'))

    const list = await call(ctx, { action: 'recall', target: 'facts' })
    assert.equal(list.entries.length, 1)
    const newId = entryIdFor(ctx.store.entriesOf('facts', ctx.agent)[0])
    const removed = await call(ctx, { action: 'forget', target: 'facts', ids: newId })
    assert.equal(removed.ok, true)
    assert.equal(ctx.store.entriesOf('facts', ctx.agent).length, 0)
  } finally {
    cleanup(ctx.dir)
  }
})

test('fragments are recorded via remember target=fragments and recalled with original #N', async () => {
  const ctx = setup()
  try {
    const missing = await call(ctx, { action: 'remember', target: 'fragments', background: 'bg' })
    assert.equal(missing.ok, false)
    for (let i = 0; i < 3; i++) {
      const r = await call(ctx, {
        action: 'remember', target: 'fragments', background: `bg-${i}`, conclusion: `fix-${i}`, experience: `exp-${i}`,
      })
      assert.equal(r.ok, true, r.message)
    }
    const list = await call(ctx, { action: 'recall', target: 'fragments' })
    assert.equal(list.ok, true)
    assert.equal(list.entries.length, 3)
    assert.match(list.entries[0], /^#1 \[f-[0-9a-f]{8}\] /)
    assert.ok(!list.entries[0].includes('[same]'), 'no tag bracket in the fragment index')
    assert.ok(list.entries[0].includes('背景：bg-0'))
    assert.ok(!list.message.includes('索引模式'), 'recall result carries the page data, not repeated usage instructions')
    assert.ok(!list.message.includes('归纳五步'), 'protocol boilerplate is no longer repeated on every recall')
    assert.ok(!list.entries[0].includes('结论：fix-0'), 'default recall is a compact index, not full text')
    assert.ok(!list.entries[0].includes('已召回'), 'internal recall usage counters stay out of model-facing entries')
    const full = await call(ctx, { action: 'recall', target: 'fragments', detail: 'full' })
    assert.ok(full.entries[0].includes('背景：bg-0') && full.entries[0].includes('结论：fix-0') && full.entries[0].includes('经验：exp-0'))
    const filtered = await call(ctx, { action: 'recall', target: 'fragments', filter: 'fix-1' })
    assert.equal(filtered.entries.length, 1)
    assert.match(filtered.entries[0], /^#2 \[f-[0-9a-f]{8}\] /, 'filtering keeps original pool #N plus stable id')
    const stableId = /\[(f-[0-9a-f]{8})\]/.exec(list.entries[0])[1]
    const one = await call(ctx, { action: 'recall', target: 'fragments', ids: stableId })
    assert.equal(one.entries.length, 1)
    assert.ok(one.entries[0].includes('背景：bg-0'), 'ids fetch full text for selected fragments')
    const byOneId = await call(ctx, { action: 'recall', target: 'fragments', id: stableId })
    assert.ok(byOneId.entries[0].includes('经验：exp-0'), 'single id also fetches fragment full text')
  } finally {
    cleanup(ctx.dir)
  }
})

test('fragment index filters by date and reports the effective defaults', async () => {
  const ctx = setup()
  try {
    for (let i = 0; i < 2; i++) {
      await call(ctx, {
        action: 'remember', target: 'fragments', background: `date-${i}`, conclusion: 'fix', experience: 'exp',
      })
    }
    const rows = ctx.pool.read()
    rows[0].time = '2026-11-01T00:00:00.000Z'
    rows[1].time = '2026-12-20T00:00:00.000Z'
    writeFileSync(join(ctx.dir, 'FRAGMENTS.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8')
    invalidateJsonl(join(ctx.dir, 'FRAGMENTS.jsonl'))
    const recent = await call(ctx, { action: 'recall', target: 'fragments', since: '2026-12-01' })
    assert.equal(recent.entries.length, 1)
    assert.ok(recent.entries[0].includes('date-1'))
    const bounded = await call(ctx, { action: 'recall', target: 'fragments', since: '2026-11-01', until: '2026-11-30' })
    assert.equal(bounded.entries.length, 1)
    assert.ok(bounded.entries[0].includes('date-0'))
    assert.equal((await call(ctx, { action: 'recall', target: 'fragments', limit: 1 })).entries.length, 1)
  } finally {
    cleanup(ctx.dir)
  }
})

test('remember target=fragments id=#N rewrites in place and rejected ids never append', async () => {
  const ctx = setup()
  try {
    for (let i = 0; i < 3; i++) {
      await call(ctx, {
        action: 'remember', target: 'fragments', background: `bg-${i}`, conclusion: `fix-${i}`, experience: `exp-${i}`,
      })
    }
    const before = ctx.pool.read()
    const rewritten = await call(ctx, {
      action: 'remember', target: 'fragments', id: '#2', background: 'merged bg',
      conclusion: 'merged fix', experience: 'merged exp',
    })
    assert.equal(rewritten.ok, true, rewritten.message)
    assert.ok(rewritten.message.includes('已改写碎片 #2'), rewritten.message)
    const after = ctx.pool.read()
    const stableId = after[1].id
    assert.match(stableId, /^f-[0-9a-f]{8}$/)
    assert.equal(after.length, before.length, 'rewrite does not append')
    assert.deepEqual(after[0], before[0])
    assert.deepEqual(after[2], before[2])
    assert.equal(after[1].background, 'merged bg')
    assert.equal(after[1].conclusion, 'merged fix')
    assert.equal(after[1].experience, 'merged exp')
    assert.equal(after[1].cwd, before[1].cwd)
    assert.equal(after[1].id, stableId, 'id is preserved by a positional rewrite')
    const listed = await call(ctx, { action: 'recall', target: 'fragments' })
    assert.ok(listed.entries[1].startsWith(`#2 [${stableId}] `), listed.entries[1])

    const stable = await call(ctx, {
      action: 'remember', target: 'fragments', id: stableId, background: 'stable bg',
      conclusion: 'stable fix', experience: 'stable exp',
    })
    assert.equal(stable.ok, true, stable.message)
    assert.ok(stable.message.includes(stableId), stable.message)
    assert.equal(ctx.pool.read().length, before.length, 'stable-id rewrite does not append')
    assert.equal(ctx.pool.read()[1].id, stableId, 'stable-id rewrite keeps the id')
    assert.equal(ctx.pool.read()[1].background, 'stable bg')

    const gone = await call(ctx, { action: 'forget', target: 'fragments', ids: '1', graduated_to: 'none:shift' })
    assert.equal(gone.ok, true, 'old position deletion shifts #2 to #1')
    const byStable = await call(ctx, {
      action: 'remember', target: 'fragments', id: stableId, background: 'still here',
      conclusion: 'after shift', experience: 'same exp',
    })
    assert.equal(byStable.ok, true, byStable.message)
    assert.equal(ctx.pool.read().find((row) => row.id === stableId)?.background, 'still here')
    const beforeBad = ctx.pool.read()

    const bad = await call(ctx, {
      action: 'remember', target: 'fragments', id: '#99', background: 'x', conclusion: 'x', experience: 'x',
    })
    assert.equal(bad.ok, false)
    assert.ok(bad.message.includes('第 #99'), bad.message)
    const badFormat = await call(ctx, {
      action: 'remember', target: 'fragments', id: 'abc', background: 'x', conclusion: 'x', experience: 'x',
    })
    assert.equal(badFormat.ok, false)
    assert.ok(badFormat.message.includes('id 格式不对'), badFormat.message)
    const missingFields = await call(ctx, { action: 'remember', target: 'fragments', id: '#2' })
    assert.equal(missingFields.ok, false)
    assert.equal(ctx.pool.read().length, beforeBad.length, 'rejected ids never append')
    assert.deepEqual(ctx.pool.read(), beforeBad, 'rejected ids leave the pool untouched')
  } finally {
    cleanup(ctx.dir)
  }
})

test('forget fragments requires a placement target and removes exact #N', async () => {
  const ctx = setup()
  try {
    for (let i = 0; i < 3; i++) {
      await call(ctx, { action: 'remember', target: 'fragments', background: `bg-${i}`, conclusion: 'fix', experience: 'exp' })
    }
    const noGraduation = await call(ctx, { action: 'forget', target: 'fragments', ids: '#1,#3' })
    assert.equal(noGraduation.ok, false)
    assert.ok(noGraduation.message.includes('graduated_to'))
    const bad = await call(ctx, { action: 'forget', target: 'fragments', ids: '1', graduated_to: 'file:D:/does-not-exist' })
    assert.equal(bad.ok, false)
    assert.ok(bad.message.includes('落位文件不存在'))
    const ok = await call(ctx, { action: 'forget', target: 'fragments', ids: '1,3', graduated_to: 'none:merged into rule' })
    assert.equal(ok.ok, true, ok.message)
    assert.deepEqual(ctx.pool.read().map((row) => row.background), ['bg-1'])
    const none = await call(ctx, { action: 'forget', target: 'fragments', ids: '9', graduated_to: 'none:x' })
    assert.equal(none.ok, false)
    const badIds = await call(ctx, { action: 'forget', target: 'fragments', ids: 'abc', graduated_to: 'none:x' })
    assert.equal(badIds.ok, false)
  } finally {
    cleanup(ctx.dir)
  }
})

test('forget fragments accepts a stable id after earlier positions shift', async () => {
  const ctx = setup()
  try {
    for (let i = 0; i < 3; i++) {
      await call(ctx, { action: 'remember', target: 'fragments', background: `bg-${i}`, conclusion: `fix-${i}`, experience: 'exp' })
    }
    const stableId = ctx.pool.read()[2].id
    const first = await call(ctx, { action: 'forget', target: 'fragments', ids: '1', graduated_to: 'none:done' })
    assert.equal(first.ok, true)
    assert.equal(ctx.pool.read().length, 2)
    const byId = await call(ctx, { action: 'forget', target: 'fragments', ids: stableId, graduated_to: 'none:done' })
    assert.equal(byId.ok, true, byId.message)
    assert.ok(!ctx.pool.read().some((row) => row.id === stableId))
  } finally {
    cleanup(ctx.dir)
  }
})

test('forget tracks deletes by id, all-or-nothing, and validates placement files', async () => {
  const ctx = setup()
  try {
    await call(ctx, { action: 'remember', target: 'memory', content: 'retire one' })
    await call(ctx, { action: 'remember', target: 'memory', content: 'retire two' })
    const entries = ctx.store.entriesOf('memory', ctx.agent)
    const id1 = entryIdFor(entries[0])
    const id2 = entryIdFor(entries[1])

    const noIds = await call(ctx, { action: 'forget', target: 'memory' })
    assert.equal(noIds.ok, false)
    const missing = await call(ctx, { action: 'forget', target: 'memory', ids: `${id1},deadbeef` })
    assert.equal(missing.ok, false)
    assert.equal(ctx.store.entriesOf('memory', ctx.agent).length, 2, 'all-or-nothing: nothing deleted')
    const badPlacement = await call(ctx, { action: 'forget', target: 'memory', ids: id1, graduated_to: 'file:D:/missing-file' })
    assert.equal(badPlacement.ok, false)
    assert.equal(ctx.store.entriesOf('memory', ctx.agent).length, 2)

    const placed = join(ctx.dir, 'artifact.md')
    writeFileSync(placed, 'landed', 'utf8')
    const deleted = await call(ctx, { action: 'forget', target: 'memory', ids: id1, graduated_to: `file:${placed}` })
    assert.equal(deleted.ok, true, deleted.message)
    assert.equal(ctx.store.entriesOf('memory', ctx.agent).length, 1)
    const plain = await call(ctx, { action: 'forget', target: 'memory', ids: id2 })
    assert.equal(plain.ok, true)
    assert.equal(ctx.store.entriesOf('memory', ctx.agent).length, 0)
  } finally {
    cleanup(ctx.dir)
  }
})

test('recall and forget for the raw program journals', async () => {
  const ctx = setup()
  try {
    ctx.pwsh.record({ command: 'node --test "a.js"', cwd: 'D:/p' })
    ctx.pwsh.record({ command: 'node --test "b.js"', cwd: 'D:/p' })
    ctx.scripts.recordRun({ path: 'D:/p/a.py', cwd: 'D:/p', command: 'python a.py' })
    ctx.failures.record({ tool: 'bash', code: 'EACCES', message: 'denied' })

    const pwsh = await call(ctx, { action: 'recall', target: 'pwsh' })
    assert.equal(pwsh.ok, true)
    assert.equal(pwsh.entries.length, 2, 'one raw row per call, no shape merging')
    assert.ok(pwsh.entries[0].includes('node --test "b.js"'), 'newest first')
    assert.ok(!pwsh.message.includes('pwsh 原始命令流水'), 'ledger header does not repeat the tool manual')
    assert.ok(!pwsh.message.includes('语义'))
    assert.ok(!pwsh.message.includes('`optimize`'), 'ledger results do not repeat skill advertising')
    const scripts = await call(ctx, { action: 'recall', target: 'scripts' })
    assert.equal(scripts.entries.length, 1)
    assert.ok(scripts.entries[0].includes('a.py'))
    assert.ok(scripts.entries[0].includes('[python]'))
    assert.ok(!scripts.message.includes('手写 py 原始流水'))
    const failures = await call(ctx, { action: 'recall', target: 'failures' })
    assert.equal(failures.entries.length, 1)
    assert.ok(failures.entries[0].includes('[bash]'))
    const artifacts = await call(ctx, { action: 'recall', target: 'artifacts' })
    assert.ok(artifacts.entries.some((line) => line.includes('alpha')))
    assert.ok(artifacts.entries.some((line) => line.includes('dsh-hone(C:/dsh-hone)')))

    const noFilter = await call(ctx, { action: 'forget', target: 'pwsh' })
    assert.equal(noFilter.ok, false)
    const forgotPwsh = await call(ctx, { action: 'forget', target: 'pwsh', filter: 'node --test' })
    assert.equal(forgotPwsh.ok, true)
    assert.equal(ctx.pwsh.count(), 0)
    const forgotScripts = await call(ctx, { action: 'forget', target: 'scripts', filter: 'a.py' })
    assert.equal(forgotScripts.ok, true)
    assert.equal(ctx.scripts.count(), 0)
    const forgotFailures = await call(ctx, { action: 'forget', target: 'failures', filter: 'bash' })
    assert.equal(forgotFailures.ok, true)
    assert.equal(ctx.failures.merged().all.length, 0)
  } finally {
    cleanup(ctx.dir)
  }
})

test('recall tools shows the per-tool usage ledger', async () => {
  const ctx = setup()
  try {
    ctx.toolUsage.record({ tool: 'python' })
    ctx.toolUsage.record({ tool: 'python' })
    ctx.toolUsage.record({ tool: 'python', outcome: 'failed' })
    ctx.toolUsage.record({ tool: 'pwsh', outcome: 'aborted' })
    const result = await call(ctx, { action: 'recall', target: 'tools' })
    assert.equal(result.ok, true)
    assert.equal(result.total, 2)
    assert.ok(result.entries[0].includes('×3 [python]'))
    assert.ok(result.entries[0].includes('成功 2'))
    assert.ok(result.entries[0].includes('失败 1'))
    assert.ok(result.entries[1].includes('×1 [pwsh]'))
    assert.ok(result.entries[1].includes('中止 1'))
    assert.ok(!result.message.includes('按总次数降序'), 'ledger header does not repeat the method')
    const filtered = await call(ctx, { action: 'recall', target: 'tools', filter: 'pw' })
    assert.equal(filtered.total, 1)
    assert.ok(filtered.entries[0].includes('[pwsh]'))
    ctx.toolUsage.observe(['python', 'pwsh', 'never'])
    const complete = await call(ctx, { action: 'recall', target: 'tools' })
    assert.equal(complete.total, 3, 'registered but never-called tools are in the ledger')
    assert.ok(complete.entries.some((line) => line.includes('×0 [never]') && line.includes('未调用')))
    assert.ok(!complete.message.includes('低使用候选'), 'newly registered tools are not low-use yet')
    assert.ok(!complete.message.includes('未获同意不要禁用或移除'), 'low-use rows do not repeat the review policy')
    const forget = await call(ctx, { action: 'forget', target: 'tools', ids: 'x' })
    assert.equal(forget.ok, false, 'usage is read-only through the tool')
  } finally {
    cleanup(ctx.dir)
  }
})

test('recall tools filters low-use candidates and availability by the current mounted face', async () => {
  const ctx = setup({ toolUsageReviewDays: 0, toolUsageLowCalls: 0 })
  try {
    ctx.toolUsage.observe(['grep', 'read', 'make_29'])
    ctx.toolUsage.record({ tool: 'grep' })
    ctx.setMountedTools(() => ['grep', 'read'])
    const result = await call(ctx, { action: 'recall', target: 'tools' })
    assert.equal(result.ok, true)
    assert.ok(result.entries.some((line) => line.includes('[make_29]') && line.includes('不在当前工具面')))
    assert.ok(result.entries.some((line) => line.includes('[read]') && !line.includes('不在当前工具面')))
    assert.ok(result.message.includes('低使用候选'))
    assert.match(result.message, /read ×0/)
    assert.ok(!/make_29 ×0/.test(result.message), 'unmounted tool is not a low-use candidate')
    ctx.setMountedTools(() => [])
    const empty = await call(ctx, { action: 'recall', target: 'tools' })
    assert.ok(!/read ×0/.test(empty.message), 'empty mounted face yields no candidate list')
    assert.ok(!/make_29 ×0/.test(empty.message))
  } finally {
    cleanup(ctx.dir)
  }
})

test('ledger recall detail=full returns complete scripts/pwsh text and raw JSON rows', async () => {
  const ctx = setup()
  try {
    const code = "line1 = 1\nline2 = 'x' * 350\ny = 3\n"
    ctx.scripts.recordInline({ code, cwd: 'D:/p', command: 'python' })
    const longCommand = "$x = @'\n" + 'a'.repeat(400) + "\n'@"
    ctx.pwsh.record({ command: longCommand, cwd: 'D:/p' })
    ctx.toolUsage.observe(['grep'])

    const compact = await call(ctx, { action: 'recall', target: 'scripts' })
    assert.ok(compact.entries[0].includes('line1 = 1'))
    assert.ok(!compact.entries[0].includes('line2'), 'default still shows only the first-line hint')

    const fullScripts = await call(ctx, { action: 'recall', target: 'scripts', detail: 'full', limit: 100 })
    assert.ok(fullScripts.entries[0].includes("line2 = 'x' * 350"))
    assert.ok(fullScripts.entries[0].includes('y = 3'))
    const fullPwsh = await call(ctx, { action: 'recall', target: 'pwsh', detail: 'full' })
    assert.ok(fullPwsh.entries[0].includes('a'.repeat(400)))
    const rawTools = await call(ctx, { action: 'recall', target: 'tools', detail: 'full' })
    assert.deepEqual(JSON.parse(rawTools.entries[0]).tool, 'grep')
  } finally {
    cleanup(ctx.dir)
  }
})

test('key and facts tracks need a cwd', async () => {
  const ctx = setup()
  try {
    const anon = { agent: { id: 'anon', session: { header: {} } }, signal: { aborted: false } }
    const key = await ctx.tool.execute({ action: 'remember', target: 'key', content: 'x' }, anon)
    assert.equal(key.ok, false)
    const facts = await ctx.tool.execute({ action: 'recall', target: 'facts' }, anon)
    assert.equal(facts.ok, false)
  } finally {
    cleanup(ctx.dir)
  }
})
