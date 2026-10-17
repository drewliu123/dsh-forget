// A throwaway plugin that boots next to dsh-forget inside a real DeepSeek
// Harness process and checks, through the harness's own services, that
// dsh-forget registered what it claims — without calling any model.
//
//   1. the three tools are in the real tool registry and their schemas assemble
//   2. memory_propose runs through the real execution pipeline
//   3. the prompt section appears in a real system-prompt assembly
//   4. a guarded boundary is denied by the real tools/pre-execute waterfall
//
// It prints one JSON report line prefixed with DSH_FORGET_SMOKE and exits.

import { mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const name = 'dsh-forget-smoke'
export const inject = ['tools', 'systemPrompt', 'agents']

/** @param {any} ctx */
export function apply(ctx) {
  const timer = setTimeout(() => {
    run(ctx).then(
      report => finish({ ok: report.failures.length === 0, ...report }),
      error => finish({ ok: false, failures: [`crashed: ${error?.stack ?? error}`] }),
    )
  }, 1500)
  ctx.effect?.(() => () => clearTimeout(timer))
}

/** @param {any} report */
function finish(report) {
  console.log('DSH_FORGET_SMOKE ' + JSON.stringify(report))
  process.exit(report.ok ? 0 : 1)
}

/** @param {any} ctx */
async function run(ctx) {
  /** @type {string[]} */
  const failures = []
  const check = (/** @type {boolean} */ cond, /** @type {string} */ what) => { if (!cond) failures.push(what) }

  // 1. registry and schemas
  const names = ['memory_propose', 'memory_feedback', 'memory_search']
  for (const n of names) check(ctx.tools.get(n) !== undefined, `tool ${n} not registered`)
  const schemas = ctx.tools.schemas().map((/** @type {any} */ s) => s.name)
  for (const n of names) check(schemas.includes(n), `tool ${n} missing from schemas()`)

  // A workspace with something to verify.
  const repo = mkdtempSync(path.join(os.tmpdir(), 'dsh-forget-smoke-'))
  writeFileSync(path.join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n')
  // A real agent on a real session rooted in that workspace. Creating one does not call a model.
  const handle = await ctx.agents.create({ sessionId: `dsh-forget-smoke-${Date.now()}`, meta: { cwd: repo } })
  const agent = handle.agent
  check(agent?.session?.header?.cwd === repo, `real agent session cwd is ${agent?.session?.header?.cwd}`)
  const signal = new AbortController().signal

  // 2. execute through the real pipeline
  const proposed = await ctx.tools.execute({
    callId: 'smoke-1', name: 'memory_propose', signal, agent,
    arguments: {
      text: 'Use pnpm', category: 'decision', source: 'observed', adoption: 'implemented',
      why: 'package commands use pnpm', probe: { type: 'file_exists', path: 'pnpm-lock.yaml' },
    },
  })
  check(proposed?.isError !== true, `memory_propose errored: ${JSON.stringify(proposed?.content)}`)
  const proposedText = JSON.stringify(proposed?.content ?? proposed)
  check(/STORED_VERIFIED/.test(proposedText), `memory_propose did not verify against the workspace: ${proposedText}`)

  const rejected = await ctx.tools.execute({
    callId: 'smoke-2', name: 'memory_propose', signal, agent,
    arguments: { text: '今天 BTC 价格 61000', category: 'lesson', source: 'observed', why: 'x' },
  })
  check(/TRANSIENT_DATA/.test(JSON.stringify(rejected?.content ?? rejected)), 'the gate did not reject a live price')

  // 3. the section in a real assembly
  const assembly = await ctx.systemPrompt.assemble({ agent })
  const section = (assembly.sections ?? []).find((/** @type {any} */ s) => s.name === 'dsh-forget:memory')
  check(section !== undefined, 'section dsh-forget:memory missing from assembly')
  check(typeof section?.text === 'string' && section.text.includes('Use pnpm'), `section does not show the memory: ${section?.text?.slice(0, 200)}`)

  // 4. a guard enforced by the real tools/pre-execute waterfall
  ctx.tools.register({
    name: 'smoke_shell',
    description: 'test-only shell stand-in',
    parameters: { type: 'object', properties: { command: { type: 'string' } } },
    output: { schema: { type: 'string' }, render: (/** @type {unknown} */ _a, /** @type {unknown} */ v) => [{ type: 'text', text: String(v) }] },
    execute: async () => 'ran',
  })
  await ctx.tools.execute({
    callId: 'smoke-3', name: 'memory_propose', signal, agent,
    arguments: {
      text: 'Never touch the production database directly', category: 'boundary', source: 'user_explicit',
      quote: 'never run anything against prod-db yourself', why: 'safety', guard: { pattern: 'prod-db', tools: ['smoke_shell'] },
    },
  })
  const blocked = await ctx.tools.execute({ callId: 'smoke-4', name: 'smoke_shell', signal, agent, arguments: { command: 'psql -h prod-db' } })
  check(blocked?.isError === true && /boundary/i.test(JSON.stringify(blocked?.content)), `guard did not block: ${JSON.stringify(blocked)}`)
  const allowed = await ctx.tools.execute({ callId: 'smoke-5', name: 'smoke_shell', signal, agent, arguments: { command: 'psql -h staging-db' } })
  check(allowed?.isError !== true, `guard blocked a harmless call: ${JSON.stringify(allowed)}`)

  // 5. /forget in the real command registry, and its handler on the real agent
  const commands = ctx.get?.('commands')
  const forgetCommand = commands?.find?.(agent, 'forget')
  check(forgetCommand !== undefined, '/forget is not registered in the command registry')
  if (forgetCommand !== undefined) {
    const listed = await forgetCommand.handler({ commandId: 'smoke-cmd', agent, rawInput: ' list', attachments: [], signal })
    check(listed?.kind === 'success' && /Use pnpm/.test(listed.text), `/forget list did not list the memory: ${JSON.stringify(listed)}`)
  }

  await handle.dispose()
  return {
    failures,
    commandListed: commands?.list?.(agent)?.some((/** @type {any} */ c) => c.name === 'forget') ?? false,
    tools: schemas.filter((/** @type {string} */ n) => n.startsWith('memory_')),
    sectionPreview: section?.text?.split('\n').slice(0, 6).join(' / '),
    commandsService: ctx.get?.('commands') !== undefined,
  }
}
