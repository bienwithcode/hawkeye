import type {
  DeduplicatedFinding,
  FinalReviewReport,
  FindingOrigin,
  RepoHealth,
  RejectedFinding,
  RequirementCoverageEntry,
  ResolvedFinding,
  RiskTier,
  Severity,
  VoteBallot,
  VoterSummary,
} from "../types.js";

export interface TallyInput {
  findings: DeduplicatedFinding[];
  ballots: VoteBallot[];
  candidateCount: number;
  riskTier: RiskTier;
  repoHealth: RepoHealth;
  intent?: string;
  requirementCoverage?: RequirementCoverageEntry[];
  /**
   * Voter IDs that were spawned for this run. A voter that returns no ballot
   * for a finding is counted as a `reject` for that finding.
   */
  expectedVoterIds?: string[];
  /**
   * Number of voters spawned. When larger than the number of known voter IDs,
   * the unknown voters are recorded as `missing-voter-N` and count as rejects.
   */
  expectedVoterCount?: number;
}

// Below this many findings a 100% survival rate is not a meaningful signal.
const RUBBER_STAMP_MIN_FINDINGS = 5;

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

function resolveVoterPanel(input: TallyInput): string[] {
  const ids: string[] = [];
  const add = (id: string) => {
    if (!ids.includes(id)) {
      ids.push(id);
    }
  };
  for (const id of input.expectedVoterIds ?? []) {
    add(id);
  }
  for (const ballot of input.ballots) {
    add(ballot.voterId);
  }
  const expectedCount = input.expectedVoterCount ?? 0;
  for (let i = ids.length; i < expectedCount; i += 1) {
    add(`missing-voter-${i + 1}`);
  }
  return ids;
}

export function tallyVotes(input: TallyInput): FinalReviewReport {
  const findingIds = new Set(input.findings.map((f) => f.id));
  const voterIds = resolveVoterPanel(input);
  const panelSize = voterIds.length;
  const requiredQuorum = quorumThreshold(panelSize);

  // One ballot per (finding, voter): the first ballot wins, repeats are counted and ignored.
  const ballotsByFinding = new Map<string, Map<string, VoteBallot>>();
  let orphanBallotCount = 0;
  let duplicateBallotCount = 0;
  for (const ballot of input.ballots) {
    if (!findingIds.has(ballot.findingId)) {
      orphanBallotCount += 1;
      continue;
    }
    const byVoter = ballotsByFinding.get(ballot.findingId) ?? new Map<string, VoteBallot>();
    if (byVoter.has(ballot.voterId)) {
      duplicateBallotCount += 1;
      continue;
    }
    byVoter.set(ballot.voterId, ballot);
    ballotsByFinding.set(ballot.findingId, byVoter);
  }

  const voterModels = new Map<string, string>();
  for (const ballot of input.ballots) {
    if (ballot.voterModel && !voterModels.has(ballot.voterId)) {
      voterModels.set(ballot.voterId, ballot.voterModel);
    }
  }
  const voterStats = new Map<string, VoterSummary>(
    voterIds.map((id) => [
      id,
      { voterId: id, voterModel: voterModels.get(id), keep: 0, downgrade: 0, reject: 0, missing: 0 },
    ])
  );

  const blocking: ResolvedFinding[] = [];
  const important: ResolvedFinding[] = [];
  const minor: ResolvedFinding[] = [];
  const legacyBoundary: ResolvedFinding[] = [];
  const preExisting: ResolvedFinding[] = [];
  const rejected: RejectedFinding[] = [];

  let antiMimicryRejectedCount = 0;
  let duplicateRejectedCount = 0;
  let missingBallotCount = 0;
  let findingsWithMissingBallots = 0;
  let downgradeBallotCount = 0;

  for (const finding of input.findings) {
    const byVoter = ballotsByFinding.get(finding.id) ?? new Map<string, VoteBallot>();
    const ballots = [...byVoter.values()];
    const missingVoterIds = voterIds.filter((id) => !byVoter.has(id));

    missingBallotCount += missingVoterIds.length;
    if (missingVoterIds.length > 0) {
      findingsWithMissingBallots += 1;
    }
    for (const id of missingVoterIds) {
      voterStats.get(id)!.missing += 1;
    }
    for (const ballot of ballots) {
      voterStats.get(ballot.voterId)![ballot.verdict] += 1;
    }

    // Missing ballots count as rejects: the denominator is always the full panel.
    const totalVotes = panelSize;
    const keepVotes = ballots.filter((b) => b.verdict === "keep").length;
    const downgradeVotes = ballots.filter((b) => b.verdict === "downgrade").length;
    const rejectVotes = ballots.filter((b) => b.verdict === "reject").length + missingVoterIds.length;
    const antiMimicryVotes = ballots.filter((b) => b.antiMimicryFlag).length;
    const duplicateBallots = ballots.filter((b) => b.verdict === "reject" && Boolean(b.duplicateOf));
    downgradeBallotCount += downgradeVotes;

    const verifiedSupport = ballots.filter((b) => b.verdict !== "reject" && b.verifiedInCode);
    const supportCount = verifiedSupport.length;

    const reject = (reason: RejectedFinding["reason"], duplicateOf?: string) => {
      rejected.push({
        finding,
        reason,
        duplicateOf,
        supportVotes: supportCount,
        totalVotes,
        ballots,
        missingVoterIds,
      });
    };

    // Hard anti-mimicry veto
    if (panelSize > 0 && antiMimicryVotes >= requiredQuorum) {
      antiMimicryRejectedCount += 1;
      reject("anti-mimicry");
      continue;
    }

    // Cross-file / cross-axis duplicate suppression by voters
    if (panelSize > 0 && duplicateBallots.length >= requiredQuorum) {
      duplicateRejectedCount += 1;
      reject("duplicate", duplicateBallots[0]?.duplicateOf);
      continue;
    }

    const isHighRiskSecurity =
      finding.axis === "security-performance" &&
      (finding.severity === "critical" || finding.severity === "high");

    const passedStandardQuorum = panelSize > 0 && supportCount >= requiredQuorum;
    const passedSecurityEscalation =
      isHighRiskSecurity && panelSize > 0 && supportCount >= 1 && !passedStandardQuorum;

    if (!passedStandardQuorum && !passedSecurityEscalation) {
      reject("quorum");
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
      voterRationales: ballots.map((b) => `[${b.voterId}:${b.verdict}] ${b.rationale}`),
      ballots,
      missingVoterIds,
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
    blocking.length + important.length + minor.length + legacyBoundary.length + preExisting.length;
  const voters = [...voterStats.values()];

  const warnings = buildWarnings({
    panelSize,
    voters,
    findingCount: input.findings.length,
    survivedCount,
    downgradeBallotCount,
    missingBallotCount,
    findingsWithMissingBallots,
    orphanBallotCount,
    duplicateBallotCount,
  });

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
    rejected,
    voters,
    warnings,
    stats: {
      candidateCount: input.candidateCount,
      deduplicatedCount: input.findings.length,
      survivedCount,
      rejectedCount: rejected.length,
      antiMimicryRejectedCount,
      duplicateRejectedCount,
      missingBallotCount,
      orphanBallotCount,
      duplicateBallotCount,
    },
  };
}

interface WarningInput {
  panelSize: number;
  voters: VoterSummary[];
  findingCount: number;
  survivedCount: number;
  downgradeBallotCount: number;
  missingBallotCount: number;
  findingsWithMissingBallots: number;
  orphanBallotCount: number;
  duplicateBallotCount: number;
}

function buildWarnings(w: WarningInput): string[] {
  const warnings: string[] = [];

  if (w.findingCount > 0 && w.panelSize === 0) {
    warnings.push("No voter ballots were received; every finding was rejected for lack of quorum.");
  }
  if (w.missingBallotCount > 0) {
    const silent = w.voters.filter((v) => v.missing > 0).map((v) => `${v.voterId} (${v.missing})`);
    warnings.push(
      `${w.missingBallotCount} ballot(s) missing across ${w.findingsWithMissingBallots} finding(s) and were counted as reject. Voters with missing ballots: ${silent.join(", ")}.`
    );
  }
  if (w.orphanBallotCount > 0) {
    warnings.push(`${w.orphanBallotCount} ballot(s) referenced unknown finding IDs and were ignored.`);
  }
  if (w.duplicateBallotCount > 0) {
    warnings.push(
      `${w.duplicateBallotCount} repeated ballot(s) from the same voter for the same finding were ignored (first ballot kept).`
    );
  }

  const unrecorded = w.voters.filter((v) => !v.voterModel).map((v) => v.voterId);
  if (unrecorded.length > 0) {
    warnings.push(
      `Voter model not recorded for: ${unrecorded.join(", ")}. Cross-model diversity cannot be verified.`
    );
  }
  const distinctModels = new Set(w.voters.map((v) => v.voterModel).filter(Boolean));
  if (w.panelSize > 1 && unrecorded.length === 0 && distinctModels.size < w.panelSize) {
    warnings.push(
      `Voter panel spans only ${distinctModels.size} distinct model(s) for ${w.panelSize} voters; verification errors may be correlated.`
    );
  }

  if (
    w.findingCount >= RUBBER_STAMP_MIN_FINDINGS &&
    w.survivedCount === w.findingCount &&
    w.downgradeBallotCount === 0
  ) {
    warnings.push(
      `All ${w.findingCount} findings survived with no rejections or downgrades; voters may not be verifying adversarially. Inspect ballots in the run log.`
    );
  }

  return warnings;
}
