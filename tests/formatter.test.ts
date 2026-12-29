import { describe, expect, it } from "vitest";
import { formatJsonReport, formatMarkdownReport } from "../extensions/hawkeye/report/formatter.js";
import type { FinalReviewReport, ResolvedFinding, Severity } from "../extensions/hawkeye/types.js";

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

  it("puts blocking/important under Must Fix with full detail and collapses advisories", () => {
    const base = SAMPLE_REPORT.blocking[0];
    const advisory = (id: string, title: string) => ({
      ...base,
      finding: {
        ...base.finding,
        id,
        title,
        severity: "low" as const,
        suggestedFix: "Rename the helper\n  to match its behavior",
        evidence: "ADVISORY-EVIDENCE-SHOULD-NOT-RENDER",
      },
      finalSeverity: "low" as const,
      needsHumanVerification: false,
    });
    const md = formatMarkdownReport({
      ...SAMPLE_REPORT,
      blocking: [],
      important: [
        {
          ...base,
          finding: {
            ...base.finding,
            id: "F-2",
            severity: "medium",
            additionalLocations: [{ file: "src/redeem.ts", startLine: 40, endLine: 44 }],
          },
          finalSeverity: "medium",
          needsHumanVerification: false,
        },
      ],
      minor: [advisory("F-3", "Helper name hides a side effect")],
      legacyBoundary: [{ ...advisory("F-4", "New logic grows the legacy module"), finalOrigin: "legacy-boundary" }],
      rejected: [
        {
          finding: { ...base.finding, id: "F-5", title: "Unverified race" },
          reason: "quorum",
          supportVotes: 1,
          totalVotes: 3,
          ballots: [],
          missingVoterIds: ["v3"],
        },
      ],
      warnings: ["1 ballot(s) missing across 1 finding(s) and were counted as reject."],
    });

    expect(md).toContain("**Verdict**: Changes requested — 1 must-fix issue(s) (0 blocking, 1 important), 2 advisory.");
    expect(md).toContain("## Review Warnings");
    expect(md).toContain("## Must Fix (1)");
    expect(md).toContain("### Important (1)");
    expect(md).toContain("- **Also at**: `src/redeem.ts:40-44`");
    expect(md).toContain("## Advisory (2, non-blocking)");
    expect(md).toContain("<summary>Show 2 advisory finding(s)</summary>");
    expect(md).toContain("- **F-3** `src/coupon.ts:22-28` · `security-performance` · `low` · 1/3 — Helper name hides a side effect");
    expect(md).toContain("  - Fix: Rename the helper to match its behavior");
    expect(md).toContain("**Legacy Boundary (1)**");
    expect(md).not.toContain("ADVISORY-EVIDENCE-SHOULD-NOT-RENDER");
    expect(md).toContain("| v1 | model-a | 1 | 0 | 0 | 0 |");
    expect(md).toContain("*(quorum; 1/3 verified support)*");
    expect(md.indexOf("## Must Fix")).toBeLessThan(md.indexOf("## Advisory"));
  });

  it("renders a clean verdict when nothing survives", () => {
    const md = formatMarkdownReport({ ...SAMPLE_REPORT, blocking: [], voters: [], rejected: [] });
    expect(md).toContain("**Verdict**: No blocking or actionable issues survived cross-model verification.");
    expect(md).not.toContain("## Must Fix");
    expect(md).not.toContain("## Advisory");
  });

  describe("severe pre-existing issues", () => {
    const legacy = (
      id: string,
      original: Severity,
      final: Severity,
      origin: "legacy-boundary" | "pre-existing" = "legacy-boundary"
    ): ResolvedFinding => {
      const base = SAMPLE_REPORT.blocking[0];
      return {
        ...base,
        finding: {
          ...base.finding,
          id,
          file: "src/storage/archive.ts",
          severity: original,
          origin,
          title: `Archive cleanup issue ${id}`,
          evidence: `evidence-${id}`,
          impact: `impact-${id}`,
        },
        finalSeverity: final,
        finalOrigin: origin,
        keepVotes: 1,
        downgradeVotes: 2,
        rejectVotes: 0,
        needsHumanVerification: false,
      };
    };
    const clean: FinalReviewReport = { ...SAMPLE_REPORT, blocking: [], voters: [] };

    it("shows a downgraded critical legacy finding in full without blocking the PR", () => {
      const md = formatMarkdownReport({ ...clean, legacyBoundary: [legacy("F-7", "critical", "medium")] });

      expect(md).toContain(
        "**Verdict**: No must-fix issues. 1 severe pre-existing issue(s) need separate follow-up (not blocking this PR)."
      );
      expect(md).toContain("## Severe Pre-existing Issues (1, not blocking this PR)");
      expect(md).toContain("**Severity**: `critical` → `medium` (adjusted by voters)");
      expect(md).toContain("- **Evidence**: evidence-F-7");
      expect(md).toContain("- **Impact**: impact-F-7");
      expect(md).not.toContain("## Must Fix");
      expect(md).not.toContain("## Advisory");
      expect(md).not.toContain("<details>");
    });

    it("selects on original or final severity and leaves the rest in Advisory", () => {
      const md = formatMarkdownReport({
        ...clean,
        blocking: SAMPLE_REPORT.blocking,
        legacyBoundary: [legacy("F-7", "medium", "medium"), legacy("F-8", "high", "low")],
        preExisting: [legacy("F-9", "medium", "high", "pre-existing"), legacy("F-11", "critical", "critical", "pre-existing")],
      });
      const mustFix = md.indexOf("## Must Fix (1)");
      const severe = md.indexOf("## Severe Pre-existing Issues (3, not blocking this PR)");
      const advisory = md.indexOf("## Advisory (1, non-blocking)");

      expect(md).toContain(
        "Changes requested — 1 must-fix issue(s) (1 blocking, 0 important), 1 advisory. 3 severe pre-existing issue(s)"
      );
      expect(mustFix).toBeGreaterThan(-1);
      expect(severe).toBeGreaterThan(mustFix);
      expect(advisory).toBeGreaterThan(severe);
      // Most severe first, by the higher of the original and final severity.
      const section = md.slice(severe, advisory);
      expect([...section.matchAll(/^#### (F-\d+)/gm)].map((m) => m[1])).toEqual(["F-11", "F-8", "F-9"]);
      expect(md.slice(advisory)).toContain("- **F-7** ");
      expect(md.slice(advisory)).not.toContain("- **F-8** ");
    });
  });
});
