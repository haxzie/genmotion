import { bindings, defineConfig, defineWorker } from "cf/config";
import { createWorkersResponseStoreSelfContainedConfig } from "@vinext/cloudflare/cache/config";

const cache = await createWorkersResponseStoreSelfContainedConfig({
  worker: "genmotion-web",
  bucket: "genmotion-web-response-store-cache-bodies",
});

export default defineConfig({
  worker: defineWorker({
    ...cache,
    name: "genmotion-web",
    entrypoint: "vinext/server/fetch-handler",
    compatibilityDate: "2026-11-25",
    // The apex serves the site. Cloudflare owns the DNS record for a custom
    // domain, so the record this replaced — a DNS-only CNAME to
    // `*.vercel-dns-017.com` — had to be deleted before the first deploy with
    // this set. The zone is already on Cloudflare nameservers, so no registrar
    // change was involved. `api.` (Coolify) and `assets.` (R2) are untouched.
    domains: ["genmotion.dev"],
    assets: {
      htmlHandling: "none",
      notFoundHandling: "none",
      runWorkerFirst: ["/*", "!/_next/static/*", "!/*/_next/static/*"],
    },
    env: {
      ...cache.env,
      ASSETS: bindings.assets(),
      // GITHUB_TOKEN, YOUTUBE_API_KEY and PRODUCTHUNT_TOKEN are deliberately
      // NOT declared here. The free video generators under /tools read them at
      // request time, in apps/web rather than the product API, because their
      // endpoints are public and unauthenticated (see AGENTS.md) — and each
      // one only raises an upstream rate limit, so an absent token degrades a
      // single tool. `bindings.secret()` makes an unset value a hard deploy
      // failure instead, which would hold the whole site hostage to a
      // generator's API key. They are set on the Worker out of band:
      //
      //   cf workers secrets update --worker genmotion-web \
      //     --type secret_text --name GITHUB_TOKEN
    },
  }),
});
