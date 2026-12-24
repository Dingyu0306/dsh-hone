/**
 * dsh-hone — injected-track reader shared by the snapshot and the attention
 * evaluator. One scope rule, two readers.
 *
 * @module dsh-hone/tracks
 */

import { gitBranch, parseEntryBranches } from './store.js'

/**
 * The entries a track exposes to this agent: branch scope applied to the key
 * track; memory/user/facts are global. A missing cwd reads as an empty track.
 * @returns {{entries: string[], branch: string | undefined}}
 */
export function trackEntries(store, track, config, agent) {
  const cwd = agent?.session?.header?.cwd
  let entries
  try {
    entries = store.entriesOf(track, agent)
  } catch {
    return { entries: [], branch: undefined }
  }
  const branch = track === 'key' && config.branchFilter !== false && cwd ? gitBranch(cwd) : undefined
  if (branch === undefined) return { entries, branch: undefined }
  return {
    branch,
    entries: entries.filter((entry) => {
      const scope = parseEntryBranches(entry)
      return scope === null || scope.includes(branch)
    }),
  }
}
