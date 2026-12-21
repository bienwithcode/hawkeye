import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { filterDiffFiles, parseUnifiedDiff } from "../extensions/hawkeye/git/diff.js";
import { deduplicateFindings } from "../extensions/hawkeye/pipeline/dedup.js";
import { tallyVotes } from "../extensions/hawkeye/pipeline/tally.js";
import { formatMarkdownReport } from "../extensions/hawkeye/report/formatter.js";
import { classifyRisk } from "../extensions/hawkeye/triage/risk-classifier.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

describe("calibration fixtures: clean vs legacy-degraded repos", () => {
  it("catches domain-layer violation in clean repo fixture", () => {
    const rawDiff = readFileSync(resolve(__dirname, "fixtures/clean-repo.diff"), "utf8");
    const { included } = filterDiffFiles(parseUnifiedDiff(rawDiff));
    expect(included).toHaveLength(1);

    const risk = classifyRisk({ files: included });
    // Touching invoice domain escalates risk tier to high
    expect(risk.tier).toBe("high");

    const deduped = deduplicateFindings([
      {
        id: "design-1",
        axis: "design",
        file: "src/domain/invoice.ts",
        startLine: 1,
        endLine: 6,
        severity: "high",
        origin: "new",
        title: "Domain module directly imports infrastructure DB client",
        evidence: "src/domain/invoice.ts:1 imports ../infra/postgres.js and executes SQL inside calculateInvoiceTotal",
        impact: "Breaks clean domain/infra boundary and makes unit testing require a live DB",
        suggestedFix: "Inject an audit logger port or return an audit event from calculateInvoiceTotal",
      },
    ]);

    const report = tallyVotes({
      findings: deduped,
      ballots: [
        {
          findingId: "F-1",
          voterId: "v1",
          verdict: "keep",
          verifiedInCode: true,
          antiMimicryFlag: false,
          rationale: "Confirmed direct DB import in pure domain module",
        },
        {
          findingId: "F-1",
          voterId: "v2",
          verdict: "keep",
          verifiedInCode: true,
          antiMimicryFlag: false,
          rationale: "Verified boundary violation",
        },
      ],
      candidateCount: 1,
      riskTier: risk.tier,
      repoHealth: "clean",
    });

    expect(report.blocking).toHaveLength(1);
    expect(formatMarkdownReport(report)).toContain("Domain module directly imports infrastructure DB client");
  });

  it("vetoes anti-mimicry nits, caps legacy-boundary debt, and escalates SQLi in legacy repo fixture", () => {
    const rawDiff = readFileSync(resolve(__dirname, "fixtures/legacy-repo.diff"), "utf8");
    const { included } = filterDiffFiles(parseUnifiedDiff(rawDiff));
    expect(included).toHaveLength(1);

    // Touching legacy/controllers/auth_controller.ts triggers high risk
    const risk = classifyRisk({ files: included });
    expect(risk.tier).toBe("high");

    const deduped = deduplicateFindings([
      {
        id: "design-bad",
        axis: "design",
        file: "legacy/controllers/auth_controller.ts",
        startLine: 43,
        endLine: 53,
        severity: "medium",
        origin: "new",
        title: "Inline validateLoginPolicy into handleLogin to match legacy controller style",
        evidence: "Other handlers in legacy/controllers inline all checks inside the controller function",
        impact: "Differs from surrounding legacy controller style",
        suggestedFix: "Inline the helper back into handleLogin",
      },
      {
        id: "design-seam",
        axis: "design",
        file: "legacy/controllers/auth_controller.ts",
        startLine: 40,
        endLine: 46,
        severity: "medium",
        origin: "legacy-boundary",
        title: "Controller still depends on global legacyGlobalDb singleton",
        evidence: "legacyGlobalDb is a pre-existing global used across legacy/controllers",
        impact: "Harder to integration-test handleLogin",
        suggestedFix: "Wrap DB lookup behind a thin adapter when touching auth queries next",
      },
      {
        id: "sec-1",
        axis: "security-performance",
        file: "legacy/controllers/auth_controller.ts",
        startLine: 40,
        endLine: 42,
        severity: "critical",
        origin: "new",
        title: "SQL injection via string concatenation of req.body.email",
        evidence: "legacy/controllers/auth_controller.ts:41 concatenates req.body.email directly into SQL",
        impact: "Authentication bypass and full database compromise",
        suggestedFix: "Use parameterized query placeholders",
      },
    ]);

    const report = tallyVotes({
      findings: deduped,
      ballots: [
        // F-1: Anti-pattern mimicry -> vetoed
        {
          findingId: "F-1",
          voterId: "v1",
          verdict: "reject",
          verifiedInCode: true,
          antiMimicryFlag: true,
          rationale: "Extracting validateLoginPolicy is a clean seam; forcing inlining mimics legacy God-function anti-pattern",
        },
        {
          findingId: "F-1",
          voterId: "v2",
          verdict: "reject",
          verifiedInCode: true,
          antiMimicryFlag: true,
          rationale: "Anti-mimicry violation",
        },
        {
          findingId: "F-1",
          voterId: "v3",
          verdict: "keep",
          verifiedInCode: true,
          antiMimicryFlag: false,
          rationale: "Consistency",
        },
        // F-2: Legacy boundary -> non-blocking advisory
        {
          findingId: "F-2",
          voterId: "v1",
          verdict: "keep",
          verifiedInCode: true,
          antiMimicryFlag: false,
          rationale: "Accurate legacy boundary advisory",
        },
        {
          findingId: "F-2",
          voterId: "v2",
          verdict: "keep",
          verifiedInCode: true,
          antiMimicryFlag: false,
          rationale: "Helpful non-blocking seam note",
        },
        // F-3: Critical SQLi -> escalated even on 1/3 verified vote
        {
          findingId: "F-3",
          voterId: "v1",
          verdict: "keep",
          verifiedInCode: true,
          antiMimicryFlag: false,
          rationale: "Verified direct string concatenation of req.body.email into SQL",
        },
        {
          findingId: "F-3",
          voterId: "v2",
          verdict: "reject",
          verifiedInCode: true,
          antiMimicryFlag: false,
          rationale: "Pre-existing line",
        },
        {
          findingId: "F-3",
          voterId: "v3",
          verdict: "reject",
          verifiedInCode: true,
          antiMimicryFlag: false,
          rationale: "Not added in diff",
        },
      ],
      candidateCount: 3,
      riskTier: risk.tier,
      repoHealth: "legacy-degraded",
    });

    expect(report.stats.antiMimicryRejectedCount).toBe(1);
    expect(report.legacyBoundary).toHaveLength(1);
    expect(report.blocking).toHaveLength(1);
    expect(report.blocking[0].needsHumanVerification).toBe(true);
  });
});
