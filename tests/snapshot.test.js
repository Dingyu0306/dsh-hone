import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryStore, entryIdFor } from '../lib/store.js'
import { renderSnapshot } from '../lib/snapshot.js'
import { readUsage, noteUsage, usageFile } from '../lib/usage.js'
import { resolveConfig } from '../lib/config.js'

function setup(overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'hone-snap-'))
  const config = resolveConfig({ memoryDir: dir, branchFilter: false, ...overrides })
  const store = new MemoryStore(dir)
  return { dir, config, store, agent: { session: { header: { cwd: 'D:/p' } } } }
}

function cleanup(dir) {
  rmSync(dir, { recursive: true, force: true })
}

test('snapshot injects only memory state: full mode carries ids and no procedural nudges', () => {
  const { dir, config, store, agent } = setup()
  try {
    store.add('key', 'short fact one', agent)
    store.add('key', 'short fact two', agent)
    const text = renderSnapshot(config, { store }, agent)
    assert.ok(text.includes('## 本项目关键记忆（避免走弯路的最关键 1–2 句）'))
    assert.ok(text.includes('short fact one'))
    assert.ok(text.includes('short fact two'))
    assert.match(text, /- \[[0-9a-f]{8}\] (?:\[\d{4}-\d{2}-\d{2}\] )?short fact one/)
    assert.ok(!text.includes('每轮收尾'), '不再有常驻收尾纪律')
    assert.ok(!text.includes('待处理'), '不再有常驻行动提示')
    assert.ok(!text.includes('碎片待归纳'), '碎片积压由程序触发消息')
  } finally {
    cleanup(dir)
  }
})

test('large track switches to summary mode; old entries stay queryable by id', () => {
  const { dir, config, store, agent } = setup()
  try {
    for (let i = 0; i < 5; i++) store.add('key', `entry number ${i}\nSECRET BODY LINE`, agent)
    const text = renderSnapshot(config, { store }, agent)
    assert.ok(text.includes('摘要'))
    assert.ok(text.includes('memory recall id='))
    assert.ok(/\[[0-9a-f]{8}\]/.test(text))
    assert.ok(!text.includes('SECRET BODY LINE'))
    for (let i = 0; i < 5; i++) assert.ok(text.includes(`entry number ${i}`), `cue for entry ${i} must stay visible`)
    assert.ok(!text.includes('另有'), 'summary mode must not hide entries behind a count')
  } finally {
    cleanup(dir)
  }
})

test('summary mode sorts by lastUsed descending and keeps newest use on top', () => {
  const { dir, config, store, agent } = setup()
  try {
    for (let i = 0; i < 5; i++) store.add('key', `entry ${i}`, agent)
    const entries = store.entriesOf('key', agent)
    const ids = entries.map(entryIdFor)
    writeFileSync(usageFile(dir), JSON.stringify({
      [ids[0]]: '2026-01-01T00:00:00.000Z',
      [ids[4]]: '2026-06-01T00:00:00.000Z',
    }))
    assert.equal(readUsage(dir)[ids[4]], '2026-06-01T00:00:00.000Z')
    noteUsage(dir, ids[3])
    const text = renderSnapshot(config, { store }, agent)
    const pos4 = text.indexOf(`[${ids[4]}]`)
    const pos0 = text.indexOf(`[${ids[0]}]`)
    assert.ok(pos4 !== -1 && pos0 !== -1)
    assert.ok(pos4 < pos0, 'recently used entry should come first')
  } finally {
    cleanup(dir)
  }
})

test('a large user profile keeps every rule cue visible instead of a trailing count', () => {
  const { dir, config, store, agent } = setup()
  try {
    for (let i = 0; i < 25; i++) store.add('user', `[summary:rule ${i} cue] rule ${i} body`, agent)
    const text = renderSnapshot(config, { store }, agent)
    assert.ok(text.includes('## 用户档案'))
    for (let i = 0; i < 25; i++) assert.ok(text.includes(`rule ${i} cue`), `user rule ${i} must stay visible`)
    assert.ok(!text.includes('另有'), 'user rules must not be hidden behind a trailing count')
  } finally {
    cleanup(dir)
  }
})

test('memory and user tracks inject with the same rules; missing tracks are omitted', () => {
  const { dir, config, store, agent } = setup()
  try {
    const empty = renderSnapshot(config, { store }, agent)
    assert.ok(!empty.includes('## 长期记忆'))
    assert.ok(!empty.includes('## 用户档案'))
    store.add('memory', 'global env fact', agent)
    store.add('user', 'prefers articles', agent)
    const text = renderSnapshot(config, { store }, agent)
    assert.ok(text.includes('## 长期记忆'))
    assert.ok(text.includes('global env fact'))
    assert.ok(text.includes('## 用户档案'))
    assert.ok(text.includes('prefers articles'))
  } finally {
    cleanup(dir)
  }
})

test('session track injects only into its own session', () => {
  const { dir, config, store } = setup()
  try {
    const a = { id: 'sess-a', session: { header: { cwd: 'D:/p' } } }
    const b = { id: 'sess-b', session: { header: { cwd: 'D:/p' } } }
    store.add('session', 'private to a', a)
    const textA = renderSnapshot(config, { store }, a)
    const textB = renderSnapshot(config, { store }, b)
    assert.ok(textA.includes('## 本会话记忆'))
    assert.ok(textA.includes('private to a'))
    assert.ok(!textB.includes('private to a'))
    assert.ok(!textA.includes('## 长期记忆'))
  } finally {
    cleanup(dir)
  }
})

test('snapshot text is stable across renders when memory is unchanged', () => {
  const { dir, config, store, agent } = setup()
  try {
    store.add('memory', 'global fact', agent)
    const a = renderSnapshot(config, { store }, agent)
    const b = renderSnapshot(config, { store }, agent)
    assert.equal(a, b)
  } finally {
    cleanup(dir)
  }
})

test('maxSnapshotChars remains a hard budget and says so', () => {
  const { dir, config, store, agent } = setup({ maxSnapshotChars: 120 })
  try {
    for (let i = 0; i < 10; i++) store.add('memory', `fact ${i} ${'x'.repeat(50)}`, agent)
    const text = renderSnapshot(config, { store }, agent)
    assert.ok(text.includes('快照超过 120 字符'), text)
    assert.ok(text.length <= 140)
  } finally {
    cleanup(dir)
  }
})
