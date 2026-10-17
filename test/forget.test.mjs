// @ts-check
// The engine end to end: write, verify, drift, the user's six controls, guards.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Forget } from '../lib/forget.mjs'
import { DAY } from '../lib/model.mjs'
import { MemoryOnlyStore, MemoryStore } from '../lib/store.mjs'

const T0 = Date.UTC(2026, 9, 1)

function setup() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'dsh-forget-engine-'))
  let now = T0
  const forget = new Forget({ store: new MemoryOnlyStore(), now: () => now, config: { maintainEveryMs: 0 } })
  const where = { workspace: root, root, sessionId: 's1' }
  return {
    root, forget, where,
    /** @param {number} days */
    advance(days) { now += days * DAY },
    cleanup() { rmSync(root, { recursive: true, force: true }) },
  }
}

test('an implemented decision is checked on write and dropped from the present when the repo moves on', async () => {
  const s = setup()
  try {
    writeFileSync(path.join(s.root, 'package.json'), JSON.stringify({ packageManager: 'pnpm@9.1.0' }))
    const r = await s.forget.propose({
      text: 'Use pnpm, not npm', category: 'decision', source: 'observed', adoption: 'implemented',
      why: 'install and script commands should use pnpm',
      probe: { type: 'json_equals', path: 'package.json', key: 'packageManager', value: 'pnpm@9.1.0' },
    }, s.where)
    assert.equal(r.code, 'STORED_VERIFIED')
    await s.forget.prepare(s.where)
    assert.match(s.forget.section(s.where), /Confirmed[\s\S]*Use pnpm/)

    s.advance(200)
    writeFileSync(path.join(s.root, 'package.json'), JSON.stringify({ packageManager: 'npm@10.0.0' }))
    await s.forget.prepare(s.where)
    const section = s.forget.section(s.where)
    assert.match(section, /No longer true[\s\S]*Use pnpm[\s\S]*packageManager is now "npm@10\.0\.0"/)
    assert.doesNotMatch(section, /Confirmed[\s\S]*Use pnpm, not npm \(/)
  } finally { s.cleanup() }
})

test('"implemented" without evidence in the workspace stays a candidate', async () => {
  const s = setup()
  try {
    const r = await s.forget.propose({
      text: 'Database is ClickHouse', category: 'decision', source: 'observed', adoption: 'implemented', why: 'queries target ClickHouse',
      probe: { type: 'file_contains', path: 'config/db.yml', text: 'clickhouse' },
    }, s.where)
    assert.equal(r.verdict, 'candidate')
    assert.equal(r.code, 'NOT_IMPLEMENTED')
    assert.doesNotMatch(s.forget.section(s.where), /ClickHouse/)
  } finally { s.cleanup() }
})

test('people change: contradictions mark a preference as outdated, then release it', async () => {
  const s = setup()
  try {
    const r = await s.forget.propose({ text: 'Write reports in English', category: 'boundary', source: 'user_explicit', quote: 'reports in English from now on', why: 'report language' }, s.where)
    const id = /** @type {string} */ (r.record?.id)
    s.forget.feedback({ id, outcome: 'contradicted', quote: '这份用中文写' })
    s.forget.feedback({ id, outcome: 'contradicted', quote: '还是中文吧' })
    assert.match(s.forget.section(s.where), /Possibly outdated[\s\S]*Write reports in English/)
    s.forget.feedback({ id, outcome: 'contradicted', quote: '中文' })
    const last = s.forget.feedback({ id, outcome: 'contradicted', quote: '以后中文' })
    assert.equal(last.verdict, 'released')
    assert.doesNotMatch(s.forget.section(s.where), /Write reports in English/)
    assert.equal(s.forget.search({ history: true }, s.where)[0].status, 'archived')
  } finally { s.cleanup() }
})

test('the six controls: see, trace, correct, mute, delete, start fresh', async () => {
  const s = setup()
  try {
    const r = await s.forget.propose({ text: 'Keep reports to three paragraphs', category: 'boundary', source: 'user_explicit', quote: 'from now on, three paragraphs max', why: 'report length' }, s.where)
    const id = /** @type {string} */ (r.record?.id)

    assert.match(s.forget.command('list', s.where).text, new RegExp(id))                       // 能看见
    assert.match(s.forget.command(`why ${id}`, s.where).text, /from now on, three paragraphs max/) // 能知道从何而来

    assert.equal(s.forget.command(`edit ${id} Keep reports short only for status updates`, s.where).kind, 'success') // 能修改错误概括
    assert.match(s.forget.command(`why ${id}`, s.where).text, /was: “Keep reports to three paragraphs”/)

    s.forget.command(`mute ${id}`, s.where)                                                    // 能要求不再参与推理
    assert.doesNotMatch(s.forget.section(s.where), /status updates/)
    s.forget.command(`unmute ${id}`, s.where)
    assert.match(s.forget.section(s.where), /status updates/)

    s.forget.command('fresh', s.where)                                                         // 能开启不受影响的新对话
    assert.equal(s.forget.section(s.where), '')
    assert.match(s.forget.section({ ...s.where, sessionId: 's2' }), /status updates/, 'only this session is fresh')
    s.forget.command('fresh off', s.where)

    assert.equal(s.forget.command(`delete ${id}`, s.where).kind, 'success')                   // 能彻底删除
    assert.equal(s.forget.store.get(id), undefined)
    assert.equal(s.forget.command(`why ${id}`, s.where).kind, 'error')
  } finally { s.cleanup() }
})

test('a candidate takes effect only when the user confirms it', async () => {
  const s = setup()
  try {
    const r = await s.forget.propose({ text: 'The user prefers conservative plans', category: 'boundary', source: 'inferred', why: 'plan style' }, s.where)
    const id = /** @type {string} */ (r.record?.id)
    assert.doesNotMatch(s.forget.section(s.where), /conservative/)
    assert.match(s.forget.command('candidates', s.where).text, /conservative/)
    s.forget.command(`confirm ${id}`, s.where)
    assert.match(s.forget.section(s.where), /Confirmed[\s\S]*conservative/)
  } finally { s.cleanup() }
})

test('a guarded boundary blocks the matching call, even in a fresh session', async () => {
  const s = setup()
  try {
    await s.forget.propose({
      text: 'Never modify the production database directly', category: 'boundary', source: 'user_explicit',
      quote: 'never run anything against prod-db yourself', why: 'safety',
      guard: { pattern: 'prod-db', tools: ['bash'] },
    }, s.where)
    s.forget.command('fresh', s.where)
    assert.ok(s.forget.guardFor('bash', { command: 'psql -h prod-db -c "DELETE FROM users"' }, s.where))
    assert.equal(s.forget.guardFor('bash', { command: 'psql -h staging-db' }, s.where), undefined)
    assert.equal(s.forget.guardFor('read', { path: 'notes/prod-db.md' }, s.where), undefined, 'other tools are not watched')
  } finally { s.cleanup() }
})

test('superseding moves the old decision to history', async () => {
  const s = setup()
  try {
    const old = await s.forget.propose({ text: 'Keep v1 API compatibility', category: 'decision', source: 'user_explicit', quote: 'every endpoint stays v1-compatible', adoption: 'user_adopted', why: 'API design' }, s.where)
    s.advance(200)
    await s.forget.propose({ text: 'v1 compatibility is dropped', category: 'decision', source: 'user_explicit', quote: 'we are dropping v1 compatibility', adoption: 'user_adopted', why: 'API design', supersedes: old.record?.id }, s.where)
    const section = s.forget.section(s.where)
    assert.match(section, /v1 compatibility is dropped/)
    assert.doesNotMatch(section, /Keep v1 API compatibility/)
    assert.equal(s.forget.store.get(/** @type {string} */ (old.record?.id))?.archiveReason, 'superseded')
  } finally { s.cleanup() }
})

test('the store is a readable JSON file, private to the owner', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dsh-forget-store-'))
  try {
    const file = path.join(dir, 'nested', 'memory.json')
    const forget = new Forget({ store: new MemoryStore(file), now: () => T0 })
    await forget.propose({ text: '默认使用中文', category: 'boundary', source: 'user_explicit', quote: '记住，以后都用中文', why: '回答语言', scope: 'global' }, { workspace: '/x', sessionId: 's' })
    assert.ok(existsSync(file))
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    assert.equal(saved.version, 1)
    assert.equal(saved.records[0].text, '默认使用中文')
    if (process.platform !== 'win32') {
      const { statSync } = await import('node:fs')
      assert.equal(statSync(file).mode & 0o777, 0o600)
    }
    const reopened = new MemoryStore(file)
    assert.equal(reopened.records.length, 1)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
