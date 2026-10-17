// @ts-check
// lib/feedback.mjs — letting the user change (essay §5).
//
//   如果 AI 永远用历史记录解释用户，它就可能变成一面拒绝更新的镜子。
//
// The model reports, through `memory_feedback`, when the user's choice
// contradicts a memory or re-confirms it. Contradictions erode authority
// (0.6× each, see authority.mjs). After `driftAt` contradictions the memory is
// shown as "possibly outdated — ask first"; after `releaseAt` it is moved to
// history, because a preference the user keeps overriding is no longer theirs.
// A guarded boundary is never released by the model: only the user can lift a
// safety rule, through /forget.

import { archive } from './authority.mjs'

/** @typedef {import('./model.mjs').MemoryRecord} MemoryRecord */

/**
 * @typedef {object} FeedbackResult
 * @property {'recorded'|'released'|'refused'} verdict
 * @property {string} reason
 */

/**
 * @param {MemoryRecord} record
 * @param {'contradicted'|'confirmed'} outcome
 * @param {string} quote the user's words that showed it
 * @param {number} now
 * @param {{releaseAt?: number}} [options]
 * @returns {FeedbackResult}
 */
export function applyFeedback(record, outcome, quote, now, options = {}) {
  const releaseAt = options.releaseAt ?? 4
  if (record.status !== 'active') {
    return { verdict: 'refused', reason: 'Only an active memory takes feedback.' }
  }
  record.updatedAt = now
  if (outcome === 'confirmed') {
    record.confirmations += 1
    record.contradictions = 0
    record.lastVerifiedAt = now
    record.lastVerifiedResult = 'pass'
    record.confidence = Math.min(0.98, record.confidence + 0.03)
    record.revisions.push({ at: now, change: 'confirmed', note: quote ? `“${quote}”` : undefined })
    return { verdict: 'recorded', reason: 'Confirmed; its clock is reset.' }
  }

  record.contradictions += 1
  record.revisions.push({ at: now, change: 'contradicted', note: quote ? `“${quote}”` : undefined })
  if (record.contradictions >= releaseAt && record.guard === undefined) {
    archive(record, now, 'user_changed', `the user chose otherwise ${record.contradictions} times`)
    return { verdict: 'released', reason: 'The user has moved on from this; it is now history.' }
  }
  return { verdict: 'recorded', reason: `Noted (${record.contradictions} recent contradiction${record.contradictions === 1 ? '' : 's'}).` }
}
