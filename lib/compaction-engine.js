/**
 * dsh-hone/compaction — memory-aware compaction backend.
 *
 * 261228: replaces the sidecar "extract after compaction/end with a second LLM
 * call" path. One compaction request now produces both the handoff summary and
 * an optional <memory-write> block. The plugin parses the memory block out,
 * stores the summary without it, and commits memory only after compaction/end
 * succeeds. Recent context stays program-controlled by BasicCompactionEngine's
 * retainTail/quote settings.
 */

import path from 'node:path'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { MemoryStore } from './store.js'
import { FragmentPool } from './fragments.js'

// Import the packages of the *running* DSH (inside app.asar in Desktop).
// A bare import from the profile can resolve an older launcher-side DSH copy.
// DSH_INSTALL_DIR is only handed to shell tools, not set in the host's process.env,
// so fall back to the host entry script argv, which lives in the running runtime's node_modules.
function runtimeAnchor() {
  if (process.env.DSH_INSTALL_DIR) return path.join(process.env.DSH_INSTALL_DIR, 'package.json')
  for (const arg of process.argv) {
    if (typeof arg !== 'string') continue
    if (/[\\/]node_modules[\\/]@deepseek-ai[\\/]/.test(arg)) return arg
    if (/[\\/]@deepseek-ai$/.test(arg)) return path.join(arg, 'dsh', 'package.json')
  }
  return null
}
const RUNTIME_ANCHOR = runtimeAnchor()

async function loadRuntimePackage(pkg) {
  if (RUNTIME_ANCHOR !== null) {
    try {
      const resolved = createRequire(RUNTIME_ANCHOR).resolve(`@deepseek-ai/${pkg}`)
      return await import(pathToFileURL(resolved).href)
    } catch { /* standalone tests may not provide an asar filesystem */ }
  }
  return import(`@deepseek-ai/${pkg}`)
}

const { BasicCompactionEngine } = await loadRuntimePackage('dsh-compaction-basic')
const { BlockAssembler, LlmError } = await loadRuntimePackage('dsh-llm')

const MAX_FRAGMENTS = 2
const MAX_FACTS = 2
const MEMORY_BLOCK = /<memory-write>([\s\S]*?)<\/memory-write>/gi

function fragmentKey(entry) {
  const parts = [entry?.background, entry?.conclusion, entry?.experience]
  if (parts.some((part) => typeof part !== 'string' || part.trim() === '')) return ''
  return parts.map((part) => part.trim().toLowerCase().replace(/\s+/g, ' ')).join('\u0001')
}

export const COMPACTION_INSTRUCTION = [
  'You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.',
  '',
  'Include:',
  '- Current progress and key decisions made',
  '- Important context, constraints, or user preferences',
  '- What remains to be done (clear next steps)',
  '- Any critical data, examples, or references needed to continue',
  '',
  'Be concise, structured, and focused on helping the next LLM seamlessly continue the work. Keep the summary concise (roughly 1200-2000 Chinese characters or equivalent); do not restate recent messages verbatim because the program preserves a recent window separately.',
  '',
  '- Output only text: do not call any tool.',
  '- If the conversation contains an earlier <compacted-summary> block, preserve facts that are still true and merge newer information instead of copying it forward.',
  '',
  'After the handoff summary, append exactly one optional machine-readable memory block at the very end:',
  '<memory-write>',
  '{"fragments":[{"background":"...","conclusion":"...","experience":"..."}],"facts":[{"tag":"...","content":"..."}]}',
  '</memory-write>',
  '',
  'Memory rules:',
  '- fragments: only solved, transferable lessons; usually none, max 2. All three parts are required: background = what you were doing and what problem/constraint you hit; conclusion = the root cause and how the problem was solved (what changed/decided/verified); experience = the reusable criterion/practice and its boundary for next time. Keep each part to 1–2 sentences.',
  '- Do not put project progress, dates, version numbers, commits, people, raw logs, unresolved investigations, or session narration in fragments (facts may hold durable project state). Never invent details not in the conversation.',
  '- facts: durable project/product facts or user decisions worth quick recall; max 2. Use one sentence per fact.',
  '- Only include things that are durable and not already obvious in the codebase or docs; never copy tool logs, transient status, or session narration.',
  '- If nothing is worth remembering, write {"fragments":[],"facts":[]}; no Markdown fences around the memory block.',
].join('\n')

function clipText(raw, max) {
  return String(raw ?? '').replace(/[\n\r\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
}

/** Parse and validate the optional memory block. Invalid block means no memory writes. */
export function parseMemoryWrite(rawBlock) {
  const empty = { fragments: [], facts: [] }
  if (typeof rawBlock !== 'string') return empty
  let body = rawBlock.trim()
  if (body === '') return empty
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(body)
  if (fence) body = fence[1].trim()
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start < 0 || end <= start) return empty
  let data
  try { data = JSON.parse(body.slice(start, end + 1)) } catch { return empty }
  if (data === null || typeof data !== 'object') return empty
  const fragments = []
  const seenFragments = new Set()
  for (const item of Array.isArray(data.fragments) ? data.fragments : []) {
    if (fragments.length >= MAX_FRAGMENTS) break
    const background = clipText(item?.background, 240)
    const conclusion = clipText(item?.conclusion, 240)
    const experience = clipText(item?.experience, 240)
    if (!background || !conclusion || !experience) continue
    const key = fragmentKey({ background, conclusion, experience })
    if (seenFragments.has(key)) continue
    seenFragments.add(key)
    fragments.push({ background, conclusion, experience })
  }
  const facts = []
  const seenFactTags = new Set()
  for (const item of Array.isArray(data.facts) ? data.facts : []) {
    if (facts.length >= MAX_FACTS) break
    const tag = clipText(item?.tag, 60).replace(/[\[\]]/g, '')
    const content = clipText(item?.content, 240)
    if (!tag || !content) continue
    const key = tag.toLowerCase()
    if (seenFactTags.has(key)) continue
    seenFactTags.add(key)
    facts.push({ tag, content })
  }
  return { fragments, facts }
}

/** Pull one memory block out of raw model text; returns clean summary text + candidates. */
export function splitSummaryAndMemory(rawText) {
  const raw = String(rawText ?? '')
  let memory = { fragments: [], facts: [] }
  const matches = [...raw.matchAll(MEMORY_BLOCK)]
  if (matches.length > 0) {
    const last = matches[matches.length - 1]
    memory = parseMemoryWrite(last[1])
  }
  let summary = raw.replace(MEMORY_BLOCK, '').trim()
  // Tolerate a model wrapping the summary in the frame tags itself.
  summary = summary.replace(/^<compacted-summary>\s*/i, '').replace(/\s*<\/compacted-summary>$/i, '').trim()
  return { summary, memory }
}

function routeFor(agent, config) {
  if (config.summarizationProvider && config.summarizationModel) {
    return { provider: config.summarizationProvider, model: config.summarizationModel }
  }
  const header = agent?.session?.requestHeader?.()
  const routed = header?.config
  if (routed && typeof routed.provider === 'string' && typeof routed.model === 'string') {
    return { provider: routed.provider, model: routed.model, reasoningEffort: routed.reasoningEffort }
  }
  const current = agent?.model?.current?.()
  if (current && typeof current.provider === 'string' && typeof current.model === 'string') {
    return { provider: current.provider, model: current.model, reasoningEffort: current.reasoningEffort }
  }
  throw new Error('dsh-hone/compaction: no provider/model available for summarization')
}

const BASE_CONFIG_KEYS = new Set([
  'thresholdRatio', 'headroomTokens', 'retainTail', 'retainRatio', 'retainTokens',
  'quoteRatio', 'quoteTokens', 'quoteBeforeSummary', 'includeFailedToolCalls',
  'summarizationProvider', 'summarizationModel', 'maxTokens', 'minSummaryTokens',
  'maxSummaryOmissions', 'summaryToolResultLimits', 'maxPressureFailures',
  'maxOverflowRetries', 'modelPolicies', 'auto',
])

export default class MemoryCompactionEngine extends BasicCompactionEngine {
  // Let the module own its config shape (extra memoryDir field); BasicCompactionEngine receives filtered keys.
  static Config = undefined

  constructor(ctx, config = {}) {
    const baseConfig = {}
    for (const key of Object.keys(config ?? {})) {
      if (BASE_CONFIG_KEYS.has(key)) baseConfig[key] = config[key]
    }
    super(ctx, baseConfig)
    const raw = config ?? {}
    const dshHome = process.env.DSH_HOME || path.join(homedir(), '.dsh')
    const memoryDir = typeof raw.memoryDir === 'string' && raw.memoryDir.trim() !== ''
      ? path.resolve(raw.memoryDir)
      : path.join(dshHome, 'hone')
    this.memoryDir = memoryDir
    this.memoryStore = new MemoryStore(memoryDir)
    this.fragmentPool = new FragmentPool(path.join(memoryDir, 'FRAGMENTS.jsonl'))
    this.pendingMemory = new Map()
    this.ctx.on('session/event', (session, event) => {
      if (event?.type !== 'compaction/end') return
      const id = session?.id ?? session?.header?.id
      if (!id || !this.pendingMemory.has(id)) return
      const pending = this.pendingMemory.get(id)
      this.pendingMemory.delete(id)
      if (typeof event.data?.error === 'string' && event.data.error !== '') return
      try { this.commitMemory(session, pending) } catch (error) {
        this.ctx.logger?.warn?.(`[dsh-hone/compaction] memory commit failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    })
  }

  async summarize(input, agent, signal) {
    const config = this.config
    const target = routeFor(agent, config)
    const routed = agent.session?.requestHeader?.()?.config
    const reasoningEffort = routed !== undefined
      && routed.provider === target.provider && routed.model === target.model
      ? routed.reasoningEffort
      : undefined
    const messages = [
      ...input.messages,
      { role: 'user', content: [{ type: 'text', text: COMPACTION_INSTRUCTION }] },
    ]
    const options = {
      provider: target.provider,
      model: target.model,
      messages,
      toolHistory: agent.session.toolHistory(),
      ...(input.tools === undefined ? {} : { tools: [...input.tools] }),
      maxTokens: config.maxTokens,
      ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
      sessionId: agent.session.id,
      purpose: 'compaction',
      ...(signal === undefined ? {} : { signal }),
    }
    const assembler = new BlockAssembler()
    for await (const chunk of this.ctx.llm.stream(options)) assembler.push(chunk)
    const finish = assembler.finish
    if (finish?.kind === 'error' || finish?.kind === 'aborted') throw LlmError.fromFailure(finish.failure)
    if (finish?.kind === 'max-tokens') {
      const error = new Error('dsh-hone/compaction: summarization truncated at the token cap')
      error.code = 'MAX_TOKENS'
      throw error
    }
    const rawText = assembler.blocks()
      .filter((block) => block?.type === 'text')
      .map((block) => block.text)
      .join('\n')
    if (rawText.trim() === '') throw new Error('dsh-hone/compaction: summarization produced no text')
    const { summary, memory } = splitSummaryAndMemory(rawText)
    if (summary === '') throw new Error('dsh-hone/compaction: summarization produced no summary text')
    const sessionId = agent.session.id
    this.pendingMemory.set(sessionId, {
      fragments: memory.fragments,
      facts: memory.facts,
      cwd: agent.session?.header?.cwd ?? null,
    })
    return {
      summary: [{ type: 'text', text: summary }],
      rawOutput: assembler.blocks(),
      llmStreamCall: true,
      provider: options.provider,
      model: options.model,
      maxTokens: options.maxTokens,
      ...(assembler.usage === undefined ? {} : { usage: assembler.usage }),
    }
  }

  commitMemory(session, pending) {
    const cwd = pending?.cwd ?? session?.header?.cwd ?? null
    const owner = { session: { id: session?.id ?? session?.header?.id ?? '', header: session?.header ?? { cwd } } }
    const existingFragments = new Set(
      (this.fragmentPool.read?.() ?? []).map((entry) => fragmentKey(entry)).filter(Boolean),
    )
    let fragmentsWritten = 0
    for (const fragment of pending?.fragments ?? []) {
      const key = fragmentKey(fragment)
      if (existingFragments.has(key)) continue
      try {
        const result = this.fragmentPool.append({
          background: fragment.background,
          conclusion: fragment.conclusion,
          experience: fragment.experience,
          cwd,
        })
        if (result?.ok === true) {
          fragmentsWritten += 1
          existingFragments.add(key)
        }
      } catch { /* skip invalid fragment */ }
    }
    let factsWritten = 0
    if (cwd) {
      const existingFacts = new Set()
      try {
        for (const entry of this.memoryStore.entriesOf('facts', owner)) {
          const m = /\[tag:([^\]]*)\]/.exec(String(entry))
          if (m) existingFacts.add(m[1].toLowerCase())
        }
      } catch { /* empty facts */ }
      for (const fact of pending?.facts ?? []) {
        const key = fact.tag.toLowerCase()
        if (existingFacts.has(key)) continue
        try {
          const result = this.memoryStore.add('facts', `[tag:${fact.tag}] ${fact.content}`, owner)
          if (result?.ok === true) {
            factsWritten += 1
            existingFacts.add(key)
          }
        } catch { /* skip invalid fact */ }
      }
    }
    if (fragmentsWritten + factsWritten > 0) {
      this.ctx.logger?.info?.(`[dsh-hone/compaction] checkpoint wrote ${fragmentsWritten} fragments, ${factsWritten} facts`)
    }
  }
}
