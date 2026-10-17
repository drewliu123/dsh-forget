// @ts-check
// The DSH adapter, driven through a fake Cordis context that records what the
// plugin registers and lets the test fire the same events the harness fires.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as plugin from '../index.mjs'

function fakeContext() {
  /** @type {Map<string, Function[]>} */
  const listeners = new Map()
  /** @type {any[]} */
  const tools = []
  /** @type {any[]} */
  const sections = []
  /** @type {any[]} */
  const commands = []
  const ctx = {
    tools: { register: (/** @type {any} */ t) => { tools.push(t); return () => {} } },
    systemPrompt: { section: (/** @type {any} */ s) => { sections.push(s); return () => {} } },
    on(/** @type {string} */ name, /** @type {Function} */ fn) {
      listeners.set(name, [...(listeners.get(name) ?? []), fn])
      return () => listeners.set(name, (listeners.get(name) ?? []).filter(f => f !== fn))
    },
    get(/** @type {string} */ name) {
      return name === 'commands' ? { register: (/** @type {any} */ c) => commands.push(c) } : undefined
    },
  }
  return { ctx, tools, sections, commands, listeners }
}

test('plugin metadata matches what the Cordis loader expects', () => {
  assert.equal(plugin.name, 'dsh-forget')
  assert.deepEqual(plugin.inject, ['tools', 'systemPrompt'])
  assert.equal(typeof plugin.apply, 'function')
})

test('wires tools, a literal prompt section, a pre-step listener, a guard, and /forget', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dsh-forget-plugin-'))
  const repo = path.join(dir, 'repo')
  try {
    const { mkdirSync } = await import('node:fs')
    mkdirSync(repo)
    writeFileSync(path.join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n')
    const f = fakeContext()
    plugin.apply(f.ctx, { storePath: path.join(dir, 'memory.json') })

    assert.deepEqual(f.tools.map(t => t.name).sort(), ['memory_feedback', 'memory_propose', 'memory_search'])
    for (const t of f.tools) {
      assert.equal(t.parameters.type, 'object')
      assert.equal(typeof t.execute, 'function')
      assert.equal(typeof t.output.render, 'function')
    }
    assert.equal(f.sections.length, 1)
    assert.equal(f.sections[0].interpolate, false, 'memory text must not be read as prompt variables')
    assert.equal(f.commands[0].name, 'forget')

    const agent = { session: { id: 'sess-1', header: { cwd: repo } } }
    const propose = f.tools.find(t => t.name === 'memory_propose')
    const stored = await propose.execute({
      text: 'Use pnpm {{not a variable}}', category: 'decision', source: 'observed', adoption: 'implemented',
      why: 'package commands', probe: { type: 'file_exists', path: 'pnpm-lock.yaml' },
    }, { agent })
    assert.equal(stored.code, 'STORED_VERIFIED')
    assert.match(propose.output.render({}, stored)[0].text, /^stored m_/)

    const rejected = await propose.execute({ text: 'BTC price 61000 today', category: 'lesson', source: 'observed', why: 'x' }, { agent })
    assert.equal(rejected.code, 'TRANSIENT_DATA')

    // agent/pre-step is a waterfall: the plugin must call next() and return its result.
    const preStep = /** @type {Function} */ (f.listeners.get('agent/pre-step')?.[0])
    const decision = await preStep({ agent, messages: [], turn: 1, step: 1, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: [] }))
    assert.deepEqual(decision, { kind: 'enter', messages: [] })

    const text = f.sections[0].text({ agent })
    assert.match(text, /Confirmed[\s\S]*Use pnpm \{\{not a variable\}\}[\s\S]*verified: pnpm-lock\.yaml exists/)
    assert.equal(f.sections[0].text({}), '', 'no session, no memory')

    await propose.execute({
      text: 'Never deploy to production from a laptop', category: 'boundary', source: 'user_explicit',
      quote: 'never deploy prod from your machine', why: 'safety', guard: { pattern: 'deploy.*--env[= ]prod', tools: ['bash'] },
    }, { agent })
    const guard = /** @type {Function} */ (f.listeners.get('tools/pre-execute')?.[0])
    const allow = { kind: 'allow' }
    assert.equal((await guard({ name: 'bash', arguments: { command: './deploy.sh --env=prod' }, agent }, async () => allow)).kind, 'deny')
    assert.equal(await guard({ name: 'bash', arguments: { command: './deploy.sh --env=staging' }, agent }, async () => allow), allow)
    assert.equal(await guard({ name: 'memory_search', arguments: { query: 'deploy --env=prod' }, agent }, async () => allow), allow)

    const listing = await f.commands[0].handler({ rawInput: ' list', agent })
    assert.equal(listing.kind, 'success')
    assert.match(listing.text, /Use pnpm/)
    assert.match(listing.text, /guard/)

    const search = f.tools.find(t => t.name === 'memory_search')
    const found = await search.execute({ query: 'pnpm' }, { agent })
    assert.equal(found.matches.length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('whereOf reads the session working directory', () => {
  const w = plugin.whereOf({ session: { id: 'x', header: { cwd: '/tmp/../tmp/project' } } })
  assert.equal(w.root, path.resolve('/tmp/project'))
  assert.equal(w.sessionId, 'x')
  assert.deepEqual(plugin.whereOf(undefined), { workspace: '', root: undefined, sessionId: undefined })
})
