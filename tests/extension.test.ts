import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import registerHawkeyeExtension from "../extensions/hawkeye/index.js";

function createMockPiApi(otherTools: string[] = []) {
  const tools = new Map<string, ToolDefinition>();
  const api = {
    registerTool(tool: ToolDefinition) {
      tools.set(tool.name, tool);
    },
    getAllTools() {
      return [...tools.keys(), ...otherTools].map((name) => ({ name }));
    },
  } as unknown as ExtensionAPI;
  return { api, tools };
}

describe("Hawkeye Pi extension", () => {
  it("registers all five deterministic tools", () => {
    const { api, tools } = createMockPiApi();
    registerHawkeyeExtension(api);

    expect([...tools.keys()].sort()).toEqual([
      "hawkeye_dedup_findings",
      "hawkeye_get_prompt",
      "hawkeye_load_context",
      "hawkeye_preflight",
      "hawkeye_tally_votes",
    ]);
  });

  it("loads packaged specialist prompts via hawkeye_get_prompt", async () => {
    const { api, tools } = createMockPiApi();
    registerHawkeyeExtension(api);

    const getPrompt = tools.get("hawkeye_get_prompt")!;
    const result = await getPrompt.execute(
      "call-1",
      { name: "voter" },
      undefined,
      undefined,
      { cwd: process.cwd() } as never
    );

    const text = result.content[0].type === "text" ? result.content[0].text : "";
    expect(text).toContain("Independent Verification Voter");
    expect(text).toContain("antiMimicryFlag");

    const feResult = await getPrompt.execute(
      "call-1b",
      { name: "hunter-frontend-ui" },
      undefined,
      undefined,
      { cwd: process.cwd() } as never
    );
    const feText = feResult.content[0].type === "text" ? feResult.content[0].text : "";
    expect(feText).toContain("Frontend & UI Hunter");
    expect(feText).toContain("frontend-ui");
  });

  it("stops preflight with the install command when pi-schematic is missing", async () => {
    const { api, tools } = createMockPiApi(["notebook_write"]);
    registerHawkeyeExtension(api);

    await expect(
      tools.get("hawkeye_preflight")!.execute("call-pf", {}, undefined, undefined, { cwd: process.cwd() } as never)
    ).rejects.toThrow(/not available: spawn\..*pi install npm:@chunkhound\/pi-schematic/);
  });

  it("runs preflight when pi-schematic tools are available", async () => {
    const { api, tools } = createMockPiApi(["spawn", "notebook_write"]);
    registerHawkeyeExtension(api);

    const result = await tools
      .get("hawkeye_preflight")!
      .execute("call-pf", { range: "HEAD..HEAD" }, undefined, undefined, { cwd: process.cwd() } as never);
    expect((result.details as { summary: { fileCount: number } }).summary.fileCount).toBe(0);
  });

  it("runs dedup -> tally end-to-end through registered extension tools", async () => {
    const { api, tools } = createMockPiApi();
    registerHawkeyeExtension(api);

    const dedupTool = tools.get("hawkeye_dedup_findings")!;
    const tallyTool = tools.get("hawkeye_tally_votes")!;

    const dedupRes = await dedupTool.execute(
      "call-2",
      {
        candidates: [
          {
            id: "c1",
            axis: "correctness",
            file: "src/math.ts",
            startLine: 5,
            endLine: 8,
            severity: "high",
            origin: "new",
            title: "Division by zero when denominator is empty",
            evidence: "src/math.ts:6 divides by items.length without guard",
            impact: "Returns NaN on empty cart",
            suggestedFix: "Return 0 when items.length === 0",
          },
        ],
      },
      undefined,
      undefined,
      { cwd: process.cwd() } as never
    );

    const dedupPayload = dedupRes.details as {
      candidateCount: number;
      findings: unknown[];
    };
    expect(dedupPayload.findings).toHaveLength(1);

    const runLogRoot = mkdtempSync(join(tmpdir(), "hawkeye-ext-"));
    const tallyRes = await tallyTool.execute(
      "call-3",
      {
        findings: dedupPayload.findings,
        ballots: [
          {
            findingId: "F-1",
            voterId: "voter-1",
            verdict: "keep",
            verifiedInCode: true,
            antiMimicryFlag: false,
            rationale: "Confirmed missing length guard at src/math.ts:6",
          },
          {
            findingId: "F-1",
            voterId: "voter-2",
            verdict: "keep",
            verifiedInCode: true,
            antiMimicryFlag: false,
            rationale: "Reproduced NaN with empty array",
          },
        ],
        candidateCount: dedupPayload.candidateCount,
        riskTier: "medium",
        repoHealth: "clean",
        expectedVoterIds: ["voter-1", "voter-2"],
        runLogDir: runLogRoot,
        runMeta: { runId: "extension-e2e" },
      },
      undefined,
      undefined,
      { cwd: process.cwd() } as never
    );

    const reportText = tallyRes.content[0].type === "text" ? tallyRes.content[0].text : "";
    expect(reportText).toContain("# Hawkeye Code Review Report");
    expect(reportText).toContain("**Verdict**: Changes requested — 1 must-fix issue(s)");
    expect(reportText).toContain("### Blocking (1)");
    expect(reportText).toContain("Division by zero");
    expect(existsSync(join(runLogRoot, "extension-e2e", "run.json"))).toBe(true);
  });
});
