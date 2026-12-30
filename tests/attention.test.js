import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryStore } from '../lib/store.js'
import { FragmentPool } from '../lib/fragments.js'
import { FailureStore } from '../lib/failures.js'
import { ScriptStore } from '../lib/scripts.js'
import { PwshStore } from '../lib/pwsh.js'
import { resolveConfig } from '../lib/config.js'
import { ToolUsageStore } from '../lib/tool-usage.js'
import { ShapeUsageStore } from '../lib/shape-usage.js'
import {
  ATTENTION_KEYS, collectConditions, conditionScope, formatArtifacts, isSubagent, renderAttention,
} from '../lib/attention.js'

const CWD = 'D:/p'

function setup(overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'hone-attn-'))
  const config = resolveConfig({
    memoryDir: dir,
    branchFilter: false,
    limit: { memory: 2, user: 50, key: 50, facts: 50 },
    compressTarget: { memory: 1, user: 2, key: 2, facts: 2 },
    fragmentPoolThreshold: 5,
    failureLimit: 3,
    pwshRepeatThreshold: 2,
    scriptsRepeatThreshold: 2,
    ...overrides,
  })
  const stores = {
    config,
    store: new MemoryStore(dir),
    pool: new FragmentPool(join(dir, 'FRAGMENTS.jsonl')),
    failures: new FailureStore(dir),
    scripts: new ScriptStore(dir),
    pwsh: new PwshStore(dir),
    agent: { id: 'test-session', session: { header: { cwd: CWD } } },
  }
  return { dir, ...stores }
}

function cleanup(dir) {
  rmSync(dir, { recursive: true, force: true })
}

test('track over-limit emits an event with a query entry point and no live counts', () => {
  const env = setup()
  try {
    env.store.add('memory', 'fact one', env.agent)
    env.store.add('memory', 'fact two', env.agent)
    assert.equal(collectConditions({ ...env, keys: ['track:memory'] }).length, 0, 'at the limit is not over')

    env.store.add('memory', 'fact three', env.agent)
    const conditions = collectConditions({ ...env, keys: ['track:memory'] })
    assert.equal(conditions.length, 1)
    const condition = conditions[0]
    assert.equal(condition.key, 'track:memory')
    assert.equal(condition.scope, 'global')
    assert.equal('count' in condition, false, 'a condition does not carry a ledger snapshot')
    assert.equal('candidates' in condition, false)
    assert.equal('sampledAt' in condition, false)

    const rendered = renderAttention({ conditions, locale: 'zh' })
    assert.ok(rendered.text.startsWith('[dsh-hone] 条件触发（事件提醒）：'))
    assert.ok(rendered.text.includes('长期记忆：触发容量条件（整理目标 1 条）'))
    assert.ok(rendered.text.includes('memory recall target=memory'))
    assert.ok(rendered.text.includes('这是触发事件，不是当前状态'))
    assert.ok(rendered.text.includes('按入口重读'))
    assert.ok(rendered.text.includes('hone:protocol'))
    assert.ok(!rendered.text.includes('rule-optimization'), 'notices do not repeat the skill catalog')
    assert.ok(!rendered.text.includes('fact one'), 'candidate list stays behind the live query')
    assert.ok(!rendered.text.includes('3 条'), 'live ledger count is not baked into the notice')
    assert.ok(!rendered.text.includes('上限 2'))
    assert.equal(rendered.summary, 'dsh-hone 条件触发')
  } finally {
    cleanup(env.dir)
  }
})

test('a below-capacity track does not trigger, regardless of entry age', () => {
  const env = setup()
  try {
    env.store.add('key', '[2020-01-01] old fact one', env.agent)
    env.store.add('key', '[2020-01-02] old fact two', env.agent)
    env.store.add('key', '[2020-01-03] [kind:decision] user ruled this', env.agent)
    const conditions = collectConditions({ ...env, keys: ['track:key'] })
    assert.equal(conditions.length, 0, 'only capacity triggers; age is not a condition')
  } finally {
    cleanup(env.dir)
  }
})

test('fragment backlog emits a threshold event, not kinds/tags/counts', () => {
  const env = setup()
  try {
    for (let i = 0; i < 5; i++) {
      env.pool.append({
        background: `p${i}`, conclusion: `c${i}`, experience: `e${i}`, cwd: CWD,
      })
    }
    const conditions = collectConditions({ ...env, keys: ['fragments'] })
    assert.equal(conditions.length, 1)
    assert.equal(conditions[0].key, 'fragments')
    assert.equal(conditions[0].scope, 'session:test-session')
    assert.deepEqual(Object.keys(conditions[0]).sort(), ['key', 'scope'])
    const rendered = renderAttention({ conditions, locale: 'zh' })
    assert.ok(rendered.text.includes('碎片池：触发阈值条件'))
    assert.ok(rendered.text.includes('memory recall target=fragments'))
    assert.ok(rendered.text.includes('hone:protocol'))
    assert.ok(!rendered.text.includes('same-shape'), 'tag snapshot stays behind recall')
    assert.ok(!rendered.text.includes('method 4'))
  } finally {
    cleanup(env.dir)
  }
})

test('code does not derive work candidates from counts; shape notices come from today’s usage volume', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hone-attn-shape-'))
  try {
    const config = resolveConfig({ memoryDir: dir, branchFilter: false, pwshDailyRuns: 2, scriptsDailyRuns: 2 })
    const shapeUsage = new ShapeUsageStore(dir)
    const env = { config, shapeUsage, pwsh: new PwshStore(dir), scripts: new ScriptStore(dir), agent: { session: { header: { cwd: CWD } } } }
    env.pwsh.record({ command: 'node --test "a.js"', cwd: CWD })
    env.pwsh.record({ command: 'node --test "b.js"', cwd: CWD })
    assert.deepEqual(collectConditions({ ...env, keys: ['work'] }), [], 'work is no longer a code-computed condition')
    assert.deepEqual(collectConditions({ ...env, keys: ['pwsh', 'scripts'] }), [], 'no volume counted yet → quiet')

    shapeUsage.bump('pwsh'); shapeUsage.bump('pwsh')
    const pwshConds = collectConditions({ ...env, keys: ['pwsh', 'scripts'] })
    assert.deepEqual(pwshConds.map((c) => c.key), ['pwsh'])
    const rendered = renderAttention({ conditions: pwshConds, locale: 'zh' }).text
    assert.ok(rendered.includes('手写 pwsh 使用形状'))
    assert.ok(rendered.includes('memory recall target=pwsh'))
    assert.ok(!rendered.includes('通读原始命令样本'), 'event notice points to the query without repeating the whole method')

    shapeUsage.bump('py'); shapeUsage.bump('py')
    const both = collectConditions({ ...env, keys: ['pwsh', 'scripts'] })
    assert.deepEqual(both.map((c) => c.key).sort(), ['pwsh', 'scripts'])
    const pyText = renderAttention({ conditions: both, locale: 'zh' }).text
    assert.ok(pyText.includes('手写 py 使用形状'))
    assert.ok(pyText.includes('python'))
  } finally {
    cleanup(dir)
  }
})

test('failure ledger over limit emits a single pointer with no counts or top list', () => {
  const env = setup()
  try {
    for (let i = 0; i < 4; i++) env.failures.record({ tool: i < 3 ? 'pwsh' : 'read', code: `E${i}`, message: 'boom', cwd: CWD })
    const conditions = collectConditions({ ...env, keys: ['failures'] })
    assert.equal(conditions.length, 1)
    assert.deepEqual(Object.keys(conditions[0]).sort(), ['key', 'scope'])
    const rendered = renderAttention({ conditions, locale: 'zh' })
    assert.ok(rendered.text.includes('失败账本：触发阈值条件'))
    assert.ok(rendered.text.includes('memory recall target=failures'))
    assert.ok(!rendered.text.includes('4 条'))
    assert.ok(!rendered.text.includes('pwsh×3'))
    assert.ok(!rendered.text.includes('上限 3'))
  } finally {
    cleanup(env.dir)
  }
})

test('low-use registered tools emit a review pointer and require asking the user', () => {
  const env = setup({ toolUsageReviewDays: 0, toolUsageLowCalls: 0 })
  try {
    const toolUsage = new ToolUsageStore(env.dir)
    toolUsage.observe(['glob', 'read', 'core'])
    toolUsage.record({ tool: 'read' })
    const conditions = collectConditions({ ...env, toolUsage, keys: ['toolUsage'] })
    assert.equal(conditions.length, 1, 'many low-use tools collapse into one digest')
    assert.deepEqual(Object.keys(conditions[0]).sort(), ['key', 'scope'])
    assert.equal(conditions[0].key, 'toolUsage')
    assert.equal(conditions[0].scope, 'global')
    const rendered = renderAttention({ conditions, locale: 'zh' }).text
    assert.ok(rendered.includes('工具使用：有登记后很少使用的工具'))
    assert.ok(rendered.includes('memory recall target=tools'))
    assert.ok(rendered.includes('ask_user'))
    assert.ok(rendered.includes('未获同意前不要改工具面'))
    assert.ok(!rendered.includes('glob') && !rendered.includes('×0'), 'candidates stay behind the live query')
  } finally {
    cleanup(env.dir)
  }
})

test('low-use attention only considers tools mounted in the current agent face', () => {
  const env = setup({ toolUsageReviewDays: 0, toolUsageLowCalls: 0 })
  try {
    const toolUsage = new ToolUsageStore(env.dir)
    toolUsage.observe(['grep', 'read', 'make_29'])
    toolUsage.record({ tool: 'grep' })
    const none = collectConditions({
      ...env, toolUsage, mountedTools: ['grep'], keys: ['toolUsage'],
    })
    assert.equal(none.length, 0, 'unmounted low-use rows from other sessions do not trigger a reminder')
    const some = collectConditions({
      ...env, toolUsage, mountedTools: ['grep', 'read'], keys: ['toolUsage'],
    })
    assert.equal(some.length, 1, 'a low-use tool in the current face still triggers')
    assert.equal(some[0].key, 'toolUsage')
  } finally {
    cleanup(env.dir)
  }
})

test('multiple triggers render as one event list; hints can share the same notice', () => {
  const env = setup()
  try {
    for (const text of ['fact one', 'fact two', 'fact three']) env.store.add('memory', text, env.agent)
    for (let i = 0; i < 5; i++) env.pool.append({ background: `p${i}`, conclusion: `c${i}`, experience: `e${i}`, cwd: CWD })
    const conditions = collectConditions({ ...env, keys: ATTENTION_KEYS })
    assert.equal(conditions.length, 2)
    assert.deepEqual(conditions.map((c) => c.key), ['track:memory', 'fragments'])
    const rendered = renderAttention({ conditions, locale: 'zh' })
    assert.ok(rendered.text.includes('[dsh-hone] 条件触发（事件提醒）：'))
    assert.ok(rendered.text.includes('- 长期记忆：触发容量条件'))
    assert.ok(rendered.text.includes('- 碎片池：触发阈值条件'))
    assert.ok(rendered.text.includes('这是触发事件，不是当前状态'))
    assert.ok(rendered.text.includes('hone:protocol'))
    assert.ok(!rendered.text.includes('3 条'))
    assert.ok(!rendered.text.includes('fact one'))
    assert.equal(rendered.summary, 'dsh-hone 条件触发')

    const hintOnly = renderAttention({ conditions: [], hints: ['x 刚才失败后成功'], locale: 'zh' })
    assert.ok(hintOnly.text.startsWith('[dsh-hone] 提示：\n- x 刚才失败后成功'))
    assert.ok(!hintOnly.text.includes('rule-optimization'), 'hints do not append tooling-skills advertising')
    assert.equal(hintOnly.summary, 'dsh-hone 提示')

    const both = renderAttention({ conditions: [conditions[0]], hints: ['x 刚才失败后成功'], locale: 'zh' })
    assert.ok(both.text.startsWith('[dsh-hone] 提示：\n- x 刚才失败后成功\n\n[dsh-hone] 条件触发（事件提醒）：'))
  } finally {
    cleanup(env.dir)
  }
})

test('a notice is invariant to later ledger growth: no sampled snapshot is rendered', () => {
  const env = setup()
  try {
    for (const text of ['one', 'two', 'three']) env.store.add('memory', text, env.agent)
    const first = collectConditions({ ...env, keys: ['track:memory'] })
    const firstText = renderAttention({ conditions: first, locale: 'zh' }).text
    env.store.add('memory', 'four', env.agent)
    const second = collectConditions({ ...env, keys: ['track:memory'] })
    const secondText = renderAttention({ conditions: second, locale: 'zh' }).text
    assert.equal(firstText, secondText, 'the event notice does not quote the changing count; the query is the source')
    assert.ok(!firstText.includes('统计时间'))
    assert.ok(!firstText.includes('条（上限'))
    assert.equal('sampledAt' in first[0], false)
  } finally {
    cleanup(env.dir)
  }
})

test('condition scopes share global/project views and keep session views separate', () => {
  const config = resolveConfig({ memoryDir: tmpdir(), branchFilter: false })
  const a = { id: 's1', session: { header: { cwd: 'D:/p' } } }
  const b = { id: 's2', session: { header: { cwd: 'D:/p' } } }
  const c = { id: 's3', session: { header: { cwd: 'D:/q' } } }
  assert.equal(conditionScope(a, 'track:memory', config), 'global')
  assert.equal(conditionScope(a, 'fragments', config), 'session:s1')
  assert.notEqual(conditionScope(a, 'fragments', config), conditionScope(b, 'fragments', config))
  assert.equal(conditionScope(a, 'pwsh', config), 'global')
  assert.equal(conditionScope(a, 'scripts', config), 'global')
  assert.equal(conditionScope(a, 'toolUsage', config), 'global')
  assert.equal(conditionScope(a, 'track:key', config), conditionScope(b, 'track:key', config))
  assert.notEqual(conditionScope(a, 'track:key', config), conditionScope(c, 'track:key', config))
  assert.equal(conditionScope(a, 'track:session', config), 'session:s1')
  assert.notEqual(conditionScope(a, 'track:session', config), conditionScope(b, 'track:session', config))
})

test('subagent sessions are recognized and skip attention rendering responsibility', () => {
  assert.equal(isSubagent({ session: { header: { cwd: CWD } } }), false)
  assert.equal(isSubagent({ session: { header: { origin: 'subagent' } } }), true)
  assert.equal(isSubagent({ session: { header: { delegationDepth: 1 } } }), true)
})

test('formatArtifacts can cap the inventory or expand it for recall', () => {
  const many = { skills: Array.from({ length: 20 }, (_, i) => `s${i}`), plugins: [], rules: [] }
  const capped = formatArtifacts(many, 'zh', { max: 2 })
  assert.ok(capped[0].includes('…'))
  const full = formatArtifacts({ skills: ['a'], plugins: [{ name: 'p', path: 'C:/p' }], rules: ['AGENTS.md'] }, 'zh', { includePaths: true })
  assert.ok(full.some((line) => line.includes('p(C:/p)')))
  assert.ok(full.some((line) => line.includes('~/.agents/skills/a/SKILL.md')))
})
