import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/index.js'
import { ScriptStore } from '../lib/scripts.js'
import { PwshStore } from '../lib/pwsh.js'
import { collectConditions, renderAttention } from '../lib/attention.js'
import { resolveConfig } from '../lib/config.js'

const CWD = 'D:/p'

function makeEnv(overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'hone-shape-'))
  const state = { listeners: {}, tool: null }
  const ctx = {
    tools: { register(tool) { if (tool.name === 'memory') state.tool = tool; return () => {} }, get() { return {} } },
    systemPrompt: { context() { return () => {} }, section() { return () => {} } },
    effect(fn) { return fn() },
    on(event, listener) { state.listeners[event] = listener; return () => {} },
    get() { return undefined },
  }
  apply(ctx, { memoryDir: dir, branchFilter: false, scriptsRepeatThreshold: 2, pwshRepeatThreshold: 2, ...overrides })
  return { dir, state, scripts: new ScriptStore(dir), pwsh: new PwshStore(dir) }
}

function makeAgent() {
  return { id: 'a', session: { header: { cwd: CWD } }, injected: [], inject(message) { this.injected.push(message) } }
}

const execOf = (agent, name, args = {}) => ({ name, arguments: args, agent, signal: { aborted: false } })
const ok = { isError: false, value: {} }

test('shape ledgers report capacity pressure for pwsh and handwritten python (run_py)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hone-shape-cap-'))
  try {
    const config = resolveConfig({ memoryDir: dir, branchFilter: false, pwshLimit: 3, scriptsLimit: 3, pwshRepeatThreshold: 5, scriptsRepeatThreshold: 5 })
    const scripts = new ScriptStore(dir, { limit: config.scriptsLimit, hotMin: config.scriptsRepeatThreshold })
    const pwsh = new PwshStore(dir, { limit: config.pwshLimit, hotMin: config.pwshRepeatThreshold })
    const agent = { session: { header: { cwd: CWD } } }
    const keys = ['pwsh', 'scripts']
    assert.deepEqual(collectConditions({ config, pwsh, scripts, agent, keys }).map((c) => c.key), [], 'below capacity is quiet')
    for (const shape of ['Get-Date', 'Get-Process', 'Get-Service']) pwsh.record({ command: shape, cwd: CWD })
    for (const code of ['print(1)', 'print(2)', 'print(3)']) scripts.recordInline({ code, cwd: CWD, command: 'run_py' })
    const conditions = collectConditions({ config, pwsh, scripts, agent, keys })
    assert.deepEqual(conditions.map((c) => c.key).sort(), ['pwsh', 'scripts'])
    const text = renderAttention({ conditions, locale: 'zh' }).text
    assert.ok(text.includes('手写 pwsh 使用形状：账本已满'))
    assert.ok(text.includes('手写 py 使用形状（run_py / python -c / .py 脚本）：账本已满'))
    assert.ok(text.includes('memory recall target=pwsh'))
    assert.ok(text.includes('memory recall target=scripts'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('run_py inline calls land in the script ledger and a full ledger notifies the agent', () => {
  const env = makeEnv({ scriptsLimit: 3 })
  try {
    const agent = makeAgent()
    env.state.listeners['agent/created']({ agent })
    for (const code of ['print(1)', 'print(2)']) {
      env.state.listeners['tools/result'](execOf(agent, 'run_py', { code }), ok)
    }
    assert.equal(env.scripts.read().length, 2)
    assert.equal(agent.injected.length, 0, 'below capacity is quiet')
    env.state.listeners['tools/result'](execOf(agent, 'run_py', { code: 'print(3)' }), ok)
    assert.equal(env.scripts.read().length, 3)
    assert.equal(agent.injected.length, 1)
    const text = agent.injected[0].content[0].text
    assert.ok(text.includes('手写 py 使用形状'), text)
    assert.ok(text.includes('run_py'))
    assert.ok(env.scripts.read().every((row) => row.command === 'run_py'), 'run_py is recorded as the command source on each raw row')
  } finally {
    rmSync(env.dir, { recursive: true, force: true })
  }
})

test('repeated identical run_py code stays raw rows; the LLM (not the code) decides it is repeated work', async () => {
  const env = makeEnv({ scriptsLimit: 100 })
  try {
    const agent = makeAgent()
    env.state.listeners['agent/created']({ agent })
    for (let i = 0; i < 5; i++) env.state.listeners['tools/result'](execOf(agent, 'run_py', { code: 'print("same")' }), ok)
    assert.equal(env.scripts.count(), 5, 'every call is its own raw row — no fingerprint merge')
    assert.equal(agent.injected.length, 0, 'five identical snippets never raise a code-made work notice')

    const recalled = await env.state.tool.execute({ action: 'recall', target: 'scripts' }, { agent, signal: { aborted: false } })
    assert.equal(recalled.entries.length, 5)
    assert.ok(recalled.entries[0].includes('[run_py]'), 'each sample names its source tool')

    const verdict = await env.state.tool.execute(
      { action: 'work', state: 'proposed', content: '反复跑同一条 print("same") 分析：可沉淀成脚本' },
      { agent, signal: { aborted: false } },
    )
    assert.equal(verdict.ok, true, verdict.message)
    const listed = await env.state.tool.execute({ action: 'recall', target: 'work' }, { agent, signal: { aborted: false } })
    assert.equal(listed.entries.length, 1)
    assert.ok(listed.entries[0].includes('print("same")'))
  } finally {
    rmSync(env.dir, { recursive: true, force: true })
  }
})

test('daily handwritten volume triggers the shape notice even when the ledger is far from full', () => {
  const env = makeEnv({ scriptsLimit: 100, scriptsDailyRuns: 3, pwshDailyRuns: 3 })
  try {
    const agent = makeAgent()
    env.state.listeners['agent/created']({ agent })
    for (const code of ['print(1)', 'print(2)']) env.state.listeners['tools/result'](execOf(agent, 'run_py', { code }), ok)
    assert.equal(agent.injected.length, 0, 'below the daily threshold is quiet')
    env.state.listeners['tools/result'](execOf(agent, 'run_py', { code: 'print(3)' }), ok)
    assert.equal(agent.injected.length, 1)
    assert.ok(agent.injected[0].content[0].text.includes('手写 py 使用形状'))
    assert.ok(agent.injected[0].content[0].text.includes('今天的手写 py 调用量超过每日阈值'))
  } finally {
    rmSync(env.dir, { recursive: true, force: true })
  }
})

test('recall target=scripts reports today’s run_py volume and the ledger fill', async () => {
  const env = makeEnv({ scriptsLimit: 100, scriptsDailyRuns: 100 })
  try {
    const agent = makeAgent()
    for (const code of ['print(1)', 'print(2)', 'print(3)']) env.state.listeners['tools/result'](execOf(agent, 'run_py', { code }), ok)
    const out = await env.state.tool.execute({ action: 'recall', target: 'scripts' }, { agent, signal: { aborted: false } })
    assert.equal(out.ok, true, out.message)
    assert.ok(out.message.includes('今日手写 py（run_py / python -c / .py）已记录 3 次'), out.message)
    assert.ok(out.message.includes('账本 3/100 条'))
  } finally {
    rmSync(env.dir, { recursive: true, force: true })
  }
})
