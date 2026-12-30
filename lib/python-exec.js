// dsh-hone python —— 只留 code + cwd + background 三个口。
//
// 973 次真实调用里 file/args/stdin 都是 0 次、cwd 仅 11 次；模型的超时请求
// 大半写成 timeoutMs（schema 里却是 timeout_ms）被静默忽略。所以接口收敛为：
//   - code（必填）+ cwd（可选）
//   - background=true：挂到现有 jobs 服务，非阻塞返回 job id，完成后通知；
//     以 -u 运行并把 stdout/stderr 增量 append 给 job，供运行中 job_output 非阻塞查看
// 同步执行固定 120 秒上限（仅测试可经 config.timeoutMs 覆盖）；长任务走后台。
// 入参直接写临时 UTF-8 文件，不经过 shell。

import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'

export const name = 'python-exec'
export const inject = ['tools']

const DEFAULT_TIMEOUT_MS = 120_000
const MAX_STDOUT = 24_000
const MAX_STDERR = 16_000
const MAX_DETAIL = 1800

function textOf(value) {
  return value === undefined || value === null ? '' : String(value)
}

function clipTail(text, limit) {
  if (text.length <= limit) return { text, truncated: false }
  return { text: text.slice(-limit), truncated: true }
}

function envFor(cwd) {
  const env = {
    ...process.env,
    PYTHONIOENCODING: 'utf-8',
    PYTHONUTF8: '1',
    PYTHONDONTWRITEBYTECODE: '1',
  }
  env.PYTHONPATH = env.PYTHONPATH ? `${cwd}${delimiter}${env.PYTHONPATH}` : cwd
  return env
}

function failure(error) {
  return {
    ok: false,
    exit_code: null,
    timed_out: false,
    aborted: false,
    duration_ms: 0,
    stdout: '',
    stderr: '',
    stdout_truncated: false,
    stderr_truncated: false,
    error,
  }
}

/** 把 code 写成临时 main.py，并解析 cwd。 */
async function prepare(args, exec) {
  const code = textOf(args?.code)
  if (code.trim() === '') throw new Error('需要 code（Python 源码）。')
  const sessionCwd = exec?.agent?.session?.header?.cwd || process.cwd()
  const cwd = resolve(sessionCwd, textOf(args?.cwd) || '.')
  const tempDir = await mkdtemp(join(tmpdir(), 'dsh-python-exec-'))
  const scriptPath = join(tempDir, 'main.py')
  try {
    await writeFile(scriptPath, code, 'utf8')
  } catch (error) {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {})
    throw new Error(`无法准备 Python 文件：${error.message}`)
  }
  return { tempDir, scriptPath, cwd }
}

/**
 * 启动 Python；stdout/stderr 边收边交给 onChunk（仅后台用），同时保留尾部用于摘要。
 * timeoutMs 只在同步模式传入；后台任务可一直运行到结束或被取消。
 */
function spawnPython({ python, scriptPath, cwd, signal, timeoutMs, onChunk }) {
  return new Promise((resolveResult) => {
    let child
    try {
      // Background jobs stream through pipes; unbuffered stdout keeps plain
      // print() progress visible to non-blocking job_output reads before exit.
      const streamArgs = typeof onChunk === 'function' ? ['-u'] : []
      child = spawn(python, ['-X', 'utf8', ...streamArgs, scriptPath], { cwd, env: envFor(cwd), windowsHide: true })
    } catch (error) {
      resolveResult(failure(`Python 起不来：${error.message}`))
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
    const startedAt = Date.now()
    let timer

    const finish = (exitCode) => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
      resolveResult({
        ok: exitCode === 0 && !timedOut && !aborted,
        exit_code: exitCode,
        timed_out: timedOut,
        aborted,
        duration_ms: Date.now() - startedAt,
        stdout,
        stderr,
        stdout_truncated: stdoutTruncated,
        stderr_truncated: stderrTruncated,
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
    if (signal?.aborted) onAbort()
    else signal?.addEventListener?.('abort', onAbort, { once: true })

    if (timeoutMs !== undefined && timeoutMs !== null) {
      timer = setTimeout(() => {
        timedOut = true
        kill()
      }, timeoutMs)
    }

    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk) => {
      stdout += chunk
      if (stdout.length > MAX_STDOUT) {
        stdout = stdout.slice(-MAX_STDOUT)
        stdoutTruncated = true
      }
      onChunk?.(chunk, 'stdout')
    })
    child.stderr?.on('data', (chunk) => {
      stderr += chunk
      if (stderr.length > MAX_STDERR) {
        stderr = stderr.slice(-MAX_STDERR)
        stderrTruncated = true
      }
      onChunk?.(chunk, 'stderr')
    })
    child.on('error', (error) => { spawnError = error })
    child.on('close', (code) => finish(code))
  })
}

async function runSync(args, exec, config) {
  let prepared
  try {
    prepared = await prepare(args, exec)
  } catch (error) {
    return failure(error.message)
  }
  const python = config?.python || process.env.DSH_PYTHON || 'python'
  const timeoutMs = config?.timeoutMs ?? DEFAULT_TIMEOUT_MS
  try {
    return await spawnPython({
      python,
      scriptPath: prepared.scriptPath,
      cwd: prepared.cwd,
      signal: exec?.signal,
      timeoutMs,
    })
  } finally {
    await rm(prepared.tempDir, { recursive: true, force: true }).catch(() => {})
  }
}

function formatStatus(value) {
  if (value.timed_out) {
    return `[timed out · ${value.duration_ms} ms]\n同步执行已到内部上限；长任务请加 background:true 走后台。`
  }
  const state = value.aborted ? 'aborted' : `exit ${value.exit_code}`
  return `[${state} · ${value.duration_ms} ms]`
}

function present(value) {
  const lines = []
  if (value.stdout) lines.push(value.stdout.replace(/\s+$/, ''))
  if (value.stderr) lines.push(`[stderr]\n${value.stderr.replace(/\s+$/, '')}`)
  if (value.error) lines.push(String(value.error))
  if (lines.length === 0) lines.push('(no output)')
  if (value.stdout_truncated || value.stderr_truncated) lines.push('[output truncated]')
  lines.push(formatStatus(value))
  return [{ type: 'text', text: lines.join('\n') }]
}

function backgroundDetail(value) {
  const parts = []
  if (value.stdout) parts.push(value.stdout.replace(/\s+$/, ''))
  if (value.stderr) parts.push(`[stderr]\n${value.stderr.replace(/\s+$/, '')}`)
  if (value.error) parts.push(String(value.error))
  const body = parts.length === 0 ? '(no output)' : parts.join('\n')
  const status = value.aborted ? '[aborted]' : value.timed_out ? '[timed out]' : `[exit ${value.exit_code} · ${value.duration_ms} ms]`
  const room = Math.max(200, MAX_DETAIL - status.length - 24)
  const clipped = body.length > room ? `…${body.slice(-room)}` : body
  return `${clipped}\n${status}`
}

async function runBackground(args, exec, config, jobs) {
  if (jobs === undefined || jobs === null || typeof jobs.start !== 'function') {
    throw new Error('后台 job 服务不可用；去掉 background 可同步运行。')
  }
  let prepared
  try {
    prepared = await prepare(args, exec)
  } catch (error) {
    return failure(error.message)
  }
  const python = config?.python || process.env.DSH_PYTHON || 'python'
  const cleanup = () => rm(prepared.tempDir, { recursive: true, force: true }).catch(() => {})
  const controller = new AbortController()
  const code = textOf(args?.code)
  const firstLine = code.split(/\r?\n/).find((line) => line.trim() !== '')?.trim().slice(0, 70) ?? 'Python'

  const spec = {
    kind: 'python',
    label: 'python',
    description: `运行 Python：${firstLine}`,
    ...(exec?.agent?.id ? { owner: exec.agent.id } : {}),
    ...(exec?.callId ? { toolCall: { callId: exec.callId, rootCallId: exec.rootCallId ?? exec.callId } } : {}),
    run(job) {
      const done = spawnPython({
        python,
        scriptPath: prepared.scriptPath,
        cwd: prepared.cwd,
        signal: controller.signal,
        onChunk(chunk, channel) {
          try { job.append(chunk, { channel }) } catch { /* job may be torn down */ }
        },
      }).then(async (result) => {
        await cleanup()
        if (result.aborted) return { status: 'killed', detail: '已取消' }
        return {
          status: result.ok ? 'completed' : 'failed',
          ...(Number.isInteger(result.exit_code) ? { exitCode: result.exit_code } : {}),
          detail: backgroundDetail(result),
        }
      }, async (error) => {
        await cleanup()
        return { status: 'failed', detail: `python 后台执行失败：${error?.message ?? String(error)}` }
      })
      return {
        done,
        cancel(reason) {
          try {
            job.append(`\n[已取消${reason ? `：${reason}` : ''}]\n`, { channel: 'log' })
          } catch { /* optional */ }
          if (!controller.signal.aborted) controller.abort()
        },
      }
    },
  }

  let jobId
  try {
    jobId = jobs.start(spec)
  } catch (error) {
    await cleanup()
    throw error
  }
  return { jobId }
}

export function pythonExecTool(config = {}, jobs = undefined) {
  return {
    name: 'python',
    description:
      '运行 Python（UTF-8，无 shell 引号层；本机 Python 已带 numpy/pandas/python-docx/python-pptx/openpyxl/Pillow/lxml/XlsxWriter 等）。长任务加 background:true 走后台 job，完成自动通知；不要在代码里 sleep 轮询进度或日志。读/搜本地文本优先 read/grep/glob。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['code'],
      properties: {
        code: { type: 'string', description: 'Python 源码。' },
        cwd: { type: 'string', description: '工作目录（相对会话 cwd）；缺省会话 cwd。' },
        background: { type: 'boolean', description: '长任务设为 true：立即返回 job id，完成后通知。' },
      },
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        if (args?.background === true && value !== null && typeof value === 'object' && value.background === true && typeof value.job_id === 'string') {
          return [{
            type: 'text',
            text: `后台任务 ${value.job_id}`,
          }]
        }
        return present(value)
      },
    },
    async execute(args, exec) {
      if (args?.background === true) {
        const out = await runBackground(args, exec, config, jobs)
        if (out?.jobId !== undefined) {
          return { ok: true, background: true, job_id: out.jobId }
        }
        return out
      }
      return runSync(args, exec, config)
    },
  }
}

export function apply(ctx, config = {}) {
  return ctx.effect(() => ctx.tools.register(pythonExecTool(config, ctx.get?.('jobs') ?? ctx.jobs)), 'python-exec tool')
}
