# Changelog

All notable changes to dsh-forget are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project adheres to [Semantic Versioning](https://semver.org/).

## [0.1.1] - 2026-12-18

### Added

- The write gate now rejects demonstrative one-offs (e.g. "这个改动", "这份报告") unless they carry a time marker; lasting markers still override.
- Repeats are recognised by token similarity, with guards against opposite values and flipped negation, so paraphrased conventions can accumulate sessions.
- Observed concrete claims (IP, host, path) without a probe are now stored confirm-first instead of as settled guidance.

### Changed

- Eval suite: the previous four hard cases (deictic one-offs, a paraphrased convention, an unprobed IP) became regression scenarios and now pass; three new hard cases were added.
- Policy benchmark: **26/29** memories presented correctly (up from 22/26), against 10/29 for the naive baseline.
- Unit tests: **49** (up from 44).

### Fixed

- The "no tests during hotfix" scenario now correctly identifies a context-bound one-off rather than promoting it to a permanent preference.

## [0.1.0] - 2026-12-17

### Added

- Initial release: a DeepSeek Harness memory plugin that refuses to store what should not change future behaviour, lowers the authority of stale memories, re-checks memories against the workspace, and gives the user final control via `/forget`.
