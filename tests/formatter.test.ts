import { describe, expect, it } from "vitest";
import { formatJsonReport, formatMarkdownReport } from "../extensions/hawkeye/report/formatter.js";
import type { FinalReviewReport } from "../extensions/hawkeye/types.js";

const SAMPLE_REPORT: FinalReviewReport = {
  riskTier: "high",
  repoHealth: "legacy-degraded",
  intent: "Add coupon expiry check",
  requirementCoverage: [
    {
      acId: "AC-1",
      summary: "Reject expired coupons",
      status: "covered",
      evidence: "src/coupon.ts:15",
    },
    {
      acId: "AC-2",
      summary: "Stacking multiple coupons",
      status: "deferred-explicit",
      evidence: "PR description: Part 2",
    },
  ],
  blocking: [
    {
      finding: {
        id: "F-1",
        axis: "security-performance",
        file: "src/coupon.ts",
        startLine: 22,
        endLine: 28,
        severity: "critical",
        origin: "new",
        title: "Missing tenant ownership check on coupon lookup",
        evidence: "Query filters by code without tenantId",
        impact: "Cross-tenant coupon redemption (IDOR)",
        suggestedFix: "Scope query by authenticated tenantId",
        mergedFromIds: ["sec-1"],
        hunterAxes: ["security-performance"],
        hunterModels: ["claude"],
      },
      finalSeverity: "critical",
      finalOrigin: "new",
      keepVotes: 1,
      downgradeVotes: 0,
      rejectVotes: 2,
      totalVotes: 3,
      antiMimicryVotes: 0,
      needsHumanVerification: true,
      voterRationales: ["[v1:keep] Verified IDOR path"],
      ballots: [
        {
          findingId: "F-1",
          voterId: "v1",
          voterModel: "model-a",
          verdict: "keep",
          verifiedInCode: true,
          antiMimicryFlag: false,
          rationale: "Verified IDOR path",
        },
      ],
      missingVoterIds: [],
    },
  ],
  important: [],
  minor: [],
  legacyBoundary: [],
  preExisting: [],
  rejected: [],
  voters: [{ voterId: "v1", voterModel: "model-a", keep: 1, downgrade: 0, reject: 0, missing: 0 }],
  warnings: [],
  stats: {
    candidateCount: 4,
    deduplicatedCount: 3,
    survivedCount: 1,
    rejectedCount: 2,
    antiMimicryRejectedCount: 1,
    duplicateRejectedCount: 1,
    missingBallotCount: 0,
    orphanBallotCount: 0,
    duplicateBallotCount: 0,
  },
};

describe("report formatter", () => {
  it("renders markdown with traceability matrix, voting stats, and human verification badge", () => {
    const md = formatMarkdownReport(SAMPLE_REPORT);
    expect(md).toContain("# Hawkeye Code Review Report");
    expect(md).toContain("## Requirement Traceability Matrix");
    expect(md).toContain("| AC-1 | Reject expired coupons | `covered` | src/coupon.ts:15 |");
    expect(md).toContain("[NEEDS HUMAN VERIFICATION]");
    expect(md).toContain("1 anti-mimicry vetoed");
  });

  it("renders valid JSON report", () => {
    const json = formatJsonReport(SAMPLE_REPORT);
    expect(JSON.parse(json)).toEqual(SAMPLE_REPORT);
  });
});
