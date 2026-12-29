import type { ParsedFileDiff } from "../git/diff.js";
import type { FrontendSurface, FrontendSurfaceCategory } from "../types.js";

const DOCS_ONLY_PATTERN = /\.(md|mdx|txt|rst)$/i;

const STYLE_PATH_PATTERN = /\.(css|scss|sass|less|styl|pcss)$/i;

const MARKUP_TEMPLATE_PATH_PATTERN =
  /\.(html|htm|jsx|tsx|vue|svelte|astro|erb|twig|hbs|handlebars|ejs|njk|pug|liquid|mustache|jinja2?|j2)$/i;

const UI_TEST_PATH_PATTERN =
  /((^|\/)(playwright|cypress|e2e|browser-tests?|ui-tests?)\/.*\.(spec|test)\.[a-z0-9]+$|\.(e2e|journey|browser)\.(spec|test)\.[a-z0-9]+$)/i;

const STYLE_CONTENT_PATTERN =
  /<style\b|@(media|container|keyframes|supports)\b|\bstyle\s*=\s*["'][^"']*:/i;

const MARKUP_CONTENT_PATTERN =
  /<(div|section|main|header|footer|nav|article|aside|form|button|input|select|textarea|table|ul|ol|li|a|img|svg|link)\b[^>]*(\bclass\s*=|\brel\s*=\s*["']stylesheet["']|\bhref\s*=|\bsrc\s*=|\baria-[a-z-]+\s*=|\brole\s*=)/i;

const CLIENT_SCRIPT_CONTENT_PATTERN =
  /\b(document\.(querySelector|querySelectorAll|getElementById|createElement|body|documentElement|fonts)|window\.(matchMedia|innerWidth|innerHeight|getComputedStyle|ResizeObserver|IntersectionObserver)|\.classList\.|\bgetBoundingClientRect\s*\()/i;

const CATEGORY_ORDER: FrontendSurfaceCategory[] = [
  "styles",
  "markup-templates",
  "client-scripts",
  "ui-tests",
];

function extractAddedLines(rawPatch: string): string {
  if (!rawPatch) {
    return "";
  }
  return rawPatch
    .split("\n")
    .filter((line) => line.startsWith("+") && !line.startsWith("+++ "))
    .map((line) => line.slice(1))
    .join("\n");
}

/**
 * Deterministically detects whether a diff touches frontend/UI surfaces using
 * both file paths/extensions and diff patch content (for embedded styles,
 * markup, or browser DOM APIs inside general-purpose files).
 */
export function detectFrontendSurface(files: ParsedFileDiff[]): FrontendSurface {
  const categorySet = new Set<FrontendSurfaceCategory>();
  const matchedFiles: string[] = [];

  for (const file of files) {
    if (DOCS_ONLY_PATTERN.test(file.path)) {
      continue;
    }

    const fileCategories = new Set<FrontendSurfaceCategory>();

    // Layer 1: File path / extension signals
    if (STYLE_PATH_PATTERN.test(file.path)) {
      fileCategories.add("styles");
    }
    if (MARKUP_TEMPLATE_PATH_PATTERN.test(file.path)) {
      fileCategories.add("markup-templates");
    }
    if (UI_TEST_PATH_PATTERN.test(file.path)) {
      fileCategories.add("ui-tests");
    }

    // Layer 2: Diff content signals for general-purpose / server-side files
    const added = extractAddedLines(file.rawPatch);
    if (added) {
      if (STYLE_CONTENT_PATTERN.test(added)) {
        fileCategories.add("styles");
      }
      if (MARKUP_CONTENT_PATTERN.test(added)) {
        fileCategories.add("markup-templates");
      }
      if (CLIENT_SCRIPT_CONTENT_PATTERN.test(added)) {
        fileCategories.add("client-scripts");
      }
    }

    if (fileCategories.size > 0) {
      matchedFiles.push(file.path);
      for (const category of fileCategories) {
        categorySet.add(category);
      }
    }
  }

  const categories = CATEGORY_ORDER.filter((c) => categorySet.has(c));

  return {
    hasFrontendChanges: matchedFiles.length > 0,
    categories,
    files: matchedFiles,
  };
}
