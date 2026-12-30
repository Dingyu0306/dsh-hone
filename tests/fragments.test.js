import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FragmentPool, visibleIn } from '../lib/fragments.js'
import { invalidateJsonl } from '../lib/store.js'

function tmp() {
  return mkdtempSync(join(tmpdir(), 'hone-frag-'))
}

const part = (n) => ({ background: `bg-${n}`, conclusion: `fix-${n}`, experience: `exp-${n}` })

test('append stamps time and keeps the three parts', () => {
  const dir = tmp()
  try {
    const pool = new FragmentPool(join(dir, 'FRAGMENTS.jsonl'))
    const r = pool.append({ ...part(1), cwd: 'D:/p' })
    assert.equal(r.ok, true)
    assert.equal(r.count, 1)
    const entries = pool.read()
    assert.equal(entries.length, 1)
    assert.equal(entries[0].background, 'bg-1')
    assert.equal(entries[0].conclusion, 'fix-1')
    assert.equal(entries[0].experience, 'exp-1')
    assert.equal(entries[0].cwd, 'D:/p')
    assert.equal(entries[0].tag, undefined)
    assert.equal(entries[0].kind, undefined)
    assert.ok(entries[0].time)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('cwd visibility: empty cwd visible everywhere, other cwd hidden', () => {
  const dir = tmp()
  try {
    const pool = new FragmentPool(join(dir, 'FRAGMENTS.jsonl'))
    pool.append({ ...part(1), cwd: 'D:/a' })
    pool.append({ ...part(2), cwd: null })
    pool.append({ ...part(3), cwd: 'D:/b' })
    assert.equal(pool.list({ cwd: 'D:/a' }).length, 2)
    assert.equal(pool.list({ cwd: 'D:/b' }).length, 2)
    assert.equal(pool.list({ cwd: 'D:/c' }).length, 1)
    assert.equal(visibleIn({ cwd: null }, 'D:/x'), true)
    assert.equal(visibleIn({ cwd: 'D:/y' }, 'D:/x'), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('JSONL format: one JSON object per line', () => {
  const dir = tmp()
  try {
    const pool = new FragmentPool(join(dir, 'FRAGMENTS.jsonl'))
    pool.append({ ...part(1), cwd: null })
    const lines = readFileSync(join(dir, 'FRAGMENTS.jsonl'), 'utf8').split('\n').filter(Boolean)
    assert.equal(lines.length, 1)
    assert.doesNotThrow(() => JSON.parse(lines[0]))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a corrupt line is skipped instead of炸穿 the whole pool', () => {
  const dir = tmp()
  try {
    const file = join(dir, 'FRAGMENTS.jsonl')
    const pool = new FragmentPool(file)
    pool.append({ ...part('good'), cwd: null })
    const good = readFileSync(file, 'utf8')
    writeFileSync(file, `${good}{"time":"2026-01-01T00:00:00.000Z","tag":"trunc`, 'utf8')
    invalidateJsonl(file)
    assert.doesNotThrow(() => pool.read(), '坏行不应抛异常')
    assert.equal(pool.read().length, 1, '好行应保留')
    assert.equal(pool.list()[0].entry.background, 'bg-good')
    const r = pool.append({ ...part('after'), cwd: null })
    assert.equal(r.ok, true)
    assert.equal(pool.read().length, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('removeByIndices deletes exactly the listed positions', () => {
  const dir = tmp()
  try {
    const pool = new FragmentPool(join(dir, 'FRAGMENTS.jsonl'))
    for (const n of [1, 2, 3, 4]) pool.append({ ...part(n), cwd: null })
    const r = pool.removeByIndices([1, 3])
    assert.equal(r.ok, true)
    assert.equal(r.moved, 2)
    const left = pool.read()
    assert.equal(left.length, 2)
    assert.deepEqual(left.map((e) => e.background), ['bg-2', 'bg-4'])
    assert.equal(pool.removeByIndices([]).ok, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('updateByIndex rewrites exactly one position and preserves its cwd', () => {
  const dir = tmp()
  try {
    const pool = new FragmentPool(join(dir, 'FRAGMENTS.jsonl'))
    pool.append({ ...part(1), cwd: 'D:/p' })
    pool.append({ ...part(2), cwd: 'D:/p' })
    pool.append({ ...part(3), cwd: 'D:/q' })
    const before = pool.read()

    const r = pool.updateByIndex(2, { background: 'merged-bg', conclusion: 'merged-fix', experience: 'merged-exp' })
    assert.equal(r.ok, true)
    assert.equal(r.updated, 1)
    const after = pool.read()
    assert.equal(after.length, 3, 'update never appends')
    assert.deepEqual(after[0], before[0])
    assert.deepEqual(after[2], before[2])
    assert.equal(after[1].background, 'merged-bg')
    assert.equal(after[1].conclusion, 'merged-fix')
    assert.equal(after[1].experience, 'merged-exp')
    assert.equal(after[1].cwd, 'D:/p', 'ownership comes from the original entry')
    assert.equal(pool.updateByIndex(99, part(9)).ok, false)
    assert.equal(pool.updateByIndex(0, part(9)).ok, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('legacy fragments get stable ids; rewrite migrates them to three parts', () => {
  const dir = tmp()
  try {
    const file = join(dir, 'FRAGMENTS.jsonl')
    const legacy = ['one', 'two', 'three'].map((p, i) => ({
      time: `2026-12-0${i + 1}T00:00:00.000Z`, cwd: 'D:/p', tag: `t${i}`, kind: 'experience',
      phenomenon: p, condition: `c${i}`,
    }))
    writeFileSync(file, legacy.map((entry) => JSON.stringify(entry)).join('\n') + '\n')
    invalidateJsonl(file)
    const pool = new FragmentPool(file)
    const ids = pool.read().map((entry) => entry.id)
    assert.equal(ids.length, 3)
    ids.forEach((id) => assert.match(id, /^f-[0-9a-f]{8}$/))
    assert.equal(new Set(ids).size, 3)

    const keep = ids[1]
    pool.removeByIndices([1])
    assert.equal(pool.read()[0].id, keep, 'same id survives a position shift')
    const rewritten = pool.updateById(keep, { background: 'two-bg', conclusion: 'two-fix', experience: 'two-exp' })
    assert.equal(rewritten.ok, true)
    const entry = pool.read()[0]
    assert.equal(entry.id, keep, 'rewrite preserves identity')
    assert.equal(entry.background, 'two-bg')
    assert.equal(entry.tag, undefined)
    assert.equal(entry.phenomenon, undefined)

    const again = new FragmentPool(file)
    assert.equal(again.read()[0].id, keep, 'id is persisted')
    const removed = again.removeByRefs([{ kind: 'id', value: keep }])
    assert.equal(removed.moved, 1)
    assert.equal(again.read().length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('fragment recall usage increments only requested ids and extends TTL', () => {
  const dir = tmp()
  try {
    const file = join(dir, 'FRAGMENTS.jsonl')
    const pool = new FragmentPool(file)
    pool.append({ ...part(1), cwd: null })
    pool.append({ ...part(2), cwd: null })
    const [first, second] = pool.read()
    const rows = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
    rows[0].time = '2020-01-01T00:00:00.000Z'
    writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n', 'utf8')
    invalidateJsonl(file)
    pool.noteRecalls([first.id])
    assert.equal(pool.read()[0].recallCount, 1)
    assert.equal(pool.read()[1].recallCount, undefined)
    assert.equal(pool.expire(60).moved, 0)
    pool.noteRecalls([first.id], Date.now() - 100 * 24 * 60 * 60 * 1000)
    assert.equal(pool.read()[0].recallCount, 2)
    assert.equal(pool.expire(60).moved, 1)
    assert.equal(pool.read()[0].id, second.id)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('expire moves stale fragments out of the pool into the expired file', () => {
  const dir = tmp()
  try {
    const file = join(dir, 'FRAGMENTS.jsonl')
    const pool = new FragmentPool(file)
    pool.append({ ...part('old'), cwd: null })
    pool.append({ ...part('fresh'), cwd: null })
    const rows = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
    rows[0].time = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString()
    writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n', 'utf8')
    invalidateJsonl(file)
    assert.equal(pool.expire(60).moved, 1)
    assert.equal(pool.read().length, 1)
    assert.equal(pool.read()[0].background, 'bg-fresh')
    const expiredRows = readFileSync(pool.expiredFile, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
    assert.equal(expiredRows.length, 1)
    assert.equal(expiredRows[0].background, 'bg-old')
    assert.ok(expiredRows[0].expiredAt)
    assert.equal(pool.expire(0).moved, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
