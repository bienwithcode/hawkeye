import type {
  DeduplicatedFinding,
  FinalReviewReport,
  FindingOrigin,
  RepoHealth,
  RequirementCoverageEntry,
  ResolvedFinding,
  RiskTier,
  Severity,
  VoteBallot,
} from "../types.js";

export interface TallyInput {
  findings: DeduplicatedFinding[];
  ballots: VoteBallot[];
  candidateCount: number;
  riskTier: RiskTier;
  repoHealth: RepoHealth;
  intent?: string;
  requirementCoverage?: RequirementCoverageEntry[];
}

const SEVERITY_ORDER: Severity[] = ["low", "medium", "high", "critical"];

function quorumThreshold(totalVotes: number): number {
  if (totalVotes <= 1) {
    return 1;
  }
  return Math.ceil(totalVotes / 2);
}

function reconcileSeverity(
  original: Severity,
  supportingBallots: VoteBallot[]
): Severity {
  const downgraded = supportingBallots
    .filter((b) => b.verdict === "downgrade" && b.adjustedSeverity)
    .map((b) => b.adjustedSeverity as Severity);

  if (downgraded.length === 0) {
    return original;
  }

  // Apply downgrade when at least half of supporting voters requested a lower severity
  if (downgraded.length >= Math.ceil(supportingBallots.length / 2)) {
    const lowestIdx = Math.min(
      ...downgraded.map((sev) => SEVERITY_ORDER.indexOf(sev))
    );
    return SEVERITY_ORDER[lowestIdx] ?? original;
  }

  return original;
}

function reconcileOrigin(
  original: FindingOrigin,
  supportingBallots: VoteBallot[]
): FindingOrigin {
  const adjusted = supportingBallots
    .map((b) => b.adjustedOrigin)
    .filter((o): o is FindingOrigin => Boolean(o));

  if (adjusted.length === 0) {
    return original;
  }

  if (adjusted.length >= Math.ceil(supportingBallots.length / 2)) {
    // Prefer the most frequent adjusted origin
    const counts = new Map<FindingOrigin, number>();
    for (const origin of adjusted) {
      counts.set(origin, (counts.get(origin) ?? 0) + 1);
    }
    let best: FindingOrigin = original;
    let bestCount = -1;
    for (const [origin, count] of counts.entries()) {
      if (count > bestCount) {
        best = origin;
        bestCount = count;
      }
    }
    return best;
  }

  return original;
}

export function tallyVotes(input: TallyInput): FinalReviewReport {
  const ballotsByFinding = new Map<string, VoteBallot[]>();
  for (const ballot of input.ballots) {
    const list = ballotsByFinding.get(ballot.findingId) ?? [];
    list.push(ballot);
    ballotsByFinding.set(ballot.findingId, list);
  }

  const blocking: ResolvedFinding[] = [];
  const important: ResolvedFinding[] = [];
  const minor: ResolvedFinding[] = [];
  const legacyBoundary: ResolvedFinding[] = [];
  const preExisting: ResolvedFinding[] = [];

  let rejectedCount = 0;
  let antiMimicryRejectedCount = 0;
  let duplicateRejectedCount = 0;

  for (const finding of input.findings) {
    const ballots = ballotsByFinding.get(finding.id) ?? [];
    const totalVotes = ballots.length;

    const keepVotes = ballots.filter((b) => b.verdict === "keep").length;
    const downgradeVotes = ballots.filter((b) => b.verdict === "downgrade").length;
    const rejectVotes = ballots.filter((b) => b.verdict === "reject").length;
    const antiMimicryVotes = ballots.filter((b) => b.antiMimicryFlag).length;
    const duplicateVotes = ballots.filter(
      (b) => b.verdict === "reject" && Boolean(b.duplicateOf)
    ).length;

    // Hard anti-mimicry veto
    if (totalVotes > 0 && antiMimicryVotes >= quorumThreshold(totalVotes)) {
      rejectedCount += 1;
      antiMimicryRejectedCount += 1;
      continue;
    }

    // Cross-file / cross-axis duplicate suppression by voters
    if (totalVotes > 0 && duplicateVotes >= quorumThreshold(totalVotes)) {
      rejectedCount += 1;
      duplicateRejectedCount += 1;
      continue;
    }

    const verifiedSupport = ballots.filter(
      (b) => b.verdict !== "reject" && b.verifiedInCode
    );
    const supportCount = verifiedSupport.length;
    const requiredQuorum = quorumThreshold(totalVotes);

    const isHighRiskSecurity =
      finding.axis === "security-performance" &&
      (finding.severity === "critical" || finding.severity === "high");

    const passedStandardQuorum = totalVotes > 0 && supportCount >= requiredQuorum;
    const passedSecurityEscalation =
      isHighRiskSecurity && totalVotes > 0 && supportCount >= 1 && !passedStandardQuorum;

    if (!passedStandardQuorum && !passedSecurityEscalation) {
      rejectedCount += 1;
      continue;
    }

    const finalSeverity = reconcileSeverity(finding.severity, verifiedSupport);
    const finalOrigin = reconcileOrigin(finding.origin, verifiedSupport);

    const resolved: ResolvedFinding = {
      finding,
      finalSeverity,
      finalOrigin,
      keepVotes,
      downgradeVotes,
      rejectVotes,
      totalVotes,
      antiMimicryVotes,
      needsHumanVerification: passedSecurityEscalation,
      voterRationales: ballots.map(
        (b) => `[${b.voterId}:${b.verdict}] ${b.rationale}`
      ),
    };

    if (finalOrigin === "pre-existing") {
      preExisting.push(resolved);
    } else if (finalOrigin === "legacy-boundary") {
      legacyBoundary.push(resolved);
    } else if (finalSeverity === "critical" || finalSeverity === "high") {
      blocking.push(resolved);
    } else if (finalSeverity === "medium") {
      important.push(resolved);
    } else {
      minor.push(resolved);
    }
  }

  const survivedCount =
    blocking.length +
    important.length +
    minor.length +
    legacyBoundary.length +
    preExisting.length;

  return {
    riskTier: input.riskTier,
    repoHealth: input.repoHealth,
    intent: input.intent,
    requirementCoverage: input.requirementCoverage,
    blocking,
    important,
    minor,
    legacyBoundary,
    preExisting,
    stats: {
      candidateCount: input.candidateCount,
      deduplicatedCount: input.findings.length,
      survivedCount,
      rejectedCount,
      antiMimicryRejectedCount,
      duplicateRejectedCount,
    },
  };
}
