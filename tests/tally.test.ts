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
});
