// @ts-check
// lib/probes.mjs — treating memory as a lead to check (essay §4).
//
//   记忆说文件存在，就检查文件；记忆说用户采用了某项方案，就查看当前配置；
//   记忆与现实冲突时，以当前证据为准。
//
// Probes are read-only, confined to the workspace root, size-capped, and
// time-boxed. They never run commands. A probe that cannot be evaluated
// (outside the workspace, unreadable, too slow) is "unverifiable", which is a
// different thing from "false": the memory keeps its authority but is shown
// as an unverified record.

import { open, realpath, stat } from 'node:fs/promises'
import path from 'node:path'

/** @typedef {import('./model.mjs').Probe} Probe */

/**
 * @typedef {object} ProbeOutcome
 * @property {'pass'|'fail'|'unverifiable'} result
 * @property {string} observed what the workspace actually shows, in one phrase
 */

const MAX_BYTES = 1_000_000

/**
 * Run one probe against a workspace root.
 * @param {Probe} probe
 * @param {string} root absolute workspace directory
 * @param {{timeoutMs?: number}} [options]
 * @returns {Promise<ProbeOutcome>}
 */
export async function runProbe(probe, root, options = {}) {
  const timeoutMs = options.timeoutMs ?? 150
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer
  const timeout = new Promise(resolve => {
    timer = setTimeout(() => resolve({ result: 'unverifiable', observed: 'check timed out' }), timeoutMs)
  })
  try {
    return /** @type {ProbeOutcome} */ (await Promise.race([evaluate(probe, root), timeout]))
  } catch (error) {
    return { result: 'unverifiable', observed: `could not check (${error instanceof Error ? error.message : String(error)})` }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * @param {Probe} probe
 * @param {string} root
 * @returns {Promise<ProbeOutcome>}
 */
async function evaluate(probe, root) {
  const target = await confine(root, probe.path)
  if (target === undefined) return { result: 'unverifiable', observed: `${probe.path} is outside the workspace` }
  const exists = await isFile(target)

  switch (probe.type) {
    case 'file_exists':
      return exists
        ? { result: 'pass', observed: `${probe.path} exists` }
        : { result: 'fail', observed: `${probe.path} not found` }
    case 'file_absent':
      return exists
        ? { result: 'fail', observed: `${probe.path} exists` }
        : { result: 'pass', observed: `${probe.path} is absent` }
    case 'file_contains': {
      if (!exists) return { result: 'fail', observed: `${probe.path} not found` }
      const content = await readCapped(target)
      if (content === undefined) return { result: 'unverifiable', observed: `${probe.path} is too large to check` }
      return content.includes(/** @type {string} */ (probe.text))
        ? { result: 'pass', observed: `${probe.path} contains “${probe.text}”` }
        : { result: 'fail', observed: `${probe.path} no longer contains “${probe.text}”` }
    }
    case 'json_equals': {
      if (!exists) return { result: 'fail', observed: `${probe.path} not found` }
      const content = await readCapped(target)
      if (content === undefined) return { result: 'unverifiable', observed: `${probe.path} is too large to check` }
      let parsed
      try { parsed = JSON.parse(content) } catch { return { result: 'unverifiable', observed: `${probe.path} is not valid JSON` } }
      const actual = at(parsed, /** @type {string} */ (probe.key))
      const shown = actual === undefined ? 'missing' : JSON.stringify(actual)
      const matches = JSON.stringify(actual) === JSON.stringify(probe.value)
        // Tool arguments arrive as strings: "true" matches true, "8" matches 8.
        || (typeof probe.value === 'string' && actual !== null && typeof actual !== 'object' && String(actual) === probe.value)
      return matches
        ? { result: 'pass', observed: `${probe.path} ${probe.key} = ${shown}` }
        : { result: 'fail', observed: `${probe.path} ${probe.key} is now ${shown}` }
    }
    default:
      return { result: 'unverifiable', observed: 'unknown probe type' }
  }
}

/**
 * Resolve a relative path inside root, refusing anything that escapes it —
 * including through symlinks.
 * @param {string} root
 * @param {string} relative
 * @returns {Promise<string | undefined>}
 */
export async function confine(root, relative) {
  if (path.isAbsolute(relative)) return undefined
  const realRoot = await realpath(root).catch(() => undefined)
  if (realRoot === undefined) return undefined
  const candidate = path.resolve(realRoot, relative)
  if (!inside(realRoot, candidate)) return undefined
  // Follow symlinks on the part of the path that exists.
  let probe = candidate
  while (true) {
    const real = await realpath(probe).catch(() => undefined)
    if (real !== undefined) {
      if (!inside(realRoot, real)) return undefined
      return probe === candidate ? real : path.join(real, path.relative(probe, candidate))
    }
    const parent = path.dirname(probe)
    if (parent === probe) return undefined
    probe = parent
  }
}

/**
 * @param {string} root
 * @param {string} child
 * @returns {boolean}
 */
function inside(root, child) {
  const rel = path.relative(root, child)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/**
 * @param {string} file
 * @returns {Promise<boolean>}
 */
async function isFile(file) {
  const s = await stat(file).catch(() => undefined)
  return s !== undefined && s.isFile()
}

/**
 * @param {string} file
 * @returns {Promise<string | undefined>} undefined when over the size cap
 */
async function readCapped(file) {
  const handle = await open(file, 'r')
  try {
    const { size } = await handle.stat()
    if (size > MAX_BYTES) return undefined
    return (await handle.readFile()).toString('utf8')
  } finally {
    await handle.close()
  }
}

/**
 * Read a dot path such as `engines.node` or `workspaces.0`.
 * @param {unknown} value
 * @param {string} dotted
 * @returns {unknown}
 */
function at(value, dotted) {
  let current = value
  for (const part of dotted.split('.')) {
    if (current === null || typeof current !== 'object') return undefined
    current = /** @type {Record<string, unknown>} */ (current)[part]
  }
  return current
}
