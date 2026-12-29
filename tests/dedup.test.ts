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

  it("merges cross-file findings that cite each other's location and share a symbol", () => {
    const result = deduplicateFindings([
      makeCandidate({
        id: "design-1",
        axis: "design",
        file: "src/config/loader.ts",
        startLine: 40,
        endLine: 44,
        title: "Retry budget published through a mutable global",
        evidence:
          "src/config/loader.ts:41 assigns `globalThis.retryBudget`; src/http/client.ts:88-92 reads `globalThis.retryBudget ?? 3`.",
      }),
      makeCandidate({
        id: "read-1",
        axis: "readability",
        file: "src/http/client.ts",
        startLine: 88,
        endLine: 92,
        title: "Client depends on an undeclared value set by another module",
        evidence: "client.ts:90 reads `retryBudget`, which is only assigned in src/config/loader.ts:41.",
      }),
    ]);

    expect(result).toHaveLength(1);
    expect(result[0].mergedFromIds).toEqual(["design-1", "read-1"]);
    expect(result[0].file).toBe("src/config/loader.ts");
    expect(result[0].startLine).toBe(40);
    expect(result[0].additionalLocations).toEqual([{ file: "src/http/client.ts", startLine: 88, endLine: 92 }]);
  });

  it("only hints (does not merge) when the cross-reference is one-way", () => {
    const result = deduplicateFindings([
      makeCandidate({
        id: "design-1",
        axis: "design",
        file: "src/jobs/scheduler.ts",
        startLine: 10,
        endLine: 20,
        title: "Flag inverted by the caller instead of passed to the policy",
        evidence:
          "`const strict = !FlagReader.isLenientMode()` overrides `maxAttempts` before `RetryPolicy.evaluate()`.",
      }),
      makeCandidate({
        id: "read-1",
        axis: "readability",
        file: "src/flags/FlagReader.ts",
        startLine: 30,
        endLine: 34,
        title: "Flag name says lenient mode but also controls retry limits",
        evidence:
          "`isLenientMode()` is used in src/jobs/scheduler.ts:12 to compute `strict`, which also changes `RetryPolicy` limits.",
      }),
    ]);

    expect(result).toHaveLength(2);
    expect(result[1].possibleDuplicateOf).toEqual(["F-1"]);
  });

  it("never merges or hints a defect with a structural or missing-test finding at a cited location", () => {
    const result = deduplicateFindings([
      makeCandidate({
        id: "design-1",
        axis: "design",
        file: "src/http/middleware.ts",
        startLine: 50,
        endLine: 55,
        title: "Error mapper special-cases individual route IDs",
        evidence: "src/http/middleware.ts:51 returns early for `#healthRoute` inside `mapErrorResponse`.",
      }),
      makeCandidate({
        id: "tests-1",
        axis: "tests",
        file: "test/middleware.spec.ts",
        startLine: 5,
        endLine: 15,
        title: "No test covers the error mapper early return",
        evidence: "src/http/middleware.ts:51-54 adds the `#healthRoute` check to `mapErrorResponse`; no test asserts it.",
      }),
      makeCandidate({
        id: "correct-1",
        axis: "correctness",
        file: "src/queue/worker.ts",
        startLine: 200,
        endLine: 207,
        title: "Message acknowledged before the handler resolves",
        evidence:
          "src/queue/worker.ts:204 calls `ackMessage` before `await handler`; same pattern at src/http/middleware.ts:52 in `mapErrorResponse`.",
      }),
    ]);

    expect(result).toHaveLength(3);
    expect(result.every((f) => f.possibleDuplicateOf === undefined)).toBe(true);
  });

  it("merges overlapping frontend-ui and correctness findings on the same file", () => {
    const result = deduplicateFindings([
      makeCandidate({
        id: "fe-1",
        axis: "frontend-ui",
        file: "src/styles/card-grid.css",
        startLine: 18,
        endLine: 26,
        severity: "high",
        title: "Fixed card height clips wrapped label text",
      }),
      makeCandidate({
        id: "c-2",
        axis: "correctness",
        file: "src/styles/card-grid.css",
        startLine: 20,
        endLine: 28,
        severity: "medium",
        title: "Fixed card height overflows wrapped label text",
      }),
    ]);

    expect(result).toHaveLength(1);
    expect(result[0].severity).toBe("high");
    expect(result[0].hunterAxes).toEqual(["frontend-ui", "correctness"]);
  });
});
