import { describe, expect, it } from "vitest";
import {
  buildGitDiffArgs,
  filterDiffFiles,
  parseUnifiedDiff,
  shouldIgnoreFile,
} from "../extensions/hawkeye/git/diff.js";

const SAMPLE_DIFF = `diff --git a/src/service.ts b/src/service.ts
index 1234567..89abcdef 100644
--- a/src/service.ts
+++ b/src/service.ts
@@ -10,4 +10,6 @@ export function calculateTotal(items: number[]) {
   if (!items.length) {
     return 0;
   }
-  return items.reduce((a, b) => a + b, 0);
+  const sum = items.reduce((a, b) => a + b, 0);
+  return Math.max(0, sum);
 }
diff --git a/package-lock.json b/package-lock.json
index 1111111..2222222 100644
--- a/package-lock.json
+++ b/package-lock.json
@@ -1,2 +1,2 @@
-  "version": "1.0.0"
+  "version": "1.0.1"
diff --git a/assets/logo.png b/assets/logo.png
new file mode 100644
index 0000000..9999999
Binary files /dev/null and b/assets/logo.png differ
diff --git a/src/old-name.ts b/src/new-name.ts
similarity index 90%
rename from src/old-name.ts
rename to src/new-name.ts
@@ -1,2 +1,2 @@
-export const a = 1;
+export const a = 2;
`;

describe("parseUnifiedDiff", () => {
  it("parses modified, binary, and renamed files with accurate hunk and line counts", () => {
    const files = parseUnifiedDiff(SAMPLE_DIFF);
    expect(files).toHaveLength(4);

    const service = files[0];
    expect(service.path).toBe("src/service.ts");
    expect(service.status).toBe("modified");
    expect(service.additions).toBe(2);
    expect(service.deletions).toBe(1);
    expect(service.hunks).toEqual([
      {
        oldStart: 10,
        oldLines: 4,
        newStart: 10,
        newLines: 6,
        header: "export function calculateTotal(items: number[]) {",
      },
    ]);

    const binary = files[2];
    expect(binary.path).toBe("assets/logo.png");
    expect(binary.status).toBe("added");
    expect(binary.isBinary).toBe(true);

    const renamed = files[3];
    expect(renamed.status).toBe("renamed");
    expect(renamed.oldPath).toBe("src/old-name.ts");
    expect(renamed.path).toBe("src/new-name.ts");
  });

  it("returns empty array for empty diff", () => {
    expect(parseUnifiedDiff("")).toEqual([]);
    expect(parseUnifiedDiff("   \n  ")).toEqual([]);
  });
});

describe("filterDiffFiles", () => {
  it("excludes lockfiles, binaries, and generated bundles", () => {
    const files = parseUnifiedDiff(SAMPLE_DIFF);
    const { included, skipped } = filterDiffFiles(files);

    expect(included.map((f) => f.path)).toEqual(["src/service.ts", "src/new-name.ts"]);
    expect(skipped).toEqual(["package-lock.json", "assets/logo.png"]);
  });

  it("supports custom ignore patterns", () => {
    expect(shouldIgnoreFile("dist/bundle.js")).toBe(true);
    expect(shouldIgnoreFile("vendor/app.min.js")).toBe(true);
    expect(shouldIgnoreFile("src/custom.pb.ts", [/\.pb\.ts$/])).toBe(true);
    expect(shouldIgnoreFile("src/index.ts")).toBe(false);
  });
});

describe("buildGitDiffArgs", () => {
  it("builds correct git diff arguments for each mode", () => {
    expect(buildGitDiffArgs({})).toEqual(["diff", "--unified=3", "--no-color", "HEAD"]);
    expect(buildGitDiffArgs({ staged: true })).toEqual([
      "diff",
      "--unified=3",
      "--no-color",
      "--cached",
    ]);
    expect(buildGitDiffArgs({ base: "main" })).toEqual([
      "diff",
      "--unified=3",
      "--no-color",
      "main...HEAD",
    ]);
    expect(buildGitDiffArgs({ range: "HEAD~3..HEAD" })).toEqual([
      "diff",
      "--unified=3",
      "--no-color",
      "HEAD~3..HEAD",
    ]);
  });
});
