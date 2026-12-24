// dsh-python-exec — a generic Python execution tool for DSH.
//
// The tool takes Python source (or a .py file), writes source to a temporary
// UTF-8 file, and runs it with `python -X utf8`. There is no shell layer:
// `args` go directly to argv, so quotes, newlines and Chinese text are not
// re-parsed by PowerShell.

import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'

export const name = 'python-exec'
export const inject = ['tools']

const DEFAULT_TIMEOUT_MS = 120_000
const MAX_TIMEOUT_MS = 600_000
const MAX_STDOUT = 24_000
const MAX_STDERR = 16_000

function textOf(value) {
  return value === undefined || value === null ? '' : String(value)
}

function timeoutOf(value) {
  if (value === undefined || value === null) return DEFAULT_TIMEOUT_MS
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return null
  return Math.min(Math.max(1, Math.floor(n)), MAX_TIMEOUT_MS)
}

function clipTail(text, limit) {
  if (text.length <= limit) return { text, truncated: false }
  return { text: text.slice(-limit), truncated: true }
}

async function runPython(args, exec, config) {
  const code = textOf(args?.code)
  const file = textOf(args?.file).trim()
  if (code.trim() !== '' && file !== '') {
    return { ok: false, exit_code: null, error: '给 code 或 file 之一，不要同时给。' }
  }
  if (code.trim() === '' && file === '') {
    return { ok: false, exit_code: null, error: '需要 code（Python 源码）或 file（已有 .py 文件）。' }
  }
  const timeoutMs = timeoutOf(args?.timeout_ms)
  if (timeoutMs === null) {
    return { ok: false, exit_code: null, error: 'timeout_ms 必须是正数。' }
  }
  let extraArgs
  if (args?.args === undefined) extraArgs = []
  else if (Array.isArray(args.args)) extraArgs = args.args.map(textOf)
  else return { ok: false, exit_code: null, error: 'args 必须是字符串数组。' }

  const sessionCwd = exec?.agent?.session?.header?.cwd || process.cwd()
  const cwd = resolve(sessionCwd, textOf(args?.cwd) || '.')
  const python = config?.python || process.env.DSH_PYTHON || 'python'
  let tempDir = null
  let scriptPath
  try {
    if (file !== '') {
      scriptPath = resolve(cwd, file)
    } else {
      tempDir = await mkdtemp(join(tmpdir(), 'dsh-python-exec-'))
      scriptPath = join(tempDir, 'main.py')
      await writeFile(scriptPath, code, 'utf8')
    }
  } catch (error) {
    if (tempDir !== null) await rm(tempDir, { recursive: true, force: true }).catch(() => {})
    return { ok: false, exit_code: null, error: `无法准备 Python 文件：${error.message}` }
  }

  const env = {
    ...process.env,
    PYTHONIOENCODING: 'utf-8',
    PYTHONUTF8: '1',
    PYTHONDONTWRITEBYTECODE: '1',
  }
  const oldPythonPath = env.PYTHONPATH
  env.PYTHONPATH = oldPythonPath ? `${cwd}${delimiter}${oldPythonPath}` : cwd
  const startedAt = Date.now()

  try {
    return await new Promise((resolveResult) => {
      let child
      try {
        child = spawn(python, ['-X', 'utf8', scriptPath, ...extraArgs], {
          cwd,
          env,
          windowsHide: true,
        })
      } catch (error) {
        resolveResult({ ok: false, exit_code: null, error: `Python 起不来：${error.message}` })
        return
      }

      let stdout = ''
      let stderr = ''
      let stdoutTruncated = false
      let stderrTruncated = false
      let timedOut = false
      let aborted = false
      let spawnError = null
      let settled = false

      const finish = (exitCode, signal) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        exec?.signal?.removeEventListener?.('abort', onAbort)
        const out = clipTail(stdout, MAX_STDOUT)
        const err = clipTail(stderr, MAX_STDERR)
        resolveResult({
          ok: exitCode === 0 && !timedOut && !aborted,
          exit_code: exitCode,
          timed_out: timedOut,
          aborted,
          duration_ms: Date.now() - startedAt,
          stdout: out.text,
          stderr: err.text,
          stdout_truncated: out.truncated || stdoutTruncated,
          stderr_truncated: err.truncated || stderrTruncated,
          ...(spawnError === null ? {} : { error: `Python 起不来：${spawnError.message ?? spawnError}` }),
        })
      }

      const kill = () => {
        try { child.kill() } catch { /* already gone */ }
      }
      const onAbort = () => {
        aborted = true
        kill()
      }
      if (exec?.signal?.aborted) onAbort()
      else exec?.signal?.addEventListener?.('abort', onAbort, { once: true })
      const timer = setTimeout(() => {
        timedOut = true
        kill()
      }, timeoutMs)

      child.stdout?.setEncoding('utf8')
      child.stderr?.setEncoding('utf8')
      child.stdout?.on('data', (chunk) => {
        stdout += chunk
        if (stdout.length > MAX_STDOUT) {
          stdout = stdout.slice(-MAX_STDOUT)
          stdoutTruncated = true
        }
      })
      child.stderr?.on('data', (chunk) => {
        stderr += chunk
        if (stderr.length > MAX_STDERR) {
          stderr = stderr.slice(-MAX_STDERR)
          stderrTruncated = true
        }
      })
      child.on('error', (error) => { spawnError = error })
      child.on('close', (code, signal) => finish(code, signal))
      try { child.stdin?.end(args?.stdin === undefined ? undefined : String(args.stdin)) } catch { /* process may have failed */ }
    })
  } finally {
    if (tempDir !== null) await rm(tempDir, { recursive: true, force: true }).catch(() => {})
  }
}

function present(value) {
  const lines = []
  if (value.stdout) lines.push(value.stdout.replace(/\s+$/, ''))
  if (value.stderr) lines.push(`[stderr]\n${value.stderr.replace(/\s+$/, '')}`)
  if (lines.length === 0) lines.push('(no output)')
  if (value.stdout_truncated || value.stderr_truncated) lines.push('[output truncated]')
  const state = value.timed_out ? 'timed out' : value.aborted ? 'aborted' : `exit ${value.exit_code}`
  lines.push(`[${state} · ${value.duration_ms} ms]`)
  return [{ type: 'text', text: lines.join('\n') }]
}

export function pythonExecTool(config = {}) {
  return {
    name: 'run_py',
    description: '运行 Python（UTF-8，无 shell 引号层）。code 或 file 二选一；可选 args/cwd/stdin/timeout_ms（超时默认 120000，上限 600000）。数据分析/JSON/文件/图像处理优先；普通 shell/编译用 pwsh。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        code: { type: 'string' },
        file: { type: 'string' },
        args: { type: 'array', items: { type: 'string' } },
        cwd: { type: 'string' },
        stdin: { type: 'string' },
        timeout_ms: { type: 'number' },
      },
    },
    output: { schema: { type: 'object' }, render: (_args, value) => present(value) },
    execute(args, exec) {
      return runPython(args ?? {}, exec, config)
    },
  }
}

export function apply(ctx, config = {}) {
  return ctx.effect(() => ctx.tools.register(pythonExecTool(config)), 'python-exec tool')
}
