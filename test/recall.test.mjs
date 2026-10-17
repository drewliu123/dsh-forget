// @ts-check
// Authority, probes against real files, tiers, and rendering.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { admit } from '../lib/admission.mjs'
import { authority, decay } from '../lib/authority.mjs'
import { DAY } from '../lib/model.mjs'
import { runProbe } from '../lib/probes.mjs'
import { maintain, render, tiers } from '../lib/recall.mjs'

const NOW = Date.UTC(2026, 9, 1)

/** @returns {string} */
function tmpRepo() {
  return mkdtempSync(path.join(os.tmpdir(), 'dsh-forget-'))
}

/**
 * @param {any} p
 * @param {number} [now]
 * @param {string} [workspace]
 */
function make(p, now = NOW, workspace = '/repo') {
  const r = admit({ why: 'future default', ...p }, { records: [], workspace, sessionId: 's1', now, persistThreshold: 3 })
  assert.ok(r.record, `expected a record, got ${r.code}`)
  r.record.status = r.verdict === 'candidate' ? 'candidate' : 'active'
  return r.record
}

test('authority halves with each half-life since the last verification', () => {
  const r = make({ text: 'Answer in Chinese', category: 'boundary', source: 'user_explicit', quote: '以后默认用中文' })
  const a0 = authority(r, NOW)
  const a1 = authority(r, NOW + 365 * DAY)
  assert.ok(Math.abs(a1 / a0 - 0.5) < 1e-9)
  r.lastVerifiedAt = NOW + 365 * DAY
  assert.ok(Math.abs(authority(r, NOW + 365 * DAY) - a0) < 1e-9)
})

test('decay moves expired and faded memories to history, never deletes them', () => {
  const goal = make({ text: 'Current goal: ship mobile first', category: 'decision', source: 'user_explicit', quote: 'for this quarter, mobile first, remember', adoption: 'user_adopted', validForDays: 90 })
  const lesson = make({ text: 'Vendor API rejects batches over 500 rows', category: 'lesson', source: 'observed' })
  const archived = decay([goal, lesson], NOW + 120 * DAY)
  assert.deepEqual(archived.map(r => r.id), [goal.id])
  assert.equal(goal.status, 'archived')
  assert.equal(goal.archiveReason, 'expired')
  assert.equal(lesson.status, 'active')
  decay([lesson], NOW + 1200 * DAY)
  assert.equal(lesson.archiveReason, 'decayed')
})

test('a guarded boundary does not fade with time', () => {
  const b = make({ text: 'Never touch prod directly', category: 'boundary', source: 'user_explicit', quote: 'never touch prod', guard: { pattern: 'prod' } })
  decay([b], NOW + 5000 * DAY)
  assert.equal(b.status, 'active')
})

test('probes read the workspace and never leave it', async () => {
  const root = tmpRepo()
  try {
    writeFileSync(path.join(root, 'package.json'), JSON.stringify({ packageManager: 'pnpm@9.1.0', private: true, engines: { node: '22' } }))
    writeFileSync(path.join(root, 'deploy.yml'), 'host: 10.0.0.12\n')
    const outside = tmpRepo()
    writeFileSync(path.join(outside, 'secret.txt'), 'x')
    symlinkSync(outside, path.join(root, 'escape'))

    assert.equal((await runProbe({ type: 'file_exists', path: 'package.json' }, root)).result, 'pass')
    assert.equal((await runProbe({ type: 'file_exists', path: 'pyproject.toml' }, root)).result, 'fail')
    assert.equal((await runProbe({ type: 'file_absent', path: 'pyproject.toml' }, root)).result, 'pass')
    assert.equal((await runProbe({ type: 'file_contains', path: 'deploy.yml', text: '10.0.0.12' }, root)).result, 'pass')
    assert.equal((await runProbe({ type: 'json_equals', path: 'package.json', key: 'packageManager', value: 'pnpm@9.1.0' }, root)).result, 'pass')
    assert.equal((await runProbe({ type: 'json_equals', path: 'package.json', key: 'private', value: 'true' }, root)).result, 'pass')
    assert.equal((await runProbe({ type: 'json_equals', path: 'package.json', key: 'engines.node', value: '20' }, root)).result, 'fail')
    const escaped = await runProbe({ type: 'file_exists', path: 'escape/secret.txt' }, root)
    assert.equal(escaped.result, 'unverifiable')
    rmSync(outside, { recursive: true, force: true })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('maintain: the workspace wins when it disagrees with a memory', async () => {
  const root = tmpRepo()
  try {
    writeFileSync(path.join(root, 'pyproject.toml'), '[project]\n')
    const python = make({ text: 'The project uses Python', category: 'decision', source: 'observed', adoption: 'implemented', probe: { type: 'file_exists', path: 'pyproject.toml' } }, NOW, root)
    let changes = await maintain([python], root, root, NOW)
    assert.equal(changes.verified.length, 1)
    assert.equal(python.status, 'active')

    rmSync(path.join(root, 'pyproject.toml'))
    writeFileSync(path.join(root, 'tsconfig.json'), '{}')
    changes = await maintain([python], root, root, NOW + 180 * DAY)
    assert.equal(changes.contradicted.length, 1)
    assert.equal(python.status, 'archived')
    assert.equal(python.archiveReason, 'contradicted')

    const t = tiers([python], root, NOW + 180 * DAY)
    assert.equal(t.invalidated.length, 1)
    const text = render(t, NOW + 180 * DAY)
    assert.match(text, /No longer true/)
    assert.match(text, /pyproject\.toml not found/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('tiers: confirmed, past, confirm-first, drifting, and inferred stay apart', () => {
  const user = make({ text: 'Answer in Chinese', category: 'boundary', source: 'user_explicit', quote: '以后默认中文' })
  const lesson = make({ text: 'Purge the CDN before staging deploys', category: 'lesson', source: 'observed' })
  const ask = make({ text: 'Notify Alice before releases', category: 'decision', source: 'user_explicit', quote: 'always ping Alice before a release', adoption: 'user_adopted', confirmBeforeUse: true })
  const drift = make({ text: 'Write reports in English', category: 'boundary', source: 'user_explicit', quote: 'reports in English from now on' })
  drift.contradictions = 2
  const guess = make({ text: 'The user is risk-averse', category: 'boundary', source: 'inferred' })

  const all = [user, lesson, ask, drift, guess]
  const t = tiers(all, '/repo', NOW)
  assert.deepEqual(t.confirmed.map(r => r.id), [user.id])
  assert.deepEqual(t.past.map(r => r.id), [lesson.id])
  assert.deepEqual(t.confirmFirst.map(r => r.id), [ask.id])
  assert.deepEqual(t.drifting.map(r => r.id), [drift.id])
  assert.deepEqual(t.inferred, [], 'inferences are hidden by default')
  assert.deepEqual(tiers(all, '/repo', NOW, { injectInferred: true }).inferred.map(r => r.id), [guess.id])

  const text = render(t, NOW)
  assert.ok(text.indexOf(user.text) < text.indexOf(lesson.text))
  assert.ok(!text.includes(guess.text))
})

test('another workspace\'s memories stay there; global ones travel', () => {
  const here = make({ text: 'Use pnpm', category: 'decision', source: 'user_explicit', quote: 'pnpm from now on', adoption: 'user_adopted' }, NOW, '/a')
  const everywhere = make({ text: '默认中文', category: 'boundary', source: 'user_explicit', quote: '以后都用中文', scope: 'global' }, NOW, '/a')
  const t = tiers([here, everywhere], '/b', NOW)
  assert.deepEqual(t.confirmed.map(r => r.id), [everywhere.id])
})

test('render respects the budget and keeps the rules', () => {
  const many = Array.from({ length: 80 }, (_, i) => make({ text: `Lesson number ${i} about a vendor quirk that took a day to find`, category: 'lesson', source: 'observed' }))
  const text = render(tiers(many, '/repo', NOW), NOW, { budgetChars: 1500 })
  assert.ok(text.length <= 1600, `rendered ${text.length} chars`)
  assert.match(text, /How to use memory/)
})

test('render in Chinese', () => {
  const r = make({ text: '默认使用中文', category: 'boundary', source: 'user_explicit', quote: '以后默认中文' })
  const text = render(tiers([r], '/repo', NOW), NOW, { language: 'zh' })
  assert.match(text, /记忆是线索，不是事实/)
  assert.match(text, /已确认/)
})

test('a missing directory is unverifiable, not false', async () => {
  const out = await runProbe({ type: 'file_exists', path: 'x' }, path.join(os.tmpdir(), 'definitely-not-here-' + Date.now()))
  assert.equal(out.result, 'unverifiable')
})
