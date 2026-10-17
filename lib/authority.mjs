// @ts-check
// lib/authority.mjs — forgetting as loss of authority (essay §4).
//
//   遗忘不是删除，而是降低错误信息的权力。
//
// A memory's authority is how much it may steer the agent right now:
//
//   authority = confidence × freshness × 0.6^contradictions
//
// Freshness halves every `halfLife` days since the memory was last verified
// (or written, if never verified). Verifying a memory — by a probe, or by the
// user saying it again — resets the clock. Nothing is deleted here: a memory
// whose authority falls below the floor moves to the history archive, where it
// can still be searched and restored but no longer shapes behaviour.

import { DAY } from './model.mjs'

/** @typedef {import('./model.mjs').MemoryRecord} MemoryRecord */

/**
 * @typedef {object} AuthorityConfig
 * @property {Record<import('./model.mjs').Category, number>} halfLifeDays
 * @property {number} confirmedAt authority at or above which a memory reads as established
 * @property {number} floor authority below which a memory moves to history
 * @property {number} driftAt contradictions after which a preference is treated as possibly outdated
 */

/** @type {AuthorityConfig} */
export const DEFAULT_AUTHORITY = {
  halfLifeDays: { boundary: 365, lesson: 365, decision: 180 },
  confirmedAt: 0.6,
  floor: 0.2,
  driftAt: 2,
}

/**
 * @param {MemoryRecord} record
 * @param {number} now
 * @param {AuthorityConfig} [config]
 * @returns {number} freshness in (0, 1]
 */
export function freshness(record, now, config = DEFAULT_AUTHORITY) {
  const since = record.lastVerifiedAt ?? record.createdAt
  const ageDays = Math.max(0, now - since) / DAY
  const halfLife = config.halfLifeDays[record.category] ?? 180
  return Math.pow(0.5, ageDays / halfLife)
}

/**
 * @param {MemoryRecord} record
 * @param {number} now
 * @param {AuthorityConfig} [config]
 * @returns {number} authority in [0, 1]
 */
export function authority(record, now, config = DEFAULT_AUTHORITY) {
  return record.confidence * freshness(record, now, config) * Math.pow(0.6, record.contradictions)
}

/**
 * Move to history whatever has lost the right to steer: expired or decayed.
 * Mutates records in place and returns the ones it archived.
 * @param {MemoryRecord[]} records
 * @param {number} now
 * @param {AuthorityConfig} [config]
 * @returns {MemoryRecord[]}
 */
export function decay(records, now, config = DEFAULT_AUTHORITY) {
  /** @type {MemoryRecord[]} */
  const archived = []
  for (const r of records) {
    if (r.status !== 'active') continue
    if (r.validUntil !== undefined && now >= r.validUntil) {
      archive(r, now, 'expired', 'its stated period of validity ended')
      archived.push(r)
    } else if (r.guard === undefined && authority(r, now, config) < config.floor) {
      // A guarded boundary is a safety rule the user set; time alone does not lift it.
      archive(r, now, 'decayed', `not verified for ${Math.round((now - (r.lastVerifiedAt ?? r.createdAt)) / DAY)} days`)
      archived.push(r)
    }
  }
  return archived
}

/**
 * @param {MemoryRecord} record
 * @param {number} now
 * @param {string} reason short code
 * @param {string} note human sentence
 */
export function archive(record, now, reason, note) {
  record.status = 'archived'
  record.archiveReason = reason
  record.updatedAt = now
  record.revisions.push({ at: now, change: reason === 'decayed' ? 'decayed' : 'archived', note })
}
