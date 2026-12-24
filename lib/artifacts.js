/**
 * dsh-hone — artifact inventory for placement reviews.
 *
 * 「落位巡检」要把判据落到物件（技能/插件/规则/脚本）上，前提是知道现有哪些
 * 物件。产物归运行时管，所以这里不建台账、不落盘：每次巡检现扫文件系统——
 * 技能目录、当前 profile 的插件依赖、常驻规则文件。物件本身是唯一真源，
 * 巡检不会因为登记的台账漏掉新增物件。
 *
 * @module dsh-hone/artifacts
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'

/** Sorted child directory names (missing directory reads as empty). */
function childDirs(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .map((entry) => entry.name)
      .filter((name) => !name.startsWith('.'))
      .sort((a, b) => a.localeCompare(b))
  } catch {
    return []
  }
}

/** Skills are directories under ~/.agents/skills that carry a SKILL.md. */
function listSkills(home) {
  const root = join(home, '.agents', 'skills')
  return childDirs(root).filter((name) => existsSync(join(root, name, 'SKILL.md')))
}

/** Resolve a local dependency spec (`link:...` / `file:...`) to a filesystem path. */
function localSpecPath(spec, profileDir) {
  const text = String(spec ?? '').trim()
  const match = /^(?:link|file):(.+)$/.exec(text)
  if (match === null) return undefined
  const value = match[1].trim()
  if (value === '') return undefined
  return isAbsolute(value) ? value : join(profileDir, value)
}

/**
 * Plugins come from the current profile's package.json: local plugin deps
 * (`dsh-*` / `@local/*`) plus non-core bundles in `dsh.profile.bundles`.
 * Names stay stable; local ones also carry their source path (handy as a
 * placement target). If the profile manifest is unreadable, fall back to the
 * source plugin directory.
 */
function listPlugins(profileDir, dshHome) {
  const found = new Map()
  try {
    const pkg = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'))
    for (const [name, spec] of Object.entries(pkg.dependencies ?? {})) {
      if (!/^(dsh-|@local\/)/.test(name)) continue
      found.set(name, localSpecPath(spec, profileDir))
    }
    for (const name of pkg.dsh?.profile?.bundles ?? []) {
      const text = String(name ?? '')
      if (text === '' || text.startsWith('@deepseek-ai/')) continue
      if (!found.has(text)) found.set(text, undefined)
    }
  } catch {
    // 读不到 profile 清单就退回源插件目录（仍能发现本地插件）。
  }
  if (found.size === 0) {
    for (const name of childDirs(join(dshHome, 'plugins'))) {
      found.set(name, join(dshHome, 'plugins', name))
    }
  }
  return [...found.entries()]
    .map(([name, path]) => ({ name, path }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** Always-on rule/doc files that can receive a placement. */
function listRules({ home, dshHome, cwd }) {
  const candidates = [
    join(home, '.agents', 'user-core.md'),
    join(dshHome, 'AGENTS.md'),
    cwd ? join(cwd, 'AGENTS.md') : undefined,
  ].filter(Boolean)
  const seen = new Set()
  return candidates.filter((path) => {
    const key = path.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return existsSync(path)
  })
}

/**
 * Scan the conventional artifact locations. Read-only, never throws on a
 * missing directory.
 *
 * @param {object} [options]
 * @param {string} [options.home] - user home (defaults to os.homedir()).
 * @param {string} [options.dshHome] - DSH home (DSH_HOME, else ~/.dsh).
 * @param {string} [options.profileDir] - profile dir (DSH_PROFILE_DIR, else
 *   profiles/<DSH_PROFILE|desktop>).
 * @param {string} [options.cwd] - session cwd (for the project's AGENTS.md).
 * @returns {{profile: string, skills: string[], plugins: Array<{name: string, path?: string}>, rules: string[]}}
 */
export function listArtifacts(options = {}) {
  const home = options.home || homedir()
  const dshHome = options.dshHome || process.env.DSH_HOME || join(home, '.dsh')
  const profile = options.profile || process.env.DSH_PROFILE || 'desktop'
  const profileDir = options.profileDir
    || process.env.DSH_PROFILE_DIR
    || join(dshHome, 'profiles', profile)
  return {
    profile: basename(profileDir) || profile,
    skills: listSkills(home),
    plugins: listPlugins(profileDir, dshHome),
    rules: listRules({ home, dshHome, cwd: options.cwd }),
  }
}
