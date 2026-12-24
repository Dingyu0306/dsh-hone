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

test('append stamps time and keeps fields', () => {
  const dir = tmp()
  try {
    const pool = new FragmentPool(join(dir, 'FRAGMENTS.jsonl'))
    const r = pool.append({ phenomenon: '报好了但没跑', condition: '把改完当成验证完', tag: '证据不足就报完成', kind: 'experience', cwd: 'D:/p' })
    assert.equal(r.ok, true)
    assert.equal(r.count, 1)
    const entries = pool.read()
    assert.equal(entries.length, 1)
    assert.equal(entries[0].tag, '证据不足就报完成')
    assert.equal(entries[0].kind, 'experience')
    assert.equal(entries[0].cwd, 'D:/p')
    assert.ok(entries[0].time)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('cwd visibility: empty cwd visible everywhere, other cwd hidden', () => {
  const dir = tmp()
  try {
    const pool = new FragmentPool(join(dir, 'FRAGMENTS.jsonl'))
    pool.append({ phenomenon: 'p1', condition: 'c1', tag: 't', cwd: 'D:/a' })
    pool.append({ phenomenon: 'p2', condition: 'c2', tag: 't', cwd: null })
    pool.append({ phenomenon: 'p3', condition: 'c3', tag: 't', cwd: 'D:/b' })
    assert.equal(pool.list({ cwd: 'D:/a' }).length, 2)
    assert.equal(pool.list({ cwd: 'D:/b' }).length, 2)
    assert.equal(pool.list({ cwd: 'D:/c' }).length, 1)
    assert.equal(visibleIn({ cwd: null }, 'D:/x'), true)
    assert.equal(visibleIn({ cwd: 'D:/y' }, 'D:/x'), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('removeByTag deletes visible tag entries and keeps the rest', () => {
  const dir = tmp()
  try {
    const pool = new FragmentPool(join(dir, 'FRAGMENTS.jsonl'))
    pool.append({ phenomenon: 'p', condition: 'c', tag: 'a', cwd: 'D:/a' })
    pool.append({ phenomenon: 'p', condition: 'c', tag: 'a', cwd: 'D:/a' })
    pool.append({ phenomenon: 'p', condition: 'c', tag: 'a', cwd: 'D:/b' })
    pool.append({ phenomenon: 'p', condition: 'c', tag: 'b', cwd: 'D:/a' })
    const r = pool.removeByTag('a', { cwd: 'D:/a' })
    assert.equal(r.ok, true)
    assert.equal(r.moved, 2)
    assert.equal(pool.read().length, 2)
    // the other project's entry survives
    assert.equal(pool.list({ cwd: 'D:/b', tag: 'a' }).length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('removeByTag with no matches is a no-op', () => {
  const dir = tmp()
  try {
    const pool = new FragmentPool(join(dir, 'FRAGMENTS.jsonl'))
    const r = pool.removeByTag('missing', { cwd: 'D:/a' })
    assert.equal(r.moved, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('JSONL format: one JSON object per line', () => {
  const dir = tmp()
  try {
    const pool = new FragmentPool(join(dir, 'FRAGMENTS.jsonl'))
    pool.append({ phenomenon: 'p', condition: 'c', tag: 't', cwd: null })
    const lines = readFileSync(join(dir, 'FRAGMENTS.jsonl'), 'utf8').split('\n').filter(Boolean)
    assert.equal(lines.length, 1)
    assert.doesNotThrow(() => JSON.parse(lines[0]))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a corrupt line is skipped instead of炸穿 the whole pool', () => {
  // 回归：碎片池曾用私有 readJsonl，单行坏 JSON 直接抛异常，一路炸穿
  // renderSnapshot（整张快照注入失败）。坏行必须被跳过、其余照常。
  const dir = tmp()
  try {
    const file = join(dir, 'FRAGMENTS.jsonl')
    const pool = new FragmentPool(file)
    pool.append({ phenomenon: 'good one', condition: 'c', tag: 't', cwd: null })
    const good = readFileSync(file, 'utf8')
    // 追加一行被截断的 JSON（模拟写入中断）
    writeFileSync(file, `${good}{"time":"2026-01-01T00:00:00.000Z","tag":"trunc`, 'utf8')
    // 绕过 writeJsonl 的直接写不会自动失效解析缓存，手动失效以模拟「外部进程写入」
    invalidateJsonl(file)

    assert.doesNotThrow(() => pool.read(), '坏行不应抛异常')
    assert.equal(pool.read().length, 1, '好行应保留')
    assert.equal(pool.list().length, 1)
    assert.equal(pool.list()[0].entry.tag, 't')

    // 写入路径仍然可用（不会被坏行卡死）
    const r = pool.append({ phenomenon: 'after corruption', condition: 'c', tag: 'u', cwd: null })
    assert.equal(r.ok, true)
    assert.equal(pool.read().length, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('removeByIndices deletes exactly the listed positions', () => {
  // 回归：归纳读取是「全池跨 tag」，归档却只认单个 tag，AI 跨 tag 归并后
  // 必须连调多次。按序号批量归档才与读取协议对齐。
  const dir = tmp()
  try {
    const pool = new FragmentPool(join(dir, 'FRAGMENTS.jsonl'))
    pool.append({ phenomenon: 'p1', condition: 'c', tag: 'a', cwd: null })
    pool.append({ phenomenon: 'p2', condition: 'c', tag: 'b', cwd: null })
    pool.append({ phenomenon: 'p3', condition: 'c', tag: 'c', cwd: null })
    pool.append({ phenomenon: 'p4', condition: 'c', tag: 'd', cwd: null })

    const r = pool.removeByIndices([1, 3])
    assert.equal(r.ok, true)
    assert.equal(r.moved, 2)
    const left = pool.read()
    assert.equal(left.length, 2)
    assert.deepEqual(left.map((e) => e.phenomenon), ['p2', 'p4'])
    // 空序号不做任何事
    assert.equal(pool.removeByIndices([]).ok, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('updateByIndex rewrites exactly one position and preserves its cwd', () => {
  const dir = tmp()
  try {
    const pool = new FragmentPool(join(dir, 'FRAGMENTS.jsonl'))
    pool.append({ phenomenon: 'p1', condition: 'c1', tag: 'a', kind: 'method', cwd: 'D:/p' })
    pool.append({ phenomenon: 'p2', condition: 'c2', tag: 'b', kind: 'experience', cwd: 'D:/p' })
    pool.append({ phenomenon: 'p3', condition: 'c3', tag: 'c', kind: 'knowledge', cwd: 'D:/q' })
    const before = pool.read()

    const r = pool.updateByIndex(2, { phenomenon: 'merged', condition: 'cc', tag: 'tt', kind: 'knowledge' })
    assert.equal(r.ok, true)
    assert.equal(r.updated, 1)
    const after = pool.read()
    assert.equal(after.length, 3, 'update never appends')
    assert.deepEqual(after[0], before[0])
    assert.deepEqual(after[2], before[2])
    assert.equal(after[1].phenomenon, 'merged')
    assert.equal(after[1].condition, 'cc')
    assert.equal(after[1].tag, 'tt')
    assert.equal(after[1].kind, 'knowledge')
    assert.equal(after[1].cwd, 'D:/p', 'ownership comes from the original entry')

    const missing = pool.updateByIndex(99, { phenomenon: 'x', condition: 'x', tag: 't', kind: 'method' })
    assert.equal(missing.ok, false)
    assert.equal(pool.read().length, 3)
    assert.equal(pool.updateByIndex(0, { phenomenon: 'x', condition: 'x', tag: 't', kind: 'method' }).ok, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('legacy fragments get stable ids; ids survive rewrite and earlier deletions', () => {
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
    assert.equal(pool.read()[1].phenomenon, 'two', 'migration leaves content alone')

    const keep = ids[1]
    pool.removeByIndices([1])
    assert.equal(pool.read()[0].id, keep, 'same id survives a position shift')
    const rewritten = pool.updateById(keep, { phenomenon: 'two-shorter', condition: 'c', tag: 'merged', kind: 'method' })
    assert.equal(rewritten.ok, true)
    assert.equal(pool.read()[0].id, keep, 'rewrite preserves identity')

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
    pool.append({ phenomenon: 'p1', condition: 'c', tag: 't', kind: 'method', cwd: null })
    pool.append({ phenomenon: 'p2', condition: 'c', tag: 't', kind: 'method', cwd: null })
    const [first, second] = pool.read()
    const rows = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
    rows[0].time = '2020-01-01T00:00:00.000Z'
    writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n', 'utf8')
    invalidateJsonl(file)
    pool.noteRecalls([first.id])
    assert.equal(pool.read()[0].recallCount, 1)
    assert.equal(pool.read()[1].recallCount, undefined, 'unreturned fragments do not gain usage')
    assert.equal(pool.expire(60).moved, 0, 'a recent recall keeps an old fragment alive')
    pool.noteRecalls([first.id], Date.now() - 100 * 24 * 60 * 60 * 1000)
    assert.equal(pool.read()[0].recallCount, 2, 'recall count is cumulative')
    assert.equal(pool.expire(60).moved, 1, 'fully inactive fragments still expire')
    assert.equal(pool.read()[0].id, second.id)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('expire moves stale fragments out of the pool into the expired file', () => {
  // 碎片池滚到 150+ 条时「待归纳」就永远没有信息量——孤悬太久的碎片要
  // 自动出池。不是删除：挪进 FRAGMENTS-expired.jsonl，留痕迹。
  const dir = tmp()
  try {
    const file = join(dir, 'FRAGMENTS.jsonl')
    const pool = new FragmentPool(file)
    pool.append({ phenomenon: 'old one', condition: 'c', tag: 'a', cwd: null })
    pool.append({ phenomenon: 'fresh one', condition: 'c', tag: 'b', cwd: null })

    // 把第一条的时间改到 90 天前
    const rows = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
    rows[0].time = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString()
    writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n', 'utf8')
    invalidateJsonl(file)

    const moved = pool.expire(60)
    assert.equal(moved.moved, 1)
    assert.equal(pool.read().length, 1, '只留下没过期的')
    assert.equal(pool.read()[0].phenomenon, 'fresh one')
    const expiredRows = readFileSync(pool.expiredFile, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
    assert.equal(expiredRows.length, 1)
    assert.equal(expiredRows[0].phenomenon, 'old one')
    assert.ok(expiredRows[0].expiredAt, '过期的碎片要盖时间戳')

    // 关掉 TTL（0）= 不清理
    assert.equal(pool.expire(0).moved, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
