// @ts-check
// lib/recall.mjs — what may enter the current context, and how it is labelled.
//
//   Memory 需要区分"过去发生过什么"和"现在应该怎么做"。前者属于历史，
//   后者才有资格进入当前上下文。
//
//   它会诚实地区分：哪些是已确认的事实，哪些只是过去的记录，
//   哪些是系统根据历史做出的推测。
//
// Only `active` memories in scope are candidates for the prompt. Each lands in
// exactly one tier; the tier, not the memory text, tells the model how far to
// trust it.

import { DEFAULT_AUTHORITY, archive, authority, decay } from './authority.mjs'
import { DAY } from './model.mjs'
import { runProbe } from './probes.mjs'

/** @typedef {import('./model.mjs').MemoryRecord} MemoryRecord */
/** @typedef {import('./authority.mjs').AuthorityConfig} AuthorityConfig */

/**
 * @typedef {object} Tiers
 * @property {MemoryRecord[]} confirmed verified just now, or stated by the user and still fresh
 * @property {MemoryRecord[]} past older records: use as a lead, re-check before relying on them
 * @property {MemoryRecord[]} confirmFirst marked "confirm before acting"
 * @property {MemoryRecord[]} drifting the user has recently chosen otherwise
 * @property {MemoryRecord[]} inferred unconfirmed inferences (only when configured to show them)
 * @property {MemoryRecord[]} invalidated recently contradicted by the workspace — shown so the model stops relying on them
 */

/**
 * @param {MemoryRecord} r
 * @param {string} workspace
 * @returns {boolean}
 */
export function inScope(r, workspace) {
  return r.scope === 'global' || r.workspace === workspace
}

/**
 * Bring a workspace's memories up to date: expire, decay, and check every
 * probe against the files on disk. Mutates records; returns what changed.
 * @param {MemoryRecord[]} records
 * @param {string} workspace
 * @param {string | undefined} root absolute directory, if the session has one
 * @param {number} now
 * @param {{authority?: AuthorityConfig, timeoutMs?: number}} [options]
 * @returns {Promise<{archived: MemoryRecord[], verified: MemoryRecord[], contradicted: MemoryRecord[]}>}
 */
export async function maintain(records, workspace, root, now, options = {}) {
  const config = options.authority ?? DEFAULT_AUTHORITY
  const scoped = records.filter(r => inScope(r, workspace))
  /** @type {MemoryRecord[]} */
  const verified = []
  /** @type {MemoryRecord[]} */
  const contradicted = []
  if (root !== undefined) {
    const checks = scoped.filter(r => r.status === 'active' && r.probe !== undefined)
    const outcomes = await Promise.all(checks.map(r => runProbe(/** @type {import('./model.mjs').Probe} */ (r.probe), root, { timeoutMs: options.timeoutMs })))
    checks.forEach((r, i) => {
      const { result, observed } = outcomes[i]
      if (result === 'pass') {
        r.lastVerifiedAt = now
        r.lastVerifiedResult = 'pass'
        verified.push(r)
      } else if (result === 'fail') {
        r.lastVerifiedResult = 'fail'
        r.revisions.push({ at: now, change: 'failed_verification', note: observed })
        archive(r, now, 'contradicted', observed)
        contradicted.push(r)
      } else {
        r.lastVerifiedResult = 'unverifiable'
      }
    })
  }
  const archived = decay(scoped, now, config)
  return { archived, verified, contradicted }
}

/**
 * Sort in-scope memories into tiers. Pure.
 * @param {MemoryRecord[]} records
 * @param {string} workspace
 * @param {number} now
 * @param {{authority?: AuthorityConfig, injectInferred?: boolean, verifiedWithinMs?: number, invalidatedWithinDays?: number}} [options]
 * @returns {Tiers}
 */
export function tiers(records, workspace, now, options = {}) {
  const config = options.authority ?? DEFAULT_AUTHORITY
  const verifiedWithin = options.verifiedWithinMs ?? 10 * 60 * 1000
  const invalidatedWithin = (options.invalidatedWithinDays ?? 14) * DAY
  /** @type {Tiers} */
  const out = { confirmed: [], past: [], confirmFirst: [], drifting: [], inferred: [], invalidated: [] }

  for (const r of records) {
    if (!inScope(r, workspace)) continue
    if (r.status === 'archived') {
      if (r.archiveReason === 'contradicted' && now - r.updatedAt <= invalidatedWithin) out.invalidated.push(r)
      continue
    }
    if (r.status === 'candidate') {
      if (options.injectInferred === true && r.source.kind === 'inferred') out.inferred.push(r)
      continue
    }
    if (r.status !== 'active') continue

    if (r.contradictions >= config.driftAt) { out.drifting.push(r); continue }
    if (r.confirmBeforeUse) { out.confirmFirst.push(r); continue }

    const justVerified = r.lastVerifiedResult === 'pass' && r.lastVerifiedAt !== undefined && now - r.lastVerifiedAt <= verifiedWithin
    const fromUser = r.source.kind === 'user_explicit' || r.source.kind === 'user_correction'
    if (justVerified || (fromUser && authority(r, now, config) >= config.confirmedAt)) out.confirmed.push(r)
    else out.past.push(r)
  }

  const byAuthority = (/** @type {MemoryRecord} */ a, /** @type {MemoryRecord} */ b) => authority(b, now, config) - authority(a, now, config)
  out.confirmed.sort(byAuthority)
  out.past.sort(byAuthority)
  return out
}

const TEXT = {
  en: {
    title: '## Memory (dsh-forget)',
    lead: 'Memories are leads, not facts. When a memory and the current workspace disagree, the workspace wins.',
    confirmed: '### Confirmed — verified just now, or stated by the user',
    past: '### Past records — may be outdated; check before relying on them',
    confirmFirst: '### Confirm with the user before acting on these',
    drifting: '### Possibly outdated — the user has recently chosen otherwise; ask before applying',
    inferred: '### Unconfirmed inferences — not facts about the user; never act on them alone',
    invalidated: '### No longer true — do not rely on these',
    rules: [
      '### How to use memory',
      '- Propose a memory (`memory_propose`) only if it should change your default behaviour in future sessions: a stable preference or boundary the user stated, a hard-won lesson, or a decision that was actually adopted.',
      '- Do not store task progress, live numbers, ideas still under discussion, one-off requests ("for now", "this time"), or facts you can re-check in the workspace.',
      '- When the user\'s choice contradicts a memory, or re-confirms it, call `memory_feedback`. People change; let them.',
      '- `memory_search` reads the history archive. Archived entries describe the past, not the present.',
    ],
    was: 'Was',
    now: 'Now',
    user: 'user',
    observed: 'observed',
    inferredSrc: 'inferred',
    days: (/** @type {number} */ n) => n === 0 ? 'today' : `${n} days ago`,
    verifiedNow: (/** @type {string} */ what) => `verified: ${what}`,
    notChecked: 'not re-checked',
    contradicted: (/** @type {number} */ n) => `the user chose otherwise ${n} time${n === 1 ? '' : 's'} recently`,
    context: 'applies when',
  },
  zh: {
    title: '## 记忆（dsh-forget）',
    lead: '记忆是线索，不是事实。记忆与当前工作区冲突时，以工作区为准。',
    confirmed: '### 已确认：刚刚核验过，或由用户亲口说明',
    past: '### 过去的记录：可能已过时，依赖之前先核实',
    confirmFirst: '### 执行前需要先向用户确认',
    drifting: '### 可能已过时：用户最近做了相反的选择，应用前先询问',
    inferred: '### 未经确认的推测：不是关于用户的事实，不能单独据此行动',
    invalidated: '### 已经失效：不要再依赖',
    rules: [
      '### 记忆的使用规则',
      '- 只有当信息值得改变你在未来会话中的默认行为时，才调用 `memory_propose`：用户明确说过的稳定偏好或边界、难以重新发现的经验、已经正式采用的决策。',
      '- 不要保存任务进度、实时数字、仍在讨论中的方案、一次性的要求（"这次""先不要"），以及随时能在工作区重新查到的事实。',
      '- 用户的选择与某条记忆相反，或再次确认它时，调用 `memory_feedback`。人会改变，要允许他改变。',
      '- `memory_search` 查的是历史档案。档案里的条目描述的是过去，不是现在。',
    ],
    was: '曾经',
    now: '现在',
    user: '用户',
    observed: '观察',
    inferredSrc: '推测',
    days: (/** @type {number} */ n) => n === 0 ? '今天' : `${n} 天前`,
    verifiedNow: (/** @type {string} */ what) => `已核验：${what}`,
    notChecked: '未重新核验',
    contradicted: (/** @type {number} */ n) => `用户最近 ${n} 次做了相反选择`,
    context: '适用于',
  },
}

/**
 * Render tiers as a system-prompt section. Lines are dropped from the least
 * trusted tier first when the budget is exceeded; the rules always stay.
 * @param {Tiers} t
 * @param {number} now
 * @param {{language?: 'en'|'zh', budgetChars?: number, observed?: Map<string, string>}} [options]
 * @returns {string}
 */
export function render(t, now, options = {}) {
  const L = TEXT[options.language ?? 'en']
  const budget = options.budgetChars ?? 4000
  const observed = options.observed ?? new Map()

  const age = (/** @type {number} */ at) => L.days(Math.floor(Math.max(0, now - at) / DAY))
  const source = (/** @type {MemoryRecord} */ r) => r.source.kind === 'inferred' ? L.inferredSrc
    : r.source.kind === 'observed' ? L.observed : L.user
  const ctx = (/** @type {MemoryRecord} */ r) => r.context ? `; ${L.context}: ${r.context}` : ''
  const line = (/** @type {MemoryRecord} */ r, /** @type {string} */ note) => `- [${r.id}] ${r.text} (${r.category} · ${note}${ctx(r)})`

  /** @type {Array<[string, string[]]>} ordered most to least important */
  const groups = [
    [L.invalidated, t.invalidated.map(r => `- [${r.id}] ${L.was}: “${r.text}”. ${L.now}: ${lastNote(r)}.`)],
    [L.confirmed, t.confirmed.map(r => line(r, observed.has(r.id) ? L.verifiedNow(/** @type {string} */ (observed.get(r.id))) : `${source(r)}, ${age(r.lastVerifiedAt ?? r.createdAt)}`))],
    [L.confirmFirst, t.confirmFirst.map(r => line(r, `${source(r)}, ${age(r.createdAt)}`))],
    [L.drifting, t.drifting.map(r => line(r, L.contradicted(r.contradictions)))],
    [L.past, t.past.map(r => line(r, `${source(r)}, ${age(r.lastVerifiedAt ?? r.createdAt)}, ${r.lastVerifiedAt ? '' : L.notChecked}`.replace(/, $/, '')))],
    [L.inferred, t.inferred.map(r => line(r, `${L.inferredSrc}, ${age(r.createdAt)}`))],
  ]

  const head = [L.title, L.lead].join('\n')
  const rules = L.rules.join('\n')
  let used = head.length + rules.length + 4
  /** @type {string[]} */
  const body = []
  for (const [title, lines] of groups) {
    if (lines.length === 0) continue
    const kept = []
    for (const l of lines) {
      if (used + l.length + 1 > budget) break
      kept.push(l)
      used += l.length + 1
    }
    if (kept.length > 0) body.push([title, ...kept].join('\n'))
  }
  return [head, ...body, rules].join('\n\n')
}

/**
 * @param {MemoryRecord} r
 * @returns {string}
 */
function lastNote(r) {
  for (let i = r.revisions.length - 1; i >= 0; i--) {
    const rev = r.revisions[i]
    if ((rev.change === 'failed_verification' || rev.change === 'archived') && rev.note) return rev.note
  }
  return r.archiveReason ?? 'contradicted'
}
