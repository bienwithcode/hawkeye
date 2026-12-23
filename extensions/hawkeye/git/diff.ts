import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  header: string;
}

export type DiffFileStatus = "added" | "modified" | "deleted" | "renamed";

export interface ParsedFileDiff {
  path: string;
  oldPath?: string;
  status: DiffFileStatus;
  isBinary: boolean;
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
  rawPatch: string;
}

export interface DiffOptions {
  cwd: string;
  staged?: boolean;
  base?: string;
  range?: string;
  extraIgnorePatterns?: RegExp[];
}

export interface ExtractedDiff {
  files: ParsedFileDiff[];
  skippedFiles: string[];
  rawDiff: string;
  totalAdditions: number;
  totalDeletions: number;
  diffCommandArgs: string[];
}

const DEFAULT_IGNORE_PATTERNS: RegExp[] = [
  /(^|\/)package-lock\.json$/,
  /(^|\/)yarn\.lock$/,
  /(^|\/)pnpm-lock\.yaml$/,
  /(^|\/)bun\.lockb?$/,
  /(^|\/)Cargo\.lock$/,
  /(^|\/)poetry\.lock$/,
  /(^|\/)Gemfile\.lock$/,
  /(^|\/)composer\.lock$/,
  /(^|\/)go\.sum$/,
  /\.min\.(js|css)$/,
  /\.map$/,
  /(^|\/)(dist|build|coverage|\.next|\.nuxt|out)\//,
  /\.snap$/,
  /\.generated\.\w+$/,
];

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

export function parseUnifiedDiff(rawDiff: string): ParsedFileDiff[] {
  if (!rawDiff.trim()) {
    return [];
  }

  const chunks = rawDiff.split(/(?=^diff --git )/m).filter((c) => c.startsWith("diff --git "));
  const parsed: ParsedFileDiff[] = [];

  for (const chunk of chunks) {
    const lines = chunk.split("\n");
    const headerLine = lines[0] ?? "";
    const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(headerLine);
    if (!match) {
      continue;
    }

    const oldPath = match[1];
    const newPath = match[2];

    let status: DiffFileStatus = "modified";
    let isBinary = false;
    let additions = 0;
    let deletions = 0;
    const hunks: DiffHunk[] = [];

    for (const line of lines.slice(1)) {
      if (line.startsWith("new file mode ")) {
        status = "added";
      } else if (line.startsWith("deleted file mode ")) {
        status = "deleted";
      } else if (line.startsWith("rename from ") || line.startsWith("rename to ")) {
        status = "renamed";
      } else if (line.startsWith("Binary files ") || line === "GIT binary patch") {
        isBinary = true;
      } else if (line.startsWith("@@ ")) {
        const hunkMatch = HUNK_HEADER_RE.exec(line);
        if (hunkMatch) {
          hunks.push({
            oldStart: Number(hunkMatch[1]),
            oldLines: hunkMatch[2] !== undefined ? Number(hunkMatch[2]) : 1,
            newStart: Number(hunkMatch[3]),
            newLines: hunkMatch[4] !== undefined ? Number(hunkMatch[4]) : 1,
            header: hunkMatch[5]?.trim() ?? "",
          });
        }
      } else if (line.startsWith("+") && !line.startsWith("+++ ")) {
        additions += 1;
      } else if (line.startsWith("-") && !line.startsWith("--- ")) {
        deletions += 1;
      }
    }

    parsed.push({
      path: status === "deleted" ? oldPath : newPath,
      oldPath: status === "renamed" ? oldPath : undefined,
      status,
      isBinary,
      additions,
      deletions,
      hunks,
      rawPatch: chunk.trimEnd(),
    });
  }

  return parsed;
}

export function shouldIgnoreFile(
  filePath: string,
  extraIgnorePatterns: RegExp[] = []
): boolean {
  const allPatterns = [...DEFAULT_IGNORE_PATTERNS, ...extraIgnorePatterns];
  return allPatterns.some((pattern) => pattern.test(filePath));
}

export function filterDiffFiles(
  files: ParsedFileDiff[],
  extraIgnorePatterns: RegExp[] = []
): { included: ParsedFileDiff[]; skipped: string[] } {
  const included: ParsedFileDiff[] = [];
  const skipped: string[] = [];

  for (const file of files) {
    if (file.isBinary || shouldIgnoreFile(file.path, extraIgnorePatterns)) {
      skipped.push(file.path);
    } else {
      included.push(file);
    }
  }

  return { included, skipped };
}

export function buildGitDiffArgs(options: Pick<DiffOptions, "staged" | "base" | "range">): string[] {
  const baseArgs = ["diff", "--unified=3", "--no-color"];

  if (options.range) {
    return [...baseArgs, options.range];
  }
  if (options.base) {
    return [...baseArgs, `${options.base}...HEAD`];
  }
  if (options.staged) {
    return [...baseArgs, "--cached"];
  }
  return [...baseArgs, "HEAD"];
}

export async function extractGitDiff(options: DiffOptions): Promise<ExtractedDiff> {
  const args = buildGitDiffArgs(options);
  let stdout = "";

  try {
    const result = await execFileAsync("git", args, {
      cwd: options.cwd,
      maxBuffer: 20 * 1024 * 1024,
    });
    stdout = result.stdout;
  } catch (error) {
    // Fallback when repository has no HEAD commit yet and user requested working-tree diff
    if (!options.staged && !options.base && !options.range) {
      const fallbackArgs = ["diff", "--unified=3", "--no-color"];
      const result = await execFileAsync("git", fallbackArgs, {
        cwd: options.cwd,
        maxBuffer: 20 * 1024 * 1024,
      });
      stdout = result.stdout;
    } else {
      throw error;
    }
  }

  const parsed = parseUnifiedDiff(stdout);
  const { included, skipped } = filterDiffFiles(parsed, options.extraIgnorePatterns);

  const totalAdditions = included.reduce((sum, f) => sum + f.additions, 0);
  const totalDeletions = included.reduce((sum, f) => sum + f.deletions, 0);
  const filteredRawDiff = included.map((f) => f.rawPatch).join("\n");

  return {
    files: included,
    skippedFiles: skipped,
    rawDiff: filteredRawDiff,
    totalAdditions,
    totalDeletions,
    diffCommandArgs: args,
  };
}

export interface RepoInfo {
  root?: string;
  headSha?: string;
  branch?: string;
}

async function gitOutput(cwd: string, args: string[]): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync("git", args, { cwd });
    const value = stdout.trim();
    return value || undefined;
  } catch {
    return undefined;
  }
}

/** Best-effort repository identity for run logs; never throws. */
export async function readRepoInfo(cwd: string): Promise<RepoInfo> {
  const [root, headSha, branch] = await Promise.all([
    gitOutput(cwd, ["rev-parse", "--show-toplevel"]),
    gitOutput(cwd, ["rev-parse", "HEAD"]),
    gitOutput(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]),
  ]);
  return { root, headSha, branch };
}
