/**
 * dsh-hone — 脚本账本（scripts 轨）的验收测试。
 *
 * 对应需求：手写 .py 脚本自动收集（连内容按 path 聚合），超上限提示整体查看。
 *   1 聚合        同 path 两次 → 一条（content/lastSeen 刷新）；不同 path → 两条
 *   2 事件监听    write .py → 记录；write 非 .py / isError → 不记录
 *   3 触发        条数 > scriptsLimit → 程序条件成立
 *   4 工具层      memory recall target=scripts 返回路径列表
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ScriptStore } from '../lib/scripts.js'
import { PwshStore } from '../lib/pwsh.js'
import { apply } from '../lib/index.js'
import { MemoryStore } from '../lib/store.js'
import { FragmentPool } from '../lib/fragments.js'
import { FailureStore } from '../lib/failures.js'
import { collectConditions, renderAttention } from '../lib/attention.js'
import { memoryTool } from '../lib/tool.js'
import { resolveConfig } from '../lib/config.js'

const CWD = 'D:/p'
const SCRIPTS_LIMIT = 100

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'hone-scripts-'))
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

function execOf(name, args, isError = false) {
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

test('检验点 1／脚本账本按 path 聚合，同路径只留最新', () => {
  const dir = tempDir()
  try {
    const store = new ScriptStore(dir)
    store.record({ path: 'D:/p/a.py', cwd: CWD, content: 'print(1)' })
    store.record({ path: 'D:/p/a.py', cwd: CWD, content: 'print(2)\nprint(3)' })
    store.record({ path: 'D:/p/b.py', cwd: CWD, content: 'import sys' })
    const rows = store.read()
    assert.equal(rows.length, 2, '同 path 应聚合为一条')
    const a = rows.find((r) => r.path === 'D:/p/a.py')
    assert.equal(a.excerpt, 'print(2) print(3)', 'excerpt 应刷新为最新（空白折叠）')
    assert.equal(a.size, 17, 'size 应是新内容长度')
    assert.equal(a.content, undefined, '账本不存全文——只存索引与摘要')
    assert.equal(store.count(), 2)
  } finally {
    cleanup(dir)
  }
})

test('检验点 2／事件监听：只写不跑的 .py 不算干活场景，失败写更不记', () => {
  const dir = tempDir()
  try {
    const { ctx, state } = mockCtx()
    apply(ctx, { memoryDir: dir })
    const handler = state.listeners['tools/result']
    assert.equal(typeof handler, 'function')

    // 写 .py 只为后续「刚写完就跑通」的提示留坐标；没有执行就不入账。
    handler(execOf('write', { file_path: 'D:/p/x.py', content: 'print(1)' }), resultOk())
    assert.equal(new ScriptStore(dir).count(), 0, '.py 仅写入不算干活')

    // 写 .txt → 不记录
    handler(execOf('write', { file_path: 'D:/p/y.txt', content: 'hi' }), resultOk())
    assert.equal(new ScriptStore(dir).count(), 0, '非 .py 不应记录')

    // write 失败（isError）→ 不记录（那是 failure 轨的事）
    handler(execOf('write', { file_path: 'D:/p/z.py', content: 'x' }), resultError())
    assert.equal(new ScriptStore(dir).count(), 0, '失败的 write 不应进脚本账本')
  } finally {
    cleanup(dir)
  }
})

test('检验点 3／触发：同一脚本跑够次数成为工作候选', () => {
  const dir = tempDir()
  try {
    const config = resolveConfig({ memoryDir: dir, scriptsRepeatThreshold: 2 })
    const store = new MemoryStore(dir)
    const pool = new FragmentPool(join(dir, 'FRAGMENTS.jsonl'))
    const failures = new FailureStore(dir)
    const scripts = new ScriptStore(dir)
    const agent = { session: { header: { cwd: CWD } } }
    scripts.recordRun({ path: 'D:/p/s3.py', cwd: CWD, command: 'python s3.py' })
    assert.equal(collectConditions({ config, store, pool, failures, scripts, agent, keys: ['work'] }).length, 0)
    scripts.recordRun({ path: 'D:/p/s3.py', cwd: CWD, command: 'python s3.py' })
    const conditions = collectConditions({ config, store, pool, failures, scripts, agent, keys: ['work'] })
    assert.equal(conditions.length, 1)
    assert.equal(scripts.read()[0].runs, 2)
    const text = renderAttention({ conditions, locale: 'zh' }).text
    assert.ok(text.includes('重复工作候选：'), '达重复阈值应触发汇总提醒')
    assert.ok(!text.includes('s3.py'), '候选细节在 recall 里看')
    assert.ok(text.includes('memory recall target=work'), '事件带当前证据入口')
    assert.ok(!text.includes('×2'), '事件不携带会过期的运行次数')
  } finally {
    cleanup(dir)
  }
})

test('检验点 4／工具层：memory recall target=scripts 返回路径', async () => {
  const dir = tempDir()
  try {
    const config = resolveConfig({ memoryDir: dir, scriptsLimit: SCRIPTS_LIMIT })
    const scripts = new ScriptStore(dir)
    scripts.record({ path: 'D:/p/a.py', cwd: CWD, content: '# a' })
    scripts.record({ path: 'D:/p/b.py', cwd: CWD, content: '# b' })
    const tool = memoryTool(config, {
      store: new MemoryStore(dir),
      pool: new FragmentPool(join(dir, 'FRAGMENTS.jsonl')),
      failures: new FailureStore(dir),
      scripts,
    })
    const r = await tool.execute({ action: 'recall', target: 'scripts' }, { agent: { session: { header: { cwd: CWD } } } })
    assert.equal(r.ok, true, r.message)
    assert.equal(r.entries.length, 2)
    assert.ok(r.entries.some((e) => e.includes('a.py')))
    // 只读：remember 被拒
    const add = await tool.execute({ action: 'remember', target: 'scripts', content: 'x' }, { agent: { session: { header: { cwd: CWD } } } })
    assert.equal(add.ok, false, 'scripts 只支持 recall/forget，remember 应被拒')
  } finally {
    cleanup(dir)
  }
})

test('检验点 5／forget：按路径子串删 + 幽灵清理（磁盘上已不存在的）', () => {
  // 回归：脚本账本原来是纯只读，于是「199 条超限」这条提示永远消不掉——
  // 审完、临时文件删了，账本里还挂着。必须能删，也要能自动清幽灵。
  const dir = tempDir()
  try {
    const store = new ScriptStore(dir)
    const alive = join(dir, 'alive.py')
    writeFileSync(alive, 'print(1)', 'utf8')
    store.record({ path: alive, cwd: CWD, content: 'print(1)' })
    store.record({ path: join(dir, 'ghost-a.py'), cwd: CWD, content: 'print(2)' })
    store.record({ path: join(dir, 'ghost-b.py'), cwd: CWD, content: 'print(3)' })
    assert.equal(store.count(), 3)
    const missingNow = () => store.read().filter((row) => row.path !== undefined && !existsSync(row.path)).length
    assert.equal(missingNow(), 2, '两条不在磁盘上')

    // 幽灵清理是独立维护动作：只留真实存在的
    const pruned = store.pruneMissing()
    assert.equal(pruned.removed, 2)
    assert.equal(store.count(), 1)
    assert.equal(missingNow(), 0)
    // forget 空 match 现在明确拒绝，避免误清全账本
    assert.equal(store.forget({}).ok, false)

    // 带 match → 按路径子串删
    store.record({ path: 'D:/p/other/thing.py', cwd: CWD, content: 'x' })
    store.record({ path: 'D:/p/keep/me.py', cwd: CWD, content: 'y' })
    const byMatch = store.forget({ match: 'other/thing' })
    assert.equal(byMatch.removed, 1)
    assert.equal(store.count(), 2)
  } finally {
    cleanup(dir)
  }
})

test('检验点 6／运行场景：pwsh 跑 .py 与 inline python 都记 runs；失败不记', () => {
  const dir = tempDir()
  try {
    const script = join(dir, 'work.py')
    writeFileSync(script, 'print("work")', 'utf8')
    const { ctx, state } = mockCtx()
    apply(ctx, { memoryDir: dir })
    const handler = state.listeners['tools/result']

    handler(execOf('pwsh', { command: `python "${script}" --arg 1` }), resultOk())
    handler(execOf('pwsh', { command: `python "${script}" --arg 2` }), resultOk())
    handler(execOf('pwsh', { command: 'python -c "print(1)"' }), resultOk())
    handler(execOf('pwsh', { command: 'python -c "print(1)"' }), resultOk())
    handler(execOf('pwsh', { command: `python "${script}"` }), resultError())
    const store = new ScriptStore(dir)
    const rows = store.read()
    assert.equal(rows.length, 2, '脚本运行 1 条 + inline 1 条；失败的调用不记')
    const entry = rows.find((row) => row.path)
    assert.equal(entry.runs, 2, '同一脚本跑两次应累加 runs')
    assert.ok(entry.lastRun, '应记 lastRun')
    assert.ok(entry.lastCommand.includes('work.py'))
    const inline = rows.find((row) => row.kind === 'inline')
    assert.equal(inline.runs, 2, '同一段 inline python 跑两次应累加 runs')
    assert.ok(inline.excerpt.includes('print(1)'))
    assert.equal(inline.path, undefined)
    assert.equal(new PwshStore(dir).count(), 0, '手写 python 只记 scripts 账，避免重复计数')
  } finally {
    cleanup(dir)
  }
})

test('检验点 7／运行次数达阈值 → 程序条件成立并带出重复脚本', () => {
  const dir = tempDir()
  try {
    const script = join(dir, 'loop.py')
    writeFileSync(script, 'print("loop")', 'utf8')
    const config = resolveConfig({ memoryDir: dir, scriptsRepeatThreshold: 2 })
    const store = new MemoryStore(dir)
    const pool = new FragmentPool(join(dir, 'FRAGMENTS.jsonl'))
    const failures = new FailureStore(dir)
    const scripts = new ScriptStore(dir)
    const agent = { session: { header: { cwd: CWD } } }

    scripts.recordRun({ path: script, cwd: dir, command: `python "${script}"` })
    assert.equal(collectConditions({ config, store, pool, failures, scripts, agent, keys: ['work'] }).length, 0)
    scripts.recordRun({ path: script, cwd: dir, command: `python "${script}"` })
    const conditions = collectConditions({ config, store, pool, failures, scripts, agent, keys: ['work'] })
    assert.equal(conditions.length, 1)
    assert.equal(scripts.read()[0].runs, 2)
    const text = renderAttention({ conditions, locale: 'zh' }).text
    assert.ok(text.includes('重复工作候选：'), '达阈值应触发汇总提醒')
    assert.ok(text.includes('memory recall target=work'), '应给出当前证据入口')
    assert.ok(!text.includes('loop.py'), '候选细节要 recall 才展开')
    assert.ok(!text.includes('×2'), '事件不携带运行次数')
  } finally {
    cleanup(dir)
  }
})

test('检验点 8／recordRun 按路径聚合：同脚本累加 runs，写与跑共用条目', () => {
  const dir = tempDir()
  try {
    const store = new ScriptStore(dir)
    const script = join(dir, 'a.py')
    writeFileSync(script, 'print(1)', 'utf8')
    store.record({ path: script, cwd: dir, content: 'print(1)' })
    assert.equal(store.read()[0].runs, 0, '只写没跑：runs=0')
    store.recordRun({ path: script, cwd: dir, command: 'python a.py' })
    store.recordRun({ path: script, cwd: dir, command: 'python a.py' })
    const entries = store.read()
    assert.equal(entries.length, 1, '同路径：写和跑共用一条')
    assert.equal(entries[0].runs, 2)
    assert.equal(store.hot({ min: 2 }).length, 1)
    assert.equal(store.hotCount({ min: 2 }), 1)
    assert.equal(store.hot({ min: 3 }).length, 0)
  } finally {
    cleanup(dir)
  }
})

test('检验点 9／预算：超限自动淘汰旧的一次性，重复候选留下', () => {
  const dir = tempDir()
  try {
    const hot = join(dir, 'hot.py')
    writeFileSync(hot, 'print(1)', 'utf8')
    const store = new ScriptStore(dir, { limit: 3, hotMin: 2 })
    store.recordRun({ path: hot, cwd: dir, command: `python "${hot}"` })
    store.recordRun({ path: hot, cwd: dir, command: `python "${hot}"` })
    for (let i = 0; i < 4; i++) {
      const once = join(dir, `once-${i}.py`)
      writeFileSync(once, `print(${i})`, 'utf8')
      store.recordRun({ path: once, cwd: dir, command: `python "${once}"` })
    }
    const rows = store.read()
    assert.equal(rows.length, 3, '超限后自动压回预算')
    assert.equal(rows.find((row) => row.path === hot).runs, 2, '重复候选不能被淘汰')
    assert.ok(rows.some((row) => row.path.endsWith('once-3.py')), '最新一次性场景保留')
    assert.ok(!rows.some((row) => row.path.endsWith('once-0.py')), '最旧一次性场景被淘汰')
  } finally {
    cleanup(dir)
  }
})

test('检验点 10／跑过的脚本即使文件删了也保留（它是干过活的证据）', () => {
  const dir = tempDir()
  try {
    const store = new ScriptStore(dir)
    const ran = join(dir, 'ran.py')
    writeFileSync(ran, 'print(1)', 'utf8')
    store.recordRun({ path: ran, cwd: dir, command: `python "${ran}"` })
    rmSync(ran)
    assert.equal(store.pruneMissing().removed, 0)
    assert.equal(store.read().length, 1)
    assert.equal(store.read()[0].runs, 1)

    store.record({ path: join(dir, 'never.py'), cwd: dir, content: 'print(2)' })
    assert.equal(store.pruneMissing().removed, 1, '只写没跑、文件也没了的条目才清')
    assert.equal(store.count(), 1)
  } finally {
    cleanup(dir)
  }
})

test('检验点 11／run_py code 模式也进手写 py 统计（inline），不进 pwsh', () => {
  const dir = tempDir()
  try {
    const { ctx, state } = mockCtx()
    apply(ctx, { memoryDir: dir })
    const handler = state.listeners['tools/result']
    const code = 'print("from run_py")'
    handler(execOf('run_py', { code }), resultOk())
    handler(execOf('run_py', { code }), resultOk())
    const rows = new ScriptStore(dir).read()
    assert.equal(rows.length, 1)
    assert.equal(rows[0].kind, 'inline')
    assert.equal(rows[0].runs, 2)
    assert.ok(rows[0].excerpt.includes('run_py'))
    assert.equal(new PwshStore(dir).count(), 0)
  } finally {
    cleanup(dir)
  }
})

test('检验点 12／run_py file 模式按有效 cwd 记到同一条脚本', () => {
  const dir = tempDir()
  try {
    const sub = join(dir, 'sub')
    mkdirSync(sub, { recursive: true })
    const script = join(sub, 'probe.py')
    writeFileSync(script, 'print(1)', 'utf8')
    const { ctx, state } = mockCtx()
    apply(ctx, { memoryDir: dir })
    const handler = state.listeners['tools/result']
    const exec = {
      name: 'run_py',
      arguments: { file: 'probe.py', cwd: 'sub' },
      agent: { session: { header: { cwd: dir } } },
      signal: { aborted: false },
    }
    handler(exec, resultOk())
    handler(exec, resultOk())
    const rows = new ScriptStore(dir).read()
    assert.equal(rows.length, 1)
    assert.equal(rows[0].path, script)
    assert.equal(rows[0].cwd, sub)
    assert.equal(rows[0].runs, 2)
  } finally {
    cleanup(dir)
  }
})

test('检验点 13／run_py 非零退出不记成干活，且两次同样 code 会触发工作候选', () => {
  const dir = tempDir()
  try {
    const { ctx, state } = mockCtx()
    apply(ctx, { memoryDir: dir, scriptsRepeatThreshold: 2 })
    const handler = state.listeners['tools/result']
    const failedExec = execOf('run_py', { code: 'raise SystemExit(2)' })
    handler(failedExec, { isError: false, value: { ok: false, exit_code: 2, stderr: 'boom' } })
    assert.equal(new ScriptStore(dir).count(), 0, '非零退出不是已经做成的工作')

    const injected = []
    const agent = {
      id: 'run_py_stats_agent',
      session: { header: { cwd: CWD } },
      inject(message) { injected.push(message) },
    }
    const plain = [execOf('run_py', { code: 'print(42)' }), execOf('run_py', { code: 'print(42)' })]
    for (const exec of plain) {
      exec.agent = agent
      handler(exec, resultOk())
    }
    assert.equal(new ScriptStore(dir).count(), 1)
    assert.equal(injected.length, 1)
    assert.ok(injected[0].content[0].text.includes('重复工作候选：'))
    assert.ok(injected[0].content[0].text.includes('memory recall target=work'))
  } finally {
    cleanup(dir)
  }
})
