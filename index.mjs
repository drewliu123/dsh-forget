// @ts-check
// dsh-forget — a memory plugin for DeepSeek Harness that knows how to forget.
//
// This file is the only one that knows about DSH. It wires the engine in
// lib/forget.mjs onto the extension points the harness documents for memory
// ("section provider + tool", docs/cookbook/extension-cookbook.md):
//
//   agent/pre-step        re-check the workspace (probes are async; sections are not)
//   systemPrompt.section  inject in-scope memories, sorted into honest tiers
//   tools                 memory_propose · memory_feedback · memory_search
//   tools/pre-execute     enforce boundaries the user asked to be guarded
//   commands (optional)   /forget — the user's controls
//
// Raw JSON-Schema tool definitions are registered directly, so the plugin does
// not import any @deepseek-ai package at runtime.

import path from 'node:path'
import { Forget } from './lib/forget.mjs'
import { MemoryStore, defaultStorePath } from './lib/store.mjs'

export const name = 'dsh-forget'
export const inject = ['tools', 'systemPrompt']

/**
 * @typedef {Partial<import('./lib/forget.mjs').ForgetConfig> & {storePath?: string, order?: number}} PluginConfig
 */

/**
 * @param {any} ctx Cordis context
 * @param {PluginConfig} [config]
 */
export function apply(ctx, config = {}) {
  const store = new MemoryStore(config.storePath ?? defaultStorePath())
  const forget = new Forget({ store, config })
  const zh = forget.config.language === 'zh'

  ctx.on('agent/pre-step', async (/** @type {{agent: unknown}} */ payload, /** @type {() => Promise<unknown>} */ next) => {
    try {
      await forget.prepare(whereOf(payload.agent))
    } catch (error) {
      warn('could not re-check memories', error)
    }
    return next()
  })

  ctx.systemPrompt.section({
    name: 'dsh-forget:memory',
    order: config.order ?? 9500,
    // Memory text is user content: never let `{{…}}` inside it be read as a prompt variable.
    interpolate: false,
    text: (/** @type {{agent?: {session?: unknown}} | undefined} */ assemble) => {
      const agent = assemble?.agent
      if (agent?.session === undefined || agent.session === null) return ''
      try {
        return forget.section(whereOf(agent))
      } catch (error) {
        warn('could not render memories', error)
        return ''
      }
    },
  })

  ctx.tools.register(rawTool({
    name: 'memory_propose',
    description: [
      'Propose a long-term memory. Only call this when the information should change your default behaviour in future sessions.',
      'Three kinds qualify: a stable preference or boundary the user stated (category "boundary"), a hard-won lesson that would be costly to rediscover ("lesson"), or a decision that was actually adopted ("decision").',
      'Do not propose task progress, live numbers, options still under discussion, one-off requests ("for now", "this time"), or facts you can re-check in the workspace. The gate rejects them and tells you why.',
      'When the source is the user, put their exact words in `quote`. When a decision is visible in the workspace, give a `probe` so it can be re-checked later.',
    ].join(' '),
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['text', 'category', 'why', 'source'],
      properties: {
        text: { type: 'string', description: 'The memory, phrased as guidance or a lesson, in the user\'s language.' },
        category: { type: 'string', enum: ['boundary', 'lesson', 'decision'] },
        why: { type: 'string', description: 'How this should change your default behaviour in future sessions.' },
        source: { type: 'string', enum: ['user_explicit', 'user_correction', 'observed', 'inferred'], description: 'user_explicit: the user asked you to remember. user_correction: the user corrected you. observed: you saw it in the environment. inferred: your own guess about the user.' },
        quote: { type: 'string', description: 'The user\'s exact words. Required when the source is the user.' },
        scope: { type: 'string', enum: ['workspace', 'global'], description: 'workspace (default): this project only. global: everywhere.' },
        context: { type: 'string', description: 'When it applies, if narrower than always — e.g. "release builds only".' },
        validForDays: { type: 'number', description: 'If it only holds for a while, how many days.' },
        adoption: { type: 'string', enum: ['user_adopted', 'implemented', 'proposed'], description: 'Decisions only. user_adopted needs a user quote; implemented needs a probe.' },
        confirmBeforeUse: { type: 'boolean', description: 'Ask the user before acting on it.' },
        probe: {
          type: 'object',
          additionalProperties: false,
          required: ['type', 'path'],
          description: 'A read-only check in the workspace that shows whether this is still true.',
          properties: {
            type: { type: 'string', enum: ['file_exists', 'file_absent', 'file_contains', 'json_equals'] },
            path: { type: 'string', description: 'Relative to the workspace root.' },
            text: { type: 'string', description: 'file_contains: substring that must appear.' },
            key: { type: 'string', description: 'json_equals: dot path, e.g. "packageManager".' },
            value: { type: 'string', description: 'json_equals: expected value, written as it appears in the JSON.' },
          },
        },
        guard: {
          type: 'object',
          additionalProperties: false,
          required: ['pattern'],
          description: 'Boundaries the user stated only: block tool calls whose arguments match this regular expression.',
          properties: {
            pattern: { type: 'string' },
            tools: { type: 'array', items: { type: 'string' }, description: 'Tool names to watch; omit for all.' },
          },
        },
        supersedes: { type: 'string', description: 'Id of a memory this one replaces; the old one moves to history.' },
      },
    },
    async execute(/** @type {any} */ args, /** @type {any} */ exec) {
      const result = await forget.propose(args, whereOf(exec?.agent))
      return {
        verdict: result.verdict,
        code: result.code,
        reason: result.reason,
        ...(result.record ? { id: result.record.id } : {}),
        ...(result.superseded ? { superseded: result.superseded.id } : {}),
      }
    },
    render: (/** @type {any} */ value) => `${value.verdict}${value.id ? ` ${value.id}` : ''} (${value.code}): ${value.reason}`,
  }))

  ctx.tools.register(rawTool({
    name: 'memory_feedback',
    description: 'Report that the user\'s current choice contradicts a remembered preference or decision, or re-confirms it. Contradictions lower its authority; repeated ones release it to history. People change — let them.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'outcome'],
      properties: {
        id: { type: 'string', description: 'Memory id, e.g. m_lx3k9a2b.' },
        outcome: { type: 'string', enum: ['contradicted', 'confirmed'] },
        quote: { type: 'string', description: 'The user\'s words that showed it.' },
      },
    },
    async execute(/** @type {any} */ args) {
      return forget.feedback(args)
    },
    render: (/** @type {any} */ value) => `${value.verdict}: ${value.reason}`,
  }))

  ctx.tools.register(rawTool({
    name: 'memory_search',
    description: 'Search memories in scope. Set history to true to include the archive. Archived entries describe what used to be true, not what is true now.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: { type: 'string' },
        history: { type: 'boolean' },
      },
    },
    async execute(/** @type {any} */ args, /** @type {any} */ exec) {
      const matches = forget.search(args ?? {}, whereOf(exec?.agent))
      return { matches }
    },
    render: (/** @type {any} */ value) => value.matches.length === 0
      ? 'No matching memories.'
      : value.matches.map((/** @type {any} */ m) => `[${m.id}] ${m.text} — ${m.category}, ${m.note}`).join('\n'),
  }))

  ctx.on('tools/pre-execute', async (/** @type {any} */ exec, /** @type {() => Promise<unknown>} */ next) => {
    if (typeof exec?.name === 'string' && exec.name.startsWith('memory_')) return next()
    let hit
    try {
      hit = forget.guardFor(exec?.name ?? '', exec?.arguments, whereOf(exec?.agent))
    } catch (error) {
      warn('could not evaluate memory guards', error)
    }
    if (hit === undefined) return next()
    return {
      kind: 'deny',
      reason: zh
        ? `该调用违反了用户设定的边界 [${hit.id}]：${hit.text}。如果这次确实是例外，请先询问用户；用户可以用 /forget mute ${hit.id} 解除。`
        : `This call crosses a boundary the user set [${hit.id}]: ${hit.text}. If this case is an exception, ask the user first; they can lift it with /forget mute ${hit.id}.`,
    }
  })

  whenService(ctx, 'commands', (/** @type {any} */ commands) => {
    if (typeof commands?.register !== 'function') return
    commands.register({
      name: 'forget',
      description: zh ? '查看并控制 Agent 记住了什么' : 'See and control what the agent remembers',
      input: { hint: 'list | candidates | history | why <id> | edit <id> <text> | confirm | mute | restore | delete <id> | fresh [off]' },
      handler: async (/** @type {{rawInput?: string, agent?: unknown}} */ invocation) =>
        forget.command(String(invocation?.rawInput ?? ''), whereOf(invocation?.agent)),
    })
  })

  return forget
}

/**
 * Locate a session in the world: workspace key, root directory, session id.
 * `session.header.cwd` is the absolute directory the session was created in.
 * @param {unknown} agent
 * @returns {import('./lib/forget.mjs').Where}
 */
export function whereOf(agent) {
  const session = /** @type {{id?: unknown, header?: {cwd?: unknown}} | undefined} */ (/** @type {any} */ (agent)?.session)
  const cwd = typeof session?.header?.cwd === 'string' && session.header.cwd.length > 0 ? session.header.cwd : undefined
  const root = cwd === undefined ? undefined : path.resolve(cwd)
  return {
    workspace: root === undefined ? '' : (process.platform === 'win32' ? root.toLowerCase() : root),
    root,
    sessionId: session?.id === undefined ? undefined : String(session.id),
  }
}

/**
 * A raw ToolDefinition: JSON-Schema parameters, an open object output, text rendering.
 * Raw tools own their input validation; the engine validates every field it reads.
 * @param {{name: string, description: string, parameters: object, execute: (args: unknown, exec: unknown) => Promise<unknown>, render: (value: any) => string}} spec
 * @returns {object}
 */
function rawTool(spec) {
  return {
    name: spec.name,
    description: spec.description,
    parameters: spec.parameters,
    output: {
      schema: { type: 'object' },
      render: (/** @type {unknown} */ _args, /** @type {unknown} */ value) => [{ type: 'text', text: spec.render(value) }],
    },
    execute: spec.execute,
  }
}

/**
 * Run `fn` with an optional service, now or when it appears.
 * @param {any} ctx
 * @param {string} serviceName
 * @param {(service: unknown) => void} fn
 */
function whenService(ctx, serviceName, fn) {
  const existing = typeof ctx.get === 'function' ? ctx.get(serviceName) : undefined
  if (existing !== undefined && existing !== null) { fn(existing); return }
  const off = ctx.on('internal/service', (/** @type {string} */ name) => {
    if (name !== serviceName) return
    const service = ctx.get(serviceName)
    if (service !== undefined && service !== null) {
      off()
      fn(service)
    }
  })
}

/**
 * @param {string} what
 * @param {unknown} error
 */
function warn(what, error) {
  console.warn(`[dsh-forget] ${what}: ${error instanceof Error ? error.message : String(error)}`)
}
