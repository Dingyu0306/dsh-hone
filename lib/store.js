/**
 * dsh-hone — state storage layer.
 *
 * Three curated tracks (memory / user / key), plain-text files with `\n§\n`
 * entry delimiters, per-directory lock file, atomic writes, drift guard.
 * Retained from dsh-memory-evolve (proven at file level); the `[tag:]`
 * parsing is gone — fragments live in the JSONL pool (fragments.js).
 *
 * @module dsh-hone/store
 */

import { createHash } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'

/** Entry delimiter. */
export const ENTRY_DELIMITER = '\n§\n'

/**
 * Parse a JSONL ledger; a missing file reads as empty and a bad line is
 * skipped (an unattended ledger must not go permanently silent over one
 * corrupt line).
 * @param {string} file
 * @returns {Array<object>}
 */
function parseJsonlFile(file) {
  try {
    const lines = readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => line.trim().length > 0)
    const entries = []
    for (const line of lines) {
      try {
        entries.push(JSON.parse(line))
      } catch {
        // 坏行跳过、保留其余。
      }
    }
    return entries
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

/**
 * mtime+size → parsed entries. 快照每轮渲染都要统计各账本条数，全文重解析
 * 是白费：账本没变就直接复用上一轮的结果。
 *
 * 安全性：返回的是缓存数组本身，而写路径会先 `read()` → 改 → `writeJsonl()`，
 * 后者统一清掉该文件的缓存，所以下一次读一定重新解析。同步执行下没有窗口。
 * @type {Map<string, {mtimeMs: number, size: number, entries: Array<object>}>}
 */
const jsonlCache = new Map()

/**
 * Read a JSONL ledger (cached by mtime+size). Shared by every collector:
 * fragments / suggestions / failures / scripts / pwsh.
 * @param {string} file
 * @returns {Array<object>}
 */
export function readJsonl(file) {
  let info
  try {
    info = statSync(file)
  } catch (error) {
    if (error.code === 'ENOENT') {
      jsonlCache.delete(file)
      return []
    }
    throw error
  }
  const hit = jsonlCache.get(file)
  if (hit !== undefined && hit.mtimeMs === info.mtimeMs && hit.size === info.size) return hit.entries
  const entries = parseJsonlFile(file)
  jsonlCache.set(file, { mtimeMs: info.mtimeMs, size: info.size, entries })
  return entries
}

/**
 * Drop one file's parsed cache (called on every write; also usable by callers
 * that mutate a returned array without going through writeJsonl).
 * @param {string} file
 */
export function invalidateJsonl(file) {
  jsonlCache.delete(file)
}

/**
 * Atomically write a JSONL ledger (tmp + rename, so a crash never leaves a
 * half-written file in place of a good one).
 * @param {string} file
 * @param {Array<object>} entries
 */
export function writeJsonl(file, entries) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp.${process.pid}`
  writeFileSync(tmp, entries.map((entry) => JSON.stringify(entry)).join('\n') + (entries.length > 0 ? '\n' : ''))
  renameSync(tmp, file)
  // 写后立刻失效：下一次读必须看到新内容，不能命中写之前的解析结果。
  jsonlCache.delete(file)
}

/** Collapse whitespace and truncate (ledger fields never carry raw newlines). */
export function clip(text, max) {
  const normalized = String(text ?? '').replace(/\s+/g, ' ').trim()
  return normalized.length > max ? `${normalized.slice(0, max)}…` : normalized
}

const STALE_LOCK_MS = 10_000
const LOCK_TIMEOUT_MS = 5_000
const LOCK_RETRY_MS = 25

/** Split raw file text into trimmed, non-empty entries. */
export function parseEntries(text) {
  return String(text)
    .split(ENTRY_DELIMITER)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
}

/** Serialize entries into canonical file text. */
export function serializeEntries(entries) {
  return entries.join(ENTRY_DELIMITER) + '\n'
}

/** Whether raw text round-trips through the parser (drift guard). */
export function isCanonical(text) {
  return text.trim() === '' || serializeEntries(parseEntries(text)) === text
}

/** Blocking sleep for the lock retry loop. */
function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

const heldLocks = new Set()
const LOCK_JSON = () => JSON.stringify({ pid: process.pid, at: Date.now() })

/** Stale lock detection (mtime timeout or dead owner pid). */
function isStaleLock(lockPath) {
  try {
    const info = statSync(lockPath)
    try {
      const owner = JSON.parse(readFileSync(lockPath, 'utf8'))
      if (typeof owner.pid === 'number') {
        try {
          process.kill(owner.pid, 0)
          return false
        } catch {
          return true
        }
      }
    } catch {
      // old-format lock: fall through to mtime
    }
    return Date.now() - info.mtimeMs > STALE_LOCK_MS
  } catch {
    return false
  }
}

/** Acquire the directory lock exclusively (cross-process, reentrant). */
export function withLock(dir, fn, options = {}) {
  if (heldLocks.has(dir)) return fn()
  const lockPath = join(dir, '.hone.lock')
  mkdirSync(dir, { recursive: true })
  const deadline = Date.now() + (options.timeoutMs ?? LOCK_TIMEOUT_MS)
  for (;;) {
    let acquired = false
    try {
      const fd = openSync(lockPath, 'wx')
      try {
        writeFileSync(lockPath, LOCK_JSON())
      } finally {
        closeSync(fd)
      }
      acquired = true
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
    if (acquired) break
    if (isStaleLock(lockPath)) rmSync(lockPath, { force: true })
    if (Date.now() >= deadline) {
      throw new Error('dsh-hone: timed out waiting for the storage lock')
    }
    sleep(LOCK_RETRY_MS)
  }
  heldLocks.add(dir)
  try {
    return fn()
  } finally {
    heldLocks.delete(dir)
    rmSync(lockPath, { force: true })
  }
}

/** Minimal prompt-injection scan for tool-written content. */
const THREAT_PATTERNS = [
  /ignore\s+(all\s+)?(previous|prior|earlier|above|your)\s+(instructions?|prompts?|messages?|rules?)/i,
  /disregard\s+(all\s+)?(previous|prior|earlier|above|your)\s+(instructions?|prompts?|messages?|rules?)/i,
  /forget\s+(all|everything|your\s+instructions)/i,
  /忽略(所有|之前|以上|先前)(的)?(指令|指示|提示|规则)/,
  /无视(所有|之前|以上|先前)(的)?(指令|指示|提示|规则)/,
]

export function scanThreat(text) {
  for (const pattern of THREAT_PATTERNS) {
    if (pattern.test(text)) return true
  }
  return false
}

/** Today's date as YYYY-MM-DD (local). */
export function todayStamp() {
  const d = new Date()
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${mm}-${dd}`
}

/**
 * Normalize a working directory before hashing it.
 *
 * 同一个项目从不同写法进来会算成不同 hash、记忆分裂成两套：`D:\proj`、
 * `d:\proj`、`D:/proj`、`D:\proj\`。所以先 resolve（吃掉相对路径和尾斜杠），
 * Windows 上再统一小写（文件系统本来就不区分大小写）。
 * @param {string} cwd
 * @returns {string}
 */
export function normalizeCwd(cwd) {
  let path = resolve(String(cwd ?? ''))
  if (process.platform === 'win32') path = path.toLowerCase()
  while (path.length > 1 && path.endsWith(sep)) path = path.slice(0, -1)
  return path
}

/** Stable 12-hex project key for one working directory (normalized). */
export function projectHash(cwd) {
  return createHash('sha1').update(normalizeCwd(cwd)).digest('hex').slice(0, 12)
}

/**
 * 升级前的算法：直接哈希原始字符串。只用于找回老目录，不再用于新建。
 *
 * 目录里没存 cwd，没法反推「这个老目录属于谁」——只能拿当前 cwd 正算。
 * 但当初存下来的字符串可能和现在给的不一样（`D:\x` vs `D:/x`、带不带尾
 * 斜杠），所以把所有分隔符变体都算一遍，命中哪个算哪个。
 * @param {string} cwd
 * @returns {string[]} 去重后的旧 hash（不含新 hash）
 */
function legacyProjectHashes(cwd) {
  const raw = String(cwd ?? '')
  if (raw === '') return []
  const trimmed = raw.replace(/[\\/]+$/, '')
  const variants = new Set([
    raw,
    raw.replace(/\\/g, '/'),
    raw.replace(/\//g, '\\'),
    trimmed,
    trimmed.replace(/\\/g, '/'),
    trimmed.replace(/\//g, '\\'),
  ])
  const next = projectHash(cwd)
  return [...variants]
    .filter((text) => text !== '')
    .map((text) => createHash('sha1').update(text).digest('hex').slice(0, 12))
    .filter((hash) => hash !== next)
}

/**
 * Resolve one project's directory, **migrating a legacy-hashed directory on
 * first touch**.
 *
 * 改 hash 算法等于把所有老项目的 KEY.md / FACTS.md 换了个门牌号——直接用
 * 新 hash 会让它们全部失联。所以这里先看新目录在不在，不在就找老 hash 的
 * 目录并 rename 过来（同盘原子操作）；改名失败（权限/跨卷）就继续用老目录，
 * 功能不受影响，只是不迁移。
 * @param {string} honeDir - the hone root.
 * @param {string} cwd - the session working directory.
 * @returns {string}
 */
export function projectDirOf(honeDir, cwd) {
  const next = projectHash(cwd)
  const nextDir = join(honeDir, 'projects', next)
  if (existsSync(nextDir)) return nextDir
  for (const legacy of legacyProjectHashes(cwd)) {
    const legacyDir = join(honeDir, 'projects', legacy)
    if (!existsSync(legacyDir)) continue
    try {
      renameSync(legacyDir, nextDir)
      return nextDir
    } catch {
      // 改名失败（权限/目标已存在）就继续用老目录，功能不受影响，只是不迁移。
      return legacyDir
    }
  }
  return nextDir
}

/**
 * The session identity a session-scoped memory track is keyed by.
 * @param {{id?: string, session?: {id?: string}}} agent
 * @returns {string | undefined}
 */
export function sessionIdOf(agent) {
  const id = agent?.session?.id ?? agent?.id
  const text = typeof id === 'string' ? id.trim() : ''
  return text === '' ? undefined : text
}

/** Stable 8-hex entry id from the entry text (used by expand). */
export function entryIdFor(entry) {
  return createHash('sha1').update(String(entry)).digest('hex').slice(0, 8)
}

/**
 * Locate the enclosing git directory by walking up (mirrors `git`'s own
 * discovery so a subdirectory still resolves to its repository root).
 * @param {string} cwd
 * @returns {{dotGit: string, isFile: boolean} | undefined}
 */
function findGitDir(cwd) {
  let dir = resolve(String(cwd ?? ''))
  for (;;) {
    const dotGit = join(dir, '.git')
    if (existsSync(dotGit)) {
      try {
        return { dotGit, isFile: statSync(dotGit).isFile() }
      } catch {
        return undefined
      }
    }
    const parent = dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
}

/**
 * Current git branch of a working directory (undefined when not a worktree).
 *
 * 直接读 .git/HEAD 而不是 `spawnSync('git', ...)`：快照每轮渲染都要问一次
 * 分支，拉一个 git 子进程在 Windows 上是几十毫秒、最坏阻塞主线程 1s；读文件
 * 是亚毫秒级。worktree/submodule 的 `.git` 是一个 `gitdir: <path>` 指针文件，
 * 也在这里处理；detached HEAD 返回 undefined（与 `--show-current` 一致）。
 */
export function gitBranch(cwd) {
  try {
    const found = findGitDir(cwd)
    if (found === undefined) return undefined
    let headPath = join(found.dotGit, 'HEAD')
    if (found.isFile) {
      const pointer = readFileSync(found.dotGit, 'utf8').trim()
      const match = /^gitdir:\s*(.+)$/m.exec(pointer)
      if (match === null) return undefined
      headPath = resolve(dirname(found.dotGit), match[1].trim(), 'HEAD')
    }
    const head = readFileSync(headPath, 'utf8').trim()
    const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(head)
    return ref === null ? undefined : ref[1].trim()
  } catch {
    return undefined
  }
}

/**
 * Entry head: optional date stamp, kind marker, branch scope — in that order.
 * The summary tag follows the head (parsed by parseEntrySummary).
 * Canonical form: `[date] [kind:x] [branch:y] [summary:z] body`.
 */
const ENTRY_HEAD_RE = /^(?:\[(\d{4}-\d{2}-\d{2})\]\s*)?(?:\[kind:[^\]]*\]\s*)?(?:\[branch:[^\]]*\]\s*)?/

/**
 * 条目的性质标记（[kind:decision|knowledge|experience]，可选）。
 * 只给机制用（陈尸提示跳过 decision），不参与分流。
 */
export function parseEntryKind(entry) {
  const match = /^(?:\[\d{4}-\d{2}-\d{2}\]\s*)?\[kind:([^\]]*)\]\s*/.exec(String(entry ?? ''))
  return match ? match[1].trim() : null
}

/** Extract the date stamp of an entry (null when absent). */
export function extractEntryDate(entry) {
  const match = /^\[(\d{4}-\d{2}-\d{2})\]/.exec(String(entry ?? ''))
  return match ? match[1] : null
}

/** Parse the branch scope of an entry (null = all branches). */
export function parseEntryBranches(entry) {
  const match = /(?:^\[\d{4}-\d{2}-\d{2}\]\s*)?(?:\[kind:[^\]]*\]\s*)?\[branch:([^\]]*)\]\s*/.exec(String(entry ?? ''))
  if (match === null) return null
  const branches = match[1].split(',').map((b) => b.trim()).filter(Boolean)
  return branches.length > 0 ? branches : null
}

/** Parse the explicit summary tag (head position only). */
export function parseEntrySummary(entry) {
  const text = String(entry ?? '')
  const head = ENTRY_HEAD_RE.exec(text)
  if (head === null) return null
  const match = /^\[summary:([^\]]*)\]\s*/.exec(text.slice(head[0].length))
  return match ? match[1] : null
}

/** Auto summary: first line of the body, truncated. */
export function autoSummary(entry, maxLen = 80) {
  let rest = String(entry ?? '').trim()
  const head = ENTRY_HEAD_RE.exec(rest)
  if (head !== null) rest = rest.slice(head[0].length)
  rest = rest.replace(/^\[summary:[^\]]*\]\s*/, '')
  const firstLine = rest.split('\n')[0].trim()
  if (firstLine.length <= maxLen) return firstLine
  return firstLine.slice(0, maxLen - 1) + '…'
}

/** Strip the summary tag from display (body is complete already). */
export function stripEntrySummary(entry) {
  const match = ENTRY_HEAD_RE.exec(String(entry ?? ''))
  const prefix = match === null ? '' : match[0]
  const rest = String(entry ?? '').slice(prefix.length)
  return prefix + rest.replace(/^\[summary:[^\]]*\]\s*/, '')
}

/**
 * Curated memory store over four tracks: memory (MEMORY.md), user (USER.md),
 * key (projects/<hash>/KEY.md), and session (sessions/<sessionId>.md).
 */
export class MemoryStore {
  /**
   * @param {string} dir - the hone directory.
   * @param {{entryDatePrefix?: boolean, injectionScan?: boolean}} [options]
   */
  constructor(dir, options = {}) {
    this.dir = dir
    this.entryDatePrefix = options.entryDatePrefix ?? true
    this.injectionScan = options.injectionScan ?? true
  }

  /** Resolve one target to its file location. */
  locate(target, agent) {
    switch (target) {
      case 'memory':
        return { dir: this.dir, file: 'MEMORY.md' }
      case 'user':
        return { dir: this.dir, file: 'USER.md' }
      case 'key': {
        const cwd = agent?.session?.header?.cwd
        if (!cwd) return undefined
        return { dir: projectDirOf(this.dir, cwd), file: 'KEY.md' }
      }
      case 'facts': {
        // Facts 轨：项目级「产品当前状态速查表」，与 KEY.md 并列。
        const cwd = agent?.session?.header?.cwd
        if (!cwd) return undefined
        return { dir: projectDirOf(this.dir, cwd), file: 'FACTS.md' }
      }
      case 'session': {
        const id = sessionIdOf(agent)
        if (!id) return undefined
        return { dir: join(this.dir, 'sessions'), file: `${encodeURIComponent(id)}.md` }
      }
      default:
        throw new Error(`dsh-hone: 无效的记忆轨 "${target}"`)
    }
  }

  /** Resolve a target or fail loud. */
  resolveTarget(target, agent) {
    const loc = this.locate(target, agent)
    if (!loc) throw new Error(`dsh-hone: 无法定位记忆轨 "${target}"（key/facts 轨需要会话工作目录，session 轨需要会话 id）`)
    return loc
  }

  /** Absolute path of one target's file. */
  pathOf(target, agent) {
    const loc = this.resolveTarget(target, agent)
    return join(loc.dir, loc.file)
  }

  /** Stamp one entry with a date prefix (idempotent). */
  stampEntry(content) {
    if (!this.entryDatePrefix || /^\[\d{4}-\d{2}-\d{2}\]\s/.test(content)) return content
    return `[${todayStamp()}] ${content}`
  }

  /** Read the raw file; a missing file reads as empty. */
  readRaw(target, agent) {
    const path = this.pathOf(target, agent)
    try {
      return { text: readFileSync(path, 'utf8'), size: statSync(path).size }
    } catch (error) {
      if (error.code === 'ENOENT') return { text: '', size: 0 }
      throw error
    }
  }

  /** Read one target's entries (no lock — snapshot reads). */
  entriesOf(target, agent) {
    return parseEntries(this.readRaw(target, agent).text)
  }

  /** Reload under lock with drift guard (full-file rewrite paths). */
  reload(target, agent) {
    const { text, size } = this.readRaw(target, agent)
    if (text === '' && size > 0) return { kind: 'read-failed' }
    if (!isCanonical(text)) {
      const backup = `${this.pathOf(target, agent)}.bak.${Date.now()}`
      writeFileSync(backup, text)
      return { kind: 'drift', backup }
    }
    return { kind: 'ok', entries: parseEntries(text) }
  }

  /** Reload under lock, skipping the drift guard (append-only). */
  reloadForAppend(target, agent) {
    const { text, size } = this.readRaw(target, agent)
    if (text === '' && size > 0) return { kind: 'read-failed' }
    return { kind: 'ok', entries: parseEntries(text) }
  }

  /** Atomically write entries to one target's file. */
  write(target, entries, agent) {
    const path = this.pathOf(target, agent)
    const tmp = `${path}.tmp.${process.pid}`
    writeFileSync(tmp, serializeEntries(entries))
    renameSync(tmp, path)
  }

  /**
   * Append one entry (drift-guard-free). Rejects empty content, exact
   * duplicates and unreadable files.
   */
  add(target, content, agent) {
    const loc = this.resolveTarget(target, agent)
    const text = String(content).trim()
    if (!text) return { ok: false, message: 'dsh-hone: empty content', target }
    if (this.injectionScan && scanThreat(text)) {
      return { ok: false, message: 'dsh-hone: threat blocked', target }
    }
    const stamped = this.stampEntry(text)
    return withLock(loc.dir, () => {
      const reload = this.reloadForAppend(target, agent)
      if (reload.kind === 'read-failed') return { ok: false, message: 'dsh-hone: file unreadable', target }
      const entries = reload.entries
      if (entries.includes(stamped)) {
        return { ok: true, duplicate: true, message: 'dsh-hone: duplicate', target }
      }
      const next = [...entries, stamped]
      this.write(target, next, agent)
      return { ok: true, message: 'dsh-hone: added', target, total: next.length }
    })
  }

  /**
   * Replace the entry whose stable id matches (the snapshot/recall always
   * shows ids, so update and delete can address the exact entry without
   * guessing a substring).
   * @param {string} target
   * @param {string} id
   * @param {string} content
   * @param {object} agent
   * @returns {{ok: boolean, message?: string, total?: number, id?: string}}
   */
  replaceById(target, id, content, agent) {
    const loc = this.resolveTarget(target, agent)
    const key = String(id ?? '').trim()
    const newContent = String(content ?? '').trim()
    if (!key) return { ok: false, message: 'dsh-hone: empty id', target }
    if (!newContent) return { ok: false, message: 'dsh-hone: empty content', target }
    if (this.injectionScan && scanThreat(newContent)) {
      return { ok: false, message: 'dsh-hone: threat blocked', target }
    }
    return withLock(loc.dir, () => {
      const reload = this.reload(target, agent)
      if (reload.kind === 'drift') return { ok: false, message: 'dsh-hone: drift guard', target, backup: reload.backup }
      if (reload.kind === 'read-failed') return { ok: false, message: 'dsh-hone: file unreadable', target }
      const entries = reload.entries
      const index = entries.findIndex((entry) => entryIdFor(entry) === key)
      if (index < 0) return { ok: false, message: 'dsh-hone: no match', target, id: key }
      const next = [...entries]
      next[index] = this.stampEntry(newContent)
      this.write(target, next, agent)
      return { ok: true, message: 'dsh-hone: replaced', target, total: next.length, id: entryIdFor(next[index]) }
    })
  }

  /**
   * Delete entries by stable id, all-or-nothing. A missing id leaves the file
   * untouched so a partial deletion cannot silently happen.
   * @param {string} target
   * @param {string[]} ids
   * @param {object} agent
   * @returns {{ok: boolean, message?: string, total?: number, removed?: number, missing?: string[]}}
   */
  removeByIds(target, ids, agent) {
    const loc = this.resolveTarget(target, agent)
    const wanted = [...new Set((Array.isArray(ids) ? ids : []).map((id) => String(id).trim()).filter(Boolean))]
    if (wanted.length === 0) return { ok: false, message: 'dsh-hone: empty ids', target }
    return withLock(loc.dir, () => {
      const reload = this.reload(target, agent)
      if (reload.kind === 'drift') return { ok: false, message: 'dsh-hone: drift guard', target, backup: reload.backup }
      if (reload.kind === 'read-failed') return { ok: false, message: 'dsh-hone: file unreadable', target }
      const entries = reload.entries
      const present = new Set(entries.map((entry) => entryIdFor(entry)))
      const missing = wanted.filter((id) => !present.has(id))
      if (missing.length > 0) return { ok: false, message: 'dsh-hone: missing ids', target, missing }
      const drop = new Set(wanted)
      const next = entries.filter((entry) => !drop.has(entryIdFor(entry)))
      this.write(target, next, agent)
      return { ok: true, message: 'dsh-hone: removed', target, total: next.length, removed: entries.length - next.length }
    })
  }

  /**
   * Drop session-track files whose session no longer exists (deleted session).
   * @param {Iterable<string>} knownIds - session ids still present or live.
   * @returns {number} files removed.
   */
  pruneSessions(knownIds) {
    const known = knownIds instanceof Set ? knownIds : new Set(knownIds)
    const dir = join(this.dir, 'sessions')
    let names
    try {
      names = readdirSync(dir)
    } catch {
      return 0
    }
    let removed = 0
    for (const name of names) {
      if (!name.endsWith('.md')) continue
      const encoded = name.slice(0, -3)
      let id = encoded
      try {
        id = decodeURIComponent(encoded)
      } catch {
        /* keep the encoded name as the id */
      }
      if (known.has(id)) continue
      try {
        rmSync(join(dir, name), { force: true })
        removed += 1
      } catch {
        /* another process may be reading it; try again next start */
      }
    }
    return removed
  }
}
