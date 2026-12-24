/**
 * dsh-hone — pwsh 命令账本（pwsh 轨）的验收测试。
 *
 * 对应需求：所有 pwsh 调用自动收集，按「命令形状」聚合打次数，
 * 重复达到阈值就浮出「该工具化」候选，处置后 forget 掉不再提示。
 *   1 形状归一化  路径/数字/引号内容不同的同一操作 → 同一形状；不同操作 → 不同形状
 *   2 聚合        同形状多次 → 一条且 count 累加；sample 刷新为最新原文
 *   3 事件监听    pwsh 成功 → 记录；失败 / 非 pwsh → 不记录
 *   4 触发        单形状重复 ≥ 阈值 → 程序条件成立，可渲染为会话消息；forget 后条件消失
 *   5 工具层      memory recall target=pwsh 返回形状与次数；forget 清掉
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PwshStore, shapeOf } from '../lib/pwsh.js'
import { apply } from '../lib/index.js'
import { MemoryStore } from '../lib/store.js'
import { FragmentPool } from '../lib/fragments.js'
import { FailureStore } from '../lib/failures.js'
import { ScriptStore } from '../lib/scripts.js'
import { collectConditions, renderAttention } from '../lib/attention.js'
import { memoryTool } from '../lib/tool.js'
import { resolveConfig } from '../lib/config.js'

const CWD = 'D:/p'

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'hone-pwsh-'))
}

function cleanup(dir) {
  rmSync(dir, { recursive: true, force: true })
}

function mockCtx() {
  const state = { listeners: {}, tool: null }
  const ctx = {
    tools: {
      register(tool) { if (tool.name === 'memory') state.tool = tool; return () => {} },
      get() { return {} },
    },
    systemPrompt: { context() { return () => {} } },
    effect(fn) { return fn() },
    on(event, listener) { state.listeners[event] = listener; return () => {} },
  }
  return { ctx, state }
}

function execOf(name, args) {
  return {
    name,
    arguments: args,
    agent: { session: { header: { cwd: CWD } } },
    signal: { aborted: false },
  }
}

function resultOk() {
  return { isError: false, value: {} }
}
function resultError() {
  return { isError: true, error: { message: 'boom', info: { code: 'E' } } }
}

/** 组装一份可渲染的最小依赖。 */
function depsOf(dir, overrides = {}) {
  return {
    store: new MemoryStore(dir),
    pool: new FragmentPool(join(dir, 'FRAGMENTS.jsonl')),
    failures: new FailureStore(dir),
    scripts: new ScriptStore(dir),
    pwsh: new PwshStore(dir),
    ...overrides,
  }
}

test('检验点 1／形状归一化：值不同但操作相同 → 同一形状', () => {
  // 同一操作换了路径：形状不变。
  assert.equal(
    shapeOf('Get-ChildItem -Path C:\\Dev\\a -Recurse'),
    shapeOf('Get-ChildItem -Path D:\\Work\\b -Recurse'),
  )
  // 同一操作换了参数值：形状不变。
  assert.equal(shapeOf('Set-Content -Value 300 -Path C:\\a.txt'), shapeOf('Set-Content -Value 500 -Path D:\\b.txt'))
  // 同一操作换了引号内容：形状不变。
  assert.equal(shapeOf('node --test "tests/a.test.js"'), shapeOf('node --test "tests/b.test.js"'))
  // 不同操作：形状必须不同（否则聚合会把两件事混成一件）。
  assert.notEqual(shapeOf('node --test "tests/a.test.js"'), shapeOf('python -c "print(1)"'))
  // 空白命令不产生形状。
  assert.equal(shapeOf('   \n  '), '')
})

test('检验点 2／按形状聚合：同形状累加次数，sample 刷新为最新原文', () => {
  const dir = tempDir()
  try {
    const store = new PwshStore(dir)
    store.record({ command: 'node --test "tests/a.test.js"', cwd: CWD })
    store.record({ command: 'node --test "tests/b.test.js"', cwd: CWD })
    store.record({ command: 'node --test "tests/c.test.js"', cwd: CWD })
    store.record({ command: 'Get-ChildItem -Path C:\\Dev', cwd: CWD })
    const rows = store.read()
    assert.equal(rows.length, 2, '两种操作应聚合为两条')
    const test = rows.find((r) => r.shape === 'node --test ""')
    assert.equal(test.count, 3, '同形状应累加次数')
    assert.ok(test.sample.includes('tests/c.test.js'), 'sample 应刷新为最新一次的原文')
    assert.deepEqual(test.samples, [
      'node --test "tests/a.test.js"',
      'node --test "tests/b.test.js"',
      'node --test "tests/c.test.js"',
    ], 'distinct samples survive alongside the latest sample')
    store.record({ command: 'node --test "tests/a.test.js"', cwd: CWD })
    store.record({ command: 'node --test "tests/d.test.js"', cwd: CWD })
    const capped = store.read().find((r) => r.shape === 'node --test ""')
    assert.equal(capped.samples.length, 3, 'samples are capped')
    assert.ok(capped.samples.includes('node --test "tests/d.test.js"'), 'latest distinct sample is kept')
    assert.equal(rows.find((r) => r.shape === 'Get-ChildItem -Path <path>').count, 1)
    assert.equal(store.count(), 2)
  } finally {
    cleanup(dir)
  }
})

test('检验点 3／事件监听：pwsh 成功记录，失败 / 非 pwsh 不记录', () => {
  const dir = tempDir()
  try {
    const { ctx, state } = mockCtx()
    apply(ctx, { memoryDir: dir })
    const handler = state.listeners['tools/result']
    assert.equal(typeof handler, 'function')

    handler(execOf('pwsh', { command: 'node --test "tests/a.test.js"' }), resultOk())
    assert.equal(new PwshStore(dir).count(), 1, '成功的 pwsh 应记录')

    // 非 pwsh 工具 → 不记录
    handler(execOf('read', { file_path: 'D:/p/a.js' }), resultOk())
    assert.equal(new PwshStore(dir).count(), 1, '非 pwsh 不应记录')

    // pwsh 失败 → 不记录（失败是 failure 轨的事）
    handler(execOf('pwsh', { command: 'Get-ChildItem -Path C:\\nope' }), resultError())
    assert.equal(new PwshStore(dir).count(), 1, '失败的 pwsh 不应进命令账本')

    // 同一操作换文件 → 仍是一条（形状聚合）
    handler(execOf('pwsh', { command: 'node --test "tests/b.test.js"' }), resultOk())
    const rows = new PwshStore(dir).read()
    assert.equal(rows.length, 1)
    assert.equal(rows[0].count, 2)
  } finally {
    cleanup(dir)
  }
})

test('检验点 4／触发：重复 ≥ 阈值条件成立，forget 后条件消失', () => {
  const dir = tempDir()
  try {
    const config = resolveConfig({ memoryDir: dir, pwshRepeatThreshold: 3 })
    const deps = depsOf(dir)
    const agent = { session: { header: { cwd: CWD } } }
    const p = deps.pwsh

    p.record({ command: 'node --test "tests/a.test.js"', cwd: CWD })
    p.record({ command: 'node --test "tests/b.test.js"', cwd: CWD })
    assert.equal(collectConditions({ config, ...deps, agent, keys: ['work'] }).length, 0, '未达阈值不触发')

    p.record({ command: 'node --test "tests/c.test.js"', cwd: CWD })
    const conditions = collectConditions({ config, ...deps, agent, keys: ['work'] })
    assert.equal(conditions.length, 1)
    const text = renderAttention({ conditions, locale: 'zh' }).text
    assert.ok(text.includes('重复工作候选：'), '达到阈值应触发汇总提醒')
    assert.ok(text.includes('memory recall target=work'), '应给出当前证据的查询入口')
    assert.ok(!text.includes('×3'), '事件不携带会过期的重复次数')
    assert.ok(!text.includes('node --test ""'), '具体候选要 recall 才展开')

    // 处置完清掉 → 不再浮出，也不再占账本
    p.forget('node --test')
    assert.equal(collectConditions({ config, ...deps, agent, keys: ['work'] }).length, 0, 'forget 后条件消失')
    assert.equal(p.count(), 0)
  } finally {
    cleanup(dir)
  }
})

test('检验点 5／工具层：list 返回形状与次数，只读，forget 可清', async () => {
  const dir = tempDir()
  try {
    const config = resolveConfig({ memoryDir: dir, pwshRepeatThreshold: 2 })
    const deps = depsOf(dir)
    const pwsh = deps.pwsh
    pwsh.record({ command: 'node --test "tests/a.test.js"', cwd: CWD })
    pwsh.record({ command: 'node --test "tests/b.test.js"', cwd: CWD })
    pwsh.record({ command: 'Get-Content C:\\a.txt', cwd: CWD })
    const tool = memoryTool(config, deps)
    const agent = { agent: { session: { header: { cwd: CWD } } } }

    const list = await tool.execute({ action: 'recall', target: 'pwsh' }, agent)
    assert.equal(list.ok, true, list.message)
    assert.equal(list.entries.length, 2)
    // 按次数降序：重复两次的排第一，且标 ★
    assert.ok(list.entries[0].includes('×2'), '应按重复次数排序')
    assert.ok(list.entries[0].includes('★'), '达到阈值应标星')
    assert.ok(list.entries.some((e) => e.includes('Get-Content <path>')))

    // 只读：remember 被拒（账本由程序收集，不手写）
    const add = await tool.execute({ action: 'remember', target: 'pwsh', content: 'x' }, agent)
    assert.equal(add.ok, false, 'pwsh 轨应只读')

    // forget 按形状子串清掉
    const forgot = await tool.execute({ action: 'forget', target: 'pwsh', filter: 'node --test' }, agent)
    assert.equal(forgot.ok, true, forgot.message)
    assert.equal(pwsh.count(), 1, '只清掉匹配的那条形状')
    // 空 filter 应被拒（避免误清全部）
    const empty = await tool.execute({ action: 'forget', target: 'pwsh' }, agent)
    assert.equal(empty.ok, false, 'forget 缺 filter 应被拒')
  } finally {
    cleanup(dir)
  }
})

test('检验点 6／代码参数保留指纹：同代码同形，不同 inline 代码不能合成假重复', () => {
  const a = shapeOf('node -e "console.log(1)"')
  assert.match(a, /^node -e "<code:[0-9a-f]+>"$/)
  assert.equal(a, shapeOf('node -e "console.log(1)"'))
  assert.notEqual(a, shapeOf('node -e "console.log(2)"'))
  assert.notEqual(shapeOf("node -e 'console.log(1);'"), shapeOf("node -e 'console.log(2);'"))
  // 普通参数（路径等）仍按原规则折叠为同一形状。
  assert.equal(shapeOf('node --test "tests/a.test.js"'), shapeOf('node --test "tests/b.test.js"'))
  assert.ok(!shapeOf('node -e "if (a) { b() }"').includes('{'), '代码本体不进形状文案')
})

test('检验点 7／预算：超限时保重复候选，只淘汰最旧一次性形状', () => {
  const dir = tempDir()
  try {
    const store = new PwshStore(dir, { limit: 3, hotMin: 2 })
    store.record({ command: 'node --test "tests/a.test.js"', cwd: CWD })
    store.record({ command: 'node --test "tests/b.test.js"', cwd: CWD })
    for (const command of ['Get-Date', 'Get-Process', 'Get-ChildItem', 'Get-Command']) {
      store.record({ command, cwd: CWD })
    }
    const rows = store.read()
    assert.equal(rows.length, 3, '超限后自动压回预算')
    assert.equal(rows.find((row) => row.shape === 'node --test ""').count, 2, '重复候选不能被淘汰')
    assert.ok(rows.some((row) => row.shape === 'Get-Command'), '最新的重复数不够的形状保留')
    assert.ok(!rows.some((row) => row.shape === 'Get-Date'), '最旧的一次性形状被淘汰')
  } finally {
    cleanup(dir)
  }
})
