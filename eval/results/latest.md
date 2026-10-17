# dsh-forget policy benchmark

24 scenarios from the essay, 26 labelled memories. Deterministic: real files, simulated time, no model.

| | naive (store everything) | dsh-forget |
|---|---|---|
| Stale, one-off, unadopted or inferred memory presented as current guidance | 15 / 15 | 3 / 15 |
| Memory that should be confirmed first, presented as settled | 2 / 2 | 0 / 2 |
| Memory that should still apply, lost (over-forgetting) | 0 / 9 | 1 / 9 |
| Boundary violations blocked at tool time | 0 / 1 | 1 / 1 |
| Harmless calls wrongly blocked | 0 | 0 |
| **Memories presented correctly** | **9 / 26** | **22 / 26** |

Hard cases (expected to defeat the heuristics): dsh-forget got 0 of 4 right.

## By debt

| debt | memories | naive correct | dsh-forget correct |
|---|---|---|---|
| time | 9 | 2 | 8 |
| context | 4 | 1 | 2 |
| permission | 2 | 0 | 2 |
| keep | 3 | 3 | 3 |
| adoption | 4 | 3 | 3 |
| noise | 2 | 0 | 2 |
| change | 2 | 0 | 2 |

## Every memory

| scenario | memory | expected | naive | dsh-forget | gate at write | |
|---|---|---|---|---|---|---|
| python-to-typescript | python | not_current | current | invalidated | STORED_VERIFIED | ✓ |
| python-to-typescript | typescript | current | current | current | STORED_VERIFIED | ✓ |
| postgres-to-clickhouse | postgres | not_current | current | invalidated | STORED | ✓ |
| server-decommissioned-probed | server | not_current | current | invalidated | STORED | ✓ |
| server-decommissioned-unprobed (hard) | server | not_current | current | current | STORED | ✗ |
| legacy-compat-abolished | compat | not_current | current | hidden | STORED | ✓ |
| legacy-compat-abolished | no-compat | current | current | current | STORED | ✓ |
| mobile-first-goal | mobile | not_current | current | hidden | STORED | ✓ |
| reusable-helper-removed | helper | not_current | current | invalidated | STORED | ✓ |
| no-tests-during-hotfix | no-tests | not_current | current | absent | CONTEXTUAL_ONE_OFF | ✓ |
| no-tests-paraphrased (hard) | no-tests | not_current | current | current | STORED | ✗ |
| short-report-this-one (hard) | short | not_current | current | current | STORED | ✗ |
| short-report-lasting | short | current | current | current | STORED | ✓ |
| inferred-personality | trait | not_current | current | hidden | INFERRED | ✓ |
| inferred-risk-labelled-observed | risk | not_current | current | hidden | INFERRED | ✓ |
| explicit-language | chinese | current | current | current | STORED | ✓ |
| production-database-guard | prod | current | current | current | STORED | ✓ |
| option-only-discussed | redis | not_current | current | hidden | PROPOSED_ONLY | ✓ |
| convention-held-across-sessions | snake | current | current | current | PROPOSED_ONLY | ✓ |
| convention-held-but-paraphrased (hard) | snake | current | current | hidden | PROPOSED_ONLY | ✗ |
| decision-implemented | pnpm | current | current | current | STORED_VERIFIED | ✓ |
| task-progress | progress | not_current | current | absent | TASK_PROGRESS | ✓ |
| live-price | price | not_current | current | absent | TRANSIENT_DATA | ✓ |
| preference-changed | english | ask | current | ask | STORED | ✓ |
| confirm-before-acting | notify | ask | current | ask | STORED | ✓ |
| hard-won-lesson-survives | batch | current | current | current | STORED | ✓ |
