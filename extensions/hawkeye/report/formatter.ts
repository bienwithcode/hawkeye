import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { FinalReviewReport, ResolvedFinding } from "../types.js";

function formatLocation(item: ResolvedFinding): string {
  const { file, startLine, endLine } = item.finding;
  if (!file) {
    return "*(scope-level)*";
  }
  if (startLine === undefined) {
    return `\`${file}\``;
  }
  if (endLine !== undefined && endLine !== startLine) {
    return `\`${file}:${startLine}-${endLine}\``;
  }
  return `\`${file}:${startLine}\``;
}

function formatFindingSection(title: string, items: ResolvedFinding[]): string {
  if (items.length === 0) {
    return "";
  }

  const lines: string[] = [`## ${title} (${items.length})`, ""];
  for (const item of items) {
    const f = item.finding;
    const support = item.keepVotes + item.downgradeVotes;
    const badge = item.needsHumanVerification ? " — **[NEEDS HUMAN VERIFICATION]**" : "";
    lines.push(
      `### ${f.id}: ${f.title}${badge}`,
      `- **Location**: ${formatLocation(item)} | **Axis**: \`${f.axis}\` | **Severity**: \`${item.finalSeverity}\` | **Votes**: ${support}/${item.totalVotes}`,
      `- **Evidence**: ${f.evidence}`,
      `- **Impact**: ${f.impact}`,
      `- **Suggested Fix**: ${f.suggestedFix}`,
      ""
    );
  }
  return lines.join("\n");
}

export function formatMarkdownReport(report: FinalReviewReport): string {
  const lines: string[] = [
    "# Hawkeye Code Review Report",
    "",
    `- **Risk Tier**: \`${report.riskTier}\` | **Repo Health**: \`${report.repoHealth}\``,
    `- **Findings**: ${report.stats.candidateCount} candidates → ${report.stats.deduplicatedCount} deduplicated → **${report.stats.survivedCount} survived** (${report.stats.rejectedCount} rejected, ${report.stats.antiMimicryRejectedCount} anti-mimicry vetoed, ${report.stats.duplicateRejectedCount} duplicates suppressed)`,
  ];

  if (report.intent) {
    lines.push(`- **Intent**: ${report.intent}`);
  }
  lines.push("");

  if (report.requirementCoverage && report.requirementCoverage.length > 0) {
    lines.push(
      "## Requirement Traceability Matrix",
      "",
      "| AC | Requirement | Status | Evidence |",
      "| :--- | :--- | :--- | :--- |"
    );
    for (const entry of report.requirementCoverage) {
      lines.push(
        `| ${entry.acId} | ${entry.summary.replace(/\|/g, "\\|")} | \`${entry.status}\` | ${(entry.evidence ?? "-").replace(/\|/g, "\\|")} |`
      );
    }
    lines.push("");
  }

  const sections = [
    formatFindingSection("Blocking Issues", report.blocking),
    formatFindingSection("Important Issues", report.important),
    formatFindingSection("Minor Suggestions", report.minor),
    formatFindingSection("Legacy Boundary Advisories (Non-Blocking)", report.legacyBoundary),
    formatFindingSection("Pre-Existing Observations (Informational)", report.preExisting),
  ].filter(Boolean);

  if (sections.length === 0) {
    lines.push("## Verdict", "", "No blocking or actionable issues survived cross-model verification.", "");
  } else {
    lines.push(...sections);
  }

  return lines.join("\n").trimEnd() + "\n";
}

export function formatJsonReport(report: FinalReviewReport): string {
  return JSON.stringify(report, null, 2) + "\n";
}

export async function writeReportToFile(content: string, outPath: string, cwd: string): Promise<string> {
  const absolutePath = resolve(cwd, outPath);
  await mkdir(dirname(absolutePath), { recursive: true });
  await writeFile(absolutePath, content, "utf8");
  return absolutePath;
}
