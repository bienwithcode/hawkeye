import type {
  CandidateFinding,
  DeduplicatedFinding,
  FindingOrigin,
  ReviewAxis,
  Severity,
} from "../types.js";

const SEVERITY_RANK: Record<Severity, number> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3,
};

const ORIGIN_PRIORITY: Record<FindingOrigin, number> = {
  "pre-existing": 0,
  "legacy-boundary": 1,
  new: 2,
};

const LINE_PROXIMITY_TOLERANCE = 3;

function tokenize(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length > 2)
  );
}

function jaccardSimilarity(a: string, b: string): number {
  const setA = tokenize(a);
  const setB = tokenize(b);
  if (setA.size === 0 || setB.size === 0) {
    return 0;
  }
  let intersection = 0;
  for (const token of setA) {
    if (setB.has(token)) {
      intersection += 1;
    }
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function rangesOverlapOrNear(
  aStart?: number,
  aEnd?: number,
  bStart?: number,
  bEnd?: number
): boolean {
  if (aStart === undefined || bStart === undefined) {
    return aStart === undefined && bStart === undefined;
  }
  const normAEnd = aEnd ?? aStart;
  const normBEnd = bEnd ?? bStart;
  return (
    aStart <= normBEnd + LINE_PROXIMITY_TOLERANCE &&
    bStart <= normAEnd + LINE_PROXIMITY_TOLERANCE
  );
}

function arraysOverlap(a?: string[], b?: string[]): boolean {
  if (!a?.length || !b?.length) {
    return false;
  }
  const setA = new Set(a);
  return b.some((item) => setA.has(item));
}

function shouldMerge(existing: DeduplicatedFinding, candidate: CandidateFinding): boolean {
  // Scope-compliance findings on matching issue type & AC IDs merge even without file/line
  if (
    existing.axis === "scope-compliance" &&
    candidate.axis === "scope-compliance" &&
    existing.scopeIssueType &&
    existing.scopeIssueType === candidate.scopeIssueType &&
    arraysOverlap(existing.relatedAcIds, candidate.relatedAcIds)
  ) {
    return true;
  }

  if (existing.file !== candidate.file) {
    return false;
  }

  if (!rangesOverlapOrNear(existing.startLine, existing.endLine, candidate.startLine, candidate.endLine)) {
    return false;
  }

  const similarity = jaccardSimilarity(existing.title, candidate.title);
  if (existing.axis === candidate.axis) {
    return similarity >= 0.3;
  }

  return similarity >= 0.45;
}

function mergeStringsUnique(primary: string, secondary: string): string {
  const normA = primary.trim();
  const normB = secondary.trim();
  if (!normB || normA.includes(normB)) {
    return normA;
  }
  if (normB.includes(normA)) {
    return normB;
  }
  return `${normA} | ${normB}`;
}

export function normalizeFindingPath(
  file: string | undefined,
  touchedFiles: string[] = []
): string | undefined {
  if (!file) {
    return undefined;
  }
  const cleaned = file.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (touchedFiles.length === 0) {
    return cleaned;
  }
  if (touchedFiles.includes(cleaned)) {
    return cleaned;
  }
  // Match when a hunter prefixed a parent directory (e.g. projects/repo/src/a.ts vs src/a.ts)
  const suffixMatch = touchedFiles.find(
    (tf) => cleaned.endsWith(`/${tf}`) || tf.endsWith(`/${cleaned}`)
  );
  return suffixMatch ?? cleaned;
}

export function deduplicateFindings(
  candidates: CandidateFinding[],
  touchedFiles: string[] = []
): DeduplicatedFinding[] {
  const groups: DeduplicatedFinding[] = [];

  for (const raw of candidates) {
    const startLine =
      raw.startLine !== undefined && raw.endLine !== undefined
        ? Math.min(raw.startLine, raw.endLine)
        : raw.startLine;
    const endLine =
      raw.startLine !== undefined && raw.endLine !== undefined
        ? Math.max(raw.startLine, raw.endLine)
        : raw.endLine ?? raw.startLine;

    const normalized: CandidateFinding = {
      ...raw,
      file: normalizeFindingPath(raw.file, touchedFiles),
      startLine,
      endLine,
    };

    const match = groups.find((group) => shouldMerge(group, normalized));
    if (!match) {
      groups.push({
        ...normalized,
        mergedFromIds: [normalized.id],
        hunterAxes: [normalized.axis],
        hunterModels: normalized.hunterModel ? [normalized.hunterModel] : [],
      });
      continue;
    }

    match.mergedFromIds.push(normalized.id);
    if (!match.hunterAxes.includes(normalized.axis)) {
      match.hunterAxes.push(normalized.axis);
    }
    if (normalized.hunterModel && !match.hunterModels.includes(normalized.hunterModel)) {
      match.hunterModels.push(normalized.hunterModel);
    }

    if (SEVERITY_RANK[normalized.severity] > SEVERITY_RANK[match.severity]) {
      match.severity = normalized.severity;
    }
    if (ORIGIN_PRIORITY[normalized.origin] > ORIGIN_PRIORITY[match.origin]) {
      match.origin = normalized.origin;
    }

    if (match.startLine !== undefined && normalized.startLine !== undefined) {
      match.startLine = Math.min(match.startLine, normalized.startLine);
    }
    if (match.endLine !== undefined && normalized.endLine !== undefined) {
      match.endLine = Math.max(match.endLine, normalized.endLine);
    }

    if (normalized.relatedAcIds?.length) {
      const acSet = new Set([...(match.relatedAcIds ?? []), ...normalized.relatedAcIds]);
      match.relatedAcIds = [...acSet];
    }

    match.evidence = mergeStringsUnique(match.evidence, normalized.evidence);
    match.impact = mergeStringsUnique(match.impact, normalized.impact);
  }

  return groups.map((group, index) => ({
    ...group,
    id: `F-${index + 1}`,
    hunterAxes: group.hunterAxes as ReviewAxis[],
  }));
}
