import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tallyVotes } from "../extensions/hawkeye/pipeline/tally.js";
import { buildRunId, buildRunLog, writeRunLog } from "../extensions/hawkeye/report/run-log.js";
import type { DeduplicatedFinding, VoteBallot } from "../extensions/hawkeye/types.js";

const finding = (id: string, startLine: number): DeduplicatedFinding => ({
  id,
  axis: "correctness",
  file: "src/app.ts",
  startLine,
  endLine: startLine + 2,
  severity: "medium",
  origin: "new",
  title: `Finding ${id}`,
  evidence: "evidence",
  impact: "impact",
  suggestedFix: "fix",
  mergedFromIds: [id],
  hunterAxes: ["correctness"],
  hunterModels: ["hunter-model"],
});

const ballot = (findingId: string, voterId: string, verdict: VoteBallot["verdict"]): VoteBallot => ({
  findingId,
  voterId,
  voterModel: `${voterId}-model`,
  verdict,
  verifiedInCode: verdict !== "reject",
  antiMimicryFlag: false,
  rationale: `${voterId} says ${verdict}`,
});

describe("run log", () => {
  it("records every ballot, voter model and per-finding outcome", async () => {
    const findings = [finding("F-1", 10), finding("F-2", 50)];
    const ballots = [
      ballot("F-1", "v1", "keep"),
      ballot("F-1", "v2", "keep"),
      ballot("F-1", "v3", "reject"),
      ballot("F-2", "v1", "keep"),
    ];
    const report = tallyVotes({
      findings,
      ballots,
      candidateCount: 3,
      riskTier: "medium",
      repoHealth: "clean",
      expectedVoterCount: 3,
    });

    const runLog = buildRunLog({
      report,
      findings,
      ballots,
      meta: { pr: "https://github.com/acme/app/pull/17", ticket: "PROJ-42", head: "abc123" },
      now: new Date("2026-12-22T01:02:03.456Z"),
    });

    expect(runLog.runId).toBe("20261222T010203Z-proj-42-github-com-acme-app-pull-17");
    expect(runLog.ballots).toEqual(ballots);
    expect(runLog.voters.map((v) => v.voterModel)).toEqual(["v1-model", "v2-model", "v3-model"]);
    expect(runLog.outcomes).toEqual([
      expect.objectContaining({ findingId: "F-1", status: "survived", bucket: "important" }),
      expect.objectContaining({ findingId: "F-2", status: "rejected", reason: "quorum", missingVoterIds: ["v2", "v3"] }),
    ]);

    const dir = await mkdtemp(join(tmpdir(), "hawkeye-runlog-"));
    const runDir = await writeRunLog(runLog, "# report\n", dir);
    const saved = JSON.parse(await readFile(join(runDir, "run.json"), "utf8"));
    expect(saved.ballots).toHaveLength(4);
    expect(saved.meta.head).toBe("abc123");
    expect(await readFile(join(runDir, "report.md"), "utf8")).toBe("# report\n");
  });

  it("falls back to a local run id and sanitizes explicit ids", () => {
    const now = new Date("2026-12-22T00:00:00.000Z");
    expect(buildRunId({}, now)).toBe("20261222T000000Z-local");
    expect(buildRunId({ runId: "../../etc/passwd" }, now)).toBe("etc-passwd");
  });
});
