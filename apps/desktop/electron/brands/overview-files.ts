import path from "node:path";
import fs from "node:fs/promises";
import { BRAND_DIRS } from "@genmotion/shared";

/**
 * Every file a project shares with its videos, folder-relative.
 *
 * Its own module because `overview.ts` imports `resolve.ts`, and the turn
 * resolver needs this list too.
 */
export async function listProjectFiles(dir: string): Promise<string[]> {
  const found = await Promise.all(
    BRAND_DIRS.map(async ({ dir: sub }) => {
      const entries = await fs.readdir(path.join(dir, sub), { withFileTypes: true }).catch(() => []);
      return entries
        .filter((e) => e.isFile() && !e.name.startsWith("."))
        .map((e) => `${sub}/${e.name}`)
        .sort();
    }),
  );
  return found.flat();
}
