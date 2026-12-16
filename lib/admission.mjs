// @ts-check
// lib/admission.mjs — the write gate (essay §3: 好的记忆系统首先应该会拒绝写入).
//
// Every proposal must answer one question before anything is stored:
//
//   这条信息是否值得改变未来 Agent 的默认行为？
//
// The gate is deterministic and explains itself: every rejection carries a code
// and a sentence the model (and the user) can read. Heuristics are deliberately
// narrow — a false rejection costs one re-proposal, a false admission costs a
// wrong default that lives for months.

import {
  ADOPTION, CATEGORIES, DAY, PROBE_TYPES, SOURCE_CONFIDENCE, STATUSES,
  isCategory, isSource, keyOf, newId,
} from './model.mjs'

/** @typedef {import('./model.mjs').MemoryRecord} MemoryRecord */
/** @typedef {import('./model.mjs').Probe} Probe */
/** @typedef {import('./model.mjs').Guard} Guard */

/**
 * What the model sends through `memory_propose`.
 * @typedef {object} Proposal
 * @property {string} text
 * @property {string} [category] boundary | lesson | decision
 * @property {string} [why] how this should change default behaviour in future sessions
 * @property {string} [source] user_explicit | user_correction | observed | inferred
 * @property {string} [quote] the user's own words, verbatim, when the source is the user
 * @property {'global'|'workspace'} [scope]
 * @property {string} [context] when it applies
 * @property {number} [validForDays]
 * @property {string} [adoption] user_adopted | implemented | proposed (decisions only)
 * @property {boolean} [confirmBeforeUse]
 * @property {Probe} [probe]
 * @property {Guard} [guard]
 * @property {string} [supersedes] id of the memory this one replaces
 */

/**
 * @typedef {object} GateContext
 * @property {MemoryRecord[]} records the current store
 * @property {string} workspace workspace key of the proposing session
 * @property {string} [sessionId]
 * @property {number} now
 * @property {number} persistThreshold distinct sessions before a repeated decision is promoted
 */

/**
 * @typedef {object} GateResult
 * @property {'stored'|'candidate'|'merged'|'promoted'|'rejected'} verdict
 * @property {string} code machine-readable reason
 * @property {string} reason one sentence for the model and the user
 * @property {MemoryRecord} [record] the stored, merged, or candidate record
 * @property {MemoryRecord} [superseded] the record moved to history by `supersedes`
 * @property {boolean} [needsProbe] implemented decisions: caller must run the probe and call `settleImplemented`
 */

// ---- heuristics -----------------------------------------------------------
// Each pattern names one class of information the essay says is not worth
// keeping. They are intentionally specific; see test/admission.test.mjs.

/** 一次性的任务进度 */
const TASK_PROGRESS = /(已完成|已经完成|完成了|进度|下一步|待办|todo\b|in progress|next step|finished (the|with)|done with|currently working on|working on the)/i
/** 临时行情 / transient data */
const TRANSIENT = /(价格|报价|行情|股价|汇率|币价|\bprice\b|\bquote\b|exchange rate|market cap)/i
/** 语境债务: a request tied to this moment */
const ONE_OFF = /(这次|这一次|本次|这回|暂时|今天|临时|紧急|先不|先别|for now|this time|just this once|today|temporarily|for this (task|fix|pr|change|bug))/i
/** ...unless the user also said it should last */
const LASTING = /(以后|今后|往后|默认|总是|一直|每次|永远|记住|always|from now on|by default|every time|going forward|remember)/i
/**
 * 语境债务, deictic form: "这个改动别写测试了" / "这份报告保持简短" point at
 * one specific artefact, not at a standing rule — even without a time marker.
 * A demonstrative + artefact noun is the signal; LASTING still overrides it
 * ("这份报告以后都保持三段" is a rule about reports, stated on one).
 */
const DEICTIC = /((这|那)(个|份|篇|次|回|条|版|轮|批|项|段)?(改动|报告|文件|代码|版本|任务|文档|文章|方案|提交|回答|回复|需求|功能)|\b(this|that) (report|change|file|version|task|document|commit|answer|pr)\b)/i
/**
 * A concrete, re-checkable claim about the environment (an IP, a host, a file
 * path) with no probe attached: nothing will notice when it stops being true.
 * Such memories are stored confirm-first instead of as settled guidance.
 */
const CONCRETE = /(\b\d{1,3}(\.\d{1,3}){3}\b|\b[\w-]+(\.[\w-]+)+\.(com|cn|io|net|org|dev|ai)\b|[\w./-]+\.(yml|yaml|json|toml|lock|md|py|ts|tsx|js|mjs|sh)\b)/i
/** 权限债务: judgements about who the user is */
const TRAIT = /(性格|保守|激进|风险偏好|胆小|谨慎的人|personality|risk appetite|risk-averse|risk averse|the user is (a |an )?(cautious|conservative|aggressive))/i

const MAX_TEXT = 500

/**
 * Run the gate. Pure: returns a verdict and the record to persist, mutates nothing.
 * @param {Proposal} proposal
 * @param {GateContext} gate
 * @returns {GateResult}
 */
export function admit(proposal, gate) {
  const text = typeof proposal?.text === 'string' ? proposal.text.trim() : ''
  if (text.length === 0) return reject('EMPTY', 'A memory needs text.')
  if (text.length > MAX_TEXT) return reject('TOO_LONG', `Keep a memory under ${MAX_TEXT} characters; store a pointer to the source instead of copying it.`)

  // The essay's core question. No answer, no memory.
  const why = typeof proposal.why === 'string' ? proposal.why.trim() : ''
  if (why.length === 0) {
    return reject('NO_DEFAULT_CHANGE', 'Say how this should change your default behaviour in future sessions. If it should not, it is not a memory.')
  }

  if (!isCategory(proposal.category)) {
    return reject('NOT_A_MEMORY_KIND', 'Only three kinds are kept: a stable preference or boundary, a hard-won lesson, or an adopted decision.')
  }
  const category = proposal.category
  const source = isSource(proposal.source) ? proposal.source : 'observed'
  const quote = typeof proposal.quote === 'string' ? proposal.quote.trim() : ''
  const fromUser = source === 'user_explicit' || source === 'user_correction'
  if (fromUser && quote.length === 0) {
    return reject('NO_QUOTE', 'A memory attributed to the user must carry the user\'s own words in `quote`.')
  }
  const said = `${text}\n${quote}`

  // ---- things that are not worth remembering at all ----
  if (category !== 'lesson' && TASK_PROGRESS.test(said)) {
    return reject('TASK_PROGRESS', 'Task progress is not a memory; it belongs to this session.')
  }
  if (TRANSIENT.test(said) && /\d/.test(said)) {
    return reject('TRANSIENT_DATA', 'Prices and other live numbers go stale within hours; query them when needed.')
  }
  if (source === 'observed' && category === 'boundary') {
    return reject('REQUERYABLE_FACT', 'Preferences and boundaries come from the user. A fact you can re-check in the environment does not need remembering.')
  }

  // 语境债务: "先不要写测试" is about this fix, not about testing forever.
  const scopedInTime = typeof proposal.context === 'string' && proposal.context.trim().length > 0
    && typeof proposal.validForDays === 'number'
  if (fromUser && (ONE_OFF.test(quote) || DEICTIC.test(quote)) && !LASTING.test(quote) && !scopedInTime) {
    return reject('CONTEXTUAL_ONE_OFF', 'The user\'s words tie this to the current moment. Do not turn a one-off request into a permanent preference; if they want it kept, record `context` and `validForDays`.')
  }

  // ---- validation of optional structure ----
  const probe = proposal.probe === undefined ? undefined : validProbe(proposal.probe)
  if (proposal.probe !== undefined && probe === undefined) {
    return reject('BAD_PROBE', `A probe is {type, path, ...} with type one of ${PROBE_TYPES.join(', ')} and a relative path inside the workspace.`)
  }
  const guard = proposal.guard === undefined ? undefined : validGuard(proposal.guard)
  if (proposal.guard !== undefined) {
    if (guard === undefined) return reject('BAD_GUARD', 'A guard is {pattern, tools?} with a valid regular expression under 200 characters.')
    if (category !== 'boundary' || !fromUser) return reject('GUARD_NOT_ALLOWED', 'Only a boundary the user stated may be enforced as a guard.')
  }

  const scope = proposal.scope === 'global' ? 'global' : 'workspace'
  const workspace = scope === 'global' ? '' : gate.workspace
  const key = keyOf(text)

  // ---- repeats: the same sentence said again strengthens, it does not duplicate ----
  const same = gate.records.find(r => r.key === key && r.workspace === workspace && r.status !== STATUSES.archived)
  if (same !== undefined) return repeat(same, proposal, source, quote, gate)

  // The same convention in different words ("接口字段统一用 snake_case" /
  // "字段名一律 snake_case 风格") is still a repeat — otherwise a decision
  // held across sessions never accumulates unless the model phrases it
  // identically every time. Fuzzy merging is guarded: same category and
  // workspace, no conflicting latin tokens (snake_case ≠ camelCase), and
  // negation must agree ("用 X" never merges into "不用 X").
  const paraphrase = typeof proposal.supersedes === 'string' ? undefined
    : gate.records.find(r => r.workspace === workspace && r.category === category
      && r.status !== STATUSES.archived && similar(r.text, text))
  if (paraphrase !== undefined) return repeat(paraphrase, proposal, source, quote, gate)

  /** @type {MemoryRecord} */
  const record = {
    id: newId(gate.now),
    text,
    key,
    category,
    scope,
    workspace,
    context: typeof proposal.context === 'string' && proposal.context.trim().length > 0 ? proposal.context.trim() : undefined,
    source: { kind: source, ...(quote ? { quote } : {}), ...(gate.sessionId ? { sessionId: gate.sessionId } : {}) },
    createdAt: gate.now,
    updatedAt: gate.now,
    confidence: SOURCE_CONFIDENCE[source],
    validUntil: typeof proposal.validForDays === 'number' && proposal.validForDays > 0
      ? gate.now + proposal.validForDays * DAY
      : undefined,
    userEditable: true,
    // An observed concrete claim (IP/host/path) without a probe cannot be
    // re-checked, so it enters as confirm-first rather than settled guidance.
    confirmBeforeUse: proposal.confirmBeforeUse === true
      || (source === 'observed' && probe === undefined && CONCRETE.test(text)),
    probe,
    guard,
    status: STATUSES.active,
    seenSessions: gate.sessionId ? [gate.sessionId] : [],
    contradictions: 0,
    confirmations: 0,
    revisions: [{ at: gate.now, change: 'created', note: `${source}${quote ? `: “${quote}”` : ''}` }],
  }

  // 权限债务: an inference about the user waits for the user.
  if (source === 'inferred' || (TRAIT.test(said) && source !== 'user_explicit')) {
    record.source.kind = 'inferred'
    record.confidence = SOURCE_CONFIDENCE.inferred
    record.status = STATUSES.candidate
    return { verdict: 'candidate', code: 'INFERRED', reason: 'Kept as an unconfirmed inference. It will not be used as a fact until the user confirms it.', record, ...supersede(proposal, gate) }
  }

  // 第三类: only adopted decisions change behaviour.
  if (category === 'decision') {
    const adoption = proposal.adoption
    if (adoption === ADOPTION.user_adopted && fromUser) {
      record.adoption = ADOPTION.user_adopted
    } else if (adoption === ADOPTION.implemented) {
      if (probe === undefined) return reject('IMPLEMENTED_WITHOUT_PROBE', 'An implemented decision must carry a probe that shows it in the workspace.')
      record.adoption = ADOPTION.implemented
      return { verdict: 'stored', code: 'PENDING_PROBE', reason: 'Checking the workspace before accepting.', record, needsProbe: true, ...supersede(proposal, gate) }
    } else {
      record.adoption = ADOPTION.proposed
      record.status = STATUSES.candidate
      return { verdict: 'candidate', code: 'PROPOSED_ONLY', reason: `A discussed option is not a decision. Kept as a candidate; it becomes a memory when the user adopts it, it is implemented, or it comes up in ${gate.persistThreshold} separate sessions.`, record, ...supersede(proposal, gate) }
    }
  }

  return { verdict: 'stored', code: 'STORED', reason: 'Stored.', record, ...supersede(proposal, gate) }
}

/**
 * Resolve an implemented decision once its probe has run.
 * @param {MemoryRecord} record
 * @param {'pass'|'fail'|'unverifiable'} result
 * @param {number} now
 * @returns {GateResult}
 */
export function settleImplemented(record, result, now) {
  record.lastVerifiedAt = now
  record.lastVerifiedResult = result
  if (result === 'pass') {
    record.revisions.push({ at: now, change: 'verified', note: 'implementation confirmed by probe' })
    return { verdict: 'stored', code: 'STORED_VERIFIED', reason: 'Stored; the workspace confirms it.', record }
  }
  record.status = STATUSES.candidate
  record.adoption = ADOPTION.proposed
  record.revisions.push({ at: now, change: 'failed_verification', note: 'claimed implemented, probe did not confirm' })
  return { verdict: 'candidate', code: 'NOT_IMPLEMENTED', reason: 'The workspace does not show this decision. Kept as a candidate.', record }
}

const NEGATION = /(不|没|别|禁止|勿|废止|取消|移除|删除|放弃|never|not|no\b|don'?t|abolish|remove|deprecated)/i

/**
 * Tokens for paraphrase detection: latin/digit words plus CJK bigrams.
 * @param {string} text
 * @returns {{all: Set<string>, latin: Set<string>}}
 */
function tokensOf(text) {
  const lower = text.toLowerCase().normalize('NFKC')
  const latin = new Set(lower.match(/[a-z][a-z0-9_]*/g) ?? [])
  const all = new Set(latin)
  for (const run of lower.match(/[\u4e00-\u9fff]+/g) ?? []) {
    for (let i = 0; i + 1 < run.length; i++) all.add(run.slice(i, i + 2))
    if (run.length === 1) all.add(run)
  }
  return { all, latin }
}

/**
 * Are two texts plausibly the same memory in different words?
 * Containment (shared ÷ smaller side) rather than Jaccard, because a
 * paraphrase often adds or drops a qualifier. Guards against the dangerous
 * near-misses: opposite values (conflicting latin tokens) and flipped negation.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
export function similar(a, b) {
  if (NEGATION.test(a) !== NEGATION.test(b)) return false
  const ta = tokensOf(a)
  const tb = tokensOf(b)
  // Latin tokens carry the concrete value (snake_case, pnpm, redis): if each
  // side names one the other does not, they are different memories.
  const aOnly = [...ta.latin].filter(t => !tb.latin.has(t))
  const bOnly = [...tb.latin].filter(t => !ta.latin.has(t))
  if (aOnly.length > 0 && bOnly.length > 0) return false
  const shared = [...ta.all].filter(t => tb.all.has(t)).length
  const smaller = Math.min(ta.all.size, tb.all.size)
  return shared >= 2 && smaller > 0 && shared / smaller >= 1 / 3
}

/**
 * @param {MemoryRecord} same
 * @param {Proposal} proposal
 * @param {import('./model.mjs').SourceKind} source
 * @param {string} quote
 * @param {GateContext} gate
 * @returns {GateResult}
 */
function repeat(same, proposal, source, quote, gate) {
  same.updatedAt = gate.now
  const newSession = gate.sessionId !== undefined && !same.seenSessions.includes(gate.sessionId)
  if (newSession && gate.sessionId) same.seenSessions.push(gate.sessionId)
  const fromUser = source === 'user_explicit' || source === 'user_correction'

  // A candidate the user now owns: an inference they confirm, or an option they adopt.
  if (same.status === STATUSES.candidate && fromUser
    && (same.source.kind === 'inferred' || (same.category === 'decision' && proposal.adoption === ADOPTION.user_adopted))) {
    same.status = STATUSES.active
    same.source = { kind: source, quote, ...(gate.sessionId ? { sessionId: gate.sessionId } : {}) }
    same.confidence = SOURCE_CONFIDENCE[source]
    if (same.category === 'decision') same.adoption = ADOPTION.user_adopted
    same.lastVerifiedAt = gate.now
    same.lastVerifiedResult = 'pass'
    same.revisions.push({ at: gate.now, change: 'promoted', note: `the user said: “${quote}”` })
    return { verdict: 'promoted', code: 'USER_OWNED', reason: 'The user stated it themselves — now an active memory.', record: same }
  }

  if (same.status === STATUSES.candidate && same.category === 'decision' && same.source.kind !== 'inferred'
    && same.seenSessions.length >= gate.persistThreshold) {
    same.status = STATUSES.active
    same.adoption = ADOPTION.persisted
    same.revisions.push({ at: gate.now, change: 'promoted', note: `raised in ${same.seenSessions.length} separate sessions` })
    return { verdict: 'promoted', code: 'PERSISTED', reason: `Raised in ${same.seenSessions.length} separate sessions — now treated as a standing decision.`, record: same }
  }
  if (source === 'user_explicit' || source === 'user_correction') {
    same.confirmations += 1
    same.contradictions = 0
    same.lastVerifiedAt = gate.now
    same.lastVerifiedResult = 'pass'
    same.confidence = Math.min(0.98, Math.max(same.confidence, SOURCE_CONFIDENCE[source]))
    same.revisions.push({ at: gate.now, change: 'confirmed', note: 'the user said it again' })
  }
  return { verdict: 'merged', code: 'ALREADY_KNOWN', reason: 'Already remembered; strengthened instead of duplicated.', record: same }
}

/**
 * @param {Proposal} proposal
 * @param {GateContext} gate
 * @returns {{superseded?: MemoryRecord}}
 */
function supersede(proposal, gate) {
  if (typeof proposal.supersedes !== 'string') return {}
  const old = gate.records.find(r => r.id === proposal.supersedes)
  return old === undefined ? {} : { superseded: old }
}

/**
 * @param {string} code
 * @param {string} reason
 * @returns {GateResult}
 */
function reject(code, reason) {
  return { verdict: 'rejected', code, reason }
}

/**
 * @param {unknown} raw
 * @returns {Probe | undefined}
 */
export function validProbe(raw) {
  if (typeof raw !== 'object' || raw === null) return undefined
  const p = /** @type {Record<string, unknown>} */ (raw)
  if (typeof p.type !== 'string' || !(/** @type {readonly string[]} */ (PROBE_TYPES)).includes(p.type)) return undefined
  if (typeof p.path !== 'string' || p.path.length === 0 || p.path.length > 300) return undefined
  if (p.path.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(p.path) || p.path.split(/[\\/]/).includes('..')) return undefined
  const type = /** @type {import('./model.mjs').ProbeType} */ (p.type)
  if (type === 'file_contains' && (typeof p.text !== 'string' || p.text.length === 0)) return undefined
  if (type === 'json_equals') {
    if (typeof p.key !== 'string' || p.key.length === 0) return undefined
    if (!['string', 'number', 'boolean'].includes(typeof p.value) && p.value !== null) return undefined
  }
  return {
    type,
    path: p.path,
    ...(typeof p.text === 'string' ? { text: p.text } : {}),
    ...(typeof p.key === 'string' ? { key: p.key } : {}),
    ...(type === 'json_equals' ? { value: /** @type {string|number|boolean|null} */ (p.value) } : {}),
  }
}

/**
 * @param {unknown} raw
 * @returns {Guard | undefined}
 */
export function validGuard(raw) {
  if (typeof raw !== 'object' || raw === null) return undefined
  const g = /** @type {Record<string, unknown>} */ (raw)
  if (typeof g.pattern !== 'string' || g.pattern.length === 0 || g.pattern.length > 200) return undefined
  try { new RegExp(g.pattern, 'i') } catch { return undefined }
  const tools = Array.isArray(g.tools) ? g.tools.filter(t => typeof t === 'string') : []
  return { pattern: g.pattern, ...(tools.length > 0 ? { tools } : {}) }
}

export { CATEGORIES }
