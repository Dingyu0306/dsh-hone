/**
 * dsh-hone — config resolution.
 *
 * Defaults ← profile config (cordis.patch.yml `config:` block) → validation.
 *
 * Naming: every key that governs the three injected tracks (memory / user /
 * key) carries no track prefix — one mechanism, three tracks. Per-track
 * values are keyed by track name (`limit.memory`, `limit.user`, `limit.key`).
 *
 * @module dsh-hone/config
 */

import { homedir } from 'node:os'
import { join } from 'node:path'

/** The injected tracks, in snapshot order (nearest to the task first): session → project → global. */
export const INJECTED_TRACKS = ['session', 'key', 'memory', 'user']

export const DEFAULTS = {
  memoryDir: null,              // null → <dshHome>/hone

  // ── 渐进披露（三条注入轨共用）──
  progressiveDisclosure: 'auto', // 'auto' | 'off' | 'on' — auto=小数据量全量、大数据量摘要
  fullInjectThreshold: 3,        // auto: entries ≤ this → full inject
  fullInjectCharLimit: 1500,     // auto: total chars ≤ this → full inject
  branchFilter: true,            // key 轨：只注入 branch 范围匹配当前分支的条目

  // ── 代谢 ──
  fragmentPoolThreshold: 5,      // 碎片池总量 ≥ this → 触发归纳提示（归并由 AI 语义判断）
  fragmentTtlDays: 0,            // 0 = 永不自动过期；只有 AI/用户 forget 才移出碎片（>0 才启用旧 TTL 清理）
  compactionExtract: true,       // compact 结束时用同一个模型顺手提炼碎片/facts（自动、无感）
  shapeRetentionDays: 0,         // 0 = 不自动清理手写 pwsh / py 原始流水（默认）；只有 AI 用 memory forget 才删

  // ── 容量软上限（超了快照提示，不阻塞）──
  limit: { memory: 50, user: 50, key: 50, session: 50, facts: 50 },
  compressTarget: { memory: 25, user: 25, key: 25, session: 25, facts: 25 },

  // ── failure 轨（程序自动维护）──
  failureLimit: 100,             // 全局 + 项目合计软上限

  // ── 脚本账本（程序自动收集 .py 脚本）──
  scriptsLimit: 100,             // 超限自动淘汰最旧非候选；已到阈值的候选保留
  scriptsRepeatThreshold: 5,     // 保留兼容字段（旧版代码侧重复判定；现在相似性只由 LLM 判断）
  scriptsDailyRuns: 100,         // 今日手写 py 形状调用 ≥ this 次 → 触发 scripts 提醒（含 python）

  // ── pwsh 命令账本（程序自动收集命令形状）──
  pwshLimit: 300,                // 超限自动淘汰最旧非候选；已到阈值的候选保留
  pwshRepeatThreshold: 5,        // 保留兼容字段（旧版代码侧重复判定；现在相似性只由 LLM 判断）
  pwshDailyRuns: 500,            // 今日手写 pwsh 命令调用 ≥ this 次 → 触发 pwsh 提醒

  // ── registered-tool usage review ──
  toolUsageLowCalls: 0,          // registered tool with ≤ this many calls → review candidate
  toolUsageReviewDays: 30,       // only after this many days registered (long-running system; avoid nagging on fresh tools)

  maxSnapshotChars: 24000,       // 快照体积硬上限（超了截断并提示——防止注入面无限膨胀）

  snapshotOrder: 500,            // systemPrompt context order
  toolName: 'memory',
}

/** Keys accepted as numbers at the top level. */
const NUMERIC = [
  'fullInjectThreshold', 'fullInjectCharLimit', 'fragmentPoolThreshold',
  'failureLimit', 'scriptsLimit', 'snapshotOrder',
  'pwshLimit', 'pwshRepeatThreshold', 'scriptsRepeatThreshold',
  'scriptsDailyRuns', 'pwshDailyRuns', 'shapeRetentionDays',
  'maxSnapshotChars', 'fragmentTtlDays',
  'toolUsageLowCalls', 'toolUsageReviewDays',
]

/** Tracks that carry a soft limit + compress target. */
const LIMITED = ['memory', 'user', 'key', 'session', 'facts']

/** Drop undefined/null values so DEFAULTS actually apply. */
function pickDefined(config) {
  const out = {}
  for (const [key, value] of Object.entries(config ?? {})) {
    if (value !== undefined) out[key] = value
  }
  return out
}

/** Merge one per-track map: defaults ← caller (caller may omit tracks). */
function mergeTrackMap(defaults, given) {
  const out = { ...defaults }
  for (const track of LIMITED) {
    const value = given?.[track]
    if (value !== undefined && value !== null) out[track] = Number(value)
  }
  return out
}

/**
 * Resolve and validate the runtime config.
 * @param {object} [config] - raw plugin config from cordis.
 * @returns {object} resolved config.
 */
export function resolveConfig(config = {}) {
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
  const raw = pickDefined(config)
  const merged = { ...DEFAULTS, ...raw }

  merged.memoryDir = merged.memoryDir ? String(merged.memoryDir) : join(dshHome, 'hone')
  merged.limit = mergeTrackMap(DEFAULTS.limit, raw.limit)
  merged.compressTarget = mergeTrackMap(DEFAULTS.compressTarget, raw.compressTarget)

  if (!['auto', 'off', 'on'].includes(merged.progressiveDisclosure)) {
    throw new Error('dsh-hone: progressiveDisclosure 必须是 auto/off/on')
  }
  for (const key of NUMERIC) {
    if (!Number.isFinite(Number(merged[key])) || Number(merged[key]) < 0) {
      throw new Error(`dsh-hone: ${key} 必须是非负数`)
    }
    merged[key] = Number(merged[key])
  }
  for (const track of LIMITED) {
    for (const [name, map] of [['limit', merged.limit], ['compressTarget', merged.compressTarget]]) {
      if (!Number.isFinite(map[track]) || map[track] < 0) {
        throw new Error(`dsh-hone: ${name}.${track} 必须是非负数`)
      }
    }
    if (merged.compressTarget[track] > merged.limit[track]) {
      throw new Error(`dsh-hone: compressTarget.${track} 不能大于 limit.${track}`)
    }
  }
  if (typeof merged.toolName !== 'string' || merged.toolName.trim() === '') {
    throw new Error('dsh-hone: toolName 不能为空')
  }
  return merged
}
