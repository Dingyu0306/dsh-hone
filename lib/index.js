/**
 * dsh-hone — maturation-layer plugin for DeepSeek Harness.
 *
 * Between conversation and mature system: distilled fragments mature into
 * judgments and rules; curated judgments stay injected while product facts
 * remain queryable on demand. The program owns every hand-off; the human only
 * confirms.
 *
 * Seams: `tools` + `systemPrompt` for the read/write surface, native
 * `agent.inject` for notices, optional `userQuestions` for deferred key-memory
 * confirmation at turn end. No custom session event, no polling, no parallel
 * nudge store.
 *
 * @module dsh-hone
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { clip, MemoryStore } from './store.js'
import { getLocale, t } from './i18n.js'
import { FragmentPool } from './fragments.js'
import { FailureStore } from './failures.js'
import { ScriptStore } from './scripts.js'
import { PwshStore } from './pwsh.js'
import { WorkStore } from './work.js'
import { ToolUsageStore } from './tool-usage.js'
import { extractPythonWork } from './pywork.js'
import { createFeedbackService, FeedbackStore } from './feedback.js'
import { classifyUserText, SignalStore } from './signals.js'
import { extractCompactionMemory } from './compact-memory.js'
import { ShapeUsageStore } from './shape-usage.js'
import { pythonExecTool } from './python-exec.js'
import { renderSnapshot } from './snapshot.js'
import { memoryTool } from './tool.js'
import { DEFAULTS, resolveConfig } from './config.js'
import {
  ATTENTION_KEYS, COVERAGE_KEYS, MEMORY_KEYS, collectConditions, conditionScope, isSubagent,
  renderAttention,
} from './attention.js'
import { createNotice } from './notice.js'
import { listArtifacts } from './artifacts.js'
import { PendingKeyQueue, flushPendingKeys } from './keyconfirm.js'

export const name = 'dsh-hone'
export const inject = ['tools', 'systemPrompt', 'jobs']
export { DEFAULTS }

const HINT_WINDOW_MS = 5 * 60 * 1000
const FAILURE_HINT_REPEATS = 2
const PROTOCOL_SECTION_ORDER = 9500

function isUnderDir(dir, file) {
  try {
    const rel = relative(resolve(String(dir)), resolve(String(file)))
    return rel !== '' && !isAbsolute(rel) && !rel.startsWith('..')
  } catch {
    return false
  }
}

/**
 * 0.4 的许多工具把失败放在成功协议的 value 里：pwsh 的非零退出码/超时、
 * python 的 ok:false 或 exit_code、memory 自己返回的 ok:false。
 * 只看结构化字段，不从普通输出文字里猜。wait_agent 的 timedOut 是正常返回，
 * 所以只有带 stdout/stderr 的命令结果才把 timedOut 认成失败。
 */
function softFailureOf(result) {
  const value = result?.value
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const hasExit = Object.prototype.hasOwnProperty.call(value, 'exitCode')
    || Object.prototype.hasOwnProperty.call(value, 'exit_code')
  const exitCode = hasExit ? (value.exitCode ?? value.exit_code) : undefined
  const timedOut = (value.timedOut === true || value.timed_out === true)
    && (value.stdout !== undefined || value.stderr !== undefined)
  const aborted = value.aborted === true
  const failedValue = value.ok === false || value.success === false || value.failed === true
    || value.isError === true || value.status === 'failed' || value.status === 'error'
  const exitFailed = hasExit && (exitCode === null || (typeof exitCode === 'number' && exitCode !== 0))
  if (!failedValue && !exitFailed && !timedOut && !aborted) return null

  const lastLine = (raw) => {
    if (raw === null || raw === undefined) return ''
    const text = typeof raw === 'string' ? raw : typeof raw?.text === 'string' ? raw.text : ''
    const lines = text.split(/\r?\n/).map((part) => part.trim()).filter((part) => part !== '')
    return lines.length === 0 ? '' : lines[lines.length - 1]
  }
  const message = [value.error, value.message, value.stderr, value.stdout]
    .map(lastLine).find((part) => part !== '') ?? ''

  let code = ''
  const declared = value.code ?? value.errorCode
  if (typeof declared === 'string' && declared.trim() !== '') code = declared.trim()
  else if (aborted) code = 'ABORTED'
  else if (timedOut) code = 'TIMEOUT'
  else if (typeof exitCode === 'number' && exitCode !== 0) code = `EXIT_${exitCode}`
  else if (failedValue) code = message || 'VALUE_FAILED'
  else code = 'EXIT_NULL'
  return { code: clip(code, 40), message: clip(message, 200) }
}

/**
 * Plugin entry. Registers the snapshot context, the memory tool, and the
 * ledger/attention listeners; every registration goes through ctx.effect so
 * unloading releases it.
 * @param {object} ctx - cordis context (tools + systemPrompt injected).
 * @param {object} config - raw plugin config.
 */
export function apply(ctx, config) {
  const cfg = resolveConfig(config)
  const store = new MemoryStore(cfg.memoryDir)
  const pool = new FragmentPool(join(cfg.memoryDir, 'FRAGMENTS.jsonl'))
  const failures = new FailureStore(cfg.memoryDir)
  const scripts = new ScriptStore(cfg.memoryDir, { retentionDays: cfg.shapeRetentionDays })
  const pwsh = new PwshStore(cfg.memoryDir, { retentionDays: cfg.shapeRetentionDays })
  const work = new WorkStore(cfg.memoryDir)
  const toolUsage = new ToolUsageStore(cfg.memoryDir)
  const keyQueue = new PendingKeyQueue()
  const feedback = createFeedbackService({
    store: new FeedbackStore(join(cfg.memoryDir, 'FEEDBACK.jsonl')),
    getController: () => (typeof ctx.get === 'function' ? ctx.get('sessionController') : undefined),
  })
  const signals = new SignalStore(cfg.memoryDir)
  const shapeUsage = new ShapeUsageStore(cfg.memoryDir)

  // 1. Snapshot injection: only the long-lived tracks (state, not to-dos).
  ctx.effect(() => {
    try {
      return ctx.systemPrompt.context({
        name: 'hone:snapshot',
        order: cfg.snapshotOrder,
        text: (context) => renderSnapshot(cfg, { store }, context?.agent),
      })
    } catch (error) {
      // Idempotent guard: duplicate registration on the same layer is skipped
      // (DSH reports "already registered"); anything else rethrows.
      if (error instanceof Error && error.message.includes('already registered')) {
        console.warn('[dsh-hone] hone:snapshot already registered, skipping duplicate')
        return () => {}
      }
      throw error
    }
  }, 'dsh-hone: snapshot')

  // 1.5 Cross-tool protocol. Per DSH Core Guideline P.1, a rule spanning
  // dsh-hone notices, memory, and ask_user belongs in a harness-owned system
  // prompt section, not in the memory tool's schema description. The memory
  // tool itself owns only how to call it (description + parameter rules).
  ctx.effect(() => {
    const prompt = ctx.systemPrompt
    if (typeof prompt?.section !== 'function') return () => {}
    try {
      return prompt.section({
        name: 'hone:protocol',
        order: PROTOCOL_SECTION_ORDER,
        text: (context) => (isSubagent(context?.agent) ? '' : t('protocol.text')),
      })
    } catch (error) {
      if (error instanceof Error && error.message.includes('already registered')) {
        console.warn('[dsh-hone] hone:protocol already registered, skipping duplicate')
        return () => {}
      }
      throw error
    }
  }, 'dsh-hone: protocol')

  // 2. The memory tool (recall / remember / forget in one flat surface).
  //    `userQuestions` is read lazily so a profile without the service still
  //    loads; key writes then fail with a clear business error.
  const liveToolNames = (agent) => {
    if (!agent) return []
    try {
      const tools = ctx.tools.getAll?.(agent) ?? []
      return tools.map((tool) => String(tool?.name ?? '').trim()).filter((name) => name !== '')
    } catch {
      return []
    }
  }
  const userQuestions = () => (typeof ctx.get === 'function' ? ctx.get('userQuestions') : undefined)
  ctx.effect(
    () => ctx.tools.register(memoryTool(cfg, {
      store, pool, failures, scripts, pwsh, work, toolUsage, userQuestions, artifacts: listArtifacts, keyQueue, feedback, signals,
      mountedTools: liveToolNames,
    })),
    'dsh-hone: memory tool',
  )

  // 2.1 Generic Python execution lives beside the memory tool instead of a
  //     separate bundle: a tool registration is all this capability needs.
  ctx.effect(
    () => ctx.tools.register(pythonExecTool({}, ctx.jobs)),
    'dsh-hone: python',
  )

  // 2.5 Deferred key-memory confirmation. The tool only queues; the ask runs
  //     once the turn's reply has been delivered, so it never blocks work.
  ctx.effect(() => {
    const onTurnStopping = async (payload) => {
      const agent = payload?.agent
      if (!agent || isSubagent(agent)) return
      const uq = userQuestions()
      if (!uq || typeof uq.ask !== 'function') return
      try {
        await flushPendingKeys({
          queue: keyQueue,
          store,
          userQuestions: uq,
          agent,
          signal: payload?.signal,
          notify: (target, text, summary) => target.inject(createNotice(text, summary)),
        })
      } catch (error) {
        console.warn('[dsh-hone] key confirmation skipped:', error?.message ?? error)
      }
    }
    const off = ctx.on('agent/turn-stopping', onTurnStopping)
    return () => { off?.() }
  }, 'dsh-hone: deferred key confirmation')

  // 3. Ledgers + native attention notices.
  //    - tools/result records every call (failures, scripts, pwsh shapes, py work)
  //    - agent/created delivers pre-existing backlog once per scope
  //    - a condition notifies once per scoped view, clears when resolved, can re-fire.
  //    - a shared condition is claimed by one agent, not re-notified per session.
  ctx.effect(() => {
    const locale = getLocale()
    const claims = new Map() // scope + condition signature → { agent, scope, key }
    const recentFailures = new WeakMap() // Agent → Map<tool, Map<code, timestamps>>
    const lastScriptWrite = new WeakMap() // Agent → { path, at }
    const cwdOf = (agent) => agent?.session?.header?.cwd
    const claimSig = (scope, key) => `${scope}\u0000${key}`
    const claimsFile = join(cfg.memoryDir, 'ATTENTION_CLAIMS.json')
    const ownerOf = (agent) => {
      const id = agent?.id ?? agent?.session?.header?.id
      return typeof id === 'string' && id !== '' ? id : undefined
    }
    // A claim survives hot reload (same live agent) so unchanged over-limit
    // conditions do not re-notify; claims owned by dead sessions are dropped
    // so a fresh process/session still gets its one notice.
    const loadClaims = () => {
      let data
      try {
        data = JSON.parse(readFileSync(claimsFile, 'utf8'))
      } catch {
        return
      }
      const rows = Array.isArray(data?.claims) ? data.claims : []
      if (rows.length === 0) return
      const liveOwners = new Set()
      let canCheckLive = false
      try {
        if (typeof ctx.agents?.list === 'function') {
          canCheckLive = true
          for (const live of ctx.agents.list() ?? []) {
            const owner = ownerOf(live)
            if (owner !== undefined) liveOwners.add(owner)
            const sessionId = live?.session?.header?.id
            if (typeof sessionId === 'string' && sessionId !== '') liveOwners.add(sessionId)
          }
        }
      } catch {
        /* live-roster check is optional; keep persisted claims when unavailable */
      }
      let dropped = false
      for (const row of rows) {
        if (typeof row?.sig !== 'string' || typeof row?.scope !== 'string' || typeof row?.key !== 'string') continue
        const owner = typeof row.owner === 'string' && row.owner !== '' ? row.owner : undefined
        if (canCheckLive && owner !== undefined && !liveOwners.has(owner)) {
          dropped = true
          continue
        }
        claims.set(row.sig, { agent: null, scope: row.scope, key: row.key, owner })
      }
      if (dropped) saveClaims()
    }
    const saveClaims = () => {
      try {
        mkdirSync(cfg.memoryDir, { recursive: true })
        const rows = [...claims].map(([sig, claim]) => ({
          sig, scope: claim.scope, key: claim.key,
          ...(claim.owner === undefined ? {} : { owner: claim.owner }),
        }))
        const tmp = `${claimsFile}.tmp.${process.pid}`
        writeFileSync(tmp, JSON.stringify({ claims: rows }, null, 2) + '\n')
        renameSync(tmp, claimsFile)
      } catch (error) {
        console.warn('[dsh-hone] attention claims save skipped:', error?.message ?? error)
      }
    }
    loadClaims()

    const failureHistoryFor = (agent) => {
      let map = recentFailures.get(agent)
      if (map === undefined) {
        map = new Map()
        recentFailures.set(agent, map)
      }
      return map
    }

    const noteFailureForHint = (agent, tool, code, now) => {
      const byTool = failureHistoryFor(agent)
      let byCode = byTool.get(tool)
      if (byCode === undefined) {
        byCode = new Map()
        byTool.set(tool, byCode)
      }
      const recent = (byCode.get(code) ?? []).filter((at) => now - at <= HINT_WINDOW_MS)
      recent.push(now)
      byCode.set(code, recent)
    }

    const takeFailureHint = (agent, tool, now) => {
      const byTool = recentFailures.get(agent)
      const byCode = byTool?.get(tool)
      if (byCode === undefined) return null
      let winner = null
      for (const [code, times] of byCode) {
        const recent = times.filter((at) => now - at <= HINT_WINDOW_MS)
        if (recent.length === 0) byCode.delete(code)
        else if (recent.length >= FAILURE_HINT_REPEATS
          && (winner === null || recent.length > winner.count)) {
          winner = { code, count: recent.length }
        }
      }
      if (winner === null) return null
      byTool.delete(tool)
      return winner
    }

    /**
     * Deliver one notice for freshly-triggered conditions and/or event hints.
     * Only conditions in `scopeKeys` can be cleared; conditions outside the
     * evaluated scope keep their claims. A claim covers one data view: two
     * sessions sharing the same view do not both get the same trigger.
     */
    const deliver = (agent, conditions, scopeKeys, hints) => {
      if (!agent || typeof agent.inject !== 'function' || isSubagent(agent)) return
      const active = new Set()
      for (const condition of conditions) {
        const scope = condition.scope ?? conditionScope(agent, condition.key, cfg)
        if (scope !== undefined) active.add(claimSig(scope, condition.key))
      }
      let cleared = false
      for (const key of scopeKeys) {
        const scope = conditionScope(agent, key, cfg)
        if (scope === undefined) continue
        for (const [sig, claim] of claims) {
          if (claim.scope !== scope) continue
          const covered = key === 'work'
            ? claim.key === 'work' || claim.key.startsWith('work:')
            : claim.key === key
          if (covered && !active.has(sig)) {
            claims.delete(sig)
            cleared = true
          }
        }
      }

      const fresh = []
      for (const condition of conditions) {
        const scope = condition.scope ?? conditionScope(agent, condition.key, cfg)
        if (scope === undefined) continue
        const sig = claimSig(scope, condition.key)
        if (!claims.has(sig)) fresh.push({ condition, scope, sig })
      }
      if (fresh.length === 0 && hints.length === 0) {
        if (cleared) saveClaims()
        return
      }

      const rendered = renderAttention({ conditions: fresh.map(({ condition }) => condition), hints, locale })
      if (rendered === null) {
        if (cleared) saveClaims()
        return
      }
      try {
        agent.inject(createNotice(rendered.text, rendered.summary))
      } catch (error) {
        // A disposed agent cannot receive the notice; do not mark it delivered.
        console.warn('[dsh-hone] notice skipped:', error?.message ?? error)
        return
      }
      for (const { condition, scope, sig } of fresh) {
        claims.set(sig, { agent, scope, key: condition.key, owner: ownerOf(agent) })
      }
      if (fresh.length > 0 || cleared) saveClaims()
    }

    const evaluate = (agent, scopeKeys, hints = []) => {
      const scope = [...new Set(scopeKeys)]
      if (scope.length === 0 && hints.length === 0) return
      const conditions = scope.length > 0
        ? collectConditions({
          config: cfg, store, pool, failures, scripts, pwsh, work, toolUsage, shapeUsage, agent,
          mountedTools: liveToolNames(agent), keys: scope,
        })
        : []
      deliver(agent, conditions, scope, hints)
    }

    // Observe only the evaluated agent's live roster. Unioning all live agents
    // (or trusting the persisted global `available` flag) leaks tools from
    // other presets/cwds into this session's low-use candidates.
    const observeRegistered = (agent) => {
      if (!agent) return
      try {
        const names = liveToolNames(agent)
        if (names.length > 0) toolUsage.observe(names)
      } catch (error) {
        console.warn('[dsh-hone] tool roster skipped:', error?.message ?? error)
      }
    }

    const onResult = (exec, result) => {
      try {
        const agent = exec?.agent
        const toolName = String(exec?.name ?? '').toLowerCase()
        const args = exec?.arguments ?? {}
        const cwd = cwdOf(agent)
        const failed = result?.isError === true
        const aborted = exec?.signal?.aborted === true
        const soft = failed ? null : softFailureOf(result)
        const failure = failed || soft !== null
        const isPwsh = toolName === 'pwsh' || toolName === 'powershell'
        const isPythonExec = toolName === 'python'
        const command = isPwsh ? String(args.command ?? '') : ''
        const hints = []
        const scope = []

        observeRegistered(agent)

        // (0) 使用次数：每次工具结果累计一次，用于把常驻 schema 成本与真实使用量对上。
        //     只是按需查询的账本，不进快照、不发提醒，也不改变工具执行。
        const usedTool = String(exec?.name ?? '').trim()
        if (usedTool !== '') {
          toolUsage.record({
            tool: usedTool,
            outcome: aborted ? 'aborted' : failure ? 'failed' : 'ok',
          })
        }

        // (a) 失败账本：按 (tool, code) 聚合。
        //     协议级 isError 和 value 里的软失败（exitCode/ok:false/timedOut）都算。
        if (failure) {
          const tool = String(exec?.name ?? '').trim()
          if (tool) {
            const code = failed
              ? (String(result?.error?.info?.code ?? '').trim()
                || clip(result?.error?.message ?? '', 40)
                || 'UNKNOWN')
              : soft.code
            const message = failed ? result?.error?.message : soft.message
            let failureScope = 'global'
            try {
              if (ctx.tools.get(tool) === undefined) failureScope = 'project'
            } catch {
              // 解析不到就按全局记，宁可统计过宽也不丢样本。
            }
            failures.record({ tool, code, message, params: args, scope: failureScope, cwd })
            if (agent && !aborted) noteFailureForHint(agent, toolName, code, Date.now())
          }
        }

        // (b) 写 .py 只为事件提示留坐标；真正入账要等它被 python 跑过。
        if (!failed && exec?.name === 'write') {
          const filePath = args.file_path
          if (filePath && String(filePath).endsWith('.py')) {
            if (agent) lastScriptWrite.set(agent, { path: String(filePath), at: Date.now() })
          }
        }

        // (c) 手写 py 场景（.py 运行 / inline 代码）单独进 scripts 账本；
        //     同一操作不再重复进 pwsh 账本，也避开 `python -c ""` 的假聚合。
        if (!failed && !aborted && isPwsh && command !== '') {
          const pyWork = extractPythonWork(command, cwd)
          if (pyWork.scripts.length === 0 && pyWork.inline.length === 0) {
            pwsh.record({ command, cwd })
            shapeUsage.bump('pwsh')
          }
          for (const scriptPath of pyWork.scripts) {
            scripts.recordRun({ path: scriptPath, cwd, command })
            shapeUsage.bump('py')
          }
          for (const code of pyWork.inline) {
            scripts.recordInline({ code, cwd, command })
            shapeUsage.bump('py')
          }
        }

        // (c2) python is a first-class handwritten-Python surface too:
        // code → inline fingerprint; file → the same script-path ledger row
        // that a pwsh `python script.py` call would produce. Only completed
        // runs count (a rejected args shape / non-zero Python exit is not work).
        if (!failed && !aborted && isPythonExec && result?.value?.ok !== false) {
          const runCwd = args.cwd ? resolve(cwd ?? process.cwd(), String(args.cwd)) : (cwd ?? process.cwd())
          const file = String(args.file ?? '').trim()
          if (file !== '') {
            scripts.recordRun({ path: resolve(runCwd, file), cwd: runCwd, command: `python file:${file}` })
            shapeUsage.bump('py')
          } else {
            const code = String(args.code ?? '')
            if (code.trim() !== '') {
              scripts.recordInline({ code, cwd: runCwd, command: 'python' })
              shapeUsage.bump('py')
            }
          }
        }

        // (d) 事件提示：程序看见「刚做对了一件事」，当场推一条，不等收尾。
        if (!failure && !aborted && agent && !isSubagent(agent)) {
          if (takeFailureHint(agent, toolName, Date.now()) !== null) {
            hints.push(t('attention.hintFixed', { tool: toolName }, locale))
          }

          const script = lastScriptWrite.get(agent)
          const ranJustWritten = script !== undefined && (
            (isPwsh && command.includes(basename(script.path)))
            || (isPythonExec && String(args.file ?? '').includes(basename(script.path)))
          )
          if (ranJustWritten) {
            if (Date.now() - script.at <= HINT_WINDOW_MS) {
              hints.push(t('attention.hintScriptRan', { name: basename(script.path) }, locale))
              lastScriptWrite.delete(agent)
            }
          }

          if (exec?.name === 'write' || exec?.name === 'edit') {
            const filePath = String(args.file_path ?? '')
            if (/SKILL\.md$/i.test(filePath)) {
              hints.push(t('attention.hintSkillWritten', { name: basename(dirname(filePath)) }, locale))
            }
          }

        }

        // (e) 该次调用可能改变哪些条件：只算相关的那一组，大账本不每次全扫。
        if (toolName === 'memory') {
          scope.push(...MEMORY_KEYS)
          const action = String(args.action ?? '')
          const target = String(args.target ?? '')
          if (action === 'forget' && ['scripts', 'pwsh'].includes(target)) scope.push('work')
        } else if (isPwsh || isPythonExec) {
          scope.push(...COVERAGE_KEYS)
        } else if (exec?.name === 'write' || exec?.name === 'edit') {
          // The model may edit the memory files directly; re-evaluate tracks so
          // the condition state stays honest.
          if (args.file_path && isUnderDir(cfg.memoryDir, args.file_path)) scope.push(...ATTENTION_KEYS)
        }
        if (failure) scope.push('failures')
        scope.push('toolUsage', 'fragments')

        evaluate(agent, scope, hints)
      } catch (error) {
        console.warn('[dsh-hone] ledger skipped one record:', error?.message ?? error)
      }
    }

    const onCreated = (payload) => {
      const agent = payload?.agent
      if (!agent) return
      observeRegistered(agent)
      if (isSubagent(agent)) return
      try {
        // 预算是程序自己的工作；只清没跑过的幽灵行，跑过的脚本是证据。
        pwsh.trim()
        scripts.trim()
        scripts.pruneMissing()
        evaluate(agent, ATTENTION_KEYS, [])
      } catch (error) {
        console.warn('[dsh-hone] startup attention skipped:', error?.message ?? error)
      }
      void pruneSessionMemories()
    }

    let prunedSessions = false
    const pruneSessionMemories = async () => {
      if (prunedSessions) return
      prunedSessions = true
      try {
        const persistence = typeof ctx.get === 'function' ? ctx.get('sessionPersistence') : undefined
        if (!persistence || typeof persistence.list !== 'function') {
          prunedSessions = false
          return
        }
        const snapshots = await persistence.list()
        const known = new Set()
        for (const snapshot of snapshots ?? []) {
          const id = snapshot?.header?.id
          if (typeof id === 'string' && id !== '') known.add(id)
        }
        try {
          const agents = typeof ctx.get === 'function' ? ctx.get('agents') : undefined
          for (const live of agents?.list?.() ?? []) known.add(live.id)
        } catch {
          /* live agent lookup is optional; persistence ids are enough */
        }
        store.pruneSessions(known)
      } catch {
        prunedSessions = false
      }
    }

    const offResult = ctx.on('tools/result', onResult)
    const offCreated = ctx.on('agent/created', onCreated)
    const offDisposed = ctx.on('agent/disposed', (payload) => {
      const agent = payload?.agent
      if (!agent) return
      const owner = ownerOf(agent)
      let changed = false
      for (const [sig, claim] of claims) {
        if (claim.agent === agent || (claim.agent === null && owner !== undefined && claim.owner === owner)) {
          claims.delete(sig)
          changed = true
        }
      }
      if (changed) saveClaims()
    })
    observeRegistered()
    return () => {
      offResult?.()
      offCreated?.()
      offDisposed?.()
    }
  }, 'dsh-hone: ledgers & attention')
  // 4. Signal hooks: program-collected high-signal moments + one-line nudges.
  //    - compaction/summary + compaction/end → 摘要摘录进 SIGNALS.jsonl，并提醒把教训记成碎片
  //    - turn/end aborted|interrupted → 被打断
  //    - feedback/message-put rating → 被认可 / 被骂（显式评价）
  //    - user/message with source.kind=user → 聊天里的认可 / 否定（保守关键词判定）
  //    agent.inject() does not wake an idle driver, so a nudge waits for the next real turn.
  ctx.effect(() => {
    const locale = getLocale()
    const pendingCompaction = new Map() // sessionId → { tokens }
    const liveAgentOf = (session) => {
      try { return ctx.get?.('agents')?.get?.(session?.header?.id) } catch { return undefined }
    }
    const isSubSession = (session) => {
      const header = session?.header
      return header?.origin === 'subagent' || Number(header?.delegationDepth ?? 0) > 0
    }
    const nudge = (agent, key, params, summary) => {
      if (!agent || typeof agent.inject !== 'function' || isSubagent(agent)) return
      try {
        agent.inject(createNotice(t(key, params, locale), summary))
      } catch (error) {
        console.warn('[dsh-hone] signal nudge skipped:', error?.message ?? error)
      }
    }
    const textOf = (blocks) => (Array.isArray(blocks) ? blocks : [])
      .map((block) => (block !== null && typeof block === 'object' && block.type === 'text' ? String(block.text ?? '') : ''))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
    const reasonLabel = (reason) => ({
      'no-llm': '没有可用的 LLM 服务',
      'short-summary': '摘要不足 80 字',
      'missing-route': '缺 provider/model',
      'no-pool': '碎片池不可用',
      'no-summary': '没有捕获到摘要',
      'no-valid-candidates': '候选项校验后为空',
      'all-duplicates-or-skipped': '候选均已存在或被跳过',
    }[reason] ?? reason)
    const recordExtract = (sessionId, cwd, model, outcome) => {
      const who = model === '' ? '' : `模型 ${model} · `
      let note
      if (outcome.status === 'written') {
        note = `${who}写入 碎片 ${outcome.fragments} / facts ${outcome.facts}${outcome.skipped > 0 ? `，跳过 ${outcome.skipped}` : ''}`
      } else if (outcome.status === 'none') {
        note = `${who}返回 ${outcome.raw === '' ? '空（None）' : outcome.raw.slice(0, 60)} → 自动丢弃，未写入`
      } else if (outcome.status === 'unparsed') {
        note = `${who}返回无法解析 → 自动丢弃，未写入`
      } else if (outcome.status === 'error') {
        note = `${who}提炼调用失败：${outcome.reason}`
      } else {
        note = `${who}未写入（${reasonLabel(outcome.reason) || '跳过'}${outcome.skipped > 0 ? `，跳过 ${outcome.skipped}` : ''}）`
      }
      signals.record({
        kind: 'compact-extract', session: sessionId, cwd, detail: outcome.status, note,
        excerpt: outcome.raw !== '' ? outcome.raw : outcome.reason,
      })
    }

    const onSessionEvent = (session, event) => {
      try {
        if (event === null || typeof event !== 'object' || typeof event.type !== 'string') return
        if (isSubSession(session)) return
        const header = session?.header ?? {}
        const sessionId = String(header.id ?? '')
        const cwd = String(header.cwd ?? '')
        const type = event.type
        const data = event.data ?? {}

        if (type === 'compaction/summary') {
          const text = textOf(data.summary)
          const rawTokens = Number(data.shadowedTokenCount)
          const tokens = Number.isFinite(rawTokens) ? rawTokens : 0
          pendingCompaction.set(sessionId, {
            tokens, summary: text, provider: String(data.provider ?? ''), model: String(data.model ?? ''),
          })
          signals.record({
            kind: 'compact', session: sessionId, cwd,
            detail: String(data.model ?? ''),
            note: `压缩 ${tokens > 0 ? Math.round(tokens / 1000) : '?'}k tok → 摘要 ${text.length} 字`,
            excerpt: text,
            tokens,
          })
          return
        }
        if (type === 'compaction/end') {
          const info = pendingCompaction.get(sessionId)
          pendingCompaction.delete(sessionId)
          if (typeof data.error === 'string' && data.error !== '') return
          const tokens = info?.tokens ?? 0
          const label = tokens > 0 ? `${Math.max(1, Math.round(tokens / 1000))}k` : '?'
          nudge(liveAgentOf(session), 'hook.compactNudge', { tokens: label }, '上下文压缩：记可复用的教训')
          // 用刚写摘要的同一个 provider/model，再跑一次很小的「提炼」调用：
          // 从 checkpoint 里挑出值得长期记的碎片/facts 直接写入 memory，agent 无感。
          if (cfg.compactionExtract !== false) {
            if (info === undefined || info.summary === '') {
              recordExtract(sessionId, cwd, info?.model ?? '', { status: 'skipped', reason: 'no-summary', raw: '', fragments: 0, facts: 0, skipped: 0 })
            } else {
              let llm
              try { llm = typeof ctx.get === 'function' ? ctx.get('llm') : undefined } catch { llm = undefined }
              if (llm && typeof llm.stream === 'function') {
                void extractCompactionMemory({
                  llm,
                  summary: info.summary,
                  provider: info.provider,
                  model: info.model,
                  sessionId,
                  cwd,
                  pool,
                  store,
                  agent: liveAgentOf(session),
                  ttlDays: cfg.fragmentTtlDays,
                }).then((outcome) => {
                  try { recordExtract(sessionId, cwd, info.model, outcome) } catch (error) {
                    console.warn('[dsh-hone] compact-extract signal skipped:', error?.message ?? error)
                  }
                }).catch((error) => {
                  try {
                    recordExtract(sessionId, cwd, info.model, {
                      status: 'error', reason: String(error?.message ?? error), raw: '', fragments: 0, facts: 0, skipped: 0,
                    })
                  } catch (recordError) {
                    console.warn('[dsh-hone] compact-extract signal skipped:', recordError?.message ?? recordError)
                  }
                })
              } else {
                recordExtract(sessionId, cwd, info.model, { status: 'skipped', reason: 'no-llm', raw: '', fragments: 0, facts: 0, skipped: 0 })
              }
            }
          }
          return
        }
        if (type === 'turn/end') {
          const kind = String(data.reason?.kind ?? '')
          if (kind !== 'aborted' && kind !== 'interrupted') return
          const turn = String(data.turn ?? '?')
          signals.record({ kind: 'interrupted', session: sessionId, cwd, detail: `turn ${turn}`, note: `用户中断（${kind}）` })
          nudge(liveAgentOf(session), 'hook.interruptNudge', { turn }, '上一回合被中断')
          return
        }
        if (type === 'feedback/message-put') {
          const item = data.item ?? {}
          const rating = String(item.rating ?? '')
          if (rating !== 'positive' && rating !== 'negative') return
          const excerpt = String(item.note ?? '').replace(/\s+/g, ' ').trim()
          const kind = rating === 'positive' ? 'praised' : 'scolded'
          signals.record({ kind, session: sessionId, cwd, detail: String(item.category ?? 'feedback'), excerpt })
          nudge(liveAgentOf(session), kind === 'scolded' ? 'hook.scoldNudge' : 'hook.praiseNudge',
            { excerpt: excerpt === '' ? '（无备注）' : excerpt }, kind === 'scolded' ? '用户否定/纠正' : '用户认可')
          return
        }
        if (type === 'user/message') {
          if (data.source?.kind !== 'user') return
          const text = textOf(data.content)
          const verdict = classifyUserText(text)
          if (verdict === null) return
          const excerpt = text.length <= 80 ? text : `${text.slice(0, 80)}…`
          signals.record({
            kind: verdict.kind, session: sessionId, cwd, detail: verdict.match,
            note: verdict.kind === 'scolded' ? '用户否定/纠正' : '用户认可', excerpt,
          })
          nudge(liveAgentOf(session),
            verdict.kind === 'scolded' ? 'hook.scoldNudge' : 'hook.praiseNudge',
            { excerpt }, verdict.kind === 'scolded' ? '用户否定/纠正' : '用户认可')
        }
      } catch (error) {
        console.warn('[dsh-hone] signal hook skipped one event:', error?.message ?? error)
      }
    }

    const off = ctx.on('session/event', onSessionEvent)
    return () => { off?.() }
  }, 'dsh-hone: signal hooks')
}
