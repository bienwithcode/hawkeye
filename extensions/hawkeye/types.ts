import { Type, type Static } from "typebox";

export const ReviewAxisSchema = Type.Union([
  Type.Literal("design"),
  Type.Literal("correctness"),
  Type.Literal("readability"),
  Type.Literal("security-performance"),
  Type.Literal("tests"),
  Type.Literal("scope-compliance"),
  Type.Literal("frontend-ui"),
]);
export type ReviewAxis = Static<typeof ReviewAxisSchema>;

export const FrontendSurfaceCategorySchema = Type.Union([
  Type.Literal("styles"),
  Type.Literal("markup-templates"),
  Type.Literal("client-scripts"),
  Type.Literal("ui-tests"),
]);
export type FrontendSurfaceCategory = Static<typeof FrontendSurfaceCategorySchema>;

export const FrontendSurfaceSchema = Type.Object({
  hasFrontendChanges: Type.Boolean(),
  categories: Type.Array(FrontendSurfaceCategorySchema),
  files: Type.Array(Type.String()),
});
export type FrontendSurface = Static<typeof FrontendSurfaceSchema>;

export const FrontendBaselineSchema = Type.Object({
  uiStack: Type.Array(Type.String()),
  discoveredBreakpoints: Type.Array(Type.String()),
  cascadingStylesheets: Type.Array(Type.String()),
  uiTestHarness: Type.Optional(Type.String()),
});
export type FrontendBaseline = Static<typeof FrontendBaselineSchema>;

export const ScopeIssueTypeSchema = Type.Union([
  Type.Literal("missing-scope"),
  Type.Literal("spec-drift"),
  Type.Literal("scope-creep"),
  Type.Literal("pr-description-mismatch"),
]);
export type ScopeIssueType = Static<typeof ScopeIssueTypeSchema>;

export const AcCoverageStatusSchema = Type.Union([
  Type.Literal("covered"),
  Type.Literal("partial"),
  Type.Literal("missing"),
  Type.Literal("drifted"),
  Type.Literal("deferred-explicit"),
]);
export type AcCoverageStatus = Static<typeof AcCoverageStatusSchema>;

export const SeveritySchema = Type.Union([
  Type.Literal("critical"),
  Type.Literal("high"),
  Type.Literal("medium"),
  Type.Literal("low"),
]);
export type Severity = Static<typeof SeveritySchema>;

export const FindingOriginSchema = Type.Union([
  Type.Literal("new"),
  Type.Literal("legacy-boundary"),
  Type.Literal("pre-existing"),
]);
export type FindingOrigin = Static<typeof FindingOriginSchema>;

export const RepoHealthSchema = Type.Union([
  Type.Literal("clean"),
  Type.Literal("mixed"),
  Type.Literal("legacy-degraded"),
]);
export type RepoHealth = Static<typeof RepoHealthSchema>;

export const RiskTierSchema = Type.Union([
  Type.Literal("low"),
  Type.Literal("medium"),
  Type.Literal("high"),
]);
export type RiskTier = Static<typeof RiskTierSchema>;

export const ReviewModeSchema = Type.Union([
  Type.Literal("fast"),
  Type.Literal("standard"),
  Type.Literal("thorough"),
]);
export type ReviewMode = Static<typeof ReviewModeSchema>;

export const AcceptanceCriterionSchema = Type.Object({
  id: Type.String({ minLength: 1 }),
  summary: Type.String({ minLength: 1 }),
  source: Type.Union([
    Type.Literal("ticket-description"),
    Type.Literal("ticket-comment"),
    Type.Literal("spec"),
    Type.Literal("intent"),
  ]),
  sourceRef: Type.Optional(Type.String()),
  amendedBy: Type.Optional(Type.String()),
});
export type AcceptanceCriterion = Static<typeof AcceptanceCriterionSchema>;

export const DescopedItemSchema = Type.Object({
  summary: Type.String({ minLength: 1 }),
  sourceRef: Type.String({ minLength: 1 }),
});
export type DescopedItem = Static<typeof DescopedItemSchema>;

export const UnresolvedDiscussionSchema = Type.Object({
  topic: Type.String({ minLength: 1 }),
  sourceRefs: Type.Array(Type.String()),
});
export type UnresolvedDiscussion = Static<typeof UnresolvedDiscussionSchema>;

export const RequirementContextSchema = Type.Object({
  ticketRef: Type.Optional(Type.String()),
  ticketTitle: Type.Optional(Type.String()),
  acceptanceCriteria: Type.Array(AcceptanceCriterionSchema),
  descopedInComments: Type.Array(DescopedItemSchema),
  unresolvedDiscussions: Type.Array(UnresolvedDiscussionSchema),
  prDescription: Type.Optional(Type.String()),
  explicitlyDeferred: Type.Array(Type.String()),
  intent: Type.Optional(Type.String()),
});
export type RequirementContext = Static<typeof RequirementContextSchema>;

export const RequirementCoverageEntrySchema = Type.Object({
  acId: Type.String({ minLength: 1 }),
  summary: Type.String({ minLength: 1 }),
  status: AcCoverageStatusSchema,
  evidence: Type.Optional(Type.String()),
});
export type RequirementCoverageEntry = Static<typeof RequirementCoverageEntrySchema>;

export const ScopeHunkMappingSchema = Type.Object({
  file: Type.String({ minLength: 1 }),
  startLine: Type.Integer({ minimum: 1 }),
  endLine: Type.Integer({ minimum: 1 }),
  relatedAcIds: Type.Array(Type.String()),
  status: Type.Union([
    Type.Literal("in-scope"),
    Type.Literal("scope-creep"),
    Type.Literal("major-spec-drift"),
  ]),
});
export type ScopeHunkMapping = Static<typeof ScopeHunkMappingSchema>;

export const ScopeMapSchema = Type.Object({
  coverage: Type.Array(RequirementCoverageEntrySchema),
  hunks: Type.Array(ScopeHunkMappingSchema),
  failFastRecommended: Type.Boolean(),
  failFastReason: Type.Optional(Type.String()),
});
export type ScopeMap = Static<typeof ScopeMapSchema>;

export const RepoProbeSchema = Type.Object({
  languages: Type.Array(Type.String()),
  frameworks: Type.Array(Type.String()),
  testRunner: Type.Optional(Type.String()),
  repoHealth: RepoHealthSchema,
  architectureSummary: Type.String({ minLength: 1 }),
  knownLegacyConstraints: Type.Array(Type.String()),
  frontendBaseline: Type.Optional(FrontendBaselineSchema),
});
export type RepoProbe = Static<typeof RepoProbeSchema>;

export const CandidateFindingSchema = Type.Object({
  id: Type.String({ minLength: 1 }),
  axis: ReviewAxisSchema,
  hunterModel: Type.Optional(Type.String()),
  file: Type.Optional(Type.String()),
  startLine: Type.Optional(Type.Integer({ minimum: 1 })),
  endLine: Type.Optional(Type.Integer({ minimum: 1 })),
  severity: SeveritySchema,
  origin: FindingOriginSchema,
  scopeIssueType: Type.Optional(ScopeIssueTypeSchema),
  relatedAcIds: Type.Optional(Type.Array(Type.String())),
  title: Type.String({ minLength: 1 }),
  evidence: Type.String({ minLength: 1 }),
  impact: Type.String({ minLength: 1 }),
  suggestedFix: Type.String({ minLength: 1 }),
});
export type CandidateFinding = Static<typeof CandidateFindingSchema>;

export const FindingLocationSchema = Type.Object({
  file: Type.String({ minLength: 1 }),
  startLine: Type.Optional(Type.Integer({ minimum: 1 })),
  endLine: Type.Optional(Type.Integer({ minimum: 1 })),
});
export type FindingLocation = Static<typeof FindingLocationSchema>;

export const DeduplicatedFindingSchema = Type.Intersect([
  CandidateFindingSchema,
  Type.Object({
    mergedFromIds: Type.Array(Type.String()),
    hunterAxes: Type.Array(ReviewAxisSchema),
    hunterModels: Type.Array(Type.String()),
    // Extra locations of the same root issue merged in from other files.
    additionalLocations: Type.Optional(Type.Array(FindingLocationSchema)),
    // Deterministic hint for voters: earlier findings that probably share this root cause.
    possibleDuplicateOf: Type.Optional(Type.Array(Type.String())),
  }),
]);
export type DeduplicatedFinding = Static<typeof DeduplicatedFindingSchema>;

export const VoteBallotSchema = Type.Object({
  findingId: Type.String({ minLength: 1 }),
  voterId: Type.String({ minLength: 1 }),
  voterModel: Type.Optional(Type.String()),
  verdict: Type.Union([
    Type.Literal("keep"),
    Type.Literal("downgrade"),
    Type.Literal("reject"),
  ]),
  adjustedSeverity: Type.Optional(SeveritySchema),
  adjustedOrigin: Type.Optional(FindingOriginSchema),
  verifiedInCode: Type.Boolean(),
  antiMimicryFlag: Type.Boolean(),
  duplicateOf: Type.Optional(Type.String({ minLength: 1 })),
  rationale: Type.String({ minLength: 1 }),
});
export type VoteBallot = Static<typeof VoteBallotSchema>;

export const ResolvedFindingSchema = Type.Object({
  finding: DeduplicatedFindingSchema,
  finalSeverity: SeveritySchema,
  finalOrigin: FindingOriginSchema,
  keepVotes: Type.Integer({ minimum: 0 }),
  downgradeVotes: Type.Integer({ minimum: 0 }),
  rejectVotes: Type.Integer({ minimum: 0 }),
  totalVotes: Type.Integer({ minimum: 0 }),
  antiMimicryVotes: Type.Integer({ minimum: 0 }),
  needsHumanVerification: Type.Boolean(),
  voterRationales: Type.Array(Type.String()),
  ballots: Type.Array(VoteBallotSchema),
  missingVoterIds: Type.Array(Type.String()),
});
export type ResolvedFinding = Static<typeof ResolvedFindingSchema>;

export const RejectionReasonSchema = Type.Union([
  Type.Literal("quorum"),
  Type.Literal("anti-mimicry"),
  Type.Literal("duplicate"),
]);
export type RejectionReason = Static<typeof RejectionReasonSchema>;

export const RejectedFindingSchema = Type.Object({
  finding: DeduplicatedFindingSchema,
  reason: RejectionReasonSchema,
  duplicateOf: Type.Optional(Type.String()),
  supportVotes: Type.Integer({ minimum: 0 }),
  totalVotes: Type.Integer({ minimum: 0 }),
  ballots: Type.Array(VoteBallotSchema),
  missingVoterIds: Type.Array(Type.String()),
});
export type RejectedFinding = Static<typeof RejectedFindingSchema>;

export const VoterSummarySchema = Type.Object({
  voterId: Type.String({ minLength: 1 }),
  voterModel: Type.Optional(Type.String()),
  keep: Type.Integer({ minimum: 0 }),
  downgrade: Type.Integer({ minimum: 0 }),
  reject: Type.Integer({ minimum: 0 }),
  missing: Type.Integer({ minimum: 0 }),
});
export type VoterSummary = Static<typeof VoterSummarySchema>;

export const FinalReviewReportSchema = Type.Object({
  riskTier: RiskTierSchema,
  repoHealth: RepoHealthSchema,
  intent: Type.Optional(Type.String()),
  requirementCoverage: Type.Optional(Type.Array(RequirementCoverageEntrySchema)),
  blocking: Type.Array(ResolvedFindingSchema),
  important: Type.Array(ResolvedFindingSchema),
  minor: Type.Array(ResolvedFindingSchema),
  legacyBoundary: Type.Array(ResolvedFindingSchema),
  preExisting: Type.Array(ResolvedFindingSchema),
  rejected: Type.Array(RejectedFindingSchema),
  voters: Type.Array(VoterSummarySchema),
  warnings: Type.Array(Type.String()),
  stats: Type.Object({
    candidateCount: Type.Integer({ minimum: 0 }),
    deduplicatedCount: Type.Integer({ minimum: 0 }),
    survivedCount: Type.Integer({ minimum: 0 }),
    rejectedCount: Type.Integer({ minimum: 0 }),
    antiMimicryRejectedCount: Type.Integer({ minimum: 0 }),
    duplicateRejectedCount: Type.Integer({ minimum: 0 }),
    missingBallotCount: Type.Integer({ minimum: 0 }),
    orphanBallotCount: Type.Integer({ minimum: 0 }),
    duplicateBallotCount: Type.Integer({ minimum: 0 }),
  }),
});
export type FinalReviewReport = Static<typeof FinalReviewReportSchema>;
