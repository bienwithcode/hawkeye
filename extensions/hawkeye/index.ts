import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { loadReviewContext } from "./context/requirements.js";
import { extractGitDiff, readRepoInfo } from "./git/diff.js";
import { deduplicateFindings } from "./pipeline/dedup.js";
import { tallyVotes } from "./pipeline/tally.js";
import {
  formatJsonReport,
  formatMarkdownReport,
  writeReportToFile,
} from "./report/formatter.js";
import { buildRunLog, defaultRunLogDir, writeRunLog } from "./report/run-log.js";
import { detectFrontendSurface } from "./triage/frontend-surface.js";
import { classifyRisk } from "./triage/risk-classifier.js";
import {
  CandidateFindingSchema,
  DeduplicatedFindingSchema,
  RepoHealthSchema,
  RequirementCoverageEntrySchema,
  ReviewModeSchema,
  RiskTierSchema,
  VoteBallotSchema,
} from "./types.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROMPTS_DIR = resolve(__dirname, "../../prompts/hawkeye");

const SPECIALIST_PROMPTS = [
  "scout",
  "requirements-normalizer",
  "scope-gate",
  "hunter-design",
  "hunter-correctness",
  "hunter-readability",
  "hunter-security-perf",
  "hunter-tests",
  "hunter-frontend-ui",
  "voter",
] as const;

// Tools the review workflow needs from @chunkhound/pi-schematic.
const REQUIRED_SCHEMATIC_TOOLS = ["spawn", "notebook_write"] as const;

/** Fail before any review work starts when pi-schematic is not loaded. */
function assertPiSchematicLoaded(pi: ExtensionAPI): void {
  const available = new Set(pi.getAllTools().map((tool) => tool.name));
  const missing = REQUIRED_SCHEMATIC_TOOLS.filter((name) => !available.has(name));
  if (missing.length > 0) {
    throw new Error(
      `Hawkeye requires @chunkhound/pi-schematic, but these tools are not available: ${missing.join(", ")}. ` +
        "Install it with `pi install npm:@chunkhound/pi-schematic`, then restart Pi or run /reload."
    );
  }
}

export function registerHawkeyeExtension(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "hawkeye_get_prompt",
    label: "Hawkeye Prompt Loader",
    description:
      "Load a packaged Hawkeye specialist prompt template by name (scout, requirements-normalizer, scope-gate, hunter-design, hunter-correctness, hunter-readability, hunter-security-perf, hunter-tests, hunter-frontend-ui, voter).",
    promptSnippet: "Load packaged Hawkeye specialist prompt templates for spawn calls.",
    annotations: { readOnlyHint: true },
    parameters: Type.Object({
      name: Type.Union(SPECIALIST_PROMPTS.map((name) => Type.Literal(name))),
    }),
    async execute(_toolCallId, params) {
      const promptPath = resolve(PROMPTS_DIR, `${params.name}.md`);
      const content = await readFile(promptPath, "utf8");
      return {
        content: [{ type: "text", text: content }],
        details: { name: params.name, path: promptPath },
      };
    },
  });

  pi.registerTool({
    name: "hawkeye_preflight",
    label: "Hawkeye Preflight",
    description:
      "Deterministically extract the filtered git diff (excluding lockfiles, binaries, and generated files) and compute the PR risk tier.",
    promptSnippet: "Extract filtered git diff and deterministic risk tier for Hawkeye Phase 0.",
    annotations: { readOnlyHint: true },
    parameters: Type.Object({
      staged: Type.Optional(Type.Boolean({ description: "Diff staged changes (--cached)" })),
      base: Type.Optional(Type.String({ description: "Base branch/ref (e.g. main -> main...HEAD)" })),
      range: Type.Optional(Type.String({ description: "Explicit git commit range (e.g. HEAD~3..HEAD)" })),
      mode: Type.Optional(ReviewModeSchema),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      assertPiSchematicLoaded(pi);
      const [diff, repo] = await Promise.all([
        extractGitDiff({
          cwd: ctx.cwd,
          staged: params.staged,
          base: params.base,
          range: params.range,
        }),
        readRepoInfo(ctx.cwd),
      ]);
      const risk = classifyRisk({
        files: diff.files,
        modeOverride: params.mode,
      });
      const frontend = detectFrontendSurface(diff.files);

      const payload = {
        risk,
        frontend,
        repo,
        summary: {
          fileCount: diff.files.length,
          skippedFiles: diff.skippedFiles,
          totalAdditions: diff.totalAdditions,
          totalDeletions: diff.totalDeletions,
          touchedFiles: diff.files.map((f) => ({
            path: f.path,
            status: f.status,
            additions: f.additions,
            deletions: f.deletions,
            hunks: f.hunks,
          })),
        },
        rawDiff: diff.rawDiff,
      };

      return {
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
        details: payload,
      };
    },
  });

  pi.registerTool({
    name: "hawkeye_load_context",
    label: "Hawkeye Context Loader",
    description:
      "Load ticket description, chronological ticket comments (noise-filtered), and PR description from Jira CLI, GitHub CLI (gh), or local files.",
    promptSnippet: "Load Jira/GitHub/local ticket, comments, and PR description for Phase 0.",
    annotations: { readOnlyHint: true },
    parameters: Type.Object({
      ticket: Type.Optional(
        Type.String({ description: "Jira key/URL, GitHub issue (#123/URL), or local file path" })
      ),
      pr: Type.Optional(
        Type.String({ description: "GitHub PR number/URL or local file path" })
      ),
      intent: Type.Optional(Type.String({ description: "Optional free-text intent" })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const bundle = await loadReviewContext({
        cwd: ctx.cwd,
        ticket: params.ticket,
        pr: params.pr,
        intent: params.intent,
      });

      return {
        content: [{ type: "text", text: JSON.stringify(bundle, null, 2) }],
        details: bundle,
      };
    },
  });

  pi.registerTool({
    name: "hawkeye_dedup_findings",
    label: "Hawkeye Dedup Findings",
    description:
      "Deterministically normalize and deduplicate candidate findings from Phase 1 hunters into a batched list with stable IDs (F-1, F-2, ...) for Phase 2 voters.",
    promptSnippet: "Deduplicate Phase 1 hunter findings before Phase 2 cross-model voting.",
    annotations: { readOnlyHint: true },
    parameters: Type.Object({
      candidates: Type.Array(CandidateFindingSchema),
      touchedFiles: Type.Optional(
        Type.Array(Type.String(), {
          description: "Optional canonical touched file paths from hawkeye_preflight for path normalization",
        })
      ),
    }),
    async execute(_toolCallId, params) {
      const deduplicated = deduplicateFindings(params.candidates, params.touchedFiles);
      const payload = {
        candidateCount: params.candidates.length,
        deduplicatedCount: deduplicated.length,
        findings: deduplicated,
      };
      return {
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
        details: payload,
      };
    },
  });

  pi.registerTool({
    name: "hawkeye_tally_votes",
    label: "Hawkeye Vote Tally & Report",
    description:
      "Deterministically tally cross-model VoteBallots (applying quorum, anti-mimicry veto, security escalation, and non-blocking legacy caps) and render the final Markdown or JSON report.",
    promptSnippet: "Compute deterministic voting quorum and render the final Hawkeye review report.",
    parameters: Type.Object({
      findings: Type.Array(DeduplicatedFindingSchema),
      ballots: Type.Array(VoteBallotSchema),
      candidateCount: Type.Integer({ minimum: 0 }),
      riskTier: RiskTierSchema,
      repoHealth: RepoHealthSchema,
      intent: Type.Optional(Type.String()),
      requirementCoverage: Type.Optional(Type.Array(RequirementCoverageEntrySchema)),
      expectedVoterIds: Type.Optional(
        Type.Array(Type.String({ minLength: 1 }), {
          description: "voterId of every voter spawned in Phase 2; a voter with no ballot for a finding counts as reject",
        })
      ),
      expectedVoterCount: Type.Optional(
        Type.Integer({ minimum: 0, description: "Number of voters spawned in Phase 2 (risk.recommendedVoterCount)" })
      ),
      format: Type.Optional(Type.Union([Type.Literal("markdown"), Type.Literal("json")])),
      outPath: Type.Optional(Type.String({ description: "Optional output file path to write report" })),
      saveRunLog: Type.Optional(
        Type.Boolean({
          description:
            "Write the audit run log (run.json with every ballot, rationale and voter model, plus report.md). Default true.",
        })
      ),
      runLogDir: Type.Optional(
        Type.String({
          description: "Directory for run logs. Default: $HAWKEYE_RUNS_DIR or ~/.hawkeye/runs (outside the reviewed repo).",
        })
      ),
      runMeta: Type.Optional(
        Type.Object({
          runId: Type.Optional(Type.String()),
          repo: Type.Optional(Type.String()),
          repoRoot: Type.Optional(Type.String()),
          pr: Type.Optional(Type.String()),
          ticket: Type.Optional(Type.String()),
          base: Type.Optional(Type.String()),
          head: Type.Optional(Type.String()),
          mode: Type.Optional(Type.String()),
          notes: Type.Optional(Type.Array(Type.String())),
        })
      ),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const report = tallyVotes({
        findings: params.findings,
        ballots: params.ballots,
        candidateCount: params.candidateCount,
        riskTier: params.riskTier,
        repoHealth: params.repoHealth,
        intent: params.intent,
        requirementCoverage: params.requirementCoverage,
        expectedVoterIds: params.expectedVoterIds,
        expectedVoterCount: params.expectedVoterCount,
      });

      const rendered =
        params.format === "json"
          ? formatJsonReport(report)
          : formatMarkdownReport(report);

      let writtenTo: string | undefined;
      if (params.outPath) {
        writtenTo = await writeReportToFile(rendered, params.outPath, ctx.cwd);
      }

      let runLogPath: string | undefined;
      if (params.saveRunLog !== false) {
        const runLog = buildRunLog({
          report,
          findings: params.findings,
          ballots: params.ballots,
          meta: params.runMeta,
        });
        const markdown = params.format === "json" ? formatMarkdownReport(report) : rendered;
        const dir = params.runLogDir ? resolve(ctx.cwd, params.runLogDir) : defaultRunLogDir();
        runLogPath = await writeRunLog(runLog, markdown, dir);
      }

      const footer = runLogPath ? `\n_Run log: ${runLogPath}/run.json_\n` : "";
      return {
        content: [{ type: "text", text: rendered + footer }],
        details: { report, writtenTo, runLogPath },
      };
    },
  });
}

export default registerHawkeyeExtension;
