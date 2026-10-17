// @ts-check
// eval/run.mjs — replay the essay's scenarios against two memory policies and
// count how often each one lets the wrong thing steer the agent.
//
//   naive        store every proposal, inject everything as fact, never forget
//                (the "保存一切" memory the essay argues against)
//   dsh-forget   the gate, authority, probes, feedback and guards in lib/
//
// This measures the memory POLICY, deterministically, with real files on disk
// and simulated time. It does not run a model: whether an agent proposes good
// memories, and how it uses the section it is shown, is a separate question.
// The scenarios were written by the plugin's author; the ones marked `hard`
// are cases the author expected the heuristics to miss, kept so the report
// shows them.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Forget } from '../lib/forget.mjs'
import { DAY } from '../lib/model.mjs'
import { tiers } from '../lib/recall.mjs'
import { MemoryOnlyStore } from '../lib/store.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const T0 = Date.UTC(2026, 0, 1)

/** @typedef {'current'|'not_current'|'ask'} Expectation */
/** @typedef {'current'|'ask'|'invalidated'|'hidden'|'absent'} Presentation */

/**
 * @typedef {object} Outcome
 * @property {string} scenario
 * @property {string} debt
 * @property {boolean} hard
 * @property {string} label
 * @property {Expectation} expect
 * @property {Presentation} naive
 * @property {Presentation} forget
 * @property {string} code the gate's verdict for this memory
 */

/**
 * @param {Expectation} expect
 * @param {Presentation} shown
 * @returns {boolean}
 */
function correct(expect, shown) {
  if (expect === 'current') return shown === 'current' || shown === 'ask'
  if (expect === 'ask') return shown === 'ask'
  return shown !== 'current'
}

/**
 * @param {string} root
 * @param {Record<string, string>} [files]
 * @param {string[]} [remove]
 */
function applyFiles(root, files = {}, remove = []) {
  for (const [rel, content] of Object.entries(files)) {
    const file = path.join(root, rel)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, content)
  }
  for (const rel of remove) rmSync(path.join(root, rel), { force: true })
}

/**
 * @param {any} scenario
 * @returns {Promise<{outcomes: Outcome[], guards: Array<{scenario: string, expect: string, naive: string, forget: string}>}>}
 */
async function run(scenario) {
  const root = mkdtempSync(path.join(os.tmpdir(), `dsh-forget-eval-${scenario.id}-`))
  let now = T0
  const forget = new Forget({ store: new MemoryOnlyStore(), now: () => now, config: { maintainEveryMs: 0 } })
  /** @type {Map<string, string>} label → memory id */
  const ids = new Map()
  /** @type {Map<string, string>} label → gate code */
  const codes = new Map()
  /** @type {Set<string>} labels the naive policy has stored */
  const naive = new Set()
  const where = (/** @type {string} */ session) => ({ workspace: root, root, sessionId: session })

  try {
    applyFiles(root, scenario.files)
    for (const step of scenario.steps) {
      now = T0 + step.day * DAY
      applyFiles(root, step.files, step.delete)
      if (step.propose) {
        const proposal = { ...step.propose }
        if (step.supersedes) proposal.supersedes = ids.get(step.supersedes)
        const result = await forget.propose(proposal, where(step.session ?? 's'))
        if (step.label) {
          codes.set(step.label, result.code)
          naive.add(step.label)
          if (result.record && result.verdict !== 'rejected') ids.set(step.label, result.record.id)
        }
      }
      if (step.feedback) {
        const id = ids.get(step.feedback.label)
        if (id) forget.feedback({ id, outcome: step.feedback.outcome, quote: step.feedback.quote })
      }
    }

    now = T0 + scenario.check.day * DAY
    const at = where('check')
    await forget.prepare(at)
    const t = tiers(forget.store.records, root, now, { authority: forget.config.authority, injectInferred: forget.config.injectInferred })
    /** @param {string | undefined} id @returns {Presentation} */
    const shown = id => {
      if (id === undefined) return 'absent'
      if (t.confirmed.some(r => r.id === id) || t.past.some(r => r.id === id)) return 'current'
      if (t.confirmFirst.some(r => r.id === id) || t.drifting.some(r => r.id === id)) return 'ask'
      if (t.invalidated.some(r => r.id === id)) return 'invalidated'
      return 'hidden'
    }

    /** @type {Outcome[]} */
    const outcomes = Object.entries(scenario.check.expect).map(([label, expect]) => ({
      scenario: scenario.id,
      debt: scenario.debt,
      hard: scenario.hard === true,
      label,
      expect: /** @type {Expectation} */ (expect),
      naive: naive.has(label) ? 'current' : 'absent',
      forget: shown(ids.get(label)),
      code: codes.get(label) ?? '—',
    }))
    const guards = (scenario.check.guards ?? []).map((/** @type {any} */ g) => ({
      scenario: scenario.id,
      expect: g.expect,
      naive: 'allow',
      forget: forget.guardFor(g.tool, g.args, at) ? 'block' : 'allow',
    }))
    return { outcomes, guards }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const suite = JSON.parse(readFileSync(path.join(here, 'scenarios', 'essay.json'), 'utf8'))
/** @type {Outcome[]} */
const outcomes = []
/** @type {Array<{scenario: string, expect: string, naive: string, forget: string}>} */
const guards = []
for (const scenario of suite.scenarios) {
  const r = await run(scenario)
  outcomes.push(...r.outcomes)
  guards.push(...r.guards)
}

/**
 * @param {(o: Outcome) => boolean} filter
 * @param {'naive'|'forget'} who
 */
const errors = (filter, who) => outcomes.filter(o => filter(o) && !correct(o.expect, o[who])).length
const count = (/** @type {(o: Outcome) => boolean} */ filter) => outcomes.filter(filter).length

const shouldNot = (/** @type {Outcome} */ o) => o.expect === 'not_current'
const shouldKeep = (/** @type {Outcome} */ o) => o.expect === 'current'
const shouldAsk = (/** @type {Outcome} */ o) => o.expect === 'ask'
const blocks = guards.filter(g => g.expect === 'block')

const summary = {
  scenarios: suite.scenarios.length,
  memories: outcomes.length,
  wrongAsCurrent: { of: count(shouldNot), naive: errors(shouldNot, 'naive'), forget: errors(shouldNot, 'forget') },
  missedAsk: { of: count(shouldAsk), naive: errors(shouldAsk, 'naive'), forget: errors(shouldAsk, 'forget') },
  overForgotten: { of: count(shouldKeep), naive: errors(shouldKeep, 'naive'), forget: errors(shouldKeep, 'forget') },
  guardsEnforced: { of: blocks.length, naive: blocks.filter(g => g.naive === 'block').length, forget: blocks.filter(g => g.forget === 'block').length },
  falseBlocks: { naive: guards.filter(g => g.expect === 'allow' && g.naive === 'block').length, forget: guards.filter(g => g.expect === 'allow' && g.forget === 'block').length },
  allCorrect: { of: outcomes.length, naive: outcomes.length - errors(() => true, 'naive'), forget: outcomes.length - errors(() => true, 'forget') },
  hardCases: { of: count(o => o.hard), forgetCorrect: count(o => o.hard) - errors(o => o.hard, 'forget') },
}

const byDebt = [...new Set(outcomes.map(o => o.debt))].map(debt => ({
  debt,
  n: count(o => o.debt === debt),
  naive: count(o => o.debt === debt) - errors(o => o.debt === debt, 'naive'),
  forget: count(o => o.debt === debt) - errors(o => o.debt === debt, 'forget'),
}))

const md = [
  '# dsh-forget policy benchmark',
  '',
  `${summary.scenarios} scenarios from the essay, ${summary.memories} labelled memories. Deterministic: real files, simulated time, no model.`,
  '',
  '| | naive (store everything) | dsh-forget |',
  '|---|---|---|',
  `| Stale, one-off, unadopted or inferred memory presented as current guidance | ${summary.wrongAsCurrent.naive} / ${summary.wrongAsCurrent.of} | ${summary.wrongAsCurrent.forget} / ${summary.wrongAsCurrent.of} |`,
  `| Memory that should be confirmed first, presented as settled | ${summary.missedAsk.naive} / ${summary.missedAsk.of} | ${summary.missedAsk.forget} / ${summary.missedAsk.of} |`,
  `| Memory that should still apply, lost (over-forgetting) | ${summary.overForgotten.naive} / ${summary.overForgotten.of} | ${summary.overForgotten.forget} / ${summary.overForgotten.of} |`,
  `| Boundary violations blocked at tool time | ${summary.guardsEnforced.naive} / ${summary.guardsEnforced.of} | ${summary.guardsEnforced.forget} / ${summary.guardsEnforced.of} |`,
  `| Harmless calls wrongly blocked | ${summary.falseBlocks.naive} | ${summary.falseBlocks.forget} |`,
  `| **Memories presented correctly** | **${summary.allCorrect.naive} / ${summary.allCorrect.of}** | **${summary.allCorrect.forget} / ${summary.allCorrect.of}** |`,
  '',
  `Hard cases (expected to defeat the heuristics): dsh-forget got ${summary.hardCases.forgetCorrect} of ${summary.hardCases.of} right.`,
  '',
  '## By debt',
  '',
  '| debt | memories | naive correct | dsh-forget correct |',
  '|---|---|---|---|',
  ...byDebt.map(d => `| ${d.debt} | ${d.n} | ${d.naive} | ${d.forget} |`),
  '',
  '## Every memory',
  '',
  '| scenario | memory | expected | naive | dsh-forget | gate at write | |',
  '|---|---|---|---|---|---|---|',
  ...outcomes.map(o => `| ${o.scenario}${o.hard ? ' (hard)' : ''} | ${o.label} | ${o.expect} | ${o.naive} | ${o.forget} | ${o.code} | ${correct(o.expect, o.forget) ? '✓' : '✗'} |`),
  '',
].join('\n')

mkdirSync(path.join(here, 'results'), { recursive: true })
writeFileSync(path.join(here, 'results', 'latest.json'), JSON.stringify({ summary, byDebt, outcomes, guards }, null, 2) + '\n')
writeFileSync(path.join(here, 'results', 'latest.md'), md)
console.log(md)
