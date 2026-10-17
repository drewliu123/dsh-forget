// @ts-check
// lib/forget.mjs — the engine. Composes the gate, authority, probes, recall,
// feedback and user control into one object with no DSH dependency, so the
// whole lifecycle is testable without a running harness. index.mjs is the
// only file that knows about Cordis.

import { admit, settleImplemented } from './admission.mjs'
import { DEFAULT_AUTHORITY, archive, authority } from './authority.mjs'
import { applyFeedback } from './feedback.mjs'
import { DAY, SOURCE_CONFIDENCE, keyOf } from './model.mjs'
import { runProbe } from './probes.mjs'
import { inScope, maintain, render, tiers } from './recall.mjs'

/** @typedef {import('./model.mjs').MemoryRecord} MemoryRecord */
/** @typedef {import('./admission.mjs').Proposal} Proposal */
/** @typedef {import('./admission.mjs').GateResult} GateResult */
/** @typedef {import('./store.mjs').MemoryStore} MemoryStore */

/**
 * @typedef {object} ForgetConfig
 * @property {'en'|'zh'} language language of the model-facing section and command replies
 * @property {number} budgetChars cap on the injected section
 * @property {boolean} injectInferred show unconfirmed inferences in their own tier (default: never show)
 * @property {number} persistThreshold separate sessions before a repeated decision is promoted
 * @property {number} releaseAt contradictions after which a preference is released to history
 * @property {number} probeTimeoutMs per probe
 * @property {number} maintainEveryMs how often a workspace is re-checked
 * @property {boolean} guards enforce boundaries that carry a guard
 * @property {import('./authority.mjs').AuthorityConfig} authority
 */

/** @type {ForgetConfig} */
export const DEFAULT_CONFIG = {
  language: 'en',
  budgetChars: 4000,
  injectInferred: false,
  persistThreshold: 3,
  releaseAt: 4,
  probeTimeoutMs: 150,
  maintainEveryMs: 60_000,
  guards: true,
  authority: DEFAULT_AUTHORITY,
}

/**
 * @typedef {object} Where
 * @property {string} workspace normalised workspace key
 * @property {string} [root] absolute workspace directory, when probes may run
 * @property {string} [sessionId]
 */

export class Forget {
  /**
   * @param {{store: MemoryStore, config?: Partial<ForgetConfig>, now?: () => number}} options
   */
  constructor(options) {
    this.store = options.store
    /** @type {ForgetConfig} */
    this.config = { ...DEFAULT_CONFIG, ...options.config, authority: { ...DEFAULT_AUTHORITY, ...options.config?.authority } }
    this.now = options.now ?? Date.now
    /** @type {Set<string>} sessions that asked to run without memory */
    this.freshSessions = new Set()
    /** @type {Map<string, number>} workspace → last maintenance time */
    this.maintainedAt = new Map()
    /** @type {Map<string, string>} memory id → what the last probe observed */
    this.observed = new Map()
  }

  // ---- the model-facing surface -------------------------------------------

  /**
   * memory_propose
   * @param {Proposal} proposal
   * @param {Where} where
   * @returns {Promise<GateResult>}
   */
  async propose(proposal, where) {
    const now = this.now()
    let result = admit(proposal, {
      records: this.store.records,
      workspace: where.workspace,
      sessionId: where.sessionId,
      now,
      persistThreshold: this.config.persistThreshold,
    })
    if (result.needsProbe && result.record?.probe) {
      const outcome = where.root === undefined
        ? { result: /** @type {const} */ ('unverifiable'), observed: 'no workspace to check' }
        : await runProbe(result.record.probe, where.root, { timeoutMs: this.config.probeTimeoutMs })
      if (outcome.result === 'pass') this.observed.set(result.record.id, outcome.observed)
      result = { ...settleImplemented(result.record, outcome.result, now), superseded: result.superseded }
    }
    if (result.record && (result.verdict === 'stored' || result.verdict === 'candidate')) {
      this.store.add(result.record)
    }
    if (result.superseded && result.record && result.verdict !== 'rejected') {
      result.superseded.supersededBy = result.record.id
      archive(result.superseded, now, 'superseded', `replaced by ${result.record.id}`)
    }
    if (result.verdict !== 'rejected') this.store.save()
    return result
  }

  /**
   * memory_feedback
   * @param {{id: string, outcome: 'contradicted'|'confirmed', quote?: string}} input
   * @returns {import('./feedback.mjs').FeedbackResult}
   */
  feedback(input) {
    const record = this.store.get(input.id)
    if (record === undefined) return { verdict: 'refused', reason: `No memory ${input.id}.` }
    const result = applyFeedback(record, input.outcome, input.quote ?? '', this.now(), { releaseAt: this.config.releaseAt })
    if (result.verdict !== 'refused') this.store.save()
    return result
  }

  /**
   * memory_search — reads everything in scope, history included, and says which is which.
   * @param {{query?: string, history?: boolean}} input
   * @param {Where} where
   * @returns {Array<{id: string, text: string, category: string, status: string, source: string, writtenAt: string, lastVerifiedAt: string | null, note: string}>}
   */
  search(input, where) {
    const q = keyOf(input.query ?? '')
    return this.store.records
      .filter(r => inScope(r, where.workspace) && r.status !== 'suppressed')
      .filter(r => input.history === true || r.status !== 'archived')
      .filter(r => q.length === 0 || r.key.includes(q))
      .slice(0, 30)
      .map(r => ({
        id: r.id,
        text: r.text,
        category: r.category,
        status: r.status,
        source: r.source.kind,
        writtenAt: new Date(r.createdAt).toISOString(),
        lastVerifiedAt: r.lastVerifiedAt ? new Date(r.lastVerifiedAt).toISOString() : null,
        note: r.status === 'archived'
          ? `history (${r.archiveReason ?? 'archived'}) — describes the past, not the present`
          : r.status === 'candidate' ? 'candidate — not yet entitled to change behaviour' : 'active',
      }))
  }

  // ---- the context surface ------------------------------------------------

  /**
   * Re-check a workspace if it has not been checked recently. Call before assembly.
   * @param {Where} where
   * @returns {Promise<void>}
   */
  async prepare(where) {
    const now = this.now()
    const last = this.maintainedAt.get(where.workspace)
    if (last !== undefined && now - last < this.config.maintainEveryMs) return
    this.maintainedAt.set(where.workspace, now)
    const changes = await maintain(this.store.records, where.workspace, where.root, now, {
      authority: this.config.authority,
      timeoutMs: this.config.probeTimeoutMs,
    })
    for (const r of changes.verified) this.observed.set(r.id, describeProbe(r))
    for (const r of changes.contradicted) this.observed.delete(r.id)
    if (changes.archived.length + changes.verified.length + changes.contradicted.length > 0) this.store.save()
  }

  /**
   * The system-prompt section for one session. Synchronous by design: DSH
   * evaluates section providers synchronously, so probes run in `prepare`.
   * @param {Where} where
   * @returns {string}
   */
  section(where) {
    if (where.sessionId !== undefined && this.freshSessions.has(where.sessionId)) return ''
    const t = tiers(this.store.records, where.workspace, this.now(), {
      authority: this.config.authority,
      injectInferred: this.config.injectInferred,
    })
    return render(t, this.now(), { language: this.config.language, budgetChars: this.config.budgetChars, observed: this.observed })
  }

  /**
   * A boundary with a guard, enforced at tool time. Still enforced in a fresh
   * session: a fresh session drops the profile, not the user's safety rules.
   * @param {string} toolName
   * @param {unknown} args
   * @param {Where} where
   * @returns {MemoryRecord | undefined} the boundary the call would cross
   */
  guardFor(toolName, args, where) {
    if (!this.config.guards) return undefined
    let text
    try { text = JSON.stringify(args) } catch { return undefined }
    if (typeof text !== 'string') return undefined
    for (const r of this.store.records) {
      if (r.status !== 'active' || r.guard === undefined || !inScope(r, where.workspace)) continue
      if (r.guard.tools && !r.guard.tools.includes(toolName)) continue
      if (new RegExp(r.guard.pattern, 'i').test(text)) return r
    }
    return undefined
  }

  // ---- the user's surface: /forget ----------------------------------------
  // 能看见 · 能知道从何而来 · 能修改 · 能要求不再参与推理 · 能彻底删除 · 能开启不受影响的新对话

  /**
   * @param {string} rawInput everything after "/forget"
   * @param {Where} where
   * @returns {{kind: 'success'|'error', text: string}}
   */
  command(rawInput, where) {
    const zh = this.config.language === 'zh'
    const input = rawInput.trim()
    const space = input.indexOf(' ')
    const verb = (space === -1 ? input : input.slice(0, space)).toLowerCase()
    const rest = space === -1 ? '' : input.slice(space + 1).trim()
    const [id, ...more] = rest.split(/\s+/)
    const now = this.now()
    const ok = (/** @type {string} */ text) => ({ kind: /** @type {const} */ ('success'), text })
    const fail = (/** @type {string} */ text) => ({ kind: /** @type {const} */ ('error'), text })
    const find = () => {
      const r = id ? this.store.get(id) : undefined
      return r !== undefined && inScope(r, where.workspace) ? r : undefined
    }

    switch (verb) {
      case '':
      case 'help':
        return ok(USAGE[zh ? 'zh' : 'en'])
      case 'list':
        return ok(this.listing(where, r => r.status === 'active' || r.status === 'suppressed', zh ? '当前记忆' : 'Current memories'))
      case 'candidates':
        return ok(this.listing(where, r => r.status === 'candidate', zh ? '候选（尚未生效）' : 'Candidates (not in effect)'))
      case 'history':
        return ok(this.listing(where, r => r.status === 'archived', zh ? '历史档案' : 'History'))
      case 'why': {
        const r = find()
        return r ? ok(provenance(r, now, this.config)) : fail(zh ? `找不到 ${id}` : `No memory ${id}.`)
      }
      case 'edit': {
        const r = find()
        const text = more.join(' ').trim()
        if (!r) return fail(zh ? `找不到 ${id}` : `No memory ${id}.`)
        if (!r.userEditable) return fail(zh ? '这条记忆不允许编辑。' : 'This memory is not editable.')
        if (text.length === 0) return fail(zh ? '用法：/forget edit <id> <新的内容>' : 'Usage: /forget edit <id> <new text>')
        r.revisions.push({ at: now, change: 'edited', before: r.text })
        r.text = text
        r.key = keyOf(text)
        r.source = { kind: 'user_correction', quote: text, ...(where.sessionId ? { sessionId: where.sessionId } : {}) }
        r.confidence = SOURCE_CONFIDENCE.user_correction
        r.lastVerifiedAt = now
        r.lastVerifiedResult = 'pass'
        r.contradictions = 0
        r.updatedAt = now
        this.store.save()
        return ok(zh ? `已修改 ${r.id}。` : `Edited ${r.id}.`)
      }
      case 'confirm': {
        const r = find()
        if (!r) return fail(zh ? `找不到 ${id}` : `No memory ${id}.`)
        if (r.status !== 'candidate') return fail(zh ? '只有候选记忆需要确认。' : 'Only a candidate needs confirming.')
        r.status = 'active'
        r.source = { kind: 'user_explicit', quote: zh ? '（用户用 /forget confirm 确认）' : '(confirmed with /forget confirm)' }
        r.confidence = SOURCE_CONFIDENCE.user_explicit
        if (r.category === 'decision') r.adoption = 'user_adopted'
        r.lastVerifiedAt = now
        r.lastVerifiedResult = 'pass'
        r.revisions.push({ at: now, change: 'promoted', note: 'confirmed by the user' })
        this.store.save()
        return ok(zh ? `已确认 ${r.id}，现在生效。` : `Confirmed ${r.id}; it is now in effect.`)
      }
      case 'mute': {
        const r = find()
        if (!r) return fail(zh ? `找不到 ${id}` : `No memory ${id}.`)
        r.status = 'suppressed'
        r.updatedAt = now
        r.revisions.push({ at: now, change: 'suppressed', note: 'the user asked that it no longer take part in reasoning' })
        this.store.save()
        return ok(zh ? `${r.id} 不再参与推理（仍保留，可用 /forget unmute 恢复）。` : `${r.id} no longer takes part in reasoning (kept; /forget unmute restores it).`)
      }
      case 'unmute':
      case 'restore': {
        const r = find()
        if (!r) return fail(zh ? `找不到 ${id}` : `No memory ${id}.`)
        if (r.status !== 'suppressed' && r.status !== 'archived') return fail(zh ? '这条记忆已经生效。' : 'Already in effect.')
        r.status = 'active'
        r.archiveReason = undefined
        r.contradictions = 0
        r.lastVerifiedAt = now
        r.updatedAt = now
        r.revisions.push({ at: now, change: 'restored', note: 'restored by the user' })
        this.store.save()
        return ok(zh ? `已恢复 ${r.id}。` : `Restored ${r.id}.`)
      }
      case 'delete': {
        const r = find()
        if (!r) return fail(zh ? `找不到 ${id}` : `No memory ${id}.`)
        this.store.delete(r.id)
        this.observed.delete(r.id)
        this.store.save()
        return ok(zh ? `已彻底删除 ${r.id}，包括它的全部修订记录。` : `Deleted ${r.id} permanently, revision trail included.`)
      }
      case 'fresh': {
        if (where.sessionId === undefined) return fail(zh ? '当前没有会话。' : 'No session to apply this to.')
        if (rest === 'off') {
          this.freshSessions.delete(where.sessionId)
          return ok(zh ? '本会话重新使用记忆。' : 'Memory is back on for this session.')
        }
        this.freshSessions.add(where.sessionId)
        return ok(zh
          ? '本会话不再加载任何记忆，历史画像不会影响回答。你设定的安全边界仍然生效。/forget fresh off 可以恢复。'
          : 'This session no longer loads any memory; your history will not shape its answers. Boundaries you set as guards still apply. /forget fresh off undoes this.')
      }
      default:
        return fail(USAGE[zh ? 'zh' : 'en'])
    }
  }

  /**
   * @param {Where} where
   * @param {(r: MemoryRecord) => boolean} predicate
   * @param {string} title
   * @returns {string}
   */
  listing(where, predicate, title) {
    const now = this.now()
    const rows = this.store.records.filter(r => inScope(r, where.workspace) && predicate(r))
    if (rows.length === 0) return `${title}: —`
    return [`${title} (${rows.length})`, ...rows.map(r => {
      const a = authority(r, now, this.config.authority).toFixed(2)
      const flags = [r.status === 'suppressed' ? 'muted' : '', r.guard ? 'guard' : '', r.confirmBeforeUse ? 'confirm-first' : ''].filter(Boolean).join(', ')
      return `- ${r.id} [${r.category} · ${r.source.kind} · authority ${a}${flags ? ` · ${flags}` : ''}] ${r.text}`
    })].join('\n')
  }
}

/**
 * Everything the user may want to know about where a judgement came from.
 * @param {MemoryRecord} r
 * @param {number} now
 * @param {ForgetConfig} config
 * @returns {string}
 */
function provenance(r, now, config) {
  const date = (/** @type {number | undefined} */ t) => t === undefined ? '—' : new Date(t).toISOString().slice(0, 10)
  return [
    `${r.id}: ${r.text}`,
    `category: ${r.category}   scope: ${r.scope}${r.context ? ` (${r.context})` : ''}   status: ${r.status}${r.archiveReason ? ` (${r.archiveReason})` : ''}`,
    `source: ${r.source.kind}${r.source.quote ? ` — “${r.source.quote}”` : ''}`,
    `written: ${date(r.createdAt)}   last verified: ${date(r.lastVerifiedAt)}${r.lastVerifiedResult ? ` (${r.lastVerifiedResult})` : ''}   valid until: ${date(r.validUntil)}`,
    `confidence: ${r.confidence.toFixed(2)}   authority now: ${authority(r, now, config.authority).toFixed(2)}   contradictions: ${r.contradictions}`,
    r.probe ? `probe: ${describeProbe(r)}` : 'probe: none',
    r.guard ? `guard: /${r.guard.pattern}/i${r.guard.tools ? ` on ${r.guard.tools.join(', ')}` : ''}` : '',
    'history:',
    ...r.revisions.map(v => `  ${date(v.at)} ${v.change}${v.note ? ` — ${v.note}` : ''}${v.before ? ` (was: “${v.before}”)` : ''}`),
  ].filter(Boolean).join('\n')
}

/**
 * @param {MemoryRecord} r
 * @returns {string}
 */
function describeProbe(r) {
  const p = r.probe
  if (p === undefined) return ''
  switch (p.type) {
    case 'file_exists': return `${p.path} exists`
    case 'file_absent': return `${p.path} is absent`
    case 'file_contains': return `${p.path} contains “${p.text}”`
    case 'json_equals': return `${p.path} ${p.key} = ${JSON.stringify(p.value)}`
    default: return ''
  }
}

const USAGE = {
  en: [
    '/forget — see and control what the agent remembers',
    '  list                 memories in effect here',
    '  candidates           proposed but not in effect (unadopted decisions, unconfirmed inferences)',
    '  history              the archive: what used to be true',
    '  why <id>             where a memory came from, and its full history',
    '  edit <id> <text>     correct a wrong generalisation',
    '  confirm <id>         let a candidate take effect',
    '  mute <id>            stop it taking part in reasoning (kept)',
    '  unmute|restore <id>  bring a muted or archived memory back',
    '  delete <id>          remove it permanently',
    '  fresh [off]          run this session without any memory',
  ].join('\n'),
  zh: [
    '/forget：查看并控制 Agent 记住了什么',
    '  list                 当前生效的记忆',
    '  candidates           候选：尚未采纳的决策、未经确认的推测',
    '  history              历史档案：过去成立、现在未必成立的内容',
    '  why <id>             这条记忆从何而来，以及它的完整历史',
    '  edit <id> <内容>     修改错误的概括',
    '  confirm <id>         让一条候选生效',
    '  mute <id>            不再参与推理（保留，可恢复）',
    '  unmute|restore <id>  恢复被静音或归档的记忆',
    '  delete <id>          彻底删除',
    '  fresh [off]          本会话不加载任何记忆',
  ].join('\n'),
}

export { DAY }
