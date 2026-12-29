import { describe, expect, it } from "vitest";
import type { ParsedFileDiff } from "../extensions/hawkeye/git/diff.js";
import { detectFrontendSurface } from "../extensions/hawkeye/triage/frontend-surface.js";

function makeFile(overrides: Partial<ParsedFileDiff> = {}): ParsedFileDiff {
  return {
    path: "src/api/orders.ts",
    status: "modified",
    isBinary: false,
    additions: 10,
    deletions: 2,
    hunks: [],
    rawPatch: "+export function computeTotal(n: number) { return n * 2; }",
    ...overrides,
  };
}

describe("detectFrontendSurface", () => {
  it("returns false for pure backend and database changes", () => {
    const surface = detectFrontendSurface([
      makeFile({ path: "src/api/orders.ts" }),
      makeFile({
        path: "db/migrations/004_add_index.sql",
        rawPatch: "+CREATE INDEX idx_orders_created ON orders(created_at);",
      }),
    ]);

    expect(surface).toEqual({
      hasFrontendChanges: false,
      categories: [],
      files: [],
    });
  });

  it("ignores documentation files even when they mention CSS or HTML snippets", () => {
    const surface = detectFrontendSurface([
      makeFile({
        path: "docs/ui-guide.md",
        rawPatch: '+Use `<div class="card">` with `@media (max-width: 40rem)`.',
      }),
    ]);

    expect(surface.hasFrontendChanges).toBe(false);
  });

  it("detects stylesheet, component/template, and browser UI test paths", () => {
    const surface = detectFrontendSurface([
      makeFile({ path: "src/styles/card-grid.css", rawPatch: "+.card { display: grid; }" }),
      makeFile({ path: "src/components/FilterBar.tsx", rawPatch: "+export const FilterBar = () => <nav />;" }),
      makeFile({ path: "e2e/catalog.spec.ts", rawPatch: "+test('opens filter panel', async () => {});" }),
      makeFile({ path: "src/services/pricing.ts" }),
    ]);

    expect(surface.hasFrontendChanges).toBe(true);
    expect(surface.categories).toEqual(["styles", "markup-templates", "ui-tests"]);
    expect(surface.files).toEqual([
      "src/styles/card-grid.css",
      "src/components/FilterBar.tsx",
      "e2e/catalog.spec.ts",
    ]);
  });

  it("detects embedded styles, markup, or browser DOM APIs inside general-purpose files", () => {
    const surface = detectFrontendSurface([
      makeFile({
        path: "server/views/catalog_view.rb",
        rawPatch: [
          "@@ -10,2 +10,5 @@",
          "+<style>@media (max-width: 48rem) { .tile { width: 100%; } }</style>",
          '+<section class="catalog-grid"><button type="button" aria-label="Filter">Filter</button></section>',
        ].join("\n"),
      }),
      makeFile({
        path: "src/client/drawer.ts",
        rawPatch: "+const el = document.querySelector('.drawer');\n+el?.classList.toggle('open');",
      }),
    ]);

    expect(surface.hasFrontendChanges).toBe(true);
    expect(surface.categories).toEqual(["styles", "markup-templates", "client-scripts"]);
    expect(surface.files).toEqual(["server/views/catalog_view.rb", "src/client/drawer.ts"]);
  });
});
