/**
 * Drops the route types `next build` leaves in `.next/types/`.
 *
 * Both builds write their generated route types into that one directory:
 * `next build` writes `routes.d.ts` plus a `validator.ts` that imports from it,
 * and `vite build` (vinext) overwrites `routes.d.ts` with its own. Whichever
 * ran second wins, and `tsc` then reports four phantom errors about missing
 * exports from `./routes.js` — a stale file from the other build, not a real
 * type error. tsconfig includes `.next/types`, so the cure is to clear Next's
 * copy before a vinext build regenerates its own.
 */
import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const typesDir = join(dirname(fileURLToPath(import.meta.url)), "..", ".next", "types");
for (const file of ["validator.ts", "routes.d.ts"]) {
  rmSync(join(typesDir, file), { force: true });
}
