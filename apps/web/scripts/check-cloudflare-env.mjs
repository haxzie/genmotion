/**
 * Refuses a Cloudflare production build that would ship local URLs.
 *
 * `NEXT_PUBLIC_*` values are inlined into the client bundle when the build
 * runs, so a wrong one is not a setting anybody can change afterwards — it is
 * compiled into the deployed site. The monorepo keeps a single root `.env`
 * that `next.config.ts` loads, and that file holds the *local* stack
 * (`NEXT_PUBLIC_API_URL=http://localhost:4001`). A production build run on a
 * developer's machine therefore picks up localhost and ships a site whose
 * sign-in, dashboard, templates and share pages all talk to a machine nobody
 * else can reach.
 *
 * Node's env-file loading never overrides a variable that is already set, so
 * passing the real value on the command line wins:
 *
 *   NEXT_PUBLIC_API_URL=https://api.genmotion.dev pnpm build:cf
 */
const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:|\/|$)/i;

/** Baked into the bundle, so each one has to be right before the build starts. */
const required = [
  {
    name: "NEXT_PUBLIC_API_URL",
    // No default in code worth shipping: `src/lib/server-session.ts` and the
    // browser client both fall back to http://localhost:4001.
    hint: "https://api.genmotion.dev",
    mustBeSet: true,
  },
  {
    name: "NEXT_PUBLIC_SITE_URL",
    // Defaults to https://genmotion.dev in src/lib/marketing/site.ts, so an
    // unset value is correct; a local one is not.
    hint: "https://genmotion.dev",
    mustBeSet: false,
  },
];

const problems = [];
for (const { name, hint, mustBeSet } of required) {
  const value = process.env[name];
  if (!value) {
    if (mustBeSet) problems.push(`${name} is not set — set it to ${hint}`);
    continue;
  }
  if (LOCAL.test(value)) {
    problems.push(`${name} points at the local stack (${value}) — set it to ${hint}`);
  }
}

if (problems.length) {
  console.error("\nRefusing to build the Cloudflare bundle:\n");
  for (const p of problems) console.error(`  • ${p}`);
  console.error(
    "\nThese values are compiled into the client bundle, so they cannot be\n" +
      "corrected after the deploy. Pass them on the command line:\n\n" +
      "  NEXT_PUBLIC_API_URL=https://api.genmotion.dev pnpm build:cf\n",
  );
  process.exit(1);
}

console.log("Cloudflare build environment looks right:");
for (const { name } of required) {
  console.log(`  ${name}=${process.env[name] ?? "(unset — using the in-code production default)"}`);
}
