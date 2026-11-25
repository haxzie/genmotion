/**
 * Turns `content/` into a TypeScript module.
 *
 * The Markdown under `content/` used to be read with `node:fs` at the moment a
 * page rendered. That works on a server with a disk; it does not work on
 * Cloudflare Workers, where `process.cwd()` is `/` and there is no filesystem
 * at all — the docs pages answered 500 and every glossary, blog and answer
 * page 404'd, because a `readdirSync` that throws or a directory that is not
 * there both read as "no such page".
 *
 * Reading the files once, at build time, is also simply the right shape: the
 * content is fixed when the build runs, so nothing is gained by going to disk
 * per request. Run from `predev`/`prebuild`/`pretypecheck`, so the generated
 * module is never stale and never has to be committed.
 */
import { readdirSync, readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const webDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const contentDir = join(webDir, "content");
const out = join(webDir, "src", "lib", "content-files.generated.ts");

/** Every `content/<dir>/` whose Markdown a loader reads, newest build wins. */
const groups = existsSync(contentDir)
  ? readdirSync(contentDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort()
  : [];

const lines = [
  "// GENERATED FILE — do not edit.",
  "// Written by scripts/build-content-manifest.mjs from apps/web/content/.",
  "//",
  "// One entry per Markdown file: `{ <directory>: { <slug>: <raw file> } }`.",
  "// Bundling the content is what lets the site render on Cloudflare Workers,",
  "// which have no filesystem — see the script for the whole story.",
  "",
  "export const CONTENT_FILES: Record<string, Record<string, string>> = {",
];

let fileCount = 0;
for (const group of groups) {
  const dir = join(contentDir, group);
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .sort();
  if (!files.length) continue;
  lines.push(`  ${JSON.stringify(group)}: {`);
  for (const file of files) {
    const slug = file.replace(/\.md$/, "");
    const raw = readFileSync(join(dir, file), "utf8");
    lines.push(`    ${JSON.stringify(slug)}: ${JSON.stringify(raw)},`);
    fileCount += 1;
  }
  lines.push("  },");
}

lines.push("};", "");

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, lines.join("\n"), "utf8");
console.log(
  `Wrote content manifest → ${out} (${groups.length} directories, ${fileCount} files)`,
);
