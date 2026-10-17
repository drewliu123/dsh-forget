// @ts-check
// lib/model.mjs — the memory record and its vocabulary. No DSH dependency.
//
// Every field here traces back to one sentence of the design essay
// "Agent 真正缺少的或许不是记忆，而是遗忘" (docs/design.md):
//
//   一条记忆至少应该拥有以下属性：写入时间；信息来源；适用范围；可信程度；
//   最后验证时间；是否允许用户编辑；是否需要在执行前重新确认。

/** The three kinds of memory worth keeping (essay §3). */
export const CATEGORIES = /** @type {const} */ ({
  /** 稳定偏好与明确边界: language, file habits, safety limits, fixed formats, repeated corrections. */
  boundary: 'boundary',
  /** 难以重新发现的经验: an API quirk, a deploy that failed for a known reason, a refuted path. */
  lesson: 'lesson',
  /** 已经正式采用的长期决策: only once adopted, implemented, or held across sessions. */
  decision: 'decision',
})

/** Who said it — the basis of 权限债务 (who may define "facts about the user"). */
export const SOURCES = /** @type {const} */ ({
  /** The user explicitly asked for this to be remembered. */
  user_explicit: 'user_explicit',
  /** The user corrected the agent; corrections are the strongest preference signal. */
  user_correction: 'user_correction',
  /** The agent observed it in the environment (a file, a config, a failed run). */
  observed: 'observed',
  /** The agent inferred it from behaviour. Never becomes a fact without the user. */
  inferred: 'inferred',
})

/**
 * Record lifecycle. Only `active` records may enter the current context.
 * `archived` is the history: "过去发生过什么" — searchable, never injected.
 */
export const STATUSES = /** @type {const} */ ({
  active: 'active',
  /** Proposed but not yet entitled to change behaviour (unadopted decision, unconfirmed inference). */
  candidate: 'candidate',
  /** History. Kept for the record, stripped of authority. */
  archived: 'archived',
  /** The user asked that this no longer take part in reasoning. */
  suppressed: 'suppressed',
})

/** How a decision earned its place (essay §3, 第三类). */
export const ADOPTION = /** @type {const} */ ({
  /** The user said "we'll go with this". */
  user_adopted: 'user_adopted',
  /** The environment shows it was implemented; must come with a probe that passes. */
  implemented: 'implemented',
  /** Proposed again in enough separate sessions (持续坚持) — promoted by the plugin, never by the model. */
  persisted: 'persisted',
  /** Only proposed or discussed. Stays a candidate. */
  proposed: 'proposed',
})

/** Initial confidence by source. Inference starts below the injection floor on purpose. */
export const SOURCE_CONFIDENCE = {
  user_explicit: 0.95,
  user_correction: 0.9,
  observed: 0.7,
  inferred: 0.35,
}

/** Probe kinds: read-only checks against the workspace. */
export const PROBE_TYPES = /** @type {const} */ (['file_exists', 'file_absent', 'file_contains', 'json_equals'])

/**
 * @typedef {keyof typeof CATEGORIES} Category
 * @typedef {keyof typeof SOURCES} SourceKind
 * @typedef {keyof typeof STATUSES} Status
 * @typedef {keyof typeof ADOPTION} Adoption
 * @typedef {typeof PROBE_TYPES[number]} ProbeType
 */

/**
 * A read-only claim about the workspace that can be re-checked.
 * Paths are relative to the workspace root and may not escape it.
 * @typedef {object} Probe
 * @property {ProbeType} type
 * @property {string} path
 * @property {string} [text] substring that must appear (file_contains)
 * @property {string} [key] dot path into a JSON file (json_equals)
 * @property {string | number | boolean | null} [value] expected value (json_equals)
 */

/**
 * A boundary the plugin enforces at tool-execution time, not just remembers.
 * @typedef {object} Guard
 * @property {string[]} [tools] tool names to watch; empty means every tool
 * @property {string} pattern regular-expression source matched against the call arguments
 */

/**
 * @typedef {object} Revision
 * @property {number} at
 * @property {'created'|'edited'|'verified'|'failed_verification'|'contradicted'|'confirmed'|'promoted'|'archived'|'suppressed'|'restored'|'superseded'|'decayed'} change
 * @property {string} [note]
 * @property {string} [before] previous text, for edits
 */

/**
 * The memory record. Field comments name the essay attribute they implement.
 * @typedef {object} MemoryRecord
 * @property {string} id
 * @property {string} text the memory, phrased as guidance or a lesson
 * @property {string} key normalised text, used to recognise repeats across sessions
 * @property {Category} category
 * @property {'global'|'workspace'} scope 适用范围
 * @property {string} workspace workspace key ('' for global)
 * @property {string} [context] 适用范围 (语境): when it applies, e.g. "only for release builds"
 * @property {{kind: SourceKind, quote?: string, sessionId?: string}} source 信息来源
 * @property {number} createdAt 写入时间
 * @property {number} updatedAt
 * @property {number} confidence 可信程度, 0..1
 * @property {number} [lastVerifiedAt] 最后验证时间
 * @property {'pass'|'fail'|'unverifiable'} [lastVerifiedResult]
 * @property {number} [validUntil] 时效: after this it is history
 * @property {boolean} userEditable 是否允许用户编辑
 * @property {boolean} confirmBeforeUse 是否需要在执行前重新确认
 * @property {Probe} [probe]
 * @property {Guard} [guard]
 * @property {Status} status
 * @property {Adoption} [adoption]
 * @property {string[]} seenSessions sessions in which this was proposed (for "持续坚持")
 * @property {number} contradictions recent times the user chose otherwise
 * @property {number} confirmations
 * @property {string} [supersededBy]
 * @property {string} [archiveReason]
 * @property {Revision[]} revisions full trail, so the user can see where a judgement came from
 */

/**
 * Normalise text into a comparison key: lower case, no punctuation or spacing.
 * Deliberately crude — it recognises the same sentence said twice, not paraphrase.
 * @param {string} text
 * @returns {string}
 */
export function keyOf(text) {
  return String(text)
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[\p{P}\p{S}\s]+/gu, '')
}

/**
 * @param {number} [now]
 * @returns {string}
 */
export function newId(now = Date.now()) {
  return 'm_' + now.toString(36) + Math.random().toString(36).slice(2, 6)
}

/** One day in milliseconds. */
export const DAY = 24 * 60 * 60 * 1000

/**
 * @param {unknown} value
 * @returns {value is Category}
 */
export function isCategory(value) {
  return typeof value === 'string' && Object.hasOwn(CATEGORIES, value)
}

/**
 * @param {unknown} value
 * @returns {value is SourceKind}
 */
export function isSource(value) {
  return typeof value === 'string' && Object.hasOwn(SOURCES, value)
}
