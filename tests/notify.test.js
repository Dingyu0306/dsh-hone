import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/index.js'
import { MemoryStore, entryIdFor } from '../lib/store.js'
import { PwshStore } from '../lib/pwsh.js'
import { ScriptStore } from '../lib/scripts.js'
import { FragmentPool } from '../lib/fragments.js'
import { WorkStore } from '../lib/work.js'

const CWD = 'D:/p'

function makeEnv(overrides = {}, existingDir) {
  const dir = existingDir ?? mkdtempSync(join(tmpdir(), 'hone-notify-'))
  const state = { listeners: {}, tool: null, snapshot: null, disposers: 0 }
  const ctx = {
    tools: {
      register(tool) { if (tool.name === 'memory') state.tool = tool; return () => { state.disposers += 1 } },
      get() { return {} },
    },
    systemPrompt: {
      context(spec) { state.snapshot = spec; return () => { state.disposers += 1 } },
      section(spec) { state.protocol = spec; return () => { state.disposers += 1 } },
    },
    effect(fn) { return fn() },
    on(event, listener) { state.listeners[event] = listener; return () => { state.disposers += 1 } },
    get() { return undefined },
  }
  apply(ctx, {
    memoryDir: dir,
    branchFilter: false,
    limit: { memory: 2, user: 50, key: 50, facts: 50 },
    compressTarget: { memory: 1, user: 2, key: 2, facts: 2 },
    fragmentPoolThreshold: 3,
    failureLimit: 3,
    pwshRepeatThreshold: 2,
    scriptsRepeatThreshold: 2,
    ...overrides,
  })
  return {
    dir, state, tool: state.tool,
    store: new MemoryStore(dir),
    pool: new FragmentPool(join(dir, 'FRAGMENTS.jsonl')),
    pwsh: new PwshStore(dir),
    scripts: new ScriptStore(dir),
  }
}

function cleanup(dir) {
  rmSync(dir, { recursive: true, force: true })
}

function makeAgent(extra = {}) {
  return {
    id: 'a',
    session: { header: { cwd: CWD, ...extra } },
    injected: [],
    inject(message) { this.injected.push(message) },
  }
}

function execOf(agent, name, args = {}) {
  return { name, arguments: args, agent, signal: { aborted: false } }
}

const ok = { isError: false, value: {} }
const err = { isError: true, error: { message: 'boom', info: { code: 'E' } } }
const errCode = (code) => ({ isError: true, error: { message: code, info: { code } } })

test('startup injects one native notice for active conditions, and stays quiet afterwards', () => {
  const env = makeEnv()
  try {
    env.store.add('memory', 'one')
    env.store.add('memory', 'two')
    env.store.add('memory', 'three')
    const agent = makeAgent()
    env.state.listeners['agent/created']({ agent })
    assert.equal(agent.injected.length, 1)
    const message = agent.injected[0]
    assert.equal(message.role, 'user')
    assert.equal(message.source.kind, 'dsh-hone')
    assert.equal(message.source.form, 'notice')
    assert.ok(message.content[0].text.includes('条件触发（事件提醒）'))
    assert.ok(message.content[0].text.includes('长期记忆：触发容量条件'))
    assert.ok(message.content[0].text.includes('memory recall target=memory'))
    assert.ok(!message.content[0].text.includes('3 条'))
    // another memory call that leaves the condition active: no repeat
    env.state.listeners['tools/result'](execOf(agent, 'memory', { action: 'recall', target: 'memory' }), ok)
    assert.equal(agent.injected.length, 1)
  } finally {
    cleanup(env.dir)
  }
})

test('multiple conditions are combined into one brief notice', () => {
  const env = makeEnv()
  try {
    for (const text of ['one', 'two', 'three']) env.store.add('memory', text)
    for (let i = 0; i < 3; i++) env.pool.append({ background: `p${i}`, conclusion: 'c', experience: 'e', cwd: CWD })
    const agent = makeAgent()
    env.state.listeners['agent/created']({ agent })
    assert.equal(agent.injected.length, 1)
    const text = agent.injected[0].content[0].text
    assert.ok(text.includes('条件触发（事件提醒）'))
    assert.ok(text.includes('- 长期记忆：触发容量条件'))
    assert.ok(text.includes('- 碎片池：触发阈值条件'))
    assert.ok(text.includes('hone:protocol'))
    assert.ok(text.includes('这是触发事件，不是当前状态'))
    assert.ok(text.includes('按入口重读'))
  } finally {
    cleanup(env.dir)
  }
})

test('resolved conditions clear, so a later crossing can notify again', async () => {
  const env = makeEnv()
  try {
    for (const text of ['one', 'two', 'three']) env.store.add('memory', text)
    const agent = makeAgent()
    env.state.listeners['agent/created']({ agent })
    assert.equal(agent.injected.length, 1)
    const exec = { agent, signal: { aborted: false } }
    const list = await env.tool.execute({ action: 'recall', target: 'memory' }, exec)
    const ids = list.entries.map((line) => line.slice(1, 9))
    const removed = await env.tool.execute({ action: 'forget', target: 'memory', ids: ids.slice(0, 2) }, exec)
    assert.equal(removed.ok, true, removed.message)
    env.state.listeners['tools/result'](execOf(agent, 'memory', { action: 'forget', target: 'memory' }), ok)
    assert.equal(agent.injected.length, 1, 'resolving does not send a message')
    await env.tool.execute({ action: 'remember', target: 'memory', content: 'four' }, exec)
    await env.tool.execute({ action: 'remember', target: 'memory', content: 'five' }, exec)
    env.state.listeners['tools/result'](execOf(agent, 'memory', { action: 'remember', target: 'memory' }), ok)
    assert.equal(agent.injected.length, 2, 'condition re-crossed -> new notice')
    assert.ok(agent.injected[1].content[0].text.includes('长期记忆：触发容量条件'))
  } finally {
    cleanup(env.dir)
  }
})

test('daily handwritten python volume fires the shape notice once per scope', () => {
  const env = makeEnv({ scriptsDailyRuns: 2, scriptsLimit: 1000 })
  try {
    const agent = makeAgent()
    env.state.listeners['agent/created']({ agent })
    assert.equal(agent.injected.length, 0)
    env.state.listeners['tools/result'](execOf(agent, 'python', { code: 'print(1)' }), ok)
    assert.equal(agent.injected.length, 0, 'daily volume below threshold')
    env.state.listeners['tools/result'](execOf(agent, 'python', { code: 'print(2)' }), ok)
    assert.equal(agent.injected.length, 1)
    const text = agent.injected[0].content[0].text
    assert.ok(text.includes('手写 py 使用形状'))
    assert.ok(text.includes('memory recall target=scripts'))
    assert.ok(!text.includes('语义'), 'event notice does not repeat the whole analysis method')
    assert.equal(new ScriptStore(env.dir).count(), 2, 'each python call is its own raw row')
    env.state.listeners['tools/result'](execOf(agent, 'python', { code: 'print(3)' }), ok)
    assert.equal(agent.injected.length, 1, 'same agent keeps the claim')
  } finally {
    cleanup(env.dir)
  }
})

test('work decisions are LLM-authored; code never proposes candidates from counts', async () => {
  const env = makeEnv()
  try {
    const agent = makeAgent()
    env.state.listeners['agent/created']({ agent })
    for (const name of ['a.js', 'b.js', 'c.js', 'd.js', 'e.js']) {
      env.state.listeners['tools/result'](execOf(agent, 'pwsh', { command: `node --test "${name}"` }), ok)
    }
    assert.equal(agent.injected.length, 0, 'repeated similar pwsh calls never become a code-side work candidate')

    const created = await env.tool.execute(
      { action: 'work', state: 'proposed', content: '批量跑 node --test 是同一类工作，可做成 test-runner 工具' },
      { agent, signal: { aborted: false } },
    )
    assert.equal(created.ok, true, created.message)
    const id = /\[(w-[0-9a-f]{8})\]/.exec(created.message)?.[1]
    assert.ok(id, 'proposal creates an id from its content')
    const rec = new WorkStore(env.dir).find(id)
    assert.equal(rec.state, 'proposed')
    assert.equal(rec.source, 'llm')

    const recalled = await env.tool.execute({ action: 'recall', target: 'work' }, { agent, signal: { aborted: false } })
    assert.equal(recalled.entries.length, 1)
    assert.ok(recalled.entries[0].includes(id))

    const rejected = await env.tool.execute({ action: 'work', id, state: 'rejected' }, { agent, signal: { aborted: false } })
    assert.equal(rejected.ok, true, rejected.message)
    assert.equal(new WorkStore(env.dir).find(id).state, 'rejected')

    const needsId = await env.tool.execute({ action: 'work', state: 'accepted' }, { agent, signal: { aborted: false } })
    assert.equal(needsId.ok, false)
    assert.equal(agent.injected.length, 0, 'work decisions never trigger code-made notices')
  } finally {
    cleanup(env.dir)
  }
})

test('event hints: repeated same failure→success, script ran, skill written', () => {
  const env = makeEnv()
  try {
    const agent = makeAgent()
    env.state.listeners['agent/created']({ agent })
    // One hand-slip does not earn a memory nag.
    env.state.listeners['tools/result'](execOf(agent, 'read', { file_path: 'D:/p/a.js' }), err)
    assert.equal(agent.injected.length, 0)
    env.state.listeners['tools/result'](execOf(agent, 'read', { file_path: 'D:/p/a.js' }), ok)
    assert.equal(agent.injected.length, 0, 'single one-off failure then success is quiet')
    // Same tool + same error code twice in the window, then success → one hint.
    env.state.listeners['tools/result'](execOf(agent, 'read', { file_path: 'D:/p/a.js' }), err)
    env.state.listeners['tools/result'](execOf(agent, 'read', { file_path: 'D:/p/a.js' }), ok)
    assert.equal(agent.injected.length, 1)
    assert.ok(agent.injected[0].content[0].text.includes('read 同类失败短时重复又已成功'))
    // After a hint the counter is cleared: one more slip stays quiet.
    env.state.listeners['tools/result'](execOf(agent, 'read', {}), err)
    env.state.listeners['tools/result'](execOf(agent, 'read', {}), ok)
    assert.equal(agent.injected.length, 1)

    // .py written then run
    env.state.listeners['tools/result'](execOf(agent, 'write', { file_path: 'D:/p/work.py', content: 'print(1)' }), ok)
    env.state.listeners['tools/result'](execOf(agent, 'pwsh', { command: 'python "D:/p/work.py"' }), ok)
    assert.equal(agent.injected.length, 2)
    assert.ok(agent.injected[1].content[0].text.includes('脚本 work.py 刚写完跑通'))

    // SKILL.md written
    env.state.listeners['tools/result'](execOf(agent, 'write', { file_path: 'C:/Users/x/.agents/skills/demo/SKILL.md', content: '# x' }), ok)
    assert.equal(agent.injected.length, 3)
    assert.ok(agent.injected[2].content[0].text.includes('技能 demo 刚写入'))
  } finally {
    cleanup(env.dir)
  }
})

test('failure hints do not combine different error codes or tools', () => {
  const env = makeEnv()
  try {
    const agent = makeAgent()
    env.state.listeners['agent/created']({ agent })
    env.state.listeners['tools/result'](execOf(agent, 'read', {}), errCode('ENOENT'))
    env.state.listeners['tools/result'](execOf(agent, 'read', {}), ok)
    env.state.listeners['tools/result'](execOf(agent, 'read', {}), errCode('EACCES'))
    env.state.listeners['tools/result'](execOf(agent, 'read', {}), ok)
    env.state.listeners['tools/result'](execOf(agent, 'grep', {}), errCode('ENOENT'))
    env.state.listeners['tools/result'](execOf(agent, 'grep', {}), ok)
    assert.equal(agent.injected.length, 0, 'different codes and tools never add up')
    env.state.listeners['tools/result'](execOf(agent, 'read', {}), errCode('ENOENT'))
    env.state.listeners['tools/result'](execOf(agent, 'read', {}), ok)
    assert.equal(agent.injected.length, 1, 'the second same (tool, code) failure produces one hint')
  } finally {
    cleanup(env.dir)
  }
})

test('subagents are recorded but never receive attention messages or hints', () => {
  const env = makeEnv()
  try {
    for (const text of ['one', 'two', 'three']) env.store.add('memory', text)
    const child = makeAgent({ origin: 'subagent' })
    env.state.listeners['agent/created']({ agent: child })
    assert.equal(child.injected.length, 0)
    env.state.listeners['tools/result'](execOf(child, 'pwsh', { command: 'node --test "a.js"' }), ok)
    env.state.listeners['tools/result'](execOf(child, 'pwsh', { command: 'node --test "b.js"' }), ok)
    assert.equal(child.injected.length, 0)
    env.state.listeners['tools/result'](execOf(child, 'read', {}), err)
    env.state.listeners['tools/result'](execOf(child, 'read', {}), ok)
    assert.equal(child.injected.length, 0)
    // the journal still records the child's raw calls (two calls = two rows; no code-side grouping)
    assert.equal(new PwshStore(env.dir).count(), 2)
  } finally {
    cleanup(env.dir)
  }
})

test('a shared condition is claimed once across sessions, and a disposed claim can be taken over', () => {
  const env = makeEnv()
  try {
    for (const text of ['one', 'two', 'three']) env.store.add('memory', text)
    const first = makeAgent()
    const second = makeAgent()
    second.id = 'b'

    env.state.listeners['agent/created']({ agent: first })
    assert.equal(first.injected.length, 1)
    env.state.listeners['agent/created']({ agent: second })
    assert.equal(second.injected.length, 0, 'the same global view does not notify a second session')

    // An evaluation that still sees the condition must not create a duplicate.
    env.state.listeners['tools/result'](execOf(second, 'memory', { action: 'recall', target: 'memory' }), ok)
    assert.equal(second.injected.length, 0)

    assert.equal(typeof env.state.listeners['agent/disposed'], 'function')
    env.state.listeners['agent/disposed']({ agent: first })
    env.state.listeners['tools/result'](execOf(second, 'memory', { action: 'recall', target: 'memory' }), ok)
    assert.equal(second.injected.length, 1, 'a disposed owner releases the shared claim')
    assert.ok(second.injected[0].content[0].text.includes('memory recall target=memory'))
  } finally {
    cleanup(env.dir)
  }
})

test('an active claim survives hot reload; a disposed owner releases it', async () => {
  const env = makeEnv()
  try {
    for (const text of ['one', 'two', 'three']) env.store.add('memory', text)
    const first = makeAgent()
    env.state.listeners['agent/created']({ agent: first })
    assert.equal(first.injected.length, 1)

    // Hot reload: fresh plugin instance on the same memoryDir; condition unchanged.
    const reloaded = makeEnv({}, env.dir)
    const second = makeAgent()
    reloaded.state.listeners['agent/created']({ agent: second })
    assert.equal(second.injected.length, 0, 'unchanged over-limit condition stays quiet across reload')

    // Disposing the owner (matching by persisted owner id) releases the claim.
    const third = makeAgent()
    third.id = 'c'
    reloaded.state.listeners['agent/disposed']({ agent: second })
    reloaded.state.listeners['agent/created']({ agent: third })
    assert.equal(third.injected.length, 1, 'a new owner after dispose gets the notice')

    // Resolve, then cross again in the reloaded instance.
    const exec = { agent: third, signal: { aborted: false } }
    const list = await reloaded.tool.execute({ action: 'recall', target: 'memory' }, exec)
    const ids = list.entries.map((line) => line.slice(1, 9))
    await reloaded.tool.execute({ action: 'forget', target: 'memory', ids: ids.slice(0, 2) }, exec)
    reloaded.state.listeners['tools/result'](execOf(third, 'memory', { action: 'forget', target: 'memory' }), ok)
    assert.equal(third.injected.length, 1, 'resolving does not send a message')
    await reloaded.tool.execute({ action: 'remember', target: 'memory', content: 'four' }, exec)
    await reloaded.tool.execute({ action: 'remember', target: 'memory', content: 'five' }, exec)
    reloaded.state.listeners['tools/result'](execOf(third, 'memory', { action: 'remember', target: 'memory' }), ok)
    assert.equal(third.injected.length, 2, 'resolved then re-crossed condition notifies again')
  } finally {
    cleanup(env.dir)
  }
})

test('legacy aggregated script rows are ignored on read', () => {
  const env = makeEnv()
  try {
    writeFileSync(join(env.dir, 'SCRIPTS.jsonl'), `${JSON.stringify({ kind: 'inline', key: 'abc', runs: 3, excerpt: 'old' })}\n`, 'utf8')
    assert.equal(env.scripts.count(), 0, 'rows without a time field are legacy and ignored')
  } finally {
    cleanup(env.dir)
  }
})
