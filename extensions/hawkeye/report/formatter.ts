import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { FinalReviewReport, FindingLocation, RejectedFinding, ResolvedFinding, Severity } from "../types.js";

const SEVERITY_RANK: Record<Severity, number> = { low: 0, medium: 1, high: 2, critical: 3 };

function formatRange(loc: FindingLocation): string {
  const { file, startLine, endLine } = loc;
  if (startLine === undefined) {
    return `\`${file}\``;
  }
  if (endLine !== undefined && endLine !== startLine) {
    return `\`${file}:${startLine}-${endLine}\``;
  }
  return `\`${file}:${startLine}\``;
}

function formatLocation(item: ResolvedFinding | RejectedFinding): string {
  const { file, startLine, endLine } = item.finding;
  if (!file) {
    return "*(scope-level)*";
  }
  return formatRange({ file, startLine, endLine });
}

function formatAlsoAt(item: ResolvedFinding): string | undefined {
  const extra = item.finding.additionalLocations ?? [];
  return extra.length > 0 ? extra.map(formatRange).join(", ") : undefined;
}

function supportVotes(item: ResolvedFinding): string {
  return `${item.keepVotes + item.downgradeVotes}/${item.totalVotes}`;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Higher of the hunter's original severity and the severity left after voting. */
function peakSeverityRank(item: ResolvedFinding): number {
  return Math.max(SEVERITY_RANK[item.finding.severity], SEVERITY_RANK[item.finalSeverity]);
}

function isSevere(item: ResolvedFinding): boolean {
  return peakSeverityRank(item) >= SEVERITY_RANK.high;
}

function formatSeverityChange(item: ResolvedFinding): string {
  const original = item.finding.severity;
  return original === item.finalSeverity
    ? `\`${original}\``
    : `\`${original}\` → \`${item.finalSeverity}\` (adjusted by voters)`;
}

/** Full detail: used for must-fix findings and severe pre-existing issues. */
function formatDetailedItem(item: ResolvedFinding, severity = `\`${item.finalSeverity}\``): string[] {
  const f = item.finding;
  const badge = item.needsHumanVerification ? " — **[NEEDS HUMAN VERIFICATION]**" : "";
  const lines = [
    `#### ${f.id}: ${f.title}${badge}`,
    `- **Location**: ${formatLocation(item)} | **Axis**: \`${f.axis}\` | **Severity**: ${severity} | **Votes**: ${supportVotes(item)}`,
  ];
  const alsoAt = formatAlsoAt(item);
  if (alsoAt) {
    lines.push(`- **Also at**: ${alsoAt}`);
  }
  lines.push(
    `- **Evidence**: ${f.evidence}`,
    `- **Impact**: ${f.impact}`,
    `- **Suggested Fix**: ${f.suggestedFix}`,
    ""
  );
  return lines;
}

/** Compact two-line form: used for non-blocking advisories. */
function formatAdvisoryItem(item: ResolvedFinding): string[] {
  const f = item.finding;
  const alsoAt = formatAlsoAt(item);
  return [
    `- **${f.id}** ${formatLocation(item)}${alsoAt ? ` (+ ${alsoAt})` : ""} · \`${f.axis}\` · \`${item.finalSeverity}\` · ${supportVotes(item)} — ${f.title}`,
    `  - Fix: ${oneLine(f.suggestedFix)}`,
  ];
}

function formatVerdict(
  report: FinalReviewReport,
  mustFixCount: number,
  severeLegacyCount: number,
  advisoryCount: number
): string {
  const severeNote =
    severeLegacyCount > 0
      ? ` ${severeLegacyCount} severe pre-existing issue(s) need separate follow-up (not blocking this PR).`
      : "";
  if (mustFixCount > 0) {
    return `**Verdict**: Changes requested — ${mustFixCount} must-fix issue(s) (${report.blocking.length} blocking, ${report.important.length} important), ${advisoryCount} advisory.${severeNote}`;
  }
  if (advisoryCount > 0) {
    return `**Verdict**: No must-fix issues — ${advisoryCount} non-blocking advisory finding(s).${severeNote}`;
  }
  if (severeLegacyCount > 0) {
    return `**Verdict**: No must-fix issues.${severeNote}`;
  }
  return "**Verdict**: No blocking or actionable issues survived cross-model verification.";
}

function formatStats(report: FinalReviewReport): string {
  const s = report.stats;
  const extras = [
    `${s.rejectedCount} rejected`,
    `${s.antiMimicryRejectedCount} anti-mimicry vetoed`,
    `${s.duplicateRejectedCount} duplicates suppressed`,
  ];
  if (s.missingBallotCount > 0) {
    extras.push(`${s.missingBallotCount} missing ballots`);
  }
  return `- **Findings**: ${s.candidateCount} candidates → ${s.deduplicatedCount} deduplicated → **${s.survivedCount} survived** (${extras.join(", ")})`;
}

function formatVotingAudit(report: FinalReviewReport): string[] {
  if (report.voters.length === 0 && report.rejected.length === 0) {
    return [];
  }
  const lines = [
    "## Voting Audit",
    "",
    "<details>",
    `<summary>${report.voters.length} voter(s), ${report.rejected.length} rejected finding(s)</summary>`,
    "",
  ];
  if (report.voters.length > 0) {
    lines.push("| Voter | Model | Keep | Downgrade | Reject | Missing |", "| :--- | :--- | ---: | ---: | ---: | ---: |");
    for (const v of report.voters) {
      lines.push(
        `| ${v.voterId} | ${v.voterModel ?? "*(not recorded)*"} | ${v.keep} | ${v.downgrade} | ${v.reject} | ${v.missing} |`
      );
    }
    lines.push("");
  }
  if (report.rejected.length > 0) {
    lines.push("**Rejected findings**", "");
    for (const r of report.rejected) {
      const reason = r.reason === "duplicate" && r.duplicateOf ? `duplicate of ${r.duplicateOf}` : r.reason;
      lines.push(
        `- **${r.finding.id}** ${formatLocation(r)} — ${r.finding.title} *(${reason}; ${r.supportVotes}/${r.totalVotes} verified support)*`
      );
    }
    lines.push("");
  }
  lines.push("</details>", "");
  return lines;
}

export function formatMarkdownReport(report: FinalReviewReport): string {
  const mustFix = [...report.blocking, ...report.important];
  // Legacy findings never block, but severe ones must not be buried in the collapsed Advisory section.
  const severeLegacy = [...report.legacyBoundary, ...report.preExisting]
    .filter(isSevere)
    .sort((a, b) => peakSeverityRank(b) - peakSeverityRank(a));
  const advisoryGroups: Array<[string, ResolvedFinding[]]> = [
    ["Minor", report.minor],
    ["Legacy Boundary", report.legacyBoundary.filter((item) => !isSevere(item))],
    ["Pre-existing (informational)", report.preExisting.filter((item) => !isSevere(item))],
  ];
  const advisoryCount = advisoryGroups.reduce((sum, [, items]) => sum + items.length, 0);

  const lines: string[] = [
    "# Hawkeye Code Review Report",
    "",
    formatVerdict(report, mustFix.length, severeLegacy.length, advisoryCount),
    "",
    `- **Risk Tier**: \`${report.riskTier}\` | **Repo Health**: \`${report.repoHealth}\``,
    formatStats(report),
  ];
  if (report.intent) {
    lines.push(`- **Intent**: ${report.intent}`);
  }
  lines.push("");

  if (report.warnings.length > 0) {
    lines.push("## Review Warnings", "");
    for (const warning of report.warnings) {
      lines.push(`- ${warning}`);
    }
    lines.push("");
  }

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

  if (mustFix.length > 0) {
    lines.push(`## Must Fix (${mustFix.length})`, "");
    if (report.blocking.length > 0) {
      lines.push(`### Blocking (${report.blocking.length})`, "");
      report.blocking.forEach((item) => lines.push(...formatDetailedItem(item)));
    }
    if (report.important.length > 0) {
      lines.push(`### Important (${report.important.length})`, "");
      report.important.forEach((item) => lines.push(...formatDetailedItem(item)));
    }
  }

  if (severeLegacy.length > 0) {
    lines.push(`## Severe Pre-existing Issues (${severeLegacy.length}, not blocking this PR)`, "");
    severeLegacy.forEach((item) => lines.push(...formatDetailedItem(item, formatSeverityChange(item))));
  }

  if (advisoryCount > 0) {
    lines.push(
      `## Advisory (${advisoryCount}, non-blocking)`,
      "",
      "<details>",
      `<summary>Show ${advisoryCount} advisory finding(s)</summary>`,
      ""
    );
    for (const [title, items] of advisoryGroups) {
      if (items.length === 0) {
        continue;
      }
      lines.push(`**${title} (${items.length})**`, "");
      items.forEach((item) => lines.push(...formatAdvisoryItem(item)));
      lines.push("");
    }
    lines.push("</details>", "");
  }

  lines.push(...formatVotingAudit(report));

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
