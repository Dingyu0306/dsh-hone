import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FeedbackStore, createFeedbackService, formatFeedbackMessage } from '../lib/feedback.js'

const TARGET = 'session-maintainer'

function setup(options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'hone-feedback-'))
  const store = new FeedbackStore(join(dir, 'FEEDBACK.jsonl'))
  writeFileSync(join(dir, 'FEEDBACK_TARGET.txt'), `${TARGET}\n`, 'utf8')
  const calls = []
  const controller = {
    async prompt(request, signal) {
      calls.push({ request, signal })
      return { accepted: true }
    },
  }
  const service = createFeedbackService({ store, getController: () => controller, ...options })
  const agent = { id: 'session-reporter', session: { header: { cwd: 'D:/p' } } }
  return { dir, store, calls, controller, service, agent }
}

function cleanup(dir) {
  rmSync(dir, { recursive: true, force: true })
}

test('feedback records the report and queues a maintenance prompt', async () => {
  const env = setup()
  try {
    const result = await env.service.submit({
      agent: env.agent,
      content: 'memory 提示词太长：每次触发都带满了旧方法，应该按需给。',
      signal: { aborted: false },
    })
    assert.equal(result.ok, true)
    assert.equal(result.target, TARGET)
    assert.match(result.id, /^[0-9a-f-]{36}$/)
    assert.equal(env.calls.length, 1)

    const { request, signal } = env.calls[0]
    assert.equal(request.sessionId, TARGET)
    assert.equal(request.mode, 'queue')
    assert.equal(typeof request.requestId, 'string')
    assert.ok(request.requestId.length > 0)
    assert.equal(request.content.length, 1)
    assert.equal(request.content[0].type, 'text')
    assert.ok(request.content[0].text.includes('memory 提示词太长'))
    assert.ok(request.content[0].text.includes('session-reporter'))
    assert.ok(request.content[0].text.includes('D:/p'))
    assert.ok(request.content[0].text.includes('组织改进'))
    assert.ok(request.content[0].text.includes('DSH 插件面'))
    assert.equal(signal.aborted, false)

    const [record] = env.store.read()
    assert.equal(record.fromSessionId, 'session-reporter')
    assert.equal(record.cwd, 'D:/p')
    assert.equal(record.targetSessionId, TARGET)
    assert.equal(record.content, 'memory 提示词太长：每次触发都带满了旧方法，应该按需给。')
    assert.equal(record.deliveryError, null)
    assert.ok(record.deliveredAt)
    assert.ok(formatFeedbackMessage(record).includes('请在本会话核证并组织改进'))
    assert.ok(formatFeedbackMessage(record).includes('哪一层'))
  } finally {
    cleanup(env.dir)
  }
})

test('feedback refuses empty reports, self-reports, missing targets and missing channels', async () => {
  const env = setup()
  try {
    const empty = await env.service.submit({ agent: env.agent, content: '   ' })
    assert.equal(empty.ok, false)
    assert.equal(empty.reason, 'empty')

    const self = await env.service.submit({ agent: { id: TARGET }, content: 'loop?' })
    assert.equal(self.ok, false)
    assert.equal(self.reason, 'self')

    const noSession = await env.service.submit({ agent: {}, content: 'who am I' })
    assert.equal(noSession.ok, false)
    assert.equal(noSession.reason, 'no-session')

    writeFileSync(join(env.dir, 'FEEDBACK_TARGET.txt'), '   \n', 'utf8')
    const noTarget = await env.service.submit({ agent: env.agent, content: 'no target' })
    assert.equal(noTarget.ok, false)
    assert.equal(noTarget.reason, 'no-target')

    writeFileSync(join(env.dir, 'FEEDBACK_TARGET.txt'), `${TARGET}\n`, 'utf8')
    const unavailable = await createFeedbackService({ store: env.store, getController: () => undefined })
      .submit({ agent: env.agent, content: 'no controller' })
    assert.equal(unavailable.ok, false)
    assert.equal(unavailable.reason, 'unavailable')
    assert.equal(env.store.read().length, 0, 'refused reports must not enter the log')
    assert.equal(env.calls.length, 0)
  } finally {
    cleanup(env.dir)
  }
})

test('a failed delivery stays in the feedback log and can be reported back', async () => {
  const env = setup()
  try {
    const failing = createFeedbackService({
      store: env.store,
      getController: () => ({ async prompt() { throw new Error('maintenance session offline') } }),
    })
    const result = await failing.submit({ agent: env.agent, content: 'this one should be kept' })
    assert.equal(result.ok, false)
    assert.equal(result.reason, 'delivery')
    assert.match(result.error, /maintenance session offline/)
    assert.ok(result.id)

    const [record] = env.store.read()
    assert.equal(record.id, result.id)
    assert.equal(record.deliveredAt, null)
    assert.match(record.deliveryError, /maintenance session offline/)
    assert.equal(readFileSync(join(env.dir, 'FEEDBACK.jsonl'), 'utf8').trim().split('\n').length, 1)
  } finally {
    cleanup(env.dir)
  }
})

test('multiple reports from the same session in one short window become one digest', async () => {
  const env = setup({ windowMs: 40 })
  try {
    const reports = [
      '一、碎片编号会漂移；建议给稳定 id。',
      '二、recall 默认输出全文太重；建议索引模式。',
      '三、反馈应合并投递。',
    ]
    const results = await Promise.all(reports.map((content) => env.service.submit({ agent: env.agent, content })))
    assert.equal(env.calls.length, 1, 'one maintenance prompt for the batch')
    assert.equal(results.filter((r) => r.ok).length, 3)
    assert.equal(new Set(results.map((r) => r.id)).size, 3)
    const text = env.calls[0].request.content[0].text
    assert.ok(text.includes('合并 3 条'))
    for (const result of results) assert.ok(text.includes(result.id), 'digest keeps every feedback id')
    for (const report of reports) assert.ok(text.includes(report), 'digest keeps every content')
    for (const record of env.store.read()) assert.ok(record.deliveredAt)
  } finally {
    cleanup(env.dir)
  }
})
