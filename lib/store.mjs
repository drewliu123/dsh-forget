// @ts-check
// lib/store.mjs — a plain JSON file the user can read.
//
// "能看见系统记住了什么" starts with the storage format: one human-readable
// file, written atomically, readable only by the owner. Hard delete removes a
// record and its whole revision trail; nothing is kept in a shadow table.

import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync, chmodSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** @typedef {import('./model.mjs').MemoryRecord} MemoryRecord */

export const STORE_VERSION = 1

/**
 * Default location: $DSH_HOME/dsh-forget/memory.json, falling back to ~/.dsh.
 * @returns {string}
 */
export function defaultStorePath() {
  const home = process.env.DSH_HOME && process.env.DSH_HOME.length > 0
    ? process.env.DSH_HOME
    : path.join(os.homedir(), '.dsh')
  return path.join(home, 'dsh-forget', 'memory.json')
}

export class MemoryStore {
  /**
   * @param {string} file
   */
  constructor(file) {
    this.file = file
    /** @type {MemoryRecord[]} */
    this.records = []
    this.load()
  }

  load() {
    if (!existsSync(this.file)) { this.records = []; return }
    const raw = JSON.parse(readFileSync(this.file, 'utf8'))
    if (raw?.version !== STORE_VERSION || !Array.isArray(raw.records)) {
      throw new Error(`dsh-forget: unsupported store format in ${this.file}`)
    }
    this.records = raw.records
  }

  save() {
    mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 })
    const tmp = `${this.file}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify({ version: STORE_VERSION, records: this.records }, null, 2) + '\n', { mode: 0o600 })
    renameSync(tmp, this.file)
    try { chmodSync(this.file, 0o600) } catch { /* best effort on platforms without modes */ }
  }

  /**
   * @param {string} id
   * @returns {MemoryRecord | undefined}
   */
  get(id) {
    return this.records.find(r => r.id === id)
  }

  /**
   * @param {MemoryRecord} record
   */
  add(record) {
    this.records.push(record)
  }

  /**
   * Remove a record entirely, revision trail included.
   * @param {string} id
   * @returns {boolean}
   */
  delete(id) {
    const before = this.records.length
    this.records = this.records.filter(r => r.id !== id)
    return this.records.length !== before
  }
}

/**
 * An in-memory store for tests and the benchmark.
 */
export class MemoryOnlyStore extends MemoryStore {
  constructor() {
    super('')
  }

  load() { this.records = [] }

  save() { /* nothing to persist */ }
}
