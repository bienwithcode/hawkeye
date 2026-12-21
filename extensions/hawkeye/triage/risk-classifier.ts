import type { ParsedFileDiff } from "../git/diff.js";
import type { ReviewMode, RiskTier } from "../types.js";

export interface RiskClassifierInput {
  files: ParsedFileDiff[];
  modeOverride?: ReviewMode;
}

export interface RiskAssessment {
  tier: RiskTier;
  computedTier: RiskTier;
  overriddenByMode: boolean;
  recommendedVoterCount: number;
  runAllFiveHunters: boolean;
  reasons: string[];
}

const HIGH_RISK_PATH_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /(^|\/|_|-)(auth|authentication|authorization|oauth|jwt|session|rbac|acl|permissions?)(\/|_|-|\.|$)/i, label: "auth/access-control path" },
  { pattern: /(^|\/|_|-)(security|crypto|cipher|secrets?|vault|kms)(\/|_|-|\.|$)/i, label: "security/crypto path" },
  { pattern: /(^|\/|_|-)(payment|billing|checkout|invoice|ledger|wallet|stripe)(\/|_|-|\.|$)/i, label: "payment/billing path" },
  { pattern: /(^|\/|_|-)(migrations?|schema|prisma\/schema|alembic)(\/|_|-|\.|$)/i, label: "database schema/migration path" },
  { pattern: /(^|\/)(\.github\/workflows|terraform|k8s|helm|Dockerfile|docker-compose|nginx)/i, label: "CI/infrastructure config path" },
];

const HIGH_RISK_CONTENT_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\b(eval|new Function|execSync|child_process)\b/, label: "dynamic execution or shell invocation" },
  { pattern: /\bdangerouslySetInnerHTML\b/, label: "raw HTML injection sink" },
  { pattern: /\b(DROP\s+TABLE|ALTER\s+TABLE|TRUNCATE\s+TABLE)\b/i, label: "destructive DDL statement" },
  { pattern: /\b(BEGIN\s+TRANSACTION|SERIALIZABLE|Mutex|Semaphore)\b/i, label: "transaction/concurrency primitive" },
];

const DOCS_ONLY_PATTERN = /\.(md|mdx|txt|rst)$/i;

const MODE_TO_TIER: Record<ReviewMode, RiskTier> = {
  fast: "low",
  standard: "medium",
  thorough: "high",
};

function tierRank(tier: RiskTier): number {
  switch (tier) {
    case "low":
      return 0;
    case "medium":
      return 1;
    case "high":
      return 2;
  }
}

function maxTier(a: RiskTier, b: RiskTier): RiskTier {
  return tierRank(a) >= tierRank(b) ? a : b;
}

export function classifyRisk(input: RiskClassifierInput): RiskAssessment {
  const { files, modeOverride } = input;
  const reasons: string[] = [];

  if (files.length === 0) {
    const tier = modeOverride ? MODE_TO_TIER[modeOverride] : "low";
    return {
      tier,
      computedTier: "low",
      overriddenByMode: Boolean(modeOverride),
      recommendedVoterCount: tier === "low" ? 1 : 3,
      runAllFiveHunters: tier !== "low",
      reasons: ["No reviewable files in diff"],
    };
  }

  let computedTier: RiskTier = "low";

  const totalChangedLines = files.reduce((sum, f) => sum + f.additions + f.deletions, 0);
  const allDocs = files.every((f) => DOCS_ONLY_PATTERN.test(f.path));

  if (allDocs) {
    reasons.push("Documentation-only diff");
  } else {
    if (totalChangedLines >= 400 || files.length >= 12) {
      computedTier = maxTier(computedTier, "high");
      reasons.push(`Large diff (${totalChangedLines} changed lines across ${files.length} files)`);
    } else if (totalChangedLines >= 80 || files.length >= 4) {
      computedTier = maxTier(computedTier, "medium");
      reasons.push(`Moderate diff (${totalChangedLines} changed lines across ${files.length} files)`);
    }

    for (const file of files) {
      for (const rule of HIGH_RISK_PATH_PATTERNS) {
        if (rule.pattern.test(file.path)) {
          computedTier = maxTier(computedTier, "high");
          reasons.push(`High-risk path touched (${rule.label}): ${file.path}`);
          break;
        }
      }

      const addedLines = file.rawPatch
        .split("\n")
        .filter((line) => line.startsWith("+") && !line.startsWith("+++ "))
        .join("\n");

      for (const rule of HIGH_RISK_CONTENT_PATTERNS) {
        if (rule.pattern.test(addedLines)) {
          computedTier = maxTier(computedTier, "high");
          reasons.push(`High-risk pattern detected (${rule.label}) in ${file.path}`);
        }
      }
    }

    if (reasons.length === 0) {
      reasons.push(`Small, low-risk diff (${totalChangedLines} changed lines across ${files.length} file(s))`);
    }
  }

  const finalTier = modeOverride ? MODE_TO_TIER[modeOverride] : computedTier;
  if (modeOverride) {
    reasons.push(`Risk tier overridden via --mode=${modeOverride}`);
  }

  return {
    tier: finalTier,
    computedTier,
    overriddenByMode: Boolean(modeOverride),
    recommendedVoterCount: finalTier === "low" ? 1 : 3,
    runAllFiveHunters: finalTier !== "low",
    reasons,
  };
}
