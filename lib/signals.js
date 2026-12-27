/**
 * dsh-hone — signal ledger（高信号时刻）.
 *
 * Program-collected append-only journal of moments worth distilling later:
 *   compact     — a context compaction finished; the summary text is kept as an excerpt
 *   compact-extract — one automatic memory-extraction attempt after compaction
 *                     (status in detail, model reply in excerpt; "None" is kept too)
 *   interrupted — the user stopped a live turn (turn/end reason aborted / interrupted)
 *   praised     — the user approved / thanked / rated positive
 *   scolded     — the user corrected / rejected / rated negative
 *
 * Not injected; query with `memory recall target=signals` (optionally filter=scolded).
 * Entry: {time, kind, session, cwd, detail, note, excerpt, tokens?}
 *
 * @module dsh-hone/signals
 */

import { dirname, join } from 'node:path'
import { clip, readJsonl, withLock, writeJsonl } from './store.js'

/** Every kind this ledger accepts. */
export const SIGNAL_KINDS = ['compact', 'compact-extract', 'interrupted', 'praised', 'scolded']

/** The high-signal moments journal. */
export class SignalStore {
  /**
   * @param {string} dir - the hone dir.
   * @param {{limit?: number}} [options] - default Infinity (no automatic eviction)
   */
  constructor(dir, { limit = Infinity } = {}) {
    this.dir = dir
    // 默认不限制：信号账本不被自动清理，只有显式删除才会变短。
    this.limit = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.floor(Number(limit)) : Infinity
  }

  /** Absolute path of SIGNALS.jsonl. */
  get file() {
    return join(this.dir, 'SIGNALS.jsonl')
  }

  /**
   * Append one signal; beyond the cap the oldest entries drop off.
   * @param {{kind: string, session?: string, cwd?: string, detail?: string, note?: string, excerpt?: string, tokens?: number}} input
   * @returns {{ok: boolean, count: number}}
   */
  record(input) {
    const kind = String(input?.kind ?? '').trim()
    if (!SIGNAL_KINDS.includes(kind)) return { ok: false, count: 0 }
    const entry = {
      time: new Date().toISOString(),
      kind,
      session: clip(String(input.session ?? ''), 40),
      cwd: clip(String(input.cwd ?? ''), 160),
      detail: clip(String(input.detail ?? ''), 80),
      note: clip(String(input.note ?? ''), 160),
      excerpt: clip(String(input.excerpt ?? ''), 240),
    }
    const tokens = Number(input.tokens)
    if (Number.isFinite(tokens) && tokens > 0) entry.tokens = Math.round(tokens)
    try {
      // 事件回调里同步落盘：短锁，抢不到就丢这一条，绝不拖慢会话事件派发。
      return withLock(dirname(this.file), () => {
        const entries = readJsonl(this.file)
        entries.push(entry)
        while (Number.isFinite(this.limit) && entries.length > this.limit) entries.shift()
        writeJsonl(this.file, entries)
        return { ok: true, count: entries.length }
      }, { timeoutMs: 500 })
    } catch (error) {
      console.warn('[dsh-hone] signal ledger dropped one record:', error?.message ?? error)
      return { ok: false, count: 0 }
    }
  }

  /**
   * Newest first, optionally filtered by kind or a substring.
   * @param {{kind?: string, filter?: string}} [options]
   * @returns {Array<object>}
   */
  list({ kind, filter } = {}) {
    let rows = readJsonl(this.file)
    const wantedKind = String(kind ?? '').trim()
    if (wantedKind !== '') rows = rows.filter((entry) => entry.kind === wantedKind)
    const q = String(filter ?? '').trim().toLowerCase()
    if (q !== '') {
      rows = rows.filter((entry) => [entry.kind, entry.detail, entry.note, entry.excerpt, entry.session, entry.cwd]
        .some((value) => String(value ?? '').toLowerCase().includes(q)))
    }
    return rows.reverse()
  }
}

// 强否定/纠正信号：只收明确表示「你做得不对/不是这样」的说法，避免把普通指令误判成被骂。
const SCOLD_MARKERS = [
  '他妈', '妈的', 'tmd', '傻逼', '蠢', '废物', '垃圾', '搞什么', '搞毛', '离谱',
  '谁让你', '谁叫你', '没让你', '我说过', '说过多少', '怎么又', '又错', '又搞', '又乱',
  '不对', '错了', '不是这样', '不是让你', '不是这个意思', '理解错', '搞错', '弄错',
  '不应该', '不该', '别自作', '别乱', '不要自作', '不要乱', '重来', '重新来',
  '别改', '不要改', '不满意', '不行', '没听懂', '听不懂', '停手', '别弄', '不要弄',
]

// 认可信号只在短消息里认（长消息里的「可以」「对」多半是条件从句）。
const PRAISE_PREFIXES = [
  '对', '对了', '对的', '对呀', '没错', '可以', '可以了', '可', '好', '好的', '好嘞', '行', '行吧',
  'ok', 'okay', 'yes', '不错', '很好', '太好了', '完美', '漂亮', '牛', '棒', '赞', '谢谢', '感谢',
  '辛苦了', '就这样', '就是这样', '没问题', '真好', '厉害', 'good', 'great', 'nice', 'perfect',
  'right', 'correct', 'thanks', 'thank you', 'well done', 'nice job',
]

const PRAISE_BREAKERS = ['?', '？', '吗', '但', '不过', '可是', '然而', '不对', '不行', '错了', '不是', '别', '不要', '对不起']

/** Collapse whitespace and strip trailing/leading punctuation for matching. */
function normalizeReaction(text) {
  return text.replace(/\s+/g, ' ').trim().replace(/^[，。,.!！~～…\s]+|[，。,.!！~～…\s]+$/g, '')
}

/**
 * Classify one human user message as a reaction worth recording.
 * Conservative on purpose: false positives cost a nudge; only explicit
 * rejection words or very short approval replies count.
 * @param {string} raw - the user message text.
 * @returns {{kind: 'scolded'|'praised', match: string} | null}
 */
export function classifyUserText(raw) {
  const text = String(raw ?? '').trim()
  if (text === '') return null
  const normalized = normalizeReaction(text)
  const lower = normalized.toLowerCase()

  if (normalized.length <= 160) {
    for (const marker of SCOLD_MARKERS) {
      if (lower.includes(marker)) return { kind: 'scolded', match: marker }
    }
  }

  if (normalized.length <= 24) {
    // 先去掉「不错」再查破坏词里的「不」。
    const probe = lower.replace(/不错/g, '')
    if (PRAISE_BREAKERS.some((word) => probe.includes(word))) return null
    for (const word of PRAISE_PREFIXES) {
      if (!(lower === word || lower.startsWith(word))) continue
      const rest = lower.slice(word.length).replace(/^[\s，。,.!！~～…、:：]+/, '')
      if (rest === '') return { kind: 'praised', match: word }
      // 允许「对，就是这样」这类短附和：剩余部分仍是一个认可词。
      if (rest.length <= 6 && PRAISE_PREFIXES.some((next) => rest === next || rest.startsWith(next))) {
        return { kind: 'praised', match: word }
      }
    }
  }
  return null
}
