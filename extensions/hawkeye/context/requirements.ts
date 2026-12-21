import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type CommandRunner = (
  command: string,
  args: string[],
  cwd: string
) => Promise<{ stdout: string; stderr: string }>;

const defaultRunner: CommandRunner = async (command, args, cwd) => {
  const result = await execFileAsync(command, args, {
    cwd,
    maxBuffer: 10 * 1024 * 1024,
  });
  return { stdout: result.stdout, stderr: result.stderr };
};

export interface TicketComment {
  id: string;
  author: string;
  createdAt: string;
  body: string;
}

export interface RawTicketData {
  source: "jira" | "github-issue" | "file";
  ref: string;
  title: string;
  description: string;
  comments: TicketComment[];
  filteredNoiseCommentCount: number;
}

export interface RawPrData {
  source: "github-pr" | "file";
  ref: string;
  title: string;
  description: string;
  baseRef?: string;
  headRef?: string;
  files?: string[];
}

export interface LoadedContextBundle {
  ticket?: RawTicketData;
  pr?: RawPrData;
  intent?: string;
  hasComments: boolean;
}

const JIRA_KEY_RE = /^[A-Z][A-Z0-9_]+-\d+$/;
const JIRA_URL_KEY_RE = /\/browse\/([A-Z][A-Z0-9_]+-\d+)/;
const GH_ISSUE_URL_RE = /^https?:\/\/github\.com\/[^/]+\/[^/]+\/issues\/(\d+)/;
const GH_PR_URL_RE = /^https?:\/\/github\.com\/[^/]+\/[^/]+\/pull\/(\d+)/;
const GH_REF_RE = /^(?:#|gh:)(\d+)$/;

const BOT_AUTHOR_RE = /(\[bot\]|github-actions|dependabot|renovate|jira-automation|automation for jira|jenkins|circleci|codecov)/i;
const TRIVIAL_COMMENT_RE = /^(\+1|👍|👎|lgtm|ack|bump|thanks!?|thank you!?|ok|okay|done|noted|\s)*$/i;

export function extractAdfText(node: unknown): string {
  if (typeof node === "string") {
    return node;
  }
  if (!node || typeof node !== "object") {
    return "";
  }
  const obj = node as Record<string, unknown>;
  if (obj.type === "text" && typeof obj.text === "string") {
    return obj.text;
  }
  if (obj.type === "hardBreak") {
    return "\n";
  }
  if (Array.isArray(obj.content)) {
    const parts = obj.content.map((child) => extractAdfText(child)).filter(Boolean);
    const separator =
      obj.type === "paragraph" || obj.type === "listItem" || obj.type === "heading"
        ? ""
        : "\n";
    return parts.join(separator);
  }
  return "";
}

export function filterNoiseComments(comments: TicketComment[]): {
  kept: TicketComment[];
  filteredCount: number;
} {
  const sorted = [...comments].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const kept: TicketComment[] = [];
  let filteredCount = 0;

  for (const comment of sorted) {
    const trimmed = comment.body.trim();
    if (!trimmed || BOT_AUTHOR_RE.test(comment.author) || TRIVIAL_COMMENT_RE.test(trimmed)) {
      filteredCount += 1;
      continue;
    }
    kept.push({ ...comment, body: trimmed });
  }

  return { kept, filteredCount };
}

function parseJiraRawJson(rawJson: string, ref: string): RawTicketData {
  const data = JSON.parse(rawJson) as {
    key?: string;
    fields?: {
      summary?: string;
      description?: unknown;
      comment?: {
        comments?: Array<{
          id?: string;
          author?: { displayName?: string; name?: string };
          created?: string;
          body?: unknown;
        }>;
      };
    };
  };

  const fields = data.fields ?? {};
  const title = fields.summary ?? ref;
  const description = extractAdfText(fields.description).trim();

  const rawComments: TicketComment[] = (fields.comment?.comments ?? []).map((c, idx) => ({
    id: c.id ?? `comment-${idx + 1}`,
    author: c.author?.displayName ?? c.author?.name ?? "unknown",
    createdAt: c.created ?? "",
    body: extractAdfText(c.body),
  }));

  const { kept, filteredCount } = filterNoiseComments(rawComments);

  return {
    source: "jira",
    ref: data.key ?? ref,
    title,
    description,
    comments: kept,
    filteredNoiseCommentCount: filteredCount,
  };
}

function parseGhIssueJson(rawJson: string, ref: string): RawTicketData {
  const data = JSON.parse(rawJson) as {
    number?: number;
    title?: string;
    body?: string;
    comments?: Array<{
      id?: string;
      author?: { login?: string };
      createdAt?: string;
      body?: string;
    }>;
  };

  const rawComments: TicketComment[] = (data.comments ?? []).map((c, idx) => ({
    id: c.id ?? `comment-${idx + 1}`,
    author: c.author?.login ?? "unknown",
    createdAt: c.createdAt ?? "",
    body: c.body ?? "",
  }));

  const { kept, filteredCount } = filterNoiseComments(rawComments);

  return {
    source: "github-issue",
    ref: data.number !== undefined ? `#${data.number}` : ref,
    title: data.title ?? ref,
    description: (data.body ?? "").trim(),
    comments: kept,
    filteredNoiseCommentCount: filteredCount,
  };
}

function parseGhPrJson(rawJson: string, ref: string): RawPrData {
  const data = JSON.parse(rawJson) as {
    number?: number;
    title?: string;
    body?: string;
    baseRefName?: string;
    headRefName?: string;
    files?: Array<{ path?: string }>;
  };

  return {
    source: "github-pr",
    ref: data.number !== undefined ? `#${data.number}` : ref,
    title: data.title ?? ref,
    description: (data.body ?? "").trim(),
    baseRef: data.baseRefName,
    headRef: data.headRefName,
    files: (data.files ?? []).map((f) => f.path).filter((p): p is string => Boolean(p)),
  };
}

export async function loadTicketSource(
  ticketRef: string,
  cwd: string,
  runner: CommandRunner = defaultRunner
): Promise<RawTicketData> {
  const candidatePath = resolve(cwd, ticketRef);
  if (existsSync(candidatePath)) {
    const content = (await readFile(candidatePath, "utf8")).trim();
    const firstHeading = /^#\s+(.+)$/m.exec(content)?.[1]?.trim();
    return {
      source: "file",
      ref: ticketRef,
      title: firstHeading ?? ticketRef,
      description: content,
      comments: [],
      filteredNoiseCommentCount: 0,
    };
  }

  const jiraKey = JIRA_KEY_RE.test(ticketRef)
    ? ticketRef
    : JIRA_URL_KEY_RE.exec(ticketRef)?.[1];

  if (jiraKey) {
    try {
      const { stdout } = await runner("jira", ["issue", "view", jiraKey, "--raw"], cwd);
      return parseJiraRawJson(stdout, jiraKey);
    } catch (error) {
      throw new Error(
        `Failed to load Jira ticket '${jiraKey}' via jira CLI (ensure jira-cli is installed and initialized): ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
  }

  const ghIssueRef = GH_ISSUE_URL_RE.test(ticketRef)
    ? ticketRef
    : GH_REF_RE.exec(ticketRef)?.[1];

  if (ghIssueRef) {
    try {
      const { stdout } = await runner(
        "gh",
        ["issue", "view", ghIssueRef, "--json", "number,title,body,comments"],
        cwd
      );
      return parseGhIssueJson(stdout, ticketRef);
    } catch (error) {
      throw new Error(
        `Failed to load GitHub issue '${ticketRef}' via gh CLI (ensure gh is installed and authenticated): ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
  }

  throw new Error(
    `Unsupported ticket reference '${ticketRef}'. Expected a local file path, Jira key/URL (e.g. PROJ-123), or GitHub issue (#123 / URL).`
  );
}

export async function loadPrSource(
  prRef: string,
  cwd: string,
  runner: CommandRunner = defaultRunner
): Promise<RawPrData> {
  const candidatePath = resolve(cwd, prRef);
  if (existsSync(candidatePath)) {
    const content = (await readFile(candidatePath, "utf8")).trim();
    const firstHeading = /^#\s+(.+)$/m.exec(content)?.[1]?.trim();
    return {
      source: "file",
      ref: prRef,
      title: firstHeading ?? prRef,
      description: content,
    };
  }

  const normalizedPrRef = GH_PR_URL_RE.test(prRef)
    ? prRef
    : prRef.replace(/^#/, "");

  try {
    const { stdout } = await runner(
      "gh",
      ["pr", "view", normalizedPrRef, "--json", "number,title,body,baseRefName,headRefName,files"],
      cwd
    );
    return parseGhPrJson(stdout, prRef);
  } catch (error) {
    throw new Error(
      `Failed to load PR '${prRef}' via gh CLI (ensure gh is installed and authenticated): ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }
}

export async function loadReviewContext(
  options: {
    cwd: string;
    ticket?: string;
    pr?: string;
    intent?: string;
  },
  runner: CommandRunner = defaultRunner
): Promise<LoadedContextBundle> {
  const [ticket, pr] = await Promise.all([
    options.ticket ? loadTicketSource(options.ticket, options.cwd, runner) : Promise.resolve(undefined),
    options.pr ? loadPrSource(options.pr, options.cwd, runner) : Promise.resolve(undefined),
  ]);

  return {
    ticket,
    pr,
    intent: options.intent?.trim() || undefined,
    hasComments: (ticket?.comments.length ?? 0) > 0,
  };
}
