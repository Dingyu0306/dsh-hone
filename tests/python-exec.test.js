import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pythonExecTool } from '../lib/python-exec.js'

function run(args, cwd, signal = new AbortController().signal) {
  return pythonExecTool().execute(args, { agent: { session: { header: { cwd } } }, signal })
}

test('code runs with UTF-8, argv values, and the requested cwd', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'python-exec-test-'))
  try {
    const result = await run({
      code: "import os, sys; print('你好'); print(os.getcwd()); print('|'.join(sys.argv[1:]))",
      args: ['a', 'b c'],
    }, dir)
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.equal(result.exit_code, 0)
    assert.ok(result.stdout.includes('你好'))
    assert.ok(result.stdout.toLowerCase().includes(dir.toLowerCase()))
    assert.ok(result.stdout.includes('a|b c'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('file mode passes args and stdin without a shell quote layer', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'python-exec-test-'))
  try {
    writeFileSync(join(dir, 'probe.py'), "import sys; print('got', input()); print(sys.argv[1])", 'utf8')
    const result = await run({ file: 'probe.py', args: ['argument with space'], stdin: '中文 stdin' }, dir)
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.ok(result.stdout.includes('got 中文 stdin'))
    assert.ok(result.stdout.includes('argument with space'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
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

test('timeout kills the direct child and marks the result', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'python-exec-test-'))
  try {
    const result = await run({ code: 'import time; print("start", flush=True); time.sleep(5)', timeout_ms: 200 }, dir)
    assert.equal(result.ok, false)
    assert.equal(result.timed_out, true)
    assert.ok(result.duration_ms < 3000)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('invalid input and oversized output are reported honestly', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'python-exec-test-'))
  try {
    const both = await run({ code: 'print(1)', file: 'x.py' }, dir)
    assert.equal(both.ok, false)
    const neither = await run({}, dir)
    assert.equal(neither.ok, false)
    const huge = await run({ code: "print('x' * 30000)" }, dir)
    assert.equal(huge.ok, true)
    assert.equal(huge.stdout_truncated, true)
    assert.equal(huge.stdout.length, 24000)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('run_py call shape is cheaper than wrapping the same Python in pwsh', () => {
  const code = "import json\nprint(json.dumps({'x': [1, 2]}, ensure_ascii=False))"
  const viaExec = JSON.stringify({ code })
  const viaPwsh = JSON.stringify({ command: `python -c ${JSON.stringify(code)}` })
  assert.ok(viaExec.length < viaPwsh.length, 'inline payload must not carry a shell wrapper')

  const viaExecFile = JSON.stringify({ file: 'scripts/analyse.py', args: ['a b', 'c'] })
  const viaPwshFile = JSON.stringify({ command: 'python "scripts/analyse.py" "a b" "c"' })
  assert.ok(viaExecFile.length < viaPwshFile.length, 'argv mode must not need shell quoting')

  const tool = pythonExecTool()
  const schemaChars = JSON.stringify({ description: tool.description, parameters: tool.parameters }).length
  assert.ok(schemaChars < 600, 'schema budget guard: no per-field prose bloat')
})
