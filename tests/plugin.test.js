import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, name, inject, DEFAULTS } from '../lib/index.js'
import { resolveConfig, INJECTED_TRACKS } from '../lib/config.js'
import { MemoryStore } from '../lib/store.js'
import { ToolUsageStore } from '../lib/tool-usage.js'

function mockCtx() {
  const state = { tool: null, tools: {}, snapshot: null, protocol: null, disposers: 0, listeners: {} }
  const ctx = {
    tools: {
      register(tool) {
        state.tools[tool.name] = tool
        if (state.tool === null) state.tool = tool
        return () => { state.disposers += 1 }
      },
      get() {
        return undefined
      },
    },
    systemPrompt: {
      context(spec) {
        state.snapshot = spec
        return () => { state.disposers += 1 }
      },
      section(spec) {
        if (this !== ctx.systemPrompt) throw new Error('section must be called as a method')
        state.protocol = spec
        return () => { state.disposers += 1 }
      },
    },
    effect(fn) {
      return fn()
    },
    on(event, listener) {
      state.listeners[event] = listener
      return () => { state.disposers += 1 }
    },
    get() {
      return undefined
    },
  }
  return { ctx, state }
}

test('plugin contract: name, inject surface, DEFAULTS', () => {
  assert.equal(name, 'dsh-hone')
  assert.deepEqual(inject, ['tools', 'systemPrompt', 'jobs'])
  assert.equal(DEFAULTS.progressiveDisclosure, 'auto')
  assert.equal(DEFAULTS.scriptsRepeatThreshold, 5)
  assert.equal(DEFAULTS.pwshRepeatThreshold, 5)
  assert.equal(DEFAULTS.fragmentPoolThreshold, 5)
  assert.equal('oneNudgeBudget' in DEFAULTS, false, 'single-slot prompt budgeting is gone')
  assert.equal('nudgeSnoozeDays' in DEFAULTS, false)
  assert.equal('fragmentHardLimit' in DEFAULTS, false)
  assert.deepEqual(INJECTED_TRACKS, ['session', 'key', 'memory', 'user'])
  for (const track of INJECTED_TRACKS) {
    assert.ok(DEFAULTS.limit[track] > 0, `${track} track has a soft limit`)
    assert.ok(DEFAULTS.compressTarget[track] <= DEFAULTS.limit[track])
  }
})

test('apply registers the memory tool, the snapshot context, the protocol section, and the native listeners', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hone-plugin-'))
  try {
    const { ctx, state } = mockCtx()
    apply(ctx, { memoryDir: dir })
    assert.ok(state.tool)
    assert.equal(state.tool.name, 'memory')
    assert.deepEqual(state.tool.parameters.properties.action.enum, ['recall', 'remember', 'forget', 'work', 'feedback'])
    assert.equal(state.tools.python?.name, 'python', 'the python execution tool is registered beside memory')
    assert.ok(state.snapshot)
    assert.equal(state.snapshot.name, 'hone:snapshot')
    assert.equal(typeof state.snapshot.text, 'function')
    assert.equal(state.protocol.name, 'hone:protocol')
    assert.equal(typeof state.protocol.text, 'function')
    const agent = { session: { header: { cwd: 'D:/p' } } }
    const protocolText = state.protocol.text({ agent })
    assert.ok(protocolText.includes('等用户决定后再改'))
    assert.ok(protocolText.includes('升格常驻提示词'), 'protocol carries the standing-prompt gate')
    assert.ok(state.tool.parameters.properties.action.description.includes('memory 插件优化工具会话'), 'action description names the feedback target session')
    assert.ok(protocolText.includes('action=feedback'), 'protocol points feedback at the memory-plugin optimization-tool session')
    assert.ok(protocolText.includes('memory 插件优化工具会话'), 'protocol names the feedback target session')
    assert.ok(protocolText.includes('FEEDBACK_TARGET.txt'), 'protocol names the target-session pointer')
    assert.ok(protocolText.includes('DSH 插件面'), 'protocol covers every DSH plugin surface, not only dsh-hone')
    assert.equal(state.protocol.text({ agent: { session: { header: { origin: 'subagent', cwd: 'D:/p' } } } }), '')
    assert.equal(typeof state.listeners['tools/result'], 'function')
    assert.equal(typeof state.listeners['agent/created'], 'function')
    assert.equal(typeof state.listeners['agent/disposed'], 'function')
    assert.equal(typeof state.listeners['agent/turn-stopping'], 'function')
    new MemoryStore(dir).add('memory', 'global fact')
    const text = state.snapshot.text({ agent })
    assert.ok(text.includes('## 长期记忆'))
    assert.ok(text.includes('global fact'))
    assert.ok(!text.includes('每轮收尾'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('apply tolerates a context without a userQuestions service', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hone-plugin-noq-'))
  try {
    const { ctx } = mockCtx()
    delete ctx.get
    assert.doesNotThrow(() => apply(ctx, { memoryDir: dir }))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('tools/result feeds the per-tool usage ledger', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hone-plugin-usage-'))
  try {
    const { ctx, state } = mockCtx()
    apply(ctx, { memoryDir: dir })
    const agent = { id: 'usage-a', session: { header: { cwd: 'D:/p' } } }
    const exec = { name: 'grep', agent, arguments: {}, signal: { aborted: false } }
    state.listeners['tools/result'](exec, { isError: false, value: {} })
    state.listeners['tools/result'](exec, { isError: false, value: {} })
    state.listeners['tools/result'](exec, { isError: true, error: { message: 'boom' } })
    const rows = new ToolUsageStore(dir).list({ filter: 'grep' })
    assert.equal(rows.length, 1)
    assert.equal(rows[0].count, 3)
    assert.equal(rows[0].ok, 2)
    assert.equal(rows[0].failed, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('tools/result records the whole registered roster and triggers a low-use review', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hone-plugin-roster-'))
  try {
    const { ctx, state } = mockCtx()
    apply(ctx, { memoryDir: dir, toolUsageReviewDays: 0, toolUsageLowCalls: 0 })
    ctx.tools.getAll = () => [{ name: 'grep' }, { name: 'never' }]
    const injected = []
    const agent = {
      id: 'usage-b',
      session: { header: { cwd: 'D:/p' } },
      inject(message) { injected.push(message) },
    }
    state.listeners['tools/result'](
      { name: 'grep', agent, arguments: {}, signal: { aborted: false } },
      { isError: false, value: {} },
    )
    const rows = new ToolUsageStore(dir).list()
    assert.deepEqual(rows.map((row) => [row.tool, row.count]), [['grep', 1], ['never', 0]])
    assert.equal(injected.length, 1)
    const text = injected[0].content.map((block) => block.text).join('\n')
    assert.ok(text.includes('工具使用：有登记后很少使用的工具'))
    assert.ok(text.includes('ask_user'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('roster observation is per agent: another live agent tools do not become available or candidates', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hone-plugin-face-'))
  try {
    const { ctx, state } = mockCtx()
    apply(ctx, { memoryDir: dir, toolUsageReviewDays: 0, toolUsageLowCalls: 0 })
    const injected = []
    const agent = {
      id: 'usage-a',
      session: { header: { cwd: 'D:/p' } },
      inject(message) { injected.push(message) },
    }
    const other = { id: 'usage-b', session: { header: { cwd: 'D:/q' } } }
    ctx.get = (name) => (name === 'agents' ? { list: () => [agent, other] } : undefined)
    ctx.tools.getAll = (who) => (who === agent ? [{ name: 'grep' }] : [{ name: 'make_29' }])
    state.listeners['tools/result'](
      { name: 'grep', agent, arguments: {}, signal: { aborted: false } },
      { isError: false, value: {} },
    )
    const rows = new ToolUsageStore(dir).list()
    assert.deepEqual(rows.map((row) => [row.tool, row.count]), [['grep', 1]])
    assert.equal(rows.some((row) => row.tool === 'make_29'), false, 'other agents tools are not observed')
    assert.equal(injected.length, 0, 'nothing low-use is mounted in this agent face')

    ctx.tools.getAll = (who) => (who === agent ? [{ name: 'grep' }, { name: 'never' }] : [{ name: 'make_29' }])
    state.listeners['tools/result'](
      { name: 'grep', agent, arguments: {}, signal: { aborted: false } },
      { isError: false, value: {} },
    )
    assert.equal(injected.length, 1, 'a genuinely low-use mounted tool still triggers')
    assert.equal(new ToolUsageStore(dir).list().some((row) => row.tool === 'make_29'), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('turn-stopping asks for queued key memory and writes only after approval', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hone-plugin-key-'))
  try {
    const { ctx, state } = mockCtx()
    apply(ctx, { memoryDir: dir })
    const asks = []
    ctx.get = (name) => (name === 'userQuestions'
      ? {
        async ask(request) {
          asks.push(request)
          return { answers: request.questions.map((item) => ({ id: item.id, selected: ['采纳'] })) }
        },
      }
      : undefined)
    const agent = { id: 'a', session: { header: { cwd: 'D:/p' } } }
    const queued = await state.tool.execute(
      { action: 'remember', target: 'key', content: 'wired fact', summary: 'wired' },
      { agent, signal: { aborted: false } },
    )
    assert.equal(queued.ok, true, queued.message)
    assert.equal(asks.length, 0, 'the tool call itself does not ask')

    await state.listeners['agent/turn-stopping']({ agent, signal: { aborted: false } })
    assert.equal(asks.length, 1)
    assert.equal(asks[0].questions.length, 1)
    assert.equal(new MemoryStore(dir).entriesOf('key', agent).length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('turn-stopping hands a typed key answer to the agent as a notice', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hone-plugin-key-custom-'))
  try {
    const { ctx, state } = mockCtx()
    apply(ctx, { memoryDir: dir })
    ctx.get = (name) => (name === 'userQuestions'
      ? {
        async ask(request) {
          return { answers: request.questions.map((item) => ({
            id: item.id, selected: [], custom: 'rewrite to supplied text',
          })) }
        },
      }
      : undefined)
    const injected = []
    const agent = {
      id: 'a',
      session: { header: { cwd: 'D:/p' } },
      inject(message) { injected.push(message) },
    }
    const queued = await state.tool.execute(
      { action: 'remember', target: 'key', content: 'original text', summary: 'original' },
      { agent, signal: { aborted: false } },
    )
    assert.equal(queued.ok, true, queued.message)

    await state.listeners['agent/turn-stopping']({ agent, signal: { aborted: false } })
    assert.equal(new MemoryStore(dir).entriesOf('key', agent).length, 0)
    assert.equal(injected.length, 1)
    assert.ok(String(injected[0].content[0].text).includes('rewrite to supplied text'))
    assert.ok(String(injected[0].content[0].text).includes('original text'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('config resolution: defaults, custom dir, validation', () => {
  const cfg = resolveConfig({})
  assert.ok(cfg.memoryDir.endsWith('hone'))
  const custom = resolveConfig({ memoryDir: 'D:/x', pwshRepeatThreshold: '4' })
  assert.equal(custom.memoryDir, 'D:/x')
  assert.equal(custom.pwshRepeatThreshold, 4)
  assert.throws(() => resolveConfig({ progressiveDisclosure: 'nope' }))
  assert.throws(() => resolveConfig({ fragmentPoolThreshold: -1 }))
})

test('config: per-track limits merge partially and validate', () => {
  const cfg = resolveConfig({ limit: { key: 200 } })
  assert.equal(cfg.limit.key, 200)
  assert.equal(cfg.limit.memory, 50)
  assert.equal(cfg.limit.user, 50)
  assert.equal(cfg.limit.facts, 50)
  assert.throws(() => resolveConfig({ limit: { key: 10 }, compressTarget: { key: 20 } }))
  assert.throws(() => resolveConfig({ limit: { key: -1 } }))
  const stray = resolveConfig({ limit: { bogus: 999 } })
  assert.equal(stray.limit.bogus, undefined)
})
