/**
 * dsh-hone — usage ledger.
 *
 * `recall id=<id>` is the only "use" signal: it records `lastUsed` so summary
 * ordering and retirement can tell which entries still earn their place.
 *
 * @module dsh-hone/usage
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { withLock } from './store.js'

/** Path of the usage ledger (entryId → lastUsed ISO). */
export function usageFile(memoryDir) {
  return join(memoryDir, 'USAGE.json')
}

/** Read the usage ledger; a missing/corrupt file reads as empty. */
export function readUsage(memoryDir) {
  try {
    return JSON.parse(readFileSync(usageFile(memoryDir), 'utf8'))
  } catch {
    return {}
  }
}

/** Record one successful full-text recall. */
export function noteUsage(memoryDir, id) {
  if (!id) return
  withLock(memoryDir, () => {
    const usage = readUsage(memoryDir)
    usage[id] = new Date().toISOString()
    mkdirSync(memoryDir, { recursive: true })
    // Atomic replace: a kill during the write cannot leave half a JSON file.
    const path = usageFile(memoryDir)
    const tmp = `${path}.tmp.${process.pid}`
    writeFileSync(tmp, JSON.stringify(usage, null, 2) + '\n')
    renameSync(tmp, path)
  })
}
