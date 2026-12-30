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

const MAX_FRAGMENTS = 2
const MAX_FACTS = 2

/** Fixed system instruction of the extraction call. */
export const EXTRACT_SYSTEM = '你是 dsh-hone 记忆提炼器。只从会话检查点里提炼“换个任务/项目以后还会用到”的可迁移经验。碎片只有三段：背景（当时在做什么、遇到什么问题/约束）、结论（根因是什么、问题怎么解决的）、经验（以后同类情况怎么判断/怎么做、边界）。项目进度、日期、版本号、commit、人名、未结案的排查和一次性流水都不要写进 fragments。有值得记的只输出一个 JSON 对象（不要 Markdown 代码块、不要解释）；没有值得记的就只输出 None。'

function fragmentKey(entry) {
  const parts = [entry?.background, entry?.conclusion, entry?.experience]
  if (parts.some((part) => typeof part !== 'string' || part.trim() === '')) return ''
  return parts.map((part) => part.trim().toLowerCase().replace(/\s+/g, ' ')).join('\u0001')
}

/** One-line text cleanup: collapse whitespace, strip brackets from tags, clip. */
function cleanText(raw, max) {
  return String(raw ?? '').replace(/[\n\r\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
}

/**
 * Build the user prompt of the extraction call.
 * @param {string} summary - the compaction checkpoint text.
 * @returns {string}
 */
export function buildExtractPrompt(summary) {
  const lines = [
    '下面是刚生成的会话检查点（checkpoint）。只提炼“换个任务/项目还会再用”的经验；大多数检查点没有值得记的，直接输出 None。',
    '',
    '<checkpoint>',
    clip(String(summary ?? ''), 6000),
    '</checkpoint>',
    '',
    '有值得记的只输出一个 JSON 对象（不要 Markdown 代码块、不要解释），结构：',
    '{"fragments":[{"background":"...","conclusion":"...","experience":"..."}],"facts":[{"tag":"...","content":"..."}]}',
    '',
    '挑选规则：',
    `- fragments：只收已经解决的问题。三段缺一不可：background=背景（当时在做什么、遇到什么问题/约束，1–2 句）；conclusion=结论（根因是什么、问题是怎么解决的：改了哪里/做了什么决策/怎么验证）；experience=经验（下次遇到同类情况的判据与做法，1–2 句）。每段尽量 ≤120 字；最多 ${MAX_FRAGMENTS} 条，通常 0–1 条。`,
    '- 不写进 fragments：项目进度、版本号、commit、日期、人名、原始日志、未结案的排查、一次性流水（这些放 facts 或直接忽略）。只写检查点里明确出现的信息，不要编造。',
    '- 好例：{"background":"MFC 对话框给控件加了 WS_EX_TRANSPARENT 后按钮点不动，兄弟下拉框正常","conclusion":"透明扩展样式让鼠标点击穿透到下层窗口；去掉该样式并重新核对资源后恢复点击","experience":"MFC 子控件点击无响应而兄弟控件正常时，先查 .rc 扩展样式，再查层级与门控"}',
    '- 坏例：“用户连续否定两版勾选框修复，1.0.277 仍点不了”是未结案排查流水，不记。',
    `- facts：产品/项目现状（版本、接口、路径、配置、库地址）。tag=短主题名，content=一句话。最多 ${MAX_FACTS} 条。`,
    '- 没有值得记的就只输出 None（工具会记录这次 None 并自动丢弃，不写任何碎片/facts）；不要输出空对象冒充做了提炼。',
  ]
  return lines.join('\n')
}

/**
 * Parse the model answer into validated, capped candidates. Never throws.
 * `verdict`: 'none' = explicit None/null or a valid empty JSON object,
 * 'parsed' = valid JSON with at least one candidate array entry (possibly
 * dropped by validation), 'invalid' = non-empty output that is not JSON.
 * @param {string} rawText - concatenated text-delta output.
 * @returns {{fragments: Array<{background: string, conclusion: string, experience: string}>, facts: Array<{tag: string, content: string}>, verdict: 'none'|'parsed'|'invalid'}}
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
  const seenFragments = new Set()
  for (const item of rawFragments) {
    if (fragments.length >= MAX_FRAGMENTS) break
    const background = cleanText(item?.background, 240)
    const conclusion = cleanText(item?.conclusion, 240)
    const experience = cleanText(item?.experience, 240)
    if (!background || !conclusion || !experience) continue
    const key = fragmentKey({ background, conclusion, experience })
    if (seenFragments.has(key)) continue
    seenFragments.add(key)
    fragments.push({ background, conclusion, experience })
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

  let factTags = []
  try {
    factTags = agent && store ? store.entriesOf('facts', agent)
      .map((entry) => (/\[tag:([^\]]*)\]/.exec(String(entry)) ?? [])[1])
      .filter((tag) => typeof tag === 'string' && tag !== '') : []
  } catch {
    factTags = []
  }
  const prompt = buildExtractPrompt(summary)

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

  let existingFragments = new Set()
  try {
    existingFragments = new Set(pool.list().map(({ entry }) => fragmentKey(entry)).filter(Boolean))
  } catch {
    existingFragments = new Set()
  }
  for (const fragment of parsed.fragments) {
    const key = fragmentKey(fragment)
    if (existingFragments.has(key)) {
      out.skipped += 1
      continue
    }
    try {
      const result = pool.append({
        background: fragment.background,
        conclusion: fragment.conclusion,
        experience: fragment.experience,
        cwd: cwd ?? null,
        ttlDays,
      })
      if (result?.ok === true) {
        out.fragments += 1
        existingFragments.add(key)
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
