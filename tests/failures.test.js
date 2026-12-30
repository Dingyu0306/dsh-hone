/**
 * dsh-hone — failure 轨（工具失败统计）的验收测试。
 *
 * 对应 SPEC-FAILURES.md §五「交付检验项目」6 个检验点，另加一条 config 接口约定：
 *   1 聚合        同 tool+code 两次 → 一条 count=2；不同 code → 两条
 *   2 分轨        全局 → FAILURES.jsonl；项目 → projects/<hash>/FAILURES.jsonl；counts 合计
 *   3 事件监听    aborted 也记录；isError=false 但 value 明确标失败也记录；按 ctx.tools.get 分项目/全局轨
 *   4 快照        ≤100 无事件；101 出现触发事件 + 查询入口；facts/failure 正文不注入
 *   5 forget      按 tool 清空该工具全部记录、其他工具保留；清空后再失败重建 count=1
 *   6 监听器安全  record 抛错 / 非法目录都不反噬 handler（返回 undefined、不 throw）
 *   + resolveConfig 默认 failureLimit=100
 *
 * 约定（实现方按此对齐，测试只经公开接口断言）：
 *   - FailureStore(dir)：record/forget/list/merged；聚合键 (tool, code)
 *   - 落盘：全局 FAILURES.jsonl，项目 projects/<projectHash>/FAILURES.jsonl
 *   - 监听 tools/result：handler(exec, result)，注册在 state.listeners['tools/result']
 *
 * 每个用例独立：mkdtemp 临时目录，finally 删除。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FailureStore } from '../lib/failures.js'
import { memoryTool } from '../lib/tool.js'
import { apply } from '../lib/index.js'
import { MemoryStore, projectHash } from '../lib/store.js'
import { FragmentPool } from '../lib/fragments.js'
import { renderSnapshot } from '../lib/snapshot.js'
import { collectConditions, renderAttention } from '../lib/attention.js'
import { resolveConfig } from '../lib/config.js'

// 快照文案以中文为权威；锁定 locale，让「已超」断言与运行环境无关。
// （node --test 每个测试文件独立进程，这里只影响本文件。）
process.env.LC_ALL = 'zh_CN.UTF-8'

const CWD = 'D:/p'
const FAILURE_LIMIT = 100

/** 新建一个本用例独占的临时目录。 */
function tempDir() {
  return mkdtempSync(join(tmpdir(), 'hone-failures-'))
}

/** 通用 setup：临时目录 + 显式容量配置 + 全部依赖闭包。 */
function setup() {
  const dir = tempDir()
  // 走真实 resolveConfig，failure 轨容量显式覆盖（默认值另有专测）。
  const config = resolveConfig({
    memoryDir: dir,
    toolName: 'memory',
    branchFilter: false,
    failureLimit: FAILURE_LIMIT,
  })
  const store = new MemoryStore(dir)
  const pool = new FragmentPool(join(dir, 'FRAGMENTS.jsonl'))
  const failures = new FailureStore(dir)
  const agent = { session: { header: { cwd: CWD } } }
  const deps = { store, pool, failures }
  return { dir, config, deps, store, pool, failures, agent }
}

/** 清理临时目录。 */
function cleanup(dir) {
  rmSync(dir, { recursive: true, force: true })
}

/** 全局轨 / 项目轨的落盘路径。 */
function globalFile(dir) {
  return join(dir, 'FAILURES.jsonl')
}
function projectFile(dir, cwd) {
  return join(dir, 'projects', projectHash(cwd), 'FAILURES.jsonl')
}

/** Project-view counts computed from merged() (no dedicated store API). */
function countsOf(failures, cwd) {
  const { global, project, all } = failures.merged({ cwd })
  return { global: global.length, project: project.length, total: all.length }
}

/** 测试侧独立解析 JSONL（不从 lib 复用私有 reader）。 */
function readLines(file) {
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line))
}

/** mockCtx：参照 plugin.test.js；tools.get 可配置，监听器可取出。 */
function mockCtx() {
  const state = { tool: null, snapshot: null, disposers: 0, listeners: {}, toolsGet: () => undefined }
  const ctx = {
    tools: {
      register(tool) {
        if (tool.name === 'memory') state.tool = tool
        return () => { state.disposers += 1 }
      },
      get(name) {
        return state.toolsGet(name)
      },
    },
    systemPrompt: {
      context(spec) {
        state.snapshot = spec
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
  }
  return { ctx, state }
}

/** 造一条 tools/result 的 result 形参（默认是失败）。 */
function resultError(code, message = 'boom') {
  return { isError: true, error: { message, info: { code } } }
}

/** 造一次工具执行的 exec 形参。 */
function execOf(name, { cwd = CWD, aborted = false, args = { a: 1 } } = {}) {
  return { name, signal: { aborted }, agent: { session: { header: { cwd } } }, arguments: args }
}

// ── 检验点 1：聚合 ──────────────────────────────────────────────────────
test('检验点 1／聚合：同 tool+code 两次 → 一条 count=2；不同 code → 两条', () => {
  const { dir, failures } = setup()
  try {
    // 第一次：新建一条 count=1。
    const first = failures.record({
      tool: 'bash',
      code: 'EACCES',
      message: '权限不足',
      params: { cmd: 'cat /etc/x' },
    })
    assert.equal(first.ok, true, 'record 应成功')
    assert.equal(first.count, 1, '首次记录 count 应为 1')

    // 第二次同 tool+code：不新增行，只累计。
    const second = failures.record({
      tool: 'bash',
      code: 'EACCES',
      message: '还是权限不足',
      params: { cmd: 'cat /etc/y' },
    })
    assert.equal(second.ok, true)
    assert.equal(second.count, 2, '同 tool+code 第二次应累计到 count=2')

    const listed = failures.list()
    assert.equal(listed.length, 1, `同 tool+code 只应有一条聚合记录，实际 ${listed.length}`)
    assert.equal(listed[0].tool, 'bash')
    assert.equal(listed[0].code, 'EACCES')
    assert.equal(listed[0].count, 2)
    // 聚合不是流水：example/params 取最近一次。
    assert.equal(listed[0].example, '还是权限不足', 'example 应刷新为最近一次错误消息')
    assert.ok(String(listed[0].params).includes('cat /etc/y'), 'params 应刷新为最近一次失败参数')
    assert.ok(listed[0].firstSeen <= listed[0].lastSeen, 'firstSeen 应不晚于 lastSeen')

    // 同 tool 不同 code：新增一条，互不合并。
    const third = failures.record({ tool: 'bash', code: 'ENOENT' })
    assert.equal(third.ok, true)
    assert.equal(third.count, 1, '新 code 应从 count=1 开始')
    assert.equal(failures.list().length, 2, `不同 code 应成两条，实际 ${failures.list().length}`)
    // 落盘文件也只有两行（一条聚合记录一行）。
    assert.equal(readLines(globalFile(dir)).length, 2, 'FAILURES.jsonl 应有两条聚合记录')
  } finally {
    cleanup(dir)
  }
})

// ── 检验点 2：分轨 ──────────────────────────────────────────────────────
test('检验点 2／分轨：全局→FAILURES.jsonl，项目→projects/<hash>/FAILURES.jsonl，counts 合计', () => {
  const { dir, failures } = setup()
  try {
    failures.record({ tool: 'bash', code: 'GLOBAL_E', scope: 'global' })
    failures.record({ tool: 'scoped_tool', code: 'PROJ_E', scope: 'project', cwd: CWD })

    // 两个轨道各落各的文件，路径按 projectHash(cwd) 分开。
    const gFile = globalFile(dir)
    const pFile = projectFile(dir, CWD)
    assert.ok(existsSync(gFile), `全局轨未生成：${gFile}`)
    assert.ok(existsSync(pFile), `项目轨未生成：${pFile}`)
    assert.notEqual(gFile, pFile, '全局轨与项目轨必须是两个文件')

    const gRows = readLines(gFile)
    assert.equal(gRows.length, 1, '全局轨应只有全局工具那一条')
    assert.equal(gRows[0].tool, 'bash')
    assert.equal(gRows[0].code, 'GLOBAL_E')

    const pRows = readLines(pFile)
    assert.equal(pRows.length, 1, '项目轨应只有项目工具那一条')
    assert.equal(pRows[0].tool, 'scoped_tool')
    assert.equal(pRows[0].code, 'PROJ_E')

    // 项目视角 = 全局 + 项目合计。
    assert.deepEqual(
      countsOf(failures, CWD),
      { global: 1, project: 1, total: 2 },
      'counts({cwd}) 应返回全局+项目合计',
    )
    // 不带 cwd 时只看全局（项目轨不计入）。
    assert.deepEqual(countsOf(failures), { global: 1, project: 0, total: 1 })

    // list 同样按项目视角合并两轨。
    const merged = failures.list({ cwd: CWD })
    assert.equal(merged.length, 2, '项目视角 list 应合并全局+项目')
    assert.deepEqual(merged.map((entry) => entry.tool).sort(), ['bash', 'scoped_tool'])
  } finally {
    cleanup(dir)
  }
})

// ── 检验点 3：事件监听（tools/result） ──────────────────────────────────
test('检验点 3／事件监听：中断与成功跳过；项目/全局工具按 ctx.tools.get 分轨', () => {
  const dir = tempDir()
  const { ctx, state } = mockCtx()
  try {
    apply(ctx, { memoryDir: dir })
    const handler = state.listeners['tools/result']
    assert.equal(typeof handler, 'function', 'apply 应注册 tools/result 监听器')
    // 用独立的 store 实例读盘验证（不碰 apply 内部闭包）。
    const probe = new FailureStore(dir)

    // 3.1 用户中断也记录：isError=true 且 signal.aborted=true → 仍入账（“所有失败”口径）。
    handler(execOf('bash', { aborted: true }), resultError('E_ABORT'))
    assert.deepEqual(countsOf(probe, CWD), { global: 0, project: 1, total: 1 }, '中断的失败也应入账')
    assert.equal(probe.read('project', CWD)[0].code, 'E_ABORT', '中断失败应保留原错误码')
    probe.forget('bash', 'project', CWD)
    assert.deepEqual(countsOf(probe, CWD), { global: 0, project: 0, total: 0 }, '清理后回到空账本')

    // 3.2 成功结果：isError=false 且无 value 失败信号 → 不记录。
    handler(execOf('bash'), { isError: false })
    assert.deepEqual(countsOf(probe, CWD), { global: 0, project: 0, total: 0 }, '成功结果不应记录')

    // 3.3 项目工具：ctx.tools.get(name) === undefined → 记项目轨。
    state.toolsGet = () => undefined
    handler(execOf('scoped_tool'), resultError('PROJ_E', 'project tool failed'))
    assert.deepEqual(
      countsOf(probe, CWD),
      { global: 0, project: 1, total: 1 },
      '解析不到的全局视图应记项目轨',
    )
    assert.ok(existsSync(projectFile(dir, CWD)), '项目轨文件应生成')
    assert.ok(!existsSync(globalFile(dir)), '项目工具失败不应写全局轨')
    const projRow = readLines(projectFile(dir, CWD))[0]
    assert.deepEqual(
      { tool: projRow.tool, code: projRow.code, count: projRow.count },
      { tool: 'scoped_tool', code: 'PROJ_E', count: 1 },
      '项目轨记录内容应为 (scoped_tool, PROJ_E, 1)',
    )

    // 3.4 全局工具：ctx.tools.get(name) 能解析到（非 undefined）→ 记全局轨。
    state.toolsGet = () => ({ name: 'bash' })
    handler(execOf('bash'), resultError('GLOBAL_E', 'global tool failed'))
    assert.deepEqual(
      countsOf(probe, CWD),
      { global: 1, project: 1, total: 2 },
      '可解析的工具应记全局轨',
    )
    assert.ok(existsSync(globalFile(dir)), '全局轨文件应生成')
    const globRow = readLines(globalFile(dir))[0]
    assert.deepEqual(
      { tool: globRow.tool, code: globRow.code, count: globRow.count },
      { tool: 'bash', code: 'GLOBAL_E', count: 1 },
      '全局轨记录内容应为 (bash, GLOBAL_E, 1)',
    )
  } finally {
    cleanup(dir)
  }
})

// ── 检验点 4：快照 ──────────────────────────────────────────────────────
test('检验点 4／触发：≤100 无条件；101 触发并带 top3；正文不注入', () => {
  const { dir, config, deps, store, failures, agent } = setup()
  try {
    // facts 轨放一条带标记的事实，用来验证「facts 正文不注入」。
    const factMarker = 'FACTBODY_7C31'
    const added = store.add('facts', `${factMarker} 产品当前状态：斜率 ×100`, agent)
    assert.equal(added.ok, true, 'facts 写入应成功')

    // 造 100 条不同 (tool, code)：bash 40 / edit 30 / read 20 / filler 10。
    const marker = 'FAILBODY_9F2A'
    let seeded = 0
    const seed = (tool, count, prefix, withMarker = false) => {
      for (let i = 0; i < count; i++) {
        seeded += 1
        failures.record({
          tool,
          code: `${prefix}_${String(i).padStart(3, '0')}`,
          ...(withMarker && i === 0 ? { message: `${marker} 权限不足：EACCES` } : {}),
        })
      }
    }
    seed('bash', 40, 'E', true)
    seed('edit', 30, 'F')
    seed('read', 20, 'R')
    seed('filler', 10, 'X')
    assert.equal(seeded, FAILURE_LIMIT, `应造满 ${FAILURE_LIMIT} 条记录，实际 ${seeded}`)
    assert.deepEqual(
      countsOf(failures, CWD),
      { global: FAILURE_LIMIT, project: 0, total: FAILURE_LIMIT },
      '100 条时应为容量边界（未超）',
    )

    // 未超限：既不触发，也不含 failure/facts 正文。
    assert.equal(collectConditions({ config, ...deps, agent, keys: ['failures'] }).length, 0, `${FAILURE_LIMIT} 条时不触发`)
    const under = renderSnapshot(config, { store }, agent)
    assert.ok(!under.includes(marker), 'failure 正文（example）不应注入快照')
    assert.ok(!under.includes(factMarker), 'facts 正文不应注入快照')

    // 第 101 条（不同 tool+code）→ 合计超限。
    failures.record({ tool: 'write', code: 'W_000' })
    assert.equal(countsOf(failures, CWD).total, FAILURE_LIMIT + 1)

    const conditions = collectConditions({ config, ...deps, agent, keys: ['failures'] })
    assert.equal(conditions.length, 1)
    const over = renderAttention({ conditions, locale: 'zh' }).text
    assert.ok(over.includes('失败账本：触发阈值条件'), `条件事件应指向当前盘面：${over}`)
    assert.ok(over.includes('memory recall target=failures'), `应给出现场查询入口：${over}`)
    assert.ok(!over.includes('101 条'), '提醒不携带会过期的总计数')
    assert.ok(!over.includes('bash×40'), '提醒不携带 top 榜快照')
    assert.ok(!over.includes('filler'), '提醒不展示历史失败样本')
    // 即使超限，正文（失败消息 / facts 状态）仍不注入。
    assert.ok(!over.includes(marker), '超限提示只带入口，不应注入 failure 正文')
    assert.ok(!over.includes(factMarker), '超限提示不应注入 facts 正文')
  } finally {
    cleanup(dir)
  }
})

// ── 检验点 5：forget ────────────────────────────────────────────────────
test('检验点 5／forget：按 tool 清空全部记录、其他工具保留；清空后再失败重建 count=1', () => {
  const { dir, failures } = setup()
  try {
    failures.record({ tool: 'bash', code: 'E1' })
    failures.record({ tool: 'bash', code: 'E2' })
    failures.record({ tool: 'edit', code: 'E1' })
    assert.equal(countsOf(failures).total, 3)

    // 按工具名清空：bash 两条都没了，edit 保留。
    const cleared = failures.forget('bash', 'global')
    assert.equal(cleared.ok, true, 'forget 应成功')
    assert.equal(cleared.removed, 2, 'forget 应清掉 bash 的两条记录')
    assert.equal(cleared.remaining, 1, '清空后应只剩 edit 一条')
    const left = failures.list()
    assert.equal(left.length, 1)
    assert.equal(left[0].tool, 'edit', '其他工具记录必须保留')
    assert.ok(
      !readLines(globalFile(dir)).some((entry) => entry.tool === 'bash'),
      'FAILURES.jsonl 里不应再有 bash',
    )

    // 清空后再有同样失败：重新建一条 count=1（不是复活旧计数）。
    const again = failures.record({ tool: 'bash', code: 'E1' })
    assert.equal(again.ok, true)
    assert.equal(again.count, 1, '清空后再失败应从 count=1 重新开始')
    const bashRows = failures.list().filter((entry) => entry.tool === 'bash')
    assert.equal(bashRows.length, 1, 'bash 应只有重建的那一条')
    assert.equal(bashRows[0].count, 1)

    // 项目轨同样能按 (tool, project, cwd) 清空。
    failures.record({ tool: 'scoped', code: 'P1', scope: 'project', cwd: CWD })
    assert.equal(countsOf(failures, CWD).project, 1)
    const projCleared = failures.forget('scoped', 'project', CWD)
    assert.equal(projCleared.ok, true, '项目轨 forget 应成功')
    assert.equal(projCleared.removed, 1)
    assert.equal(countsOf(failures, CWD).project, 0, '项目轨清空后计数应归零')
  } finally {
    cleanup(dir)
  }
})

// ── 检验点 6：监听器安全（写入抛错被吞，不反噬工具执行） ─────────────────
test('检验点 6a／监听器安全：record 抛错时 handler 不 throw、返回 undefined，恢复后照常记录', () => {
  const dir = tempDir()
  const { ctx, state } = mockCtx()
  const original = FailureStore.prototype.record
  try {
    // 注入一个必然抛错的写入路径（临时替换原型方法，不改 lib）。
    FailureStore.prototype.record = function throwingRecord() {
      throw new Error('模拟写入崩溃')
    }
    apply(ctx, { memoryDir: dir })
    const handler = state.listeners['tools/result']
    assert.equal(typeof handler, 'function', 'apply 应注册 tools/result 监听器')

    // 监听器内异常必须被 try/catch 吞掉：不向工具执行链路抛出。
    assert.doesNotThrow(
      () => handler(execOf('bash'), resultError('E_BOOM')),
      '监听器内部异常不得传播给工具执行',
    )
    assert.equal(
      handler(execOf('bash'), resultError('E_BOOM')),
      undefined,
      '异常路径也应静默返回 undefined（工具结果不受影响）',
    )

    // 恢复写入路径：后续事件照常记录，证明监听器故障只吞掉那一次统计。
    // （mockCtx 默认 tools.get 返回 undefined → 该条记项目轨，故按项目视角读。）
    FailureStore.prototype.record = original
    handler(execOf('bash'), resultError('E_OK'))
    assert.equal(
      countsOf(new FailureStore(dir), CWD).total,
      1,
      '恢复后后续失败应正常记录',
    )
  } finally {
    FailureStore.prototype.record = original
    cleanup(dir)
  }
})

test('检验点 6b／监听器安全：存储目录非法导致写入异常，handler 仍不抛出', () => {
  const base = mkdtempSync(join(tmpdir(), 'hone-failures-bad-'))
  // 用「文件」占住目录位置：withLock 里的 mkdirSync 必然失败。
  const notADir = join(base, 'not-a-dir')
  writeFileSync(notADir, 'x')
  const { ctx, state } = mockCtx()
  try {
    apply(ctx, { memoryDir: notADir })
    const handler = state.listeners['tools/result']
    assert.equal(typeof handler, 'function')

    assert.doesNotThrow(
      () => handler(execOf('bash'), resultError('E_IO')),
      '存储层异常（非法目录）不得传播给工具执行',
    )
    assert.equal(
      handler(execOf('bash'), resultError('E_IO')),
      undefined,
      '非法目录下 handler 仍应静默返回 undefined',
    )
    // 监听器故障不影响插件其余部分：memory 工具照常注册。
    assert.ok(state.tool, 'memory 工具仍应注册成功')
    assert.equal(state.tool.name, 'memory')
  } finally {
    cleanup(base)
  }
})

// ── 接口约定：config 默认容量 ───────────────────────────────────────────
test('接口约定／resolveConfig 默认 failureLimit=100', () => {
  const config = resolveConfig({ memoryDir: join(tmpdir(), 'hone-failures-config-probe') })
  assert.equal(config.failureLimit, FAILURE_LIMIT, 'resolveConfig 应给出 failureLimit=100')
})

// ── 检验点 5b：forget 工具动作层（memory forget tool=名）────────────────
test('检验点 5b／forget 工具动作：清全局+当前项目两轨的该工具，其他工具保留', async () => {
  const { dir, config, deps, failures } = setup()
  try {
    // 造数据：全局 bash×2、全局 edit×1、项目 bash×1
    failures.record({ tool: 'bash', code: 'E1', scope: 'global' })
    failures.record({ tool: 'bash', code: 'E1', scope: 'global' })
    failures.record({ tool: 'edit', code: 'E2', scope: 'global' })
    failures.record({ tool: 'bash', code: 'E3', scope: 'project', cwd: CWD })

    const tool = memoryTool(config, deps)
    const exec = { agent: { session: { header: { cwd: CWD } } } }
    const r = await tool.execute({ action: 'forget', target: 'failures', filter: 'bash' }, exec)
    assert.equal(r.ok, true, `forget 应成功：${r.message}`)
    // 全局轨只剩 edit；项目轨清空
    assert.deepEqual(failures.read('global').map((entry) => entry.tool), ['edit'], '全局轨应只剩 edit')
    assert.equal(failures.read('project', CWD).length, 0, '项目轨的 bash 应被清空')
    // removed 不重复计数：全局 1 条聚合记录（count=2）+ 项目 1 条 = 2
    assert.ok(r.message.includes('2'), `removed 应为 2：${r.message}`)

    // 清空后再失败 → 重新建 count=1（验证清除后可重新观察）
    failures.record({ tool: 'bash', code: 'E1', scope: 'global' })
    const again = failures.read('global').find((entry) => entry.tool === 'bash')
    assert.ok(again, '清空后再失败应重新建一条')
    assert.equal(again.count, 1, '重建条目 count 应为 1')
  } finally {
    cleanup(dir)
  }
})

// ── 检验点 7：0.4 的值级失败（协议成功，value 里标失败）──────────────
test('检验点 7／值级失败：exitCode、ok:false、命令超时也入账；wait_agent 超时不算', () => {
  const dir = tempDir()
  const { ctx, state } = mockCtx()
  try {
    apply(ctx, { memoryDir: dir })
    const handler = state.listeners['tools/result']
    const probe = new FailureStore(dir)
    state.toolsGet = () => ({ name: 'resolved' })
    const row = (tool, code) => probe.merged({ cwd: CWD }).all.find((e) => e.tool === tool && e.code === code)

    // pwsh 非零退出：是否 isError 不影响入账。
    handler(execOf('pwsh'), { isError: false, value: { kind: 'foreground', exitCode: 1, signal: null, timedOut: false, aborted: false, stdout: { text: '' }, stderr: { text: 'boom' } } })
    assert.equal(row('pwsh', 'EXIT_1')?.count, 1, 'pwsh exitCode=1 应入账')
    assert.equal(row('pwsh', 'EXIT_1')?.example, 'boom', '应带 stderr 摘要')

    // python 的 ok:false + exit_code，stderr 里的错误类型进 example。
    handler(execOf('python'), { isError: false, value: { ok: false, exit_code: 1, timed_out: false, stderr: 'Traceback...\nSyntaxError: bad' } })
    assert.equal(row('python', 'EXIT_1')?.count, 1, 'python ok:false/exit 1 应入账')
    assert.match(row('python', 'EXIT_1')?.example ?? '', /SyntaxError: bad/)

    // memory 自己的参数错误也是 ok:false（不是协议级 isError）。
    handler(execOf('memory'), { isError: false, value: { ok: false, message: 'missing target' } })
    assert.equal(row('memory', 'missing target')?.count, 1, 'memory ok:false 应入账')

    // 运行中命令超时（有 stdout/stderr 字段）算失败。
    handler(execOf('python'), { isError: false, value: { ok: false, exit_code: null, timed_out: true, stderr: '' } })
    assert.equal(row('python', 'TIMEOUT')?.count, 1, '命令超时应入账')

    // 用户中断的命令结果（value.aborted=true，非协议级 isError）也按 ABORTED 入账。
    handler(execOf('python'), { isError: false, value: { ok: false, exit_code: null, timed_out: false, aborted: true, stderr: '' } })
    assert.equal(row('python', 'ABORTED')?.count, 1, 'value.aborted=true 也应入账')

    // wait_agent 的 timedOut:true 是正常返回（没有命令输出字段），不能算失败。
    const before = probe.merged({ cwd: CWD }).all.length
    handler(execOf('wait_agent'), { isError: false, value: { timedOut: true } })
    assert.equal(probe.merged({ cwd: CWD }).all.length, before, 'wait_agent 等待到期不应入账')

    // 成功值不入账。
    handler(execOf('pwsh'), { isError: false, value: { kind: 'foreground', exitCode: 0, signal: null, timedOut: false, aborted: false, stdout: { text: 'ok' }, stderr: { text: '' } } })
    handler(execOf('memory'), { isError: false, value: { ok: true, message: 'done' } })
    assert.equal(probe.merged({ cwd: CWD }).all.length, before, '成功值不应入账')
  } finally {
    cleanup(dir)
  }
})

test('legacy run_py failures fold into python and keep their count', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hone-failures-legacy-'))
  try {
    const store = new FailureStore(dir)
    writeFileSync(join(dir, 'FAILURES.jsonl'), `${JSON.stringify({
      tool: 'run_py', code: 'EXIT_1', count: 7,
      firstSeen: '2026-12-01T00:00:00.000Z', lastSeen: '2026-12-02T00:00:00.000Z',
      example: 'old error', params: '{}',
    })}\n`, 'utf8')
    store.record({ tool: 'python', code: 'EXIT_1', message: 'new error', params: {} })
    const rows = store.list()
    assert.equal(rows.length, 1)
    assert.equal(rows[0].tool, 'python')
    assert.equal(rows[0].count, 8)
    assert.equal(rows[0].example, 'new error')
    assert.equal(store.forget('python', 'global').removed, 1)
    assert.equal(store.list().length, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
