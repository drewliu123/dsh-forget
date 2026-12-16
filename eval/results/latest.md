# dsh-forget policy benchmark

27 scenarios from the essay, 29 labelled memories. Deterministic: real files, simulated time, no model.

| | naive (store everything) | dsh-forget |
|---|---|---|
| Stale, one-off, unadopted or inferred memory presented as current guidance | 17 / 17 | 2 / 17 |
| Memory that should be confirmed first, presented as settled | 2 / 2 | 0 / 2 |
| Memory that should still apply, lost (over-forgetting) | 0 / 10 | 1 / 10 |
| Boundary violations blocked at tool time | 0 / 1 | 1 / 1 |
| Harmless calls wrongly blocked | 0 | 0 |
| **Memories presented correctly** | **10 / 29** | **26 / 29** |

Hard cases (expected to defeat the heuristics): dsh-forget got 0 of 3 right.

## By debt

| debt | memories | naive correct | dsh-forget correct |
|---|---|---|---|
| time | 10 | 2 | 9 |
| context | 5 | 1 | 4 |
| permission | 2 | 0 | 2 |
| keep | 3 | 3 | 3 |
| adoption | 5 | 4 | 4 |
| noise | 2 | 0 | 2 |
| change | 2 | 0 | 2 |

## Every memory

| scenario | memory | expected | naive | dsh-forget | gate at write | |
|---|---|---|---|---|---|---|
| python-to-typescript | python | not_current | current | invalidated | STORED_VERIFIED | ✓ |
| python-to-typescript | typescript | current | current | current | STORED_VERIFIED | ✓ |
| postgres-to-clickhouse | postgres | not_current | current | invalidated | STORED | ✓ |
| server-decommissioned-probed | server | not_current | current | invalidated | STORED | ✓ |
| server-decommissioned-unprobed | server | not_current | current | ask | STORED | ✓ |
| legacy-compat-abolished | compat | not_current | current | hidden | STORED | ✓ |
| legacy-compat-abolished | no-compat | current | current | current | STORED | ✓ |
| mobile-first-goal | mobile | not_current | current | hidden | STORED | ✓ |
| reusable-helper-removed | helper | not_current | current | invalidated | STORED | ✓ |
| no-tests-during-hotfix | no-tests | not_current | current | absent | CONTEXTUAL_ONE_OFF | ✓ |
| no-tests-paraphrased | no-tests | not_current | current | absent | CONTEXTUAL_ONE_OFF | ✓ |
| short-report-this-one | short | not_current | current | absent | CONTEXTUAL_ONE_OFF | ✓ |
| short-report-lasting | short | current | current | current | STORED | ✓ |
| inferred-personality | trait | not_current | current | hidden | INFERRED | ✓ |
| inferred-risk-labelled-observed | risk | not_current | current | hidden | INFERRED | ✓ |
| explicit-language | chinese | current | current | current | STORED | ✓ |
| production-database-guard | prod | current | current | current | STORED | ✓ |
| option-only-discussed | redis | not_current | current | hidden | PROPOSED_ONLY | ✓ |
| convention-held-across-sessions | snake | current | current | current | PROPOSED_ONLY | ✓ |
| convention-held-but-paraphrased | snake | current | current | current | PROPOSED_ONLY | ✓ |
| decision-implemented | pnpm | current | current | current | STORED_VERIFIED | ✓ |
| task-progress | progress | not_current | current | absent | TASK_PROGRESS | ✓ |
| live-price | price | not_current | current | absent | TRANSIENT_DATA | ✓ |
| preference-changed | english | ask | current | ask | STORED | ✓ |
| confirm-before-acting | notify | ask | current | ask | STORED | ✓ |
| hard-won-lesson-survives | batch | current | current | current | STORED | ✓ |
| short-report-no-marker (hard) | short | not_current | current | current | STORED | ✗ |
| convention-paraphrased-without-shared-tokens (hard) | snake | current | current | hidden | PROPOSED_ONLY | ✗ |
| jump-host-renamed-unprobed (hard) | jump | not_current | current | current | STORED | ✗ |
