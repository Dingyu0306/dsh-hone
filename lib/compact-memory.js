/**
 * dsh-hone — compaction memory extraction.
 *
 * DSH's compaction already asks a model to condense the old span into a
 * structured checkpoint. Right after that checkpoint lands we hand it to the
 * same provider/model once more with a tiny "what here is worth remembering
 * long-term?" instruction, then write the accepted items straight into the
 * memory stores (fragments + facts). The working agent never sees a tool call
 * and never spends a turn on it — natural, automatic, imperceptible.
 *
 * @module dsh-hone/compact-memory
 */

import { clip } from './store.js'
import { createNotice } from './notice.js'

const FRAGMENT_KINDS = ['knowledge', 'experience', 'method']
const MAX_FRAGMENTS = 3
const MAX_FACTS = 2

/** Fixed system instruction of the extraction call. */
export const EXTRACT_SYSTEM = '你是 dsh-hone 记忆提炼器：读一份刚生成的会话检查点（checkpoint），挑出其中值得长期记住的条目。有值得记的只输出一个 JSON 对象（不要 Markdown 代码块、不要解释）；没有值得记的就只输出 None。工具会把 None 记录下来并自动丢弃。'

/** One-line text cleanup: collapse whitespace, strip brackets from tags, clip. */
function cleanText(raw, max) {
  return String(raw ?? '').replace(/[\n\r\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
}

/**
 * Build the user prompt of the extraction call.
 * @param {string} summary - the compaction checkpoint text.
 * @param {{tags?: string[]}} [known] - tags already present (avoid duplicates).
 * @returns {string}
 */
export function buildExtractPrompt(summary, known = {}) {
  const tags = Array.isArray(known.tags) ? known.tags.filter((tag) => typeof tag === 'string' && tag.trim() !== '') : []
  const lines = [
    '下面是刚生成的会话检查点（checkpoint），请从中挑出「值得长期记住」的条目。',
    '',
    '<checkpoint>',
    clip(String(summary ?? ''), 6000),
    '</checkpoint>',
    '',
    '有值得记的只输出一个 JSON 对象（不要 Markdown 代码块、不要解释），结构：',
    '{"fragments":[{"phenomenon":"...","condition":"...","tag":"...","kind":"experience|method|knowledge"}],"facts":[{"tag":"...","content":"..."}]}',
    '',
    '挑选规则：',
    `- fragments：可复用的坑/做法/知识——以后少了它会重付代价、代码/文档里查不到。phenomenon=观察到什么；condition=什么条件下成立（场合/前提/边界）；tag=稳定的短主题名；kind：knowledge→文档/规则，experience→技能/判据，method→工具/脚本。最多 ${MAX_FRAGMENTS} 条。`,
    `- facts：产品/项目现状（版本、接口、路径、配置、库地址）。tag=短主题名，content=一句话。最多 ${MAX_FACTS} 条。`,
    '- 只写 checkpoint 里明确出现的信息，不要编造、不要写流水账、不要写「本会话做了什么」。',
    '- 没有值得记的就只输出 None（工具会记录这次 None 并自动丢弃，不写任何碎片/facts）；不要输出空对象冒充做了提炼。',
  ]
  if (tags.length > 0) lines.push(`- 已有这些 tag（同 tag 会被跳过，不要重复）：${tags.join('、')}`)
  return lines.join('\n')
}

/**
 * Parse the model answer into validated, capped candidates. Never throws.
 * `verdict`: 'none' = explicit None/null or a valid empty JSON object,
 * 'parsed' = valid JSON with at least one candidate array entry (possibly
 * dropped by validation), 'invalid' = non-empty output that is not JSON.
 * @param {string} rawText - concatenated text-delta output.
 * @returns {{fragments: Array<{phenomenon: string, condition: string, tag: string, kind: string}>, facts: Array<{tag: string, content: string}>, verdict: 'none'|'parsed'|'invalid'}}
 */
export function parseExtract(rawText) {
  const text = String(rawText ?? '').trim()
  const none = (raw) => ({ fragments: [], facts: [], verdict: 'none', raw })
  const invalid = (raw) => ({ fragments: [], facts: [], verdict: 'invalid', raw })
  if (text === '') return none('')
  const bare = text.replace(/^[`'"\s]+|[`'"\s]+$/g, '')
  if (/^(?:none|null|nil)$/i.test(bare)) return none(bare)
  let body = text
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)
  if (fence !== null) body = fence[1].trim()
  if (/^(?:none|null|nil)$/i.test(body)) return none(body)
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start < 0 || end <= start) return invalid(text)
  let data
  try {
    data = JSON.parse(body.slice(start, end + 1))
  } catch {
    return invalid(text)
  }
  if (data === null) return none(text)
  const rawFragments = Array.isArray(data?.fragments) ? data.fragments : []
  const rawFacts = Array.isArray(data?.facts) ? data.facts : []
  const fragments = []
  for (const item of rawFragments) {
    if (fragments.length >= MAX_FRAGMENTS) break
    const phenomenon = cleanText(item?.phenomenon, 240)
    const condition = cleanText(item?.condition, 240)
    const tag = cleanText(item?.tag, 60).replace(/[\[\]]/g, '')
    const kind = FRAGMENT_KINDS.includes(item?.kind) ? item.kind : ''
    if (!phenomenon || !condition || !tag || !kind) continue
    fragments.push({ phenomenon, condition, tag, kind })
  }
  const facts = []
  for (const item of rawFacts) {
    if (facts.length >= MAX_FACTS) break
    const tag = cleanText(item?.tag, 60).replace(/[\[\]]/g, '')
    const content = cleanText(item?.content, 240)
    if (!tag || !content) continue
    facts.push({ tag, content })
  }
  return { fragments, facts, verdict: rawFragments.length + rawFacts.length === 0 ? 'none' : 'parsed', raw: text }
}

/**
 * Run one compaction extraction: one small LLM call on the checkpoint summary,
 * then append accepted fragments to the pool and upsert new facts. Best-effort:
 * failures never throw; the returned `status` (`written` | `none` | `skipped` |
 * `unparsed` | `error`) plus `raw`/`reason` make every attempt inspectable.
 * @param {object} opts
 * @param {object} opts.llm - ctx.llm runtime (stream(options)).
 * @param {string} opts.summary - checkpoint text from compaction/summary.
 * @param {string} opts.provider - provider route that wrote the summary.
 * @param {string} opts.model - model that wrote the summary.
 * @param {string} opts.sessionId
 * @param {string} opts.cwd
 * @param {object} opts.pool - FragmentPool.
 * @param {object} opts.store - MemoryStore.
 * @param {object} [opts.agent] - live agent (facts writes need its cwd).
 * @param {number} [opts.ttlDays]
 * @param {AbortSignal} [opts.signal]
 * @returns {Promise<{ok: boolean, status: 'written'|'none'|'skipped'|'unparsed'|'error', reason: string, raw: string, fragments: number, facts: number, skipped: number}>}
 */
export async function extractCompactionMemory(opts) {
  const { llm, summary, provider, model, sessionId, cwd, pool, store, agent, ttlDays } = opts ?? {}
  const out = { ok: false, status: 'skipped', reason: '', raw: '', fragments: 0, facts: 0, skipped: 0 }
  if (!llm || typeof llm.stream !== 'function') { out.reason = 'no-llm'; return out }
  if (typeof summary !== 'string' || summary.trim().length < 80) { out.reason = 'short-summary'; return out }
  if (typeof provider !== 'string' || provider === '' || typeof model !== 'string' || model === '') { out.reason = 'missing-route'; return out }
  if (!pool || typeof pool.list !== 'function') { out.reason = 'no-pool'; return out }

  let knownTags = []
  try {
    knownTags = [...new Set(pool.list().map(({ entry }) => entry?.tag).filter((tag) => typeof tag === 'string' && tag !== ''))]
  } catch {
    knownTags = []
  }
  let factTags = []
  try {
    factTags = agent && store ? store.entriesOf('facts', agent)
      .map((entry) => (/\[tag:([^\]]*)\]/.exec(String(entry)) ?? [])[1])
      .filter((tag) => typeof tag === 'string' && tag !== '') : []
  } catch {
    factTags = []
  }
  const prompt = buildExtractPrompt(summary, { tags: [...new Set([...knownTags, ...factTags])].slice(0, 80) })

  let text = ''
  try {
    const stream = llm.stream({
      provider,
      model,
      messages: [createNotice(prompt, 'compaction memory extract')],
      system: EXTRACT_SYSTEM,
      maxTokens: 900,
      sessionId: typeof sessionId === 'string' && sessionId !== '' ? sessionId : undefined,
      purpose: 'dsh-hone-memory-extract',
      signal: opts.signal ?? AbortSignal.timeout(90000),
    })
    for await (const chunk of stream) {
      if (chunk !== null && typeof chunk === 'object' && chunk.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text
    }
  } catch (error) {
    out.status = 'error'
    out.reason = String(error?.message ?? error)
    console.warn('[dsh-hone] compaction extraction call failed:', error?.message ?? error)
    return out
  }
  out.ok = true
  out.raw = text.trim()
  const parsed = parseExtract(text)
  if (parsed.verdict === 'none') {
    out.status = 'none'
    return out
  }
  if (parsed.verdict === 'invalid') {
    out.status = 'unparsed'
    return out
  }

  const existingFragmentTags = new Set(knownTags.map((tag) => tag.toLowerCase()))
  for (const fragment of parsed.fragments) {
    if (existingFragmentTags.has(fragment.tag.toLowerCase())) {
      out.skipped += 1
      continue
    }
    try {
      const result = pool.append({
        phenomenon: fragment.phenomenon,
        condition: fragment.condition,
        tag: fragment.tag,
        kind: fragment.kind,
        cwd: cwd ?? null,
        ttlDays,
      })
      if (result?.ok === true) {
        out.fragments += 1
        existingFragmentTags.add(fragment.tag.toLowerCase())
      } else {
        out.skipped += 1
      }
    } catch {
      out.skipped += 1
    }
  }

  if (agent && store && typeof store.add === 'function') {
    const existingFactTags = new Set(factTags.map((tag) => tag.toLowerCase()))
    for (const fact of parsed.facts) {
      if (existingFactTags.has(fact.tag.toLowerCase())) {
        out.skipped += 1
        continue
      }
      try {
        const result = store.add('facts', `[tag:${fact.tag}] ${fact.content}`, agent)
        if (result?.ok === true) {
          out.facts += 1
          existingFactTags.add(fact.tag.toLowerCase())
        } else {
          out.skipped += 1
        }
      } catch {
        out.skipped += 1
      }
    }
  }
  if (out.fragments + out.facts > 0) {
    out.status = 'written'
  } else if (parsed.fragments.length + parsed.facts.length === 0) {
    out.status = 'skipped'
    out.reason = 'no-valid-candidates'
  } else {
    out.status = 'skipped'
    out.reason = 'all-duplicates-or-skipped'
  }
  return out
}
