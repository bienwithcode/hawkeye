import { describe, expect, it } from "vitest";
import { deduplicateFindings } from "../extensions/hawkeye/pipeline/dedup.js";
import type { CandidateFinding } from "../extensions/hawkeye/types.js";

function makeCandidate(overrides: Partial<CandidateFinding> = {}): CandidateFinding {
  return {
    id: "c-1",
    axis: "correctness",
    hunterModel: "model-a",
    file: "src/order.ts",
    startLine: 20,
    endLine: 30,
    severity: "medium",
    origin: "new",
    title: "Null dereference when customer is missing",
    evidence: "order.customer.id accessed without null guard at src/order.ts:24",
    impact: "Throws TypeError for guest checkouts",
    suggestedFix: "Guard with optional chaining or explicit validation",
    ...overrides,
  };
}

describe("deduplicateFindings", () => {
  it("merges overlapping findings on the same file and keeps highest severity", () => {
    const result = deduplicateFindings([
      makeCandidate({ id: "h1-1", severity: "medium", startLine: 20, endLine: 28 }),
      makeCandidate({
        id: "h2-1",
        axis: "correctness",
        hunterModel: "model-b",
        severity: "high",
        startLine: 25,
        endLine: 32,
        evidence: "Verified caller passes null customer in guest flow",
      }),
    ]);

    expect(result).toHaveLength(1);
    expect(result[0].id).toBe("F-1");
    expect(result[0].severity).toBe("high");
    expect(result[0].startLine).toBe(20);
    expect(result[0].endLine).toBe(32);
    expect(result[0].mergedFromIds).toEqual(["h1-1", "h2-1"]);
    expect(result[0].hunterModels).toEqual(["model-a", "model-b"]);
  });

  it("merges scope-compliance findings with matching scopeIssueType and AC IDs even without file", () => {
    const result = deduplicateFindings([
      makeCandidate({
        id: "s-1",
        axis: "scope-compliance",
        file: undefined,
        startLine: undefined,
        endLine: undefined,
        scopeIssueType: "missing-scope",
        relatedAcIds: ["AC-2"],
        title: "Missing coupon expiry check",
      }),
      makeCandidate({
        id: "s-2",
        axis: "scope-compliance",
        file: undefined,
        startLine: undefined,
        endLine: undefined,
        scopeIssueType: "missing-scope",
        relatedAcIds: ["AC-2", "AC-3"],
        title: "AC-2 expiry check absent from diff",
      }),
    ]);

    expect(result).toHaveLength(1);
    expect(result[0].relatedAcIds).toEqual(["AC-2", "AC-3"]);
  });

  it("keeps distinct findings on different lines separate", () => {
    const result = deduplicateFindings([
      makeCandidate({ id: "a", startLine: 10, endLine: 12 }),
      makeCandidate({ id: "b", startLine: 100, endLine: 110, title: "Unclosed DB cursor" }),
    ]);

    expect(result).toHaveLength(2);
    expect(result.map((f) => f.id)).toEqual(["F-1", "F-2"]);
  });

  it("normalizes prefixed file paths against touchedFiles so duplicates merge cleanly", () => {
    const result = deduplicateFindings(
      [
        makeCandidate({
          id: "h1",
          file: "src/cache/store.ts",
          startLine: 40,
          endLine: 44,
          title: "Cache key built from unsanitized tenant header",
        }),
        makeCandidate({
          id: "h2",
          axis: "readability",
          file: "packages/api/src/cache/store.ts",
          startLine: 41,
          endLine: 44,
          title: "Cache key built from raw tenant header",
        }),
      ],
      ["src/cache/store.ts"]
    );

    expect(result).toHaveLength(1);
    expect(result[0].file).toBe("src/cache/store.ts");
    expect(result[0].mergedFromIds).toEqual(["h1", "h2"]);
  });
});
