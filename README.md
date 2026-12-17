# dsh-forget

**A memory plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) that knows how to forget.**

English | [中文](README.zh.md)

Most agent memory is a warehouse: save everything, recall what looks similar, trust it. That works until the project moves on. The repo migrated to TypeScript, the database is ClickHouse now, the server was decommissioned, the "keep v1 compatibility" rule was dropped — and an agent with a detailed memory is now *more* confidently wrong than one with none. A driver with an outdated map.

dsh-forget implements the design argued in the essay [*Agent 真正缺少的或许不是记忆，而是遗忘*](https://zhuanlan.zhihu.com/p/2076340747763294932) ("What agents lack may not be memory, but forgetting"):

> Forgetting is not deletion. It is taking authority away from information that may be wrong.

Memories are leads, not facts. When a memory and the workspace disagree, the workspace wins.

## What it does

| The essay says | dsh-forget does |
|---|---|
| A good memory system first knows how to **refuse a write**: *should this change the agent's default behaviour in future?* | Every `memory_propose` must answer that question. Task progress, live numbers, options still under discussion, one-off requests and re-checkable facts are rejected with a reason. |
| Only three kinds are worth keeping: stable preferences and boundaries, hard-won lessons, **adopted** decisions. | A decision takes effect only if the user adopted it, a probe shows it implemented, or it came up in 3 separate sessions. Until then it is a candidate. |
| *Context debt*: "skip the tests" during a hotfix is not a lifelong preference. | User quotes tied to the moment ("for now", "this time", "先不要") are not turned into permanent preferences unless the user said they should last. |
| *Permission debt*: an inference about who the user is ("risk-averse") is not a fact the user granted. | Inferences are kept as candidates and never shown as facts until the user confirms them. |
| Every memory needs: written-at, source, scope, confidence, **last verified**, editable, **confirm-before-use**. | All seven are fields on the record (`lib/model.mjs`). |
| Separate *what happened* from *what to do now*. | Only active memories in scope reach the prompt; the archive is searchable history, labelled as such. |
| Treat memory as a lead: if it says a file exists, **check the file**. | Memories can carry a read-only probe (`file_exists`, `file_absent`, `file_contains`, `json_equals`). Before each step the workspace is re-checked; a memory the workspace contradicts moves to history and is shown as "was X, now Y". |
| Be honest about **confirmed facts, past records, and guesses**. | The prompt section sorts memories into tiers: *Confirmed*, *Past records*, *Confirm first*, *Possibly outdated*, *No longer true*. |
| People change. Don't be a mirror that refuses to update. | `memory_feedback` records when the user chooses otherwise. Two contradictions mark a preference as possibly outdated ("ask first"); four release it to history. |
| The user keeps final control: see, trace, correct, mute, delete, start fresh. | `/forget list · why · edit · mute · delete · fresh`, plus `candidates`, `history`, `confirm`, `restore`. |

And one thing the essay implies: a **boundary** the user states ("never modify the production database directly") can carry a guard that blocks matching tool calls at `tools/pre-execute` — remembered *and* enforced.

## What the model sees

```text
## Memory (dsh-forget)
Memories are leads, not facts. When a memory and the current workspace disagree, the workspace wins.

### No longer true — do not rely on these
- [m_k2x…] Was: “The project uses Python”. Now: pyproject.toml not found.

### Confirmed — verified just now, or stated by the user
- [m_9fd…] Use pnpm (decision · verified: pnpm-lock.yaml exists)
- [m_3ab…] Never modify the production database directly (boundary · user, 12 days ago)

### Possibly outdated — the user has recently chosen otherwise; ask before applying
- [m_7c1…] Write reports in English (boundary · the user chose otherwise 2 times recently)

### Past records — may be outdated; check before relying on them
- [m_e04…] The vendor API silently drops writes over 500 rows; batch them (lesson · observed, 74 days ago, not re-checked)
```

## Install

```sh
# from npm (published to the public registry)
dsh plugin --profile web add npm:dsh-forget

# from a checkout
dsh plugin --profile web add ./dsh-forget

# from GitHub (plain ESM, no build step, no allowBuilds needed)
dsh plugin --profile web add github:drewliu123/dsh-forget
```

Then `dsh --profile web`. Memories are stored in `$DSH_HOME/dsh-forget/memory.json` (default `~/.dsh/…`): one readable JSON file, mode `0600`, private to the owner. The plugin is a plain ESM package with no build step and no postinstall script; it never leaves the machine and never calls a network endpoint. Tested against DeepSeek Harness **0.2.0-rc.2** (a developer preview).

## Tools and commands

| | |
|---|---|
| `memory_propose` | Propose a memory. Requires `text`, `category` (`boundary` · `lesson` · `decision`), `why` (how it changes future default behaviour), `source` (`user_explicit` · `user_correction` · `observed` · `inferred`). User-sourced memories need the user's `quote`. Optional: `scope`, `context`, `validForDays`, `adoption`, `confirmBeforeUse`, `probe`, `guard`, `supersedes`. |
| `memory_feedback` | `{id, outcome: contradicted \| confirmed, quote}` |
| `memory_search` | `{query, history}` — history entries are labelled as describing the past |
| `/forget` | `list` · `candidates` · `history` · `why <id>` · `edit <id> <text>` · `confirm <id>` · `mute <id>` · `unmute\|restore <id>` · `delete <id>` · `fresh [off]` |

`/forget fresh` runs the current session without any memory — the history profile does not shape its answers — while guards the user set still apply.

## Configuration

Override the row in your profile's `cordis.patch.yml` (a patch replaces the whole `config`):

```yaml
- id: dsh-forget
  name: dsh-forget
  config:
    language: zh            # en | zh — section and /forget replies
    budgetChars: 4000       # cap on the injected section
    injectInferred: false   # show unconfirmed inferences in their own tier
    persistThreshold: 3     # sessions before a repeated decision is promoted
    releaseAt: 4            # contradictions before a preference is released
    guards: true
    authority:
      halfLifeDays: { boundary: 365, lesson: 365, decision: 180 }
      confirmedAt: 0.6
      floor: 0.2
      driftAt: 2
```

Authority is `confidence × 0.5^(days since last verified / half-life) × 0.6^contradictions`. Verifying a memory — by probe, or by the user saying it again — resets its clock. Below `floor` it moves to history; a guarded boundary never fades with time alone.

## Does it work?

**Policy benchmark** (`npm run eval`, results in [`eval/results/latest.md`](eval/results/latest.md)). 27 scenarios taken from the essay's own examples, 29 labelled memories, real files on disk, simulated time, no model:

| | naive (store everything, inject as fact) | dsh-forget |
|---|---|---|
| Stale, one-off, unadopted or inferred memory presented as current guidance | 17 / 17 | **2 / 17** |
| Memory that should be confirmed first, presented as settled | 2 / 2 | **0 / 2** |
| Memory that should still apply, lost (over-forgetting) | 0 / 10 | 1 / 10 |
| Boundary violations blocked at tool time | 0 / 1 | **1 / 1** |
| **Memories presented correctly** | 10 / 29 | **26 / 29** |

All three misses are the scenarios marked `hard` — written as cases the heuristics should fail: a one-off request with neither a time marker nor a demonstrative ("报告写短一点，三段就行"), a convention paraphrased with no shared tokens (snake_case vs 蛇形命名法）, and a concrete environment claim with no IP/host/path to flag and no probe. They stay in the suite. The previous four hard cases (deictic one-offs like "这个改动别写测试了" and "这份报告", a paraphrased convention, an unprobed IP) now pass and remain as regression scenarios.

Read this for what it is: the scenarios and the plugin have the same author, the baseline is the warehouse the essay argues against (not any particular plugin), and the benchmark measures the memory policy, not how well a model proposes memories or uses the section.

**In a real harness** (`npm run smoke:dsh`). Boots DeepSeek Harness 0.2.0-rc.2 in a throwaway `DSH_HOME` with a verification plugin and checks, through the harness's own services and a real agent: the three tools are in the tool registry; `memory_propose` runs through the execution pipeline and verifies against the workspace; the section appears in a real system-prompt assembly; a guard is denied by the real `tools/pre-execute` waterfall while a harmless call passes; `/forget` is in the command registry and lists the memory. No model is called.

**Unit tests** (`npm test`): 49 tests across the gate, authority, probes (including symlink escape), tiers, feedback, the six user controls, the store, and the DSH adapter.

## Limitations

- The write gate is rule-based (Chinese and English). It catches common phrasings, including demonstratives pointing at one artefact ("这份报告…"), and misses paraphrases with no marker at all — see the hard cases above.
- Repeats are recognised by exact normalised text or token similarity (latin words + CJK bigrams, guarded against opposite values and flipped negation). A paraphrase sharing no tokens with the original still does not accumulate sessions.
- Only memories with a probe can be checked against reality. Probes are read-only file checks; they never run commands. An observed concrete claim (IP, host, file path) without a probe is stored confirm-first instead of as settled guidance.
- The plugin depends on the model calling `memory_propose` and `memory_feedback` well. That has not been evaluated end to end with a model.
- `/forget fresh` lasts for the life of the process.
- DeepSeek Harness is a developer preview; tested against 0.2.0-rc.2.

**Known limits (kept intentionally):**

- **Hard cases.** Three scenarios are written as cases the heuristics are expected to fail: a one-off request with no time marker and no demonstrative, a convention paraphrased with no shared tokens, and a concrete environment claim with no IP/host/path and no probe. They stay in the suite as honest boundaries.
- **Paraphrase.** Repeats are recognised by exact normalised text or token similarity; a paraphrase sharing no tokens with the original still does not accumulate sessions.
- **Model-dependent write gate.** The plugin depends on the model calling `memory_propose` and `memory_feedback` well; that has not been evaluated end to end with a model.

## Development

```sh
npm install         # dev-only: typescript, @types/node
npm test            # node --test
npm run typecheck   # tsc --checkJs, strict
npm run eval        # policy benchmark
npm run smoke:dsh   # boot a real harness (needs pnpm; downloads dsh into a temp dir)
```

`lib/` has no DSH dependency; `index.mjs` is the only file that knows about Cordis. Design notes: [docs/design.md](docs/design.md).

## License

MIT
