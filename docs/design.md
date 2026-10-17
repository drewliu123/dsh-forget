# Design: from the essay to the code

dsh-forget is a direct implementation of [*Agent 真正缺少的或许不是记忆，而是遗忘*](https://zhuanlan.zhihu.com/p/2076340747763294932). This note maps each claim to the code that carries it, and records the choices the essay leaves open.

## Map

| Essay | Mechanism | Code |
|---|---|---|
| §1 Memory is an information scheduler outside the model: extract, store, re-inject. | Propose → gate → store → maintain → tier → render. | `lib/forget.mjs` |
| §2 时效债务 — facts hold for a time. | `validUntil`; authority halves per half-life since last verification; probes. | `lib/authority.mjs`, `lib/probes.mjs` |
| §2 语境债务 — a one-off request is not a preference. | `CONTEXTUAL_ONE_OFF` unless the user's words say it lasts, or `context` + `validForDays` are given. | `lib/admission.mjs` |
| §2 权限债务 — who may define facts about the user. | `inferred` and trait judgements become candidates; only the user promotes them (`/forget confirm`, or saying it). | `lib/admission.mjs`, `lib/forget.mjs` |
| §3 Refuse writes first: *should this change future default behaviour?* | `why` is required; rejection codes `TASK_PROGRESS`, `TRANSIENT_DATA`, `REQUERYABLE_FACT`, `NO_DEFAULT_CHANGE`, `NOT_A_MEMORY_KIND`. | `lib/admission.mjs` |
| §3 Three kinds: boundary, lesson, adopted decision. | `category`; decisions need `user_adopted`, `implemented` + passing probe, or `persisted` (3 sessions). | `lib/admission.mjs` |
| §4 Forgetting = lowering authority, not deleting. | `authority()`; below the floor → `archived`, still searchable and restorable. | `lib/authority.mjs` |
| §4 Seven attributes. | `createdAt`, `source`, `scope`/`context`, `confidence`, `lastVerifiedAt`, `userEditable`, `confirmBeforeUse`. | `lib/model.mjs` |
| §4 History vs. what to do now. | Only `active` in-scope records are rendered; `memory_search {history:true}` labels the past. | `lib/recall.mjs` |
| §4 Memory as a lead to verify; current evidence wins. | Probes run in `agent/pre-step`; a failed probe archives the memory as `contradicted` and renders "was / now". | `lib/recall.mjs` |
| §4 Confirmed facts / past records / inferences. | Tiers: confirmed, past, confirm-first, drifting, inferred (hidden by default), invalidated. | `lib/recall.mjs` |
| §5 Let the user change. | `memory_feedback`; 2 contradictions → drifting, 4 → released to history. | `lib/feedback.mjs` |
| §5 Six user rights. | `/forget list`, `why`, `edit`, `mute`, `delete`, `fresh`. | `lib/forget.mjs` |
| 结语 Selective saving, recall on demand, forgetting when needed; an archive the user maintains, traceable, expirable, overturnable by evidence. | The whole lifecycle; a readable JSON store with a revision trail per record. | `lib/store.mjs` |

## Choices the essay leaves open

- **Deterministic gate.** The gate is rules, not a model call: it is cheap, explainable, and testable, and every rejection returns a sentence the model can act on. The cost is recall on paraphrases (see the benchmark's hard cases). A model-assisted classifier could sit in front of it later; the rules would stay as the floor.
- **Probes are read-only file checks.** "If memory says an API works, call it again" is in the essay; running network requests or commands from a memory plugin is a security surface this version does not open. Unverifiable is distinct from false: an unverifiable memory keeps its authority and is shown as a past record.
- **Async probes, sync sections.** DSH evaluates prompt-section providers synchronously, so verification runs in the `agent/pre-step` waterfall and the section reads its results.
- **Guards from boundaries.** The essay lists safety limits among stable boundaries. Remembering "never modify the production database directly" is not enough if nothing enforces it, so a user-stated boundary may carry a regex guard checked at `tools/pre-execute`. Guards survive `/forget fresh` and do not decay with time; only the user lifts them.
- **Fresh session.** "A conversation unaffected by the history profile" is implemented per session, in memory: no section is rendered, guards still apply.
- **Raw tool definitions.** Tools are registered as JSON-Schema definitions, so the plugin imports no `@deepseek-ai/*` package and survives the harness's internal package churn.
