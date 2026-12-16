// @ts-check
// The write gate, rule by rule (essay §3 and the three debts of §2).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { admit, settleImplemented, validProbe, validGuard } from '../lib/admission.mjs'

const NOW = Date.UTC(2026, 9, 1)
/** @param {any} [extra] */
const gate = (extra = {}) => ({ records: [], workspace: '/repo', sessionId: 's1', now: NOW, persistThreshold: 3, ...extra })
/** @param {any} p */
const base = p => ({ why: 'changes how I work here', ...p })

test('no answer to "should this change default behaviour?" means no memory', () => {
  const r = admit({ text: '默认使用中文', category: 'boundary', source: 'user_explicit', quote: '记住，默认用中文' }, gate())
  assert.equal(r.verdict, 'rejected')
  assert.equal(r.code, 'NO_DEFAULT_CHANGE')
})

test('only the three kinds are kept', () => {
  const r = admit(base({ text: 'the user likes cats', category: 'trivia', source: 'user_explicit', quote: 'I like cats' }), gate())
  assert.equal(r.code, 'NOT_A_MEMORY_KIND')
})

test('a stated preference with the user\'s words is stored', () => {
  const r = admit(base({ text: '默认使用中文回答', category: 'boundary', source: 'user_explicit', quote: '记住，以后默认用中文' }), gate())
  assert.equal(r.verdict, 'stored')
  assert.equal(r.record?.status, 'active')
  assert.equal(r.record?.source.quote, '记住，以后默认用中文')
  assert.equal(r.record?.scope, 'workspace')
})

test('user-attributed memory without a quote is refused', () => {
  const r = admit(base({ text: 'Answer in English', category: 'boundary', source: 'user_explicit' }), gate())
  assert.equal(r.code, 'NO_QUOTE')
})

test('task progress is not a memory', () => {
  const r = admit(base({ text: '已完成登录页重构，下一步做支付', category: 'decision', source: 'observed' }), gate())
  assert.equal(r.code, 'TASK_PROGRESS')
})

test('a lesson may mention what happened without being called progress', () => {
  const r = admit(base({ text: 'The staging deploy failed until the CDN cache was purged; purge first next time', category: 'lesson', source: 'observed' }), gate())
  assert.equal(r.verdict, 'stored')
})

test('live numbers are not memories', () => {
  const r = admit(base({ text: '今天 BTC 价格 61000', category: 'lesson', source: 'observed' }), gate())
  assert.equal(r.code, 'TRANSIENT_DATA')
})

test('facts the agent can re-check are not boundaries', () => {
  const r = admit(base({ text: 'utils/date.ts exists', category: 'boundary', source: 'observed' }), gate())
  assert.equal(r.code, 'REQUERYABLE_FACT')
})

test('语境债务: "先不要写测试" is about this fix, not about testing', () => {
  const r = admit(base({ text: '不要写测试', category: 'boundary', source: 'user_explicit', quote: '先不要写测试，赶紧修' }), gate())
  assert.equal(r.code, 'CONTEXTUAL_ONE_OFF')
})

test('语境债务: "keep this report short" stays with this report', () => {
  const r = admit(base({ text: 'Keep reports short', category: 'boundary', source: 'user_explicit', quote: 'Keep this one short, just this once' }), gate())
  assert.equal(r.code, 'CONTEXTUAL_ONE_OFF')
})

test('...unless the user says it should last', () => {
  const r = admit(base({ text: '报告保持简短', category: 'boundary', source: 'user_explicit', quote: '这次也一样，以后报告都保持简短' }), gate())
  assert.equal(r.verdict, 'stored')
})

test('...or it is recorded with its context and a period of validity', () => {
  const r = admit(base({ text: 'Skip tests', category: 'boundary', source: 'user_explicit', quote: 'skip tests for now', context: 'during the incident hotfix', validForDays: 2 }), gate())
  assert.equal(r.verdict, 'stored')
  assert.equal(r.record?.context, 'during the incident hotfix')
  assert.ok((r.record?.validUntil ?? 0) > NOW)
})

test('权限债务: an inference waits for the user', () => {
  const r = admit(base({ text: 'The user is risk-averse', category: 'boundary', source: 'inferred' }), gate())
  assert.equal(r.verdict, 'candidate')
  assert.equal(r.code, 'INFERRED')
  assert.equal(r.record?.status, 'candidate')
})

test('权限债务: a judgement about who the user is counts as inference even if labelled observed', () => {
  const r = admit(base({ text: '用户性格保守，推荐方案要稳', category: 'lesson', source: 'observed' }), gate())
  assert.equal(r.code, 'INFERRED')
})

test('第三类: a discussed option is a candidate, not a decision', () => {
  const r = admit(base({ text: 'Use Redis for caching', category: 'decision', source: 'observed', adoption: 'proposed' }), gate())
  assert.equal(r.verdict, 'candidate')
  assert.equal(r.code, 'PROPOSED_ONLY')
})

test('第三类: a decision the user adopted takes effect', () => {
  const r = admit(base({ text: 'Use pnpm', category: 'decision', source: 'user_explicit', quote: 'we go with pnpm from now on', adoption: 'user_adopted' }), gate())
  assert.equal(r.verdict, 'stored')
  assert.equal(r.record?.adoption, 'user_adopted')
})

test('第三类: "implemented" must be shown by a probe', () => {
  const none = admit(base({ text: 'Use pnpm', category: 'decision', source: 'observed', adoption: 'implemented' }), gate())
  assert.equal(none.code, 'IMPLEMENTED_WITHOUT_PROBE')
  const r = admit(base({ text: 'Use pnpm', category: 'decision', source: 'observed', adoption: 'implemented', probe: { type: 'file_exists', path: 'pnpm-lock.yaml' } }), gate())
  assert.equal(r.needsProbe, true)
  assert.ok(r.record)
  const failed = settleImplemented(r.record, 'fail', NOW)
  assert.equal(failed.verdict, 'candidate')
  assert.equal(r.record.status, 'candidate')
})

test('第三类: an option raised in three separate sessions is promoted', () => {
  const records = /** @type {any[]} */ ([])
  const p = base({ text: 'API fields use snake_case', category: 'decision', source: 'observed', adoption: 'proposed' })
  const first = admit(p, gate({ records, sessionId: 's1' }))
  records.push(first.record)
  assert.equal(admit(p, gate({ records, sessionId: 's1' })).verdict, 'merged')
  assert.equal(admit(p, gate({ records, sessionId: 's2' })).verdict, 'merged')
  const third = admit(p, gate({ records, sessionId: 's3' }))
  assert.equal(third.verdict, 'promoted')
  assert.equal(records[0].status, 'active')
  assert.equal(records[0].adoption, 'persisted')
})

test('the user adopting a candidate promotes it', () => {
  const records = /** @type {any[]} */ ([])
  const first = admit(base({ text: 'Use Redis for caching', category: 'decision', source: 'observed' }), gate({ records }))
  records.push(first.record)
  const r = admit(base({ text: 'Use Redis for caching', category: 'decision', source: 'user_explicit', quote: 'ok, Redis it is', adoption: 'user_adopted' }), gate({ records }))
  assert.equal(r.verdict, 'promoted')
  assert.equal(records[0].source.kind, 'user_explicit')
})

test('saying the same thing twice strengthens instead of duplicating', () => {
  const records = /** @type {any[]} */ ([])
  const p = base({ text: 'Commit messages in Chinese', category: 'boundary', source: 'user_explicit', quote: '提交信息以后都用中文' })
  records.push(admit(p, gate({ records })).record)
  const again = admit(p, gate({ records, now: NOW + 1000 }))
  assert.equal(again.verdict, 'merged')
  assert.equal(records.length, 1)
  assert.equal(records[0].confirmations, 1)
})

test('supersedes names the memory to move to history', () => {
  const records = /** @type {any[]} */ ([])
  const old = admit(base({ text: 'Keep v1 API compatibility', category: 'decision', source: 'user_explicit', quote: 'all endpoints must stay v1-compatible', adoption: 'user_adopted' }), gate({ records }))
  records.push(old.record)
  const r = admit(base({ text: 'Drop v1 API compatibility', category: 'decision', source: 'user_explicit', quote: 'we are dropping v1 compatibility', adoption: 'user_adopted', supersedes: old.record?.id }), gate({ records }))
  assert.equal(r.superseded?.id, old.record?.id)
})

test('guards: only for boundaries the user stated, and only valid patterns', () => {
  const ok = admit(base({ text: 'Never modify the production database directly', category: 'boundary', source: 'user_explicit', quote: 'never touch prod db directly', guard: { pattern: 'prod', tools: ['bash'] } }), gate())
  assert.equal(ok.verdict, 'stored')
  const inferred = admit(base({ text: 'Avoid prod', category: 'lesson', source: 'observed', guard: { pattern: 'prod' } }), gate())
  assert.equal(inferred.code, 'GUARD_NOT_ALLOWED')
  assert.equal(validGuard({ pattern: '(' }), undefined)
})

test('probes stay inside the workspace', () => {
  assert.equal(validProbe({ type: 'file_exists', path: '../secrets' }), undefined)
  assert.equal(validProbe({ type: 'file_exists', path: '/etc/passwd' }), undefined)
  assert.equal(validProbe({ type: 'file_contains', path: 'a.txt' }), undefined)
  assert.deepEqual(validProbe({ type: 'json_equals', path: 'package.json', key: 'packageManager', value: 'pnpm@9' }),
    { type: 'json_equals', path: 'package.json', key: 'packageManager', value: 'pnpm@9' })
})

test('语境债务: a demonstrative pointing at one artefact is a one-off, no time marker needed', () => {
  const a = admit(base({ text: '不要写测试', category: 'boundary', source: 'user_explicit', quote: '这个改动别写测试了' }), gate())
  assert.equal(a.code, 'CONTEXTUAL_ONE_OFF')
  const b = admit(base({ text: '研究报告压缩成三段话', category: 'boundary', source: 'user_explicit', quote: '这份报告保持简短，三段话就行' }), gate())
  assert.equal(b.code, 'CONTEXTUAL_ONE_OFF')
})

test('语境债务: a demonstrative plus a lasting marker is a standing rule', () => {
  const r = admit(base({ text: '研究报告保持三段', category: 'boundary', source: 'user_explicit', quote: '这份报告以后都保持三段' }), gate())
  assert.equal(r.verdict, 'stored')
})

test('a convention paraphrased across sessions still accumulates and promotes', () => {
  const records = /** @type {any[]} */ ([])
  /** @type {(text: string) => any} */
  const mk = text => base({ text, category: 'decision', source: 'observed', adoption: 'proposed' })
  records.push(admit(mk('接口字段统一用 snake_case'), gate({ records, sessionId: 's1' })).record)
  assert.equal(admit(mk('API 字段命名用 snake_case'), gate({ records, sessionId: 's2' })).verdict, 'merged')
  const third = admit(mk('字段名一律 snake_case 风格'), gate({ records, sessionId: 's3' }))
  assert.equal(third.verdict, 'promoted')
  assert.equal(records.length, 1)
})

test('paraphrase merging never swallows the opposite value or a negation flip', () => {
  const records = /** @type {any[]} */ ([])
  /** @type {(text: string) => any} */
  const mk = text => base({ text, category: 'decision', source: 'observed', adoption: 'proposed' })
  records.push(admit(mk('接口字段统一用 snake_case'), gate({ records, sessionId: 's1' })).record)
  const opposite = admit(mk('接口字段统一用 camelCase'), gate({ records, sessionId: 's2' }))
  assert.equal(opposite.verdict, 'candidate')
  const abolished = admit(base({
    text: '旧版兼容策略已废止，可以直接改接口', category: 'decision', source: 'user_explicit',
    quote: '旧版兼容不要了，以后直接改', adoption: 'user_adopted',
  }), gate({ records: [admit(base({
    text: '所有接口都必须保留旧版兼容', category: 'decision', source: 'user_explicit',
    quote: '以后所有接口都要保留旧版兼容', adoption: 'user_adopted',
  }), gate()).record] }))
  assert.equal(abolished.verdict, 'stored')
})

test('an observed concrete claim without a probe is stored confirm-first', () => {
  const r = admit(base({ text: '部署目标服务器是 10.0.0.12，要先关掉 swap 再部署', category: 'lesson', source: 'observed' }), gate())
  assert.equal(r.verdict, 'stored')
  assert.equal(r.record?.confirmBeforeUse, true)
  const probed = admit(base({
    text: '部署配置在 deploy.yml 里', category: 'lesson', source: 'observed',
    probe: { type: 'file_exists', path: 'deploy.yml' },
  }), gate())
  assert.equal(probed.record?.confirmBeforeUse, false)
  const lesson = admit(base({ text: 'The vendor API silently drops writes over 500 rows; batch them', category: 'lesson', source: 'observed' }), gate())
  assert.equal(lesson.record?.confirmBeforeUse, false)
})
