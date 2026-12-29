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

// Shared identifiers needed before two cross-referencing findings are flagged as possible duplicates.
const HINT_MIN_SHARED_IDENTIFIERS = 2;

const IDENTIFIER_STOPWORDS = new Set([
  "this", "self", "true", "false", "null", "undefined", "none", "return", "function", "const",
  "class", "public", "private", "protected", "static", "string", "number", "boolean", "bool",
  "void", "async", "await", "import", "export", "default", "else", "then", "with", "from",
  "javascript", "typescript", "typeerror", "github",
]);

interface CodeLocation {
  file: string;
  startLine?: number;
  endLine?: number;
}

// `path/to/file.ext:12`, `file.ext:12-20`, `file.ext:12,30-31`
const LOCATION_REF_RE = /([A-Za-z0-9_.\-/]*[A-Za-z0-9_\-]\.[A-Za-z0-9]{1,6}):(\d+(?:-\d+)?(?:\s*,\s*\d+(?:-\d+)?)*)/g;
const PATH_LIKE_RE = /[A-Za-z0-9_.\-]*\/[A-Za-z0-9_.\-/]*|[A-Za-z0-9_\-]+\.[A-Za-z]{1,5}\b/g;
const TOKEN_RE = /[$#]?[A-Za-z_][A-Za-z0-9_]*/g;
const BACKTICK_RE = /`([^`]+)`/g;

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

function findingText(finding: CandidateFinding): string {
  return `${finding.title}\n${finding.evidence}`;
}

function locationsOf(finding: DeduplicatedFinding | CandidateFinding): CodeLocation[] {
  const locations: CodeLocation[] = [];
  if (finding.file) {
    locations.push({ file: finding.file, startLine: finding.startLine, endLine: finding.endLine });
  }
  if ("additionalLocations" in finding && finding.additionalLocations) {
    locations.push(...finding.additionalLocations);
  }
  return locations;
}

/** Extracts `file:line` references cited in free text. */
export function extractLocationRefs(text: string): CodeLocation[] {
  const refs: CodeLocation[] = [];
  for (const match of text.matchAll(LOCATION_REF_RE)) {
    const file = match[1].replace(/^\.\//, "");
    for (const part of match[2].split(",")) {
      const [start, end] = part.trim().split("-").map(Number);
      refs.push({ file, startLine: start, endLine: end ?? start });
    }
  }
  return refs;
}

/**
 * Extracts distinctive code identifiers (camelCase, PascalCase compounds, snake_case,
 * `$variables`, `#dom-ids`, and backticked names) used to anchor findings to the same symbol.
 */
export function extractIdentifiers(text: string): Set<string> {
  const identifiers = new Set<string>();
  const add = (raw: string) => {
    const token = raw.replace(/^[$#]/, "").toLowerCase();
    if (token.length >= 4 && !IDENTIFIER_STOPWORDS.has(token)) {
      identifiers.add(token);
    }
  };

  const withoutPaths = (value: string) => value.replace(LOCATION_REF_RE, " ").replace(PATH_LIKE_RE, " ");

  for (const match of text.matchAll(BACKTICK_RE)) {
    for (const token of withoutPaths(match[1]).match(TOKEN_RE) ?? []) {
      add(token);
    }
  }
  for (const token of withoutPaths(text).match(TOKEN_RE) ?? []) {
    const isVariable = token.startsWith("$") || token.startsWith("#");
    const isCompound = /[a-z][A-Z]/.test(token) || /[A-Za-z0-9]_[A-Za-z0-9]/.test(token);
    if (isVariable || isCompound) {
      add(token);
    }
  }
  return identifiers;
}

function pathsMatch(a: string, b: string): boolean {
  return a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
}

function locationsOverlap(a: CodeLocation, b: CodeLocation): boolean {
  if (!pathsMatch(a.file, b.file)) {
    return false;
  }
  if (a.startLine === undefined || b.startLine === undefined) {
    return false;
  }
  return rangesOverlapOrNear(a.startLine, a.endLine, b.startLine, b.endLine);
}

function citesAny(text: string, targets: CodeLocation[]): boolean {
  const refs = extractLocationRefs(text);
  return refs.some((ref) => targets.some((target) => locationsOverlap(ref, target)));
}

function sharedIdentifierCount(a: string, b: string): number {
  const idsA = extractIdentifiers(a);
  let count = 0;
  for (const id of extractIdentifiers(b)) {
    if (idsA.has(id)) {
      count += 1;
    }
  }
  return count;
}

// Cross-location merging only compares findings of the same kind: a runtime defect is never the
// same root issue as a structural smell near it, nor as the missing test that would cover it.
const AXIS_FAMILY: Record<ReviewAxis, string> = {
  correctness: "defect",
  "security-performance": "defect",
  "frontend-ui": "defect",
  design: "structure",
  readability: "structure",
  tests: "tests",
  "scope-compliance": "scope",
};

function axesComparable(a: ReviewAxis, b: ReviewAxis): boolean {
  return AXIS_FAMILY[a] === AXIS_FAMILY[b];
}

function anyLocationsOverlap(a: CodeLocation[], b: CodeLocation[]): boolean {
  return a.some((la) => b.some((lb) => locationsOverlap(la, lb)));
}

/**
 * Two findings at different locations describe one root issue when each one's evidence
 * cites the other's location and both name the same code symbol.
 */
function isMutualCrossReference(existing: DeduplicatedFinding, candidate: CandidateFinding): boolean {
  const existingLocations = locationsOf(existing);
  const candidateLocations = locationsOf(candidate);
  if (existingLocations.length === 0 || candidateLocations.length === 0) {
    return false;
  }
  // Same-place findings are handled by the title-similarity rule; citing your own lines proves nothing.
  if (anyLocationsOverlap(existingLocations, candidateLocations)) {
    return false;
  }
  if (!axesComparable(existing.axis, candidate.axis)) {
    return false;
  }
  return (
    citesAny(findingText(candidate), existingLocations) &&
    citesAny(findingText(existing), candidateLocations) &&
    sharedIdentifierCount(findingText(existing), findingText(candidate)) >= 1
  );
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

  if (isMutualCrossReference(existing, candidate)) {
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

    if (normalized.file && normalized.file !== match.file) {
      const extra = match.additionalLocations ?? [];
      const known = [...locationsOf(match)];
      if (!known.some((loc) => loc.file === normalized.file && loc.startLine === normalized.startLine)) {
        extra.push({ file: normalized.file, startLine: normalized.startLine, endLine: normalized.endLine });
      }
      match.additionalLocations = extra;
    } else {
      if (match.startLine !== undefined && normalized.startLine !== undefined) {
        match.startLine = Math.min(match.startLine, normalized.startLine);
      }
      if (match.endLine !== undefined && normalized.endLine !== undefined) {
        match.endLine = Math.max(match.endLine, normalized.endLine);
      }
    }

    if (normalized.relatedAcIds?.length) {
      const acSet = new Set([...(match.relatedAcIds ?? []), ...normalized.relatedAcIds]);
      match.relatedAcIds = [...acSet];
    }

    match.evidence = mergeStringsUnique(match.evidence, normalized.evidence);
    match.impact = mergeStringsUnique(match.impact, normalized.impact);
  }

  const finalized = groups.map((group, index) => ({
    ...group,
    id: `F-${index + 1}`,
    hunterAxes: group.hunterAxes as ReviewAxis[],
  }));
  annotatePossibleDuplicates(finalized);
  return finalized;
}

/**
 * Flags (without merging) later findings that cite an earlier finding's location, or are
 * cited by it, and share several code identifiers. Voters confirm or dismiss via `duplicateOf`.
 */
function annotatePossibleDuplicates(findings: DeduplicatedFinding[]): void {
  for (let j = 1; j < findings.length; j += 1) {
    const later = findings[j];
    const laterLocations = locationsOf(later);
    const hints: string[] = [];
    for (let i = 0; i < j; i += 1) {
      const earlier = findings[i];
      const earlierLocations = locationsOf(earlier);
      if (laterLocations.length === 0 || earlierLocations.length === 0) {
        continue;
      }
      if (!axesComparable(earlier.axis, later.axis) || anyLocationsOverlap(earlierLocations, laterLocations)) {
        continue;
      }
      const crossReferenced =
        citesAny(findingText(later), earlierLocations) || citesAny(findingText(earlier), laterLocations);
      if (
        crossReferenced &&
        sharedIdentifierCount(findingText(earlier), findingText(later)) >= HINT_MIN_SHARED_IDENTIFIERS
      ) {
        hints.push(earlier.id);
      }
    }
    if (hints.length > 0) {
      later.possibleDuplicateOf = hints;
    }
  }
}
