import { describe, expect, it } from "vitest";
import type { ParsedFileDiff } from "../extensions/hawkeye/git/diff.js";
import { classifyRisk } from "../extensions/hawkeye/triage/risk-classifier.js";

function makeFile(overrides: Partial<ParsedFileDiff> = {}): ParsedFileDiff {
  return {
    path: "src/utils/format.ts",
    status: "modified",
    isBinary: false,
    additions: 10,
    deletions: 2,
    hunks: [],
    rawPatch: "+const x = 1;",
    ...overrides,
  };
}

describe("classifyRisk", () => {
  it("classifies small non-critical diff as low risk", () => {
    const result = classifyRisk({ files: [makeFile()] });
    expect(result.tier).toBe("low");
    expect(result.recommendedVoterCount).toBe(1);
    expect(result.runAllFiveHunters).toBe(false);
  });

  it("classifies docs-only diff as low risk even when large", () => {
    const result = classifyRisk({
      files: [makeFile({ path: "docs/guide.md", additions: 500, deletions: 100 })],
    });
    expect(result.tier).toBe("low");
    expect(result.reasons).toContain("Documentation-only diff");
  });

  it("classifies moderate diff as medium risk", () => {
    const result = classifyRisk({
      files: [makeFile({ additions: 90, deletions: 10 })],
    });
    expect(result.tier).toBe("medium");
    expect(result.recommendedVoterCount).toBe(3);
    expect(result.runAllFiveHunters).toBe(true);
  });

  it("escalates to high risk when auth or payment paths are touched", () => {
    const result = classifyRisk({
      files: [makeFile({ path: "src/auth/jwt-verifier.ts", additions: 5, deletions: 1 })],
    });
    expect(result.tier).toBe("high");
    expect(result.reasons.some((r) => r.includes("auth/access-control"))).toBe(true);
  });

  it("escalates to high risk when high-risk code patterns are introduced", () => {
    const result = classifyRisk({
      files: [
        makeFile({
          path: "src/render.ts",
          rawPatch: "+return <div dangerouslySetInnerHTML={{ __html: userInput }} />;",
        }),
      ],
    });
    expect(result.tier).toBe("high");
    expect(result.reasons.some((r) => r.includes("raw HTML injection sink"))).toBe(true);
  });

  it("honors explicit --mode override while preserving computedTier", () => {
    const result = classifyRisk({
      files: [makeFile()],
      modeOverride: "thorough",
    });
    expect(result.computedTier).toBe("low");
    expect(result.tier).toBe("high");
    expect(result.overriddenByMode).toBe(true);
  });
});
