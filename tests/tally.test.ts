import { describe, expect, it } from "vitest";
import { tallyVotes } from "../extensions/hawkeye/pipeline/tally.js";
import type { DeduplicatedFinding, VoteBallot } from "../extensions/hawkeye/types.js";

function makeFinding(overrides: Partial<DeduplicatedFinding> = {}): DeduplicatedFinding {
  return {
    id: "F-1",
    axis: "correctness",
    file: "src/app.ts",
    startLine: 10,
    endLine: 15,
    severity: "high",
    origin: "new",
    title: "Off-by-one pagination bug",
    evidence: "Uses <= instead of <",
    impact: "Duplicates last item across pages",
    suggestedFix: "Change <= to <",
    mergedFromIds: ["c-1"],
    hunterAxes: ["correctness"],
    hunterModels: ["m-1"],
    ...overrides,
  };
}

function makeBallot(overrides: Partial<VoteBallot> = {}): VoteBallot {
  return {
    findingId: "F-1",
    voterId: "voter-1",
    verdict: "keep",
    verifiedInCode: true,
    antiMimicryFlag: false,
    rationale: "Verified directly in src/app.ts:12",
    ...overrides,
  };
}

describe("tallyVotes", () => {
  it("keeps findings reaching 2/3 verified quorum and places high new issues in blocking", () => {
    const report = tallyVotes({
      findings: [makeFinding()],
      ballots: [
        makeBallot({ voterId: "v1", verdict: "keep" }),
        makeBallot({ voterId: "v2", verdict: "keep" }),
        makeBallot({ voterId: "v3", verdict: "reject", verifiedInCode: false }),
      ],
      candidateCount: 1,
      riskTier: "medium",
      repoHealth: "clean",
    });

    expect(report.blocking).toHaveLength(1);
    expect(report.stats.survivedCount).toBe(1);
    expect(report.stats.rejectedCount).toBe(0);
  });

  it("auto-rejects findings flagged as anti-pattern mimicry by >= 2/3 voters", () => {
    const report = tallyVotes({
      findings: [makeFinding({ axis: "design", title: "Put SQL in controller like other files" })],
      ballots: [
        makeBallot({ voterId: "v1", verdict: "reject", antiMimicryFlag: true }),
        makeBallot({ voterId: "v2", verdict: "reject", antiMimicryFlag: true }),
        makeBallot({ voterId: "v3", verdict: "keep", antiMimicryFlag: false }),
      ],
      candidateCount: 1,
      riskTier: "medium",
      repoHealth: "legacy-degraded",
    });

    expect(report.blocking).toHaveLength(0);
    expect(report.stats.rejectedCount).toBe(1);
    expect(report.stats.antiMimicryRejectedCount).toBe(1);
  });

  it("escalates high/critical security finding with 1/3 verified vote as needsHumanVerification", () => {
    const report = tallyVotes({
      findings: [
        makeFinding({
          axis: "security-performance",
          severity: "critical",
          title: "SQL injection in search filter",
        }),
      ],
      ballots: [
        makeBallot({ voterId: "v1", verdict: "keep", verifiedInCode: true }),
        makeBallot({ voterId: "v2", verdict: "reject", verifiedInCode: true }),
        makeBallot({ voterId: "v3", verdict: "reject", verifiedInCode: true }),
      ],
      candidateCount: 1,
      riskTier: "high",
      repoHealth: "mixed",
    });

    expect(report.blocking).toHaveLength(1);
    expect(report.blocking[0].needsHumanVerification).toBe(true);
  });

  it("caps legacy-boundary and pre-existing findings as non-blocking", () => {
    const report = tallyVotes({
      findings: [
        makeFinding({ id: "F-1", origin: "legacy-boundary", severity: "high" }),
        makeFinding({ id: "F-2", origin: "pre-existing", severity: "critical" }),
      ],
      ballots: [
        makeBallot({ findingId: "F-1", voterId: "v1" }),
        makeBallot({ findingId: "F-1", voterId: "v2" }),
        makeBallot({ findingId: "F-2", voterId: "v1" }),
        makeBallot({ findingId: "F-2", voterId: "v2" }),
      ],
      candidateCount: 2,
      riskTier: "medium",
      repoHealth: "legacy-degraded",
    });

    expect(report.blocking).toHaveLength(0);
    expect(report.legacyBoundary).toHaveLength(1);
    expect(report.preExisting).toHaveLength(1);
  });

  it("applies severity downgrade when majority of supporting voters downgrade and routes low to minor", () => {
    const report = tallyVotes({
      findings: [makeFinding({ severity: "high" })],
      ballots: [
        makeBallot({ voterId: "v1", verdict: "downgrade", adjustedSeverity: "medium" }),
        makeBallot({ voterId: "v2", verdict: "downgrade", adjustedSeverity: "low" }),
        makeBallot({ voterId: "v3", verdict: "keep" }),
      ],
      candidateCount: 1,
      riskTier: "medium",
      repoHealth: "clean",
    });

    expect(report.blocking).toHaveLength(0);
    expect(report.important).toHaveLength(0);
    expect(report.minor).toHaveLength(1);
    expect(report.minor[0].finalSeverity).toBe("low");
  });

  it("suppresses cross-file duplicates flagged with duplicateOf by >= 2/3 voters", () => {
    const report = tallyVotes({
      findings: [
        makeFinding({ id: "F-1", file: "src/api/handler.ts", severity: "medium" }),
        makeFinding({ id: "F-2", file: "src/api/router.ts", axis: "readability", severity: "low" }),
      ],
      ballots: [
        makeBallot({ findingId: "F-1", voterId: "v1", verdict: "keep" }),
        makeBallot({ findingId: "F-1", voterId: "v2", verdict: "keep" }),
        makeBallot({ findingId: "F-2", voterId: "v1", verdict: "reject", duplicateOf: "F-1" }),
        makeBallot({ findingId: "F-2", voterId: "v2", verdict: "reject", duplicateOf: "F-1" }),
        makeBallot({ findingId: "F-2", voterId: "v3", verdict: "keep" }),
      ],
      candidateCount: 2,
      riskTier: "medium",
      repoHealth: "mixed",
    });

    expect(report.important).toHaveLength(1);
    expect(report.minor).toHaveLength(0);
    expect(report.stats.duplicateRejectedCount).toBe(1);
  });

  it("counts a voter's missing ballot as reject instead of shrinking the quorum", () => {
    // v3 voted on F-2 but returned nothing for F-1: F-1 has 1 verified keep out of a 3-voter panel.
    const report = tallyVotes({
      findings: [makeFinding({ id: "F-1" }), makeFinding({ id: "F-2", startLine: 90, endLine: 95 })],
      ballots: [
        makeBallot({ findingId: "F-1", voterId: "v1", verdict: "keep" }),
        makeBallot({ findingId: "F-2", voterId: "v1", verdict: "keep" }),
        makeBallot({ findingId: "F-2", voterId: "v2", verdict: "keep" }),
        makeBallot({ findingId: "F-2", voterId: "v3", verdict: "keep" }),
      ],
      candidateCount: 2,
      riskTier: "medium",
      repoHealth: "clean",
    });

    expect(report.blocking.map((r) => r.finding.id)).toEqual(["F-2"]);
    expect(report.rejected).toHaveLength(1);
    expect(report.rejected[0].reason).toBe("quorum");
    expect(report.rejected[0].missingVoterIds).toEqual(["v2", "v3"]);
    expect(report.stats.missingBallotCount).toBe(2);
    expect(report.warnings.some((w) => w.includes("2 ballot(s) missing"))).toBe(true);
  });

  it("uses expectedVoterCount so a voter that returned nothing still counts against quorum", () => {
    const report = tallyVotes({
      findings: [makeFinding()],
      ballots: [makeBallot({ voterId: "v1", verdict: "keep" })],
      candidateCount: 1,
      riskTier: "medium",
      repoHealth: "clean",
      expectedVoterIds: ["v1", "v2"],
      expectedVoterCount: 3,
    });

    expect(report.blocking).toHaveLength(0);
    expect(report.rejected[0].totalVotes).toBe(3);
    expect(report.rejected[0].missingVoterIds).toEqual(["v2", "missing-voter-3"]);
    expect(report.voters.map((v) => [v.voterId, v.missing])).toEqual([
      ["v1", 0],
      ["v2", 1],
      ["missing-voter-3", 1],
    ]);
  });

  it("ignores repeated and orphan ballots so one voter cannot vote twice", () => {
    const report = tallyVotes({
      findings: [makeFinding()],
      ballots: [
        makeBallot({ voterId: "v1", verdict: "keep" }),
        makeBallot({ voterId: "v1", verdict: "keep" }),
        makeBallot({ voterId: "v2", verdict: "reject", verifiedInCode: false }),
        makeBallot({ findingId: "F-404", voterId: "v2", verdict: "keep" }),
      ],
      candidateCount: 1,
      riskTier: "medium",
      repoHealth: "clean",
      expectedVoterCount: 3,
    });

    expect(report.blocking).toHaveLength(0);
    expect(report.stats.duplicateBallotCount).toBe(1);
    expect(report.stats.orphanBallotCount).toBe(1);
  });

  it("records per-voter ballots and models and warns about low model diversity", () => {
    const report = tallyVotes({
      findings: [makeFinding()],
      ballots: [
        makeBallot({ voterId: "v1", voterModel: "model-a", verdict: "keep", rationale: "r1" }),
        makeBallot({ voterId: "v2", voterModel: "model-a", verdict: "keep", rationale: "r2" }),
        makeBallot({ voterId: "v3", voterModel: "model-b", verdict: "reject", rationale: "r3" }),
      ],
      candidateCount: 1,
      riskTier: "medium",
      repoHealth: "clean",
    });

    expect(report.blocking[0].ballots.map((b) => b.rationale)).toEqual(["r1", "r2", "r3"]);
    expect(report.voters).toEqual([
      { voterId: "v1", voterModel: "model-a", keep: 1, downgrade: 0, reject: 0, missing: 0 },
      { voterId: "v2", voterModel: "model-a", keep: 1, downgrade: 0, reject: 0, missing: 0 },
      { voterId: "v3", voterModel: "model-b", keep: 0, downgrade: 0, reject: 1, missing: 0 },
    ]);
    expect(report.warnings.some((w) => w.includes("only 2 distinct model(s)"))).toBe(true);
  });

  it("warns when every finding survives without a single rejection or downgrade", () => {
    const findings = [1, 2, 3, 4, 5].map((n) =>
      makeFinding({ id: `F-${n}`, startLine: n * 100, endLine: n * 100 + 2 })
    );
    const ballots = findings.flatMap((f) =>
      ["v1", "v2", "v3"].map((v) => makeBallot({ findingId: f.id, voterId: v, voterModel: v }))
    );
    const report = tallyVotes({
      findings,
      ballots,
      candidateCount: 5,
      riskTier: "medium",
      repoHealth: "clean",
    });

    expect(report.stats.survivedCount).toBe(5);
    expect(report.warnings.some((w) => w.includes("may not be verifying adversarially"))).toBe(true);
  });
});
