/**
 * dsh-hone — python work-scenario detection.
 *
 * 手写 py 脚本在 DSH 里是通过 pwsh 调起来的；要评估工具覆盖度，先把
 * 「脚本真的被跑了」这个事实自动记下来。这里只做一件事：从一条 pwsh
 * 命令里找出被 python 执行的 .py 脚本路径（相对路径按当时的 cwd 解析）。
 *
 * 不做 shell 全语法解析：按常见 PowerShell 引用/分隔规则切 token；
 * `-c <code>` 的代码参数单独作为 inline 场景（不是脚本路径）；
 * 处理 `cd <dir>; python rel.py` 与 `$py='…python.exe'; & $py …` 两类常见
 * 写法；路径必须在磁盘上存在，避免把代码字符串里的 ".py" 当成脚本。
 *
 * @module dsh-hone/pywork
 */

import { existsSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'

/** Direct python executable token (python / python3 / pythonw / py, optional full path and .exe). */
const PYTHON_RE = /(?:^|[\s;&|(])(?:&\s*)?["']?(?:[^"'\s]*[\\/])?(?:python(?:3|w)?(?:\.exe)?|py(?:\.exe)?)["']?(?=\s|$)/gi
/** `cd <dir>` / `Set-Location <dir>` command prefix. */
const CD_RE = /(?:^|[;&|\n])\s*(?:cd|set-location)\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/gi
/** `$py = 'C:\...\python.exe'` style assignment. */
const VAR_DEF_RE = /\$([A-Za-z_]\w*)\s*=\s*(?:'([^']*)'|"([^"]*)")/g
/** PowerShell here-string body (`@' ... '@` / `@" ... "@`). */
const HERE_STRING_RE = /@(['"])\r?\n([\s\S]*?)\r?\n\1@/g
/** Bash-style heredoc body (`<<'PY' ... PY`), seen in a few pwsh samples. */
const HEREDOC_RE = /<<\s*['"]?([A-Za-z_]\w*)['"]?\s*\r?\n([\s\S]*?)\r?\n\1\b/g

/**
 * Read command tokens from `start` until a top-level separator (`;`, `|`, newline).
 * Quotes are honored so quoted paths stay one token and `-c` code is one token.
 * @param {string} text
 * @param {number} start
 * @returns {string[]}
 */
function readTokens(text, start) {
  const tokens = []
  let i = start
  while (i < text.length) {
    const ch = text[i]
    if (ch === '\n' || ch === '\r' || ch === ';' || ch === '|') break
    if (/\s/.test(ch)) { i += 1; continue }
    let value = ''
    if (ch === '"' || ch === "'") {
      const quote = ch
      i += 1
      while (i < text.length) {
        const c = text[i]
        // PowerShell double-quoted strings escape with a backtick.
        if (quote === '"' && c === '`' && i + 1 < text.length) {
          value += text[i + 1]
          i += 2
          continue
        }
        if (c === quote) {
          // '' inside a single-quoted string is a literal quote.
          if (quote === "'" && text[i + 1] === "'") {
            value += "'"
            i += 2
            continue
          }
          i += 1
          break
        }
        value += c
        i += 1
      }
    } else {
      while (i < text.length && !/[\s;|]/.test(text[i])) {
        value += text[i]
        i += 1
      }
    }
    if (value !== '') tokens.push(value)
  }
  return tokens
}

/** All cd/Set-Location positions and their target paths. */
function cdEvents(text) {
  const events = []
  CD_RE.lastIndex = 0
  let match
  while ((match = CD_RE.exec(text)) !== null) {
    const target = match[1] ?? match[2] ?? match[3] ?? ''
    if (target !== '') events.push({ index: match.index, target })
  }
  return events
}

/** Variable names assigned a python executable path. */
function pythonVars(text) {
  const names = new Set()
  VAR_DEF_RE.lastIndex = 0
  let match
  while ((match = VAR_DEF_RE.exec(text)) !== null) {
    const value = match[2] ?? match[3] ?? ''
    if (/python(?:3|w)?(?:\.exe)?$/i.test(value.replace(/\\/g, '/'))) names.add(match[1])
  }
  return names
}

/** All python-invocation positions in the command. */
function pythonInvocations(text) {
  const found = []
  PYTHON_RE.lastIndex = 0
  let match
  while ((match = PYTHON_RE.exec(text)) !== null) {
    found.push({ index: match.index, end: match.index + match[0].length })
  }
  for (const name of pythonVars(text)) {
    const re = new RegExp(`&\\s*\\$${name}\\b`, 'gi')
    let m
    while ((m = re.exec(text)) !== null) {
      found.push({ index: m.index, end: m.index + m[0].length })
    }
  }
  return found.sort((a, b) => a.index - b.index)
}

/**
 * Extract hand-written python work scenarios from one pwsh command:
 *   scripts — absolute paths of existing .py files executed by python
 *   inline  — code snippets passed via `python -c <code>`
 *
 * @param {string} command
 * @param {string|undefined} cwd
 * @returns {{scripts: string[], inline: string[]}}
 */
export function extractPythonWork(command, cwd) {
  const text = String(command ?? '')
  if (text.trim() === '') return { scripts: [], inline: [] }
  const cds = cdEvents(text)
  let currentCwd = cwd || process.cwd()
  let cdIndex = 0
  const found = new Set()
  const inline = new Set()

  for (const invocation of pythonInvocations(text)) {
    // Apply only the cd commands that precede this python invocation.
    while (cdIndex < cds.length && cds[cdIndex].index < invocation.index) {
      currentCwd = resolve(currentCwd, cds[cdIndex].target)
      cdIndex += 1
    }
    const tokens = readTokens(text, invocation.end)
    let usesStdin = false
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]
      if (token === '-') {
        usesStdin = true
        continue
      }
      if (token === '-c') {
        // The next token is inline python code, not a script path.
        const code = tokens[i + 1]
        if (code !== undefined && code.trim() !== '') inline.add(code.trim())
        // A python invocation is either -c <code> or a script file; any .py
        // tokens after the code are arguments to the inline code, not scripts.
        break
      }
      if (token.startsWith('-c') && token.length > 2) {
        const code = token.slice(2).trim()
        if (code !== '') inline.add(code)
        break
      }
      if (token.startsWith('-')) continue
      if (!/\.py$/i.test(token)) continue
      if (/[*?\[\]$]/.test(token)) continue
      const absolute = isAbsolute(token) ? token : resolve(currentCwd, token)
      if (existsSync(absolute)) {
        found.add(absolute)
        // A python invocation runs one script; later .py tokens are its args.
        break
      }
    }
    if (usesStdin) {
      // python reading stdin: the code is in a here-string / heredoc before it.
      for (const re of [HERE_STRING_RE, HEREDOC_RE]) {
        re.lastIndex = 0
        let m
        while ((m = re.exec(text)) !== null) {
          const body = String(m[2] ?? '').trim()
          if (body !== '') inline.add(body)
        }
      }
    }
  }
  return { scripts: [...found], inline: [...inline] }
}
