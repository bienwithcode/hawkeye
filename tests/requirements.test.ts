import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  extractAdfText,
  filterNoiseComments,
  loadPrSource,
  loadReviewContext,
  loadTicketSource,
  type CommandRunner,
} from "../extensions/hawkeye/context/requirements.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("extractAdfText", () => {
  it("flattens Atlassian Document Format JSON into plain text", () => {
    const adf = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Support promo codes at checkout." }],
        },
        {
          type: "paragraph",
          content: [{ type: "text", text: "Cap discount at 30%." }],
        },
      ],
    };
    expect(extractAdfText(adf)).toBe("Support promo codes at checkout.\nCap discount at 30%.");
  });
});

describe("filterNoiseComments", () => {
  it("sorts chronologically and drops bot and trivial comments", () => {
    const { kept, filteredCount } = filterNoiseComments([
      {
        id: "2",
        author: "PM",
        createdAt: "2026-12-21T10:00:00Z",
        body: "Actually, let's descope stacking multiple promo codes for v1.",
      },
      {
        id: "1",
        author: "dependabot[bot]",
        createdAt: "2026-12-20T08:00:00Z",
        body: "Automated update",
      },
      {
        id: "3",
        author: "Dev",
        createdAt: "2026-12-21T10:05:00Z",
        body: "+1",
      },
      {
        id: "0",
        author: "TechLead",
        createdAt: "2026-12-20T09:00:00Z",
        body: "Please enforce server-side validation on coupon expiry.",
      },
    ]);

    expect(filteredCount).toBe(2);
    expect(kept.map((c) => c.id)).toEqual(["0", "2"]);
  });
});

describe("loadTicketSource & loadPrSource", () => {
  it("loads Jira ticket with chronological comments via jira CLI", async () => {
    const runner: CommandRunner = async (cmd, args) => {
      expect(cmd).toBe("jira");
      expect(args).toEqual(["issue", "view", "PAY-42", "--raw"]);
      return {
        stdout: JSON.stringify({
          key: "PAY-42",
          fields: {
            summary: "Add coupon support",
            description: {
              type: "doc",
              content: [{ type: "paragraph", content: [{ type: "text", text: "Allow coupon codes." }] }],
            },
            comment: {
              comments: [
                {
                  id: "c2",
                  author: { displayName: "Alice PM" },
                  created: "2026-12-21T12:00:00Z",
                  body: "Drop multi-coupon stacking in v1.",
                },
                {
                  id: "c1",
                  author: { displayName: "jira-automation" },
                  created: "2026-12-20T12:00:00Z",
                  body: "Status changed to In Progress",
                },
              ],
            },
          },
        }),
        stderr: "",
      };
    };

    const ticket = await loadTicketSource("PAY-42", process.cwd(), runner);
    expect(ticket.source).toBe("jira");
    expect(ticket.ref).toBe("PAY-42");
    expect(ticket.description).toBe("Allow coupon codes.");
    expect(ticket.comments).toHaveLength(1);
    expect(ticket.comments[0].author).toBe("Alice PM");
    expect(ticket.filteredNoiseCommentCount).toBe(1);
  });

  it("loads GitHub issue and PR via gh CLI", async () => {
    const runner: CommandRunner = async (cmd, args) => {
      expect(cmd).toBe("gh");
      if (args[0] === "issue") {
        return {
          stdout: JSON.stringify({
            number: 88,
            title: "Fix retry loop",
            body: "Retries must back off exponentially.",
            comments: [
              { id: "1", author: { login: "lead" }, createdAt: "2026-12-20T00:00:00Z", body: "Max 3 retries." },
            ],
          }),
          stderr: "",
        };
      }
      return {
        stdout: JSON.stringify({
          number: 99,
          title: "Implement exponential backoff",
          body: "Implements #88. Out of scope: jitter.",
          baseRefName: "main",
          headRefName: "fix/retry",
          files: [{ path: "src/retry.ts" }],
        }),
        stderr: "",
      };
    };

    const bundle = await loadReviewContext(
      { cwd: process.cwd(), ticket: "#88", pr: "99" },
      runner
    );
    expect(bundle.ticket?.source).toBe("github-issue");
    expect(bundle.hasComments).toBe(true);
    expect(bundle.pr?.source).toBe("github-pr");
    expect(bundle.pr?.files).toEqual(["src/retry.ts"]);
  });

  it("loads local markdown files for ticket and PR", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hawkeye-ctx-"));
    tempDirs.push(dir);
    writeFileSync(join(dir, "spec.md"), "# Checkout Spec\n\nValidate expiry.", "utf8");
    writeFileSync(join(dir, "pr.md"), "# PR Summary\n\nAdded validation.", "utf8");

    const ticket = await loadTicketSource("spec.md", dir);
    const pr = await loadPrSource("pr.md", dir);

    expect(ticket.source).toBe("file");
    expect(ticket.title).toBe("Checkout Spec");
    expect(pr.source).toBe("file");
    expect(pr.title).toBe("PR Summary");
  });
});
