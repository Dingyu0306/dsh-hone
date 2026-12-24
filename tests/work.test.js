import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorkStore, activeWorkCandidates, workId } from '../lib/work.js'
import { ScriptStore } from '../lib/scripts.js'
import { PwshStore } from '../lib/pwsh.js'
import { MemoryStore } from '../lib/store.js'
import { FragmentPool } from '../lib/fragments.js'
import { FailureStore } from '../lib/failures.js'
import { memoryTool } from '../lib/tool.js'
import { resolveConfig } from '../lib/config.js'
import { collectConditions, renderAttention } from '../lib/attention.js'

function makeEnv(overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'hone-work-'))
  const config = resolveConfig({
    memoryDir: dir,
    pwshRepeatThreshold: 2,
    scriptsRepeatThreshold: 2,
    ...overrides,
  })
  const store = new MemoryStore(dir)
  const pool = new FragmentPool(join(dir, 'FRAGMENTS.jsonl'))
  const failures = new FailureStore(dir)
  const scripts = new ScriptStore(dir)
  const pwsh = new PwshStore(dir)
  const work = new WorkStore(dir)
  const tool = memoryTool(config, {
    store, pool, failures, scripts, pwsh, work,
    artifacts: () => ({ skills: [], plugins: [], rules: [] }),
  })
  const agent = { id: 'a', session: { header: { cwd: dir } } }
  const exec = { agent, signal: { aborted: false } }
  return { dir, config, store, pool, failures, scripts, pwsh, work, tool, agent, exec }
}

test('work: a repeated script has a stable id, proposal state, and retired evidence when built', async () => {
  const env = makeEnv()
  try {
    const script = join(env.dir, 'clean_logs.py')
    writeFileSync(script, 'print(1)', 'utf8')
    env.scripts.recordRun({ path: script, cwd: env.dir, command: `python "${script}"` })
    env.scripts.recordRun({ path: script, cwd: env.dir, command: `python "${script}"` })

    let candidates = activeWorkCandidates({ ...env, work: env.work })
    assert.equal(candidates.length, 1)
    const candidate = candidates[0]
    assert.equal(candidate.kind, 'script')
    assert.equal(candidate.count, 2)
    assert.equal(candidate.state, 'open')
    assert.equal(candidate.id, workId('script', candidate.key))
    assert.equal(candidate.title, 'clean_logs.py')
    assert.equal(candidate.spanDays, 0)

    const listed = await env.tool.execute({ action: 'recall', target: 'work' }, env.exec)
    assert.equal(listed.ok, true)
    assert.ok(listed.entries[0].includes(candidate.id))
    assert.ok(listed.entries[0].includes('待判断'))

    const missing = await env.tool.execute({ action: 'work', id: candidate.id, state: 'proposed' }, env.exec)
    assert.equal(missing.ok, false, 'a proposal needs content')

    const proposed = await env.tool.execute({
      action: 'work', id: candidate.id, state: 'proposed',
      content: '清理日志每次都要重写脚本；可做一个 clean_logs 工具替代手跑',
    }, env.exec)
    assert.equal(proposed.ok, true, proposed.message)
    assert.equal(env.work.find(candidate.id).state, 'proposed')

    assert.equal(activeWorkCandidates({ ...env, work: env.work })[0].state, 'proposed')
    assert.equal(collectConditions({ ...env, keys: ['work'] }).length, 0,
      'a proposed candidate is already being handled, not a new digest trigger')

    const accepted = await env.tool.execute({ action: 'work', id: candidate.id, state: 'accepted' }, env.exec)
    assert.equal(accepted.ok, true, accepted.message)
    assert.equal(env.work.find(candidate.id).state, 'accepted')

    const badBuild = await env.tool.execute({
      action: 'work', id: candidate.id, state: 'built', graduated_to: `file:${join(env.dir, 'missing.py')}`,
    }, env.exec)
    assert.equal(badBuild.ok, false, 'built requires an existing artifact')
    assert.equal(env.scripts.read()[0].runs, 2, 'a failed answer must not retire evidence')

    const artifact = join(env.dir, 'clean_logs_tool.py')
    writeFileSync(artifact, 'print("tool")', 'utf8')
    const built = await env.tool.execute({
      action: 'work', id: candidate.id, state: 'built', graduated_to: `file:${artifact}`,
    }, env.exec)
    assert.equal(built.ok, true, built.message)
    assert.equal(env.scripts.count(), 0, 'built retires the exact old evidence')
    const record = env.work.find(candidate.id)
    assert.equal(record.state, 'built')
    assert.equal(record.artifact, `file:${artifact}`)
    assert.equal(collectConditions({ ...env, keys: ['work'] }).length, 0, 'retired candidate stops alerting')

    const history = await env.tool.execute({ action: 'recall', target: 'work' }, env.exec)
    assert.ok(history.entries.some((line) => line.includes(candidate.id) && line.includes('已工具化')))

    env.scripts.recordRun({ path: script, cwd: env.dir, command: `python "${script}"` })
    env.scripts.recordRun({ path: script, cwd: env.dir, command: `python "${script}"` })
    candidates = activeWorkCandidates({ ...env, work: env.work })
    assert.equal(candidates.length, 1)
    assert.equal(candidates[0].id, candidate.id)
    assert.equal(candidates[0].state, 'reappeared')
    candidates = null
  } finally {
    rmSync(env.dir, { recursive: true, force: true })
  }
})

test('work candidates expose distinct pwsh samples for the LLM to judge grouping', async () => {
  const env = makeEnv()
  try {
    env.pwsh.record({ command: 'rg -n "alpha" "D:\\p\\a.cs" -C 2', cwd: env.dir })
    env.pwsh.record({ command: 'rg -n "beta" "D:\\p\\b.cs" -C 2', cwd: env.dir })
    env.pwsh.record({ command: 'rg -n "gamma" "D:\\p\\c.cs" -C 2', cwd: env.dir })
    const candidate = activeWorkCandidates({ ...env, work: env.work }).find((row) => row.kind === 'pwsh')
    assert.equal(candidate.samples.length, 3)
    assert.ok(candidate.samples.some((sample) => sample.includes('alpha')))
    assert.ok(candidate.samples.some((sample) => sample.includes('beta')))
    const listed = await env.tool.execute({ action: 'recall', target: 'work' }, env.exec)
    assert.match(listed.entries[0], /例1：rg -n .*alpha/)
    assert.match(listed.entries[0], /例2：rg -n .*beta/, 'two distinct samples are visible')
  } finally {
    rmSync(env.dir, { recursive: true, force: true })
  }
})

test('work: rejected retires only the selected pwsh shape, not other ledger rows', async () => {
  const env = makeEnv()
  try {
    env.pwsh.record({ command: 'node --test "tests/a.test.js"', cwd: env.dir })
    env.pwsh.record({ command: 'node --test "tests/b.test.js"', cwd: env.dir })
    env.pwsh.record({ command: 'Get-Date', cwd: env.dir })
    const candidate = activeWorkCandidates({ ...env, work: env.work })
      .find((row) => row.kind === 'pwsh')
    assert.ok(candidate)
    const answer = await env.tool.execute({ action: 'work', id: candidate.id, state: 'rejected' }, env.exec)
    assert.equal(answer.ok, true, answer.message)
    assert.equal(env.pwsh.count(), 1, 'the unrelated Get-Date row must survive')
    assert.equal(env.pwsh.read()[0].shape, 'Get-Date')
    assert.equal(env.work.find(candidate.id).state, 'rejected')
    assert.equal(activeWorkCandidates({ ...env, work: env.work }).length, 0, 'reject retires the evidence row')
    assert.equal(collectConditions({ ...env, keys: ['work'] }).length, 0)
    env.pwsh.record({ command: 'node --test "tests/c.test.js"', cwd: env.dir })
    env.pwsh.record({ command: 'node --test "tests/d.test.js"', cwd: env.dir })
    assert.equal(activeWorkCandidates({ ...env, work: env.work }).find((row) => row.kind === 'pwsh').state, 'rejected')
    assert.equal(collectConditions({ ...env, keys: ['work'] }).length, 0,
      'rejected evidence accumulating again stays quiet')
    const history = await env.tool.execute({ action: 'recall', target: 'work' }, env.exec)
    assert.ok(history.entries.some((line) => line.includes(candidate.id) && line.includes('已驳回')))
  } finally {
    rmSync(env.dir, { recursive: true, force: true })
  }
})

test('work: evidence below threshold produces no candidate; multiple kinds stay separate', () => {
  const env = makeEnv({ scriptsRepeatThreshold: 3, pwshRepeatThreshold: 3 })
  try {
    env.pwsh.record({ command: 'Get-Date', cwd: env.dir })
    env.pwsh.record({ command: 'Get-Date', cwd: env.dir })
    assert.equal(activeWorkCandidates({ ...env, work: env.work }).length, 0)
    env.pwsh.record({ command: 'Get-Date', cwd: env.dir })
    const candidates = activeWorkCandidates({ ...env, work: env.work })
    assert.equal(candidates.length, 1)
    assert.equal(candidates[0].kind, 'pwsh')
    assert.equal(candidates[0].id, workId('pwsh', candidates[0].key))
  } finally {
    rmSync(env.dir, { recursive: true, force: true })
  }
})
