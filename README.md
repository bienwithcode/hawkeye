# Hawkeye

**Hawkeye** is a multi-agent, evidence-based code review extension for [Pi](https://pi.dev), designed to work alongside [`@chunkhound/pi-schematic`](https://github.com/chunkhound/pi-schematic).

It combines:
- **Upstream 3-Way Scope & Spec Gate (`Ticket/Spec ↔ PR Description ↔ Diff`)** — including chronological ticket comment normalization so amended or descoped requirements never trigger false positives.
- **Five Classical Review Dimensions + Conditional Frontend/UI Hunter** — Design, Correctness & Edge Cases, Readability & Maintainability, Security & Performance, Tests, plus a conditional Frontend & UI hunter (responsive continuity, cascade, interaction modalities, accessibility, client runtime) activated automatically only when UI/frontend surfaces are touched.
- **Cross-Model Verification & Deterministic Quorum Voting** — filters out AI hallucinations, subjective nits, and anti-pattern mimicry.
- **First-Principles, Legacy-Safe Review** — evaluates delta quality and Strangler/Seam discipline on both clean and degraded legacy repositories without ever forcing new code to imitate bad legacy patterns.

---

## Prerequisites

### Required
- **Node.js** `>= 22.19.0`
- **Pi CLI** `>= 1.8.0`
- **`@chunkhound/pi-schematic`** installed in Pi (see [Installation](#installation)). It is not installed automatically with Hawkeye.
- **`git`** available in `PATH`

### Optional (for Ticket & PR Compliance Gate)
- **GitHub CLI (`gh`)** — required when loading GitHub PRs or Issues (`--pr`, `--ticket`):
  ```bash
  gh auth login
  ```
- **Jira CLI (`jira`, [`ankitpokhrel/jira-cli`](https://github.com/ankitpokhrel/jira-cli))** — required when loading Jira tickets and comment threads (`--ticket PROJ-123`):
  ```bash
  jira init
  ```
- Local Markdown/text files work out of the box with no external CLI required.

---

## Installation

Install `pi-schematic` and Hawkeye:

```bash
pi install npm:@chunkhound/pi-schematic && pi install git:github.com/bienwithcode/hawkeye
```

Skip the first command if `pi-schematic` is already installed. Then restart Pi and set up the [model groups](#model-group-configuration-pi-schematic).

**Update** to the latest version:

```bash
pi update --extensions
```

**Pin** a specific release. A pinned install does not move to newer versions until you install another tag:

```bash
pi install git:github.com/bienwithcode/hawkeye@v1.0.0
```

See [CHANGELOG.md](CHANGELOG.md) for what changed in each release.

---

## Model Group Configuration (`pi-schematic`)

Configure semantic roles once via `/model-groups` in Pi so Hawkeye can run cross-model-family voting:

| Model Group | Role | Recommended Profile |
| :--- | :--- | :--- |
| `hawkeye-scout` | Fast repo probe & ticket comment normalizer | Fast, low-cost reasoning model |
| `hawkeye-hunter` | Parallel code & scope hunting | Strong coding/reasoning model |
| `hawkeye-voter-1` | Independent verification voter #1 | Model Family A (e.g., Claude) |
| `hawkeye-voter-2` | Independent verification voter #2 | Model Family B (e.g., GPT/o-series) |
| `hawkeye-voter-3` | Independent verification voter #3 | Model Family C (e.g., Gemini) |

> If fewer than 3 model families are configured, Hawkeye still runs independent verification in isolated contexts and falls back gracefully.

---

## Usage

Run `/hawkeye-review` inside any target repository in Pi:

```text
# Review current working tree / staged changes
/hawkeye-review

# Review against main with a Jira ticket and GitHub PR description
/hawkeye-review --base main --ticket PROJ-123 --pr 456

# Review with local spec file and export JSON report
/hawkeye-review --ticket ./spec.md --json --out ./review.json

# Review with free-form key-value notes
/hawkeye-review ticket: PROJ-123 pr: 456 note: focus on race conditions and auth checks

# Override risk tier depth
/hawkeye-review --mode thorough
```

---

## Report Layout

1. **Verdict** — `Changes requested` when any must-fix issue survives, otherwise a clean or advisory-only verdict. Severe pre-existing issues are counted here too.
2. **Review Warnings** — missing ballots, unrecorded voter models, low model diversity, or a suspicious 100% survival rate.
3. **Requirement Traceability Matrix** — when a ticket, PR description or intent was supplied.
4. **Must Fix** — `Blocking` (high/critical) and `Important` (medium) findings with full evidence, impact and fix.
5. **Severe Pre-existing Issues** — legacy-boundary and pre-existing findings rated high/critical by the hunter or after voting, with full detail. They never block the PR.
6. **Advisory** — minor and remaining legacy-boundary/pre-existing findings as compact entries, collapsed by default.
7. **Voting Audit** — per-voter verdict counts and the list of rejected findings with their reason, collapsed by default.

---

## Run Logs (Audit Trail)

Every review writes an audit log **outside the reviewed repository**:

```text
~/.hawkeye/runs/<timestamp>-<ticket>-<pr>/
├── run.json   # findings, every raw VoteBallot (verdict, rationale, voterModel), per-finding outcome, warnings
└── report.md  # the rendered Markdown report
```

- Override the location with `HAWKEYE_RUNS_DIR`, or ask for a specific directory in the review request.
- Use `run.json` to audit the voter panel: rejection reasons, missing ballots (counted as `reject`), and which concrete models actually voted.

---

## Development

```bash
npm install
npm run typecheck
npm test
```

To run a local checkout in Pi, install it by path from the repository root:

```bash
pi install .
```
