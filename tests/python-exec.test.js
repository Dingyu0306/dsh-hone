import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pythonExecTool } from '../lib/python-exec.js'

function run(args, cwd, signal = new AbortController().signal, config = undefined) {
  return pythonExecTool(config).execute(args, { agent: { session: { header: { cwd } } }, signal })
}

test('code runs with UTF-8 and a relative cwd', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'python-exec-test-'))
  try {
    mkdirSync(join(dir, 'sub'))
    const result = await run({ code: "import os; print('你好'); print(os.getcwd())", cwd: 'sub' }, dir)
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.equal(result.exit_code, 0)
    assert.ok(result.stdout.includes('你好'))
    assert.ok(result.stdout.toLowerCase().includes(join(dir, 'sub').toLowerCase()))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('python schema is only code + cwd + background', () => {
  const tool = pythonExecTool()
  assert.equal(tool.name, 'python')
  const props = Object.keys(tool.parameters.properties).sort()
  assert.deepEqual(props, ['background', 'code', 'cwd'])
  assert.deepEqual(tool.parameters.required, ['code'])
  assert.equal(tool.parameters.additionalProperties, false)
  assert.ok(!('file' in tool.parameters.properties))
  assert.ok(!('args' in tool.parameters.properties))
  assert.ok(!('stdin' in tool.parameters.properties))
  assert.ok(!('timeout_ms' in tool.parameters.properties))
  assert.match(tool.description, /background/)
  assert.ok(!tool.description.includes('pwsh'), 'the Python tool does not repeat its sibling tool name')
  const schemaChars = JSON.stringify({ description: tool.description, parameters: tool.parameters }).length
  assert.ok(schemaChars < 900, `schema budget guard: got ${schemaChars} chars`)
})

test('a Python failure reports its exit code and stderr', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'python-exec-test-'))
  try {
    const result = await run({ code: "import sys; print('oops', file=sys.stderr); sys.exit(3)" }, dir)
    assert.equal(result.ok, false)
    assert.equal(result.exit_code, 3)
    assert.ok(result.stderr.includes('oops'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('internal timeout kills the child and points long work to background', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'python-exec-test-'))
  try {
    const tool = pythonExecTool({ timeoutMs: 200 })
    const result = await tool.execute({ code: 'import time; print("start", flush=True); time.sleep(5)' }, { agent: { session: { header: { cwd: dir } } } })
    assert.equal(result.ok, false)
    assert.equal(result.timed_out, true)
    assert.ok(result.duration_ms < 3000)
    const rendered = tool.output.render({}, result)[0].text
    assert.match(rendered, /background:true/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('empty code and oversized output are reported honestly', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'python-exec-test-'))
  try {
    const empty = await run({}, dir)
    assert.equal(empty.ok, false)
    assert.match(empty.error, /需要 code/)
    const huge = await run({ code: "print('x' * 30000)" }, dir)
    assert.equal(huge.ok, true)
    assert.equal(huge.stdout_truncated, true)
    assert.equal(huge.stdout.length, 24000)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('background:true starts a non-blocking job through the jobs service', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'python-exec-test-'))
  try {
    let spec
    const jobs = { start(next) { spec = next; return 'job-runpy-1' } }
    const tool = pythonExecTool({}, jobs)
    const args = { code: "print('from background')", background: true }
    const message = await tool.execute(args, { agent: { id: 'agent-1', session: { header: { cwd: dir } } }, callId: 'call-1' })
    assert.equal(typeof message, 'object')
    assert.equal(message.ok, true)
    assert.equal(message.background, true)
    assert.equal(message.job_id, 'job-runpy-1')
    assert.equal(spec.kind, 'python')
    assert.equal(spec.toolCall.callId, 'call-1')
    const chunks = []
    const job = { append(text, opts) { chunks.push([text, opts?.channel]) }, updateProgress() {} }
    const handle = spec.run(job)
    const settled = await handle.done
    assert.equal(settled.status, 'completed')
    assert.equal(settled.exitCode, 0)
    assert.match(settled.detail, /from background/)
    assert.ok(chunks.some(([text, channel]) => channel === 'stdout' && text.includes('from background')))
    const rendered = tool.output.render(args, message)[0].text
    assert.equal(rendered, '后台任务 job-runpy-1')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('background python streams plain print() output before exit for live progress reads', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'python-exec-test-'))
  try {
    let spec
    const jobs = { start(next) { spec = next; return 'job-runpy-live' } }
    const tool = pythonExecTool({}, jobs)
    const code = [
      'import time',
      'for i in range(4):',
      '    print(f"progress {i}/3")',
      '    time.sleep(0.2)',
    ].join('\n')
    const message = await tool.execute(
      { code, background: true },
      { agent: { id: 'agent-live', session: { header: { cwd: dir } } }, callId: 'call-live' },
    )
    assert.equal(message.job_id, 'job-runpy-live')
    const arrivals = []
    const job = {
      append() { arrivals.push(Date.now()) },
      updateProgress() {},
    }
    const settled = await spec.run(job).done
    assert.equal(settled.status, 'completed')
    assert.ok(arrivals.length >= 4, `expected per-print chunks, got ${arrivals.length}`)
    assert.ok(arrivals.at(-1) - arrivals[0] >= 300, 'first output must arrive well before the final print')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
