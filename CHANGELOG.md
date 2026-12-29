# Changelog

Hawkeye follows [Semantic Versioning](https://semver.org/). The public interface is the `/hawkeye-review` command and its flags, the `hawkeye-*` model group names, and the JSON report and run log formats.

## 1.0.0 - 2026-12-29

First public release.

- `/hawkeye-review` reviews working tree, staged, branch or range diffs in strict read-only mode.
- Optional scope gate compares the ticket or spec, the PR description and the diff, including later ticket comments.
- Five review dimensions (design, correctness, readability, security and performance, tests), plus a frontend/UI hunter that runs only when UI files change.
- Independent voters verify every finding across model families, with deterministic quorum, deduplication and severity rules.
- Markdown report with separate Must Fix, Severe Pre-existing Issues and Advisory sections, or a JSON report.
- Audit run log for every review, stored outside the reviewed repository.
- Clear error with the install command when `@chunkhound/pi-schematic` is missing.
