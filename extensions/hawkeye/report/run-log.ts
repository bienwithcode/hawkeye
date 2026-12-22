import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type {
  DeduplicatedFinding,
  FinalReviewReport,
  RejectionReason,
  ResolvedFinding,
  Severity,
  FindingOrigin,
  VoteBallot,
} from "../types.js";

export const RUN_LOG_SCHEMA_VERSION = 1;

export interface RunLogMeta {
  runId?: string;
  repo?: string;
  repoRoot?: string;
  pr?: string;
  ticket?: string;
  base?: string;
  head?: string;
  mode?: string;
  notes?: string[];
}

export type FindingOutcome =
  | {
      findingId: string;
      status: "survived";
      bucket: "blocking" | "important" | "minor" | "legacyBoundary" | "preExisting";
      finalSeverity: Severity;
      finalOrigin: FindingOrigin;
      needsHumanVerification: boolean;
      missingVoterIds: string[];
    }
  | {
      findingId: string;
      status: "rejected";
      reason: RejectionReason;
      duplicateOf?: string;
      missingVoterIds: string[];
    };

export interface RunLog {
  schemaVersion: number;
  runId: string;
  createdAt: string;
  meta: RunLogMeta;
  riskTier: FinalReviewReport["riskTier"];
  repoHealth: FinalReviewReport["repoHealth"];
  intent?: string;
  stats: FinalReviewReport["stats"];
  warnings: string[];
  voters: FinalReviewReport["voters"];
  requirementCoverage?: FinalReviewReport["requirementCoverage"];
  findings: DeduplicatedFinding[];
  outcomes: FindingOutcome[];
  /** Every ballot exactly as received, including repeats and orphans. */
  ballots: VoteBallot[];
}

export function defaultRunLogDir(): string {
  return process.env.HAWKEYE_RUNS_DIR || join(homedir(), ".hawkeye", "runs");
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(-48)
    .replace(/^-+/, "");
}

export function buildRunId(meta: RunLogMeta, now: Date): string {
  if (meta.runId) {
    return slugify(meta.runId) || "run";
  }
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const subject = [meta.ticket, meta.pr].filter(Boolean).map((v) => slugify(v!)).join("-");
  return subject ? `${stamp}-${subject}` : `${stamp}-local`;
}

export function buildRunLog(input: {
  report: FinalReviewReport;
  findings: DeduplicatedFinding[];
  ballots: VoteBallot[];
  meta?: RunLogMeta;
  now?: Date;
}): RunLog {
  const now = input.now ?? new Date();
  const meta = input.meta ?? {};
  const { report } = input;

  const outcomes: FindingOutcome[] = [];
  const survived = (bucket: Extract<FindingOutcome, { status: "survived" }>["bucket"], items: ResolvedFinding[]) => {
    for (const item of items) {
      outcomes.push({
        findingId: item.finding.id,
        status: "survived",
        bucket,
        finalSeverity: item.finalSeverity,
        finalOrigin: item.finalOrigin,
        needsHumanVerification: item.needsHumanVerification,
        missingVoterIds: item.missingVoterIds,
      });
    }
  };
  survived("blocking", report.blocking);
  survived("important", report.important);
  survived("minor", report.minor);
  survived("legacyBoundary", report.legacyBoundary);
  survived("preExisting", report.preExisting);
  for (const item of report.rejected) {
    outcomes.push({
      findingId: item.finding.id,
      status: "rejected",
      reason: item.reason,
      duplicateOf: item.duplicateOf,
      missingVoterIds: item.missingVoterIds,
    });
  }
  const order = new Map(input.findings.map((f, i) => [f.id, i]));
  outcomes.sort((a, b) => (order.get(a.findingId) ?? 0) - (order.get(b.findingId) ?? 0));

  return {
    schemaVersion: RUN_LOG_SCHEMA_VERSION,
    runId: buildRunId(meta, now),
    createdAt: now.toISOString(),
    meta,
    riskTier: report.riskTier,
    repoHealth: report.repoHealth,
    intent: report.intent,
    stats: report.stats,
    warnings: report.warnings,
    voters: report.voters,
    requirementCoverage: report.requirementCoverage,
    findings: input.findings,
    outcomes,
    ballots: input.ballots,
  };
}

/**
 * Writes `<dir>/<runId>/run.json` and `<dir>/<runId>/report.md`.
 * The default directory lives outside the reviewed repository so the review stays read-only.
 */
export async function writeRunLog(
  runLog: RunLog,
  renderedMarkdown: string,
  dir: string = defaultRunLogDir()
): Promise<string> {
  const runDir = resolve(dir, runLog.runId);
  await mkdir(runDir, { recursive: true });
  await writeFile(join(runDir, "run.json"), JSON.stringify(runLog, null, 2) + "\n", "utf8");
  await writeFile(join(runDir, "report.md"), renderedMarkdown, "utf8");
  return runDir;
}
