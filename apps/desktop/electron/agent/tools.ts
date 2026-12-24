import path from "node:path";
import fs from "node:fs/promises";
import type { NativeImage } from "electron";
import { isInsideProject, saveAssetBytes } from "./asset-writer";
import { z } from "zod";
import { forkScene, readManifest, type ProjectEngine, type SceneFork } from "@genmotion/project";
import { validateSceneFile, validateThreeSceneFile } from "@genmotion/project/validate";
import { PAYWALL_STATUS, QUOTA_STATUS } from "@genmotion/shared";
import type { XResolvedPost } from "@genmotion/shared/x-video";
import { formatFinding } from "@genmotion/hyperframes";
import { cloudFetch, desktopAuth } from "../auth";
import {
  SCENE_BEATS,
  forkNextSteps,
  formatSceneHits,
  formatSceneReference,
  type SceneHit,
  type SceneReference,
} from "@genmotion/templates/scene-search";
import { captureCompositionFrame, captureFrameAndObjects } from "../export/capture";
import { resolveFrameTarget, SAMPLE_AT } from "../export/frame-target";
import { openCompositionWindow } from "../export/hyperframes-window";
import { browseAct, browseCapture, browseInspect, browsePage } from "../browse/report";
import type { ProjectSession } from "../project-session";
import { getSecrets, listConfigs } from "../mcp/store";
import type { AgentSdkModule } from "./load-sdk";

function text(body: string): ToolResult {
  return { text: body };
}

/**
 * A failed tool call. `isError` is what makes it a *failure* rather than a
 * success whose text happens to say "failed" — it reaches the chat as a
 * tool-output-error, so the card shows a warning instead of a green tick.
 */
function failure(body: string): ToolResult {
  return { text: body, isError: true };
}

/** The MCP content shape both transports hand back to their harness. */
export function toMcpContent(result: ToolResult) {
  return {
    content: [
      { type: "text" as const, text: result.text },
      ...(result.image
        ? [
            {
              type: "image" as const,
              data: result.image.base64,
              mimeType: result.image.mimeType,
            },
          ]
        : []),
    ],
    ...(result.isError ? { isError: true } : {}),
  };
}

/** What a tool call produced: text for the model, and whether it went wrong. */
export interface ToolResult {
  text: string;
  isError?: boolean;
  /**
   * A picture to put in front of the model alongside the text.
   *
   * The text still has to stand on its own: not every harness forwards image
   * content into the model's context, so anything it needs — a file path, a
   * frame number — belongs in `text` as well.
   */
  image?: { base64: string; mimeType: string };
}

/**
 * One tool, defined once.
 *
 * Claude Code takes these through the Agent SDK's in-process MCP server. Codex
 * can only reach an MCP server over a socket, so it gets the same list served
 * over loopback HTTP (`mcp-http.ts`). Both transports call the same `run`, so
 * a tool cannot behave differently depending on which harness is driving.
 */
export interface GenmotionTool {
  name: string;
  description: string;
  /** Zod shape: the SDK's `tool()` takes it as-is, and the JSON Schema derives from it. */
  shape: z.ZodRawShape;
  readOnly?: boolean;
  /**
   * `harness` is there for the one tool whose behaviour genuinely differs by
   * transport: `request_takeover` parks the call until the user answers, and
   * only Claude Code has a hook (`canUseTool`) that can hold a call open.
   */
  run(
    session: ProjectSession,
    args: Record<string, never>,
    context?: { harness: "claude" | "codex" },
  ): Promise<ToolResult>;
}

/**
 * The few things the filesystem can't express.
 *
 * Everything structural — writing scenes, editing the timeline, factoring out
 * components — is the harness's own file tools operating on the project folder.
 * What it can't do is compile a scene against the app's runtime and render it,
 * so that is what we hand over.
 */
/**
 * The header the user's GitHub plugin connection sends, if they made
 * one — our tool rides on the same key rather than asking for another.
 */
async function githubToken(): Promise<string | null> {
  const github = (await listConfigs()).find((c) => c.catalogId === "github" && c.enabled);
  if (!github) return null;
  const value = (await getSecrets(github.id)).headers?.Authorization;
  return value ?? null;
}

async function githubError(res: Response, repo: string): Promise<string> {
  if (res.status === 404) return `FAILED: ${repo} was not found (or the connected key can't see it).`;
  if (res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0") {
    return "FAILED: GitHub's rate limit is spent. Connect GitHub in Plugins, or wait an hour.";
  }
  if (res.status === 401) return "FAILED: GitHub rejected the connected key. Replace it in Plugins.";
  return `FAILED: GitHub answered ${res.status}.`;
}

export const GENMOTION_TOOLS: GenmotionTool[] = [
  {
    name: "validate_scene",
    description:
      "Compile and load a scene the way the editor does — for the React engine this also smoke-renders it; for the Three.js engine it cannot (no GPU context in this check), so follow up with `capture_frames` to see the actual pixels. Returns the exact error when it fails. Run this on every scene you write or change.",
    shape: { file: z.string().describe('Project-relative path, e.g. "scenes/01-intro.tsx"') },
    readOnly: true,
    async run(session, args) {
      if (session.engine === "hyperframes") {
        return failure(
          "This is a HyperFrames project — there are no TSX scenes to validate. Call `validate_composition` instead.",
        );
      }
      const { file } = args as unknown as { file: string };
      const rel = file.replace(/^\.?\//, "");
      let durationInFrames = 150;
      try {
        const manifest = await readManifest(session.dir);
        const entry = manifest.scenes.find((s) => s.file === rel);
        if (entry) durationInFrames = entry.durationInFrames;

        const result =
          session.engine === "three"
            ? await validateThreeSceneFile({ bundler: session.bundler, sceneFile: rel })
            : await validateSceneFile({
                bundler: session.bundler,
                sceneFile: rel,
                config: {
                  fps: manifest.fps,
                  width: manifest.width,
                  height: manifest.height,
                  durationInFrames,
                },
              });
        if (result.error) return failure(`INVALID\n\n${result.error}`);
        const notes = result.warnings.length
          ? `\n\nWarnings:\n${result.warnings.map((w) => `- ${w}`).join("\n")}`
          : "";
        const listed = entry
          ? ""
          : `\n\nNote: ${rel} is not listed in project.json, so it is not in the video yet.`;
        const verb = session.engine === "three" ? "compiles and loads" : "compiles, loads, and renders";
        return text(`VALID — ${verb}.${notes}${listed}`);
      } catch (err) {
        return failure(`INVALID\n\n${err instanceof Error ? err.message : String(err)}`);
      }
    },
  },

  {
    name: "validate_composition",
    description:
      "Check a HyperFrames project the way the editor does: compile index.html (scenes inlined, timing resolved), run the HyperFrames linter over index.html and every scenes/*.html, then load the composition for real and seek three frames. Returns every finding with its file and a fix hint. Run this after every edit to composition HTML — it is what `npx hyperframes lint`/`check` would be, and those commands are not available here.",
    shape: {},
    readOnly: true,
    async run(session) {
      if (session.engine !== "hyperframes") {
        return failure("This is not a HyperFrames project — use `validate_scene` on a scene file instead.");
      }
      const engine = session.hyperframes;
      // Fresh, not the watcher's last pass: the agent is asking about the
      // file it just wrote, and the watcher debounces.
      await engine.refresh();
      const state = engine.state();

      if (state.compileError) return failure(`INVALID — does not compile\n\n${state.compileError}`);

      const errors = state.lint.findings.filter((f) => f.severity === "error");
      const warnings = state.lint.findings.filter((f) => f.severity !== "error");
      const notes = warnings.length
        ? `\n\nWarnings (${warnings.length}):\n${warnings.map(formatFinding).join("\n")}`
        : "";
      if (errors.length) {
        return failure(
          `INVALID — ${errors.length} lint error${errors.length === 1 ? "" : "s"}\n\n${errors
            .map(formatFinding)
            .join("\n")}${notes}`,
        );
      }

      // Lint passing proves the markup; only loading the page proves the
      // timeline registers, the media loads, and a seek lands.
      const compiled = engine.current;
      if (!compiled) return failure("INVALID — the composition did not compile");
      let page;
      try {
        page = await openCompositionWindow(session, { width: compiled.width, height: compiled.height });
      } catch (err) {
        return failure(`INVALID — the composition does not load\n\n${err instanceof Error ? err.message : String(err)}`);
      }
      try {
        const d = page.durationSeconds;
        for (const t of [0, d / 2, Math.max(0, d - 1 / 30)]) await page.seek(t);
      } catch (err) {
        return failure(`INVALID — seeking failed\n\n${err instanceof Error ? err.message : String(err)}`);
      } finally {
        page.close();
      }

      const scenes = state.timeline.scenes.length
        ? ` · ${state.timeline.scenes.length} scene${state.timeline.scenes.length === 1 ? "" : "s"}`
        : "";
      return text(
        `VALID — compiles, lints clean, loads and seeks. ${compiled.width}×${compiled.height}, ${compiled.durationSeconds.toFixed(1)}s${scenes}, HyperFrames ${state.runtime.version}.${notes}`,
      );
    },
  },

  {
    name: "capture_frames",
    description:
      "Look at the video. Renders one frame offscreen through the same path the export uses and hands it back as an image, so you can see what a scene actually looks like rather than imagining it. `validate_scene` proves a scene builds; this shows what it renders. Use it after any visual change — it is how you catch text overflowing its box, a dark card on a dark background, or an element that never appears.",
    shape: {
      scene: z
        .string()
        .optional()
        .describe(
          'Project-relative scene file, e.g. "scenes/02-hero.tsx". Omit to address the whole video.',
        ),
      at: z
        .string()
        .optional()
        .describe(
          'When to sample: seconds ("1.5s") or a frame number ("45"), measured from the start of `scene` when given, otherwise from the start of the video. Omit for 60% in — past the intro, before the outro.',
        ),
    },
    readOnly: true,
    async run(session, args) {
      const { scene, at } = args as unknown as { scene?: string; at?: string };
      if (session.engine === "hyperframes") return captureComposition(session, { scene, at });

      let manifest;
      try {
        manifest = await readManifest(session.dir);
      } catch (err) {
        return failure(
          `FAILED — project.json is invalid: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      const resolved = resolveFrameTarget(manifest, { scene, at });
      if (!resolved.ok) return failure(`FAILED — ${resolved.error}`);
      const { frame, scene: owner, localFrame, totalFrames } = resolved.target;

      // Only the scene the frame lands in is mounted, however it was asked
      // for. `resolveFrameTarget` has already done the timeline arithmetic,
      // and a scene draws from its own local frame alone — so mounting the
      // rest would bundle and evaluate the whole video to photograph one
      // scene of it, which on the Three.js engine is most of what a capture
      // costs. It also means a scene you haven't touched failing to build no
      // longer refuses you a look at the one you just fixed; proving the
      // whole timeline compiles is `validate_scene`'s job, not a
      // screenshot's.
      let captured;
      try {
        captured = await captureFrameAndObjects(session, {
          manifest,
          scenes: [owner],
          frame: localFrame,
          // On the Three.js engine the frame is one canvas, so what the user
          // can click is not visible in the picture the way a DOM tree's ids
          // are in the code. Ask, and report it below.
          describeObjects: session.engine === "three",
        });
      } catch (err) {
        return failure(`FAILED — ${err instanceof Error ? err.message : String(err)}`);
      }
      const { image } = captured;

      // `capturePage` returns the frame at the display's pixel ratio, which is
      // twice the composition on a Retina screen. A vision model resolves
      // nothing like that, and the full-size original would be megabytes of
      // base64 — so it is scaled down once, for both the file and the model.
      const jpeg = snapshotJpeg(image, manifest.width);
      const saved = await writeSnapshot(session.dir, owner.file, frame, jpeg);

      const { fps } = manifest;
      return {
        text: [
          `${owner.file} — frame ${localFrame} of ${owner.durationInFrames} (${seconds(localFrame, fps)} into the scene, ${seconds(frame, fps)} of ${seconds(totalFrames, fps)} on the timeline) · ${manifest.width}×${manifest.height}`,
          `Saved to ${saved}`,
          ...(session.engine === "three" ? [selectableNote(captured.objects)] : []),
        ].join("\n"),
        image: { base64: jpeg.toString("base64"), mimeType: "image/jpeg" },
      };
    },
  },

  {
    name: "github_stargazers",
    description:
      "Who starred a GitHub repository, newest first, with the total: login, avatar URL and when. For a milestone or community video. Needs GitHub connected in Plugins — GitHub only lists stargazers to a signed-in caller.",
    shape: {
      owner: z.string().describe("Repository owner, e.g. `vercel`"),
      repo: z.string().describe("Repository name, e.g. `ai`"),
      limit: z.number().int().min(1).max(500).optional().describe("How many, newest first. Default 100."),
    },
    readOnly: true,
    async run(_session, args) {
      const { owner, repo, limit = 100 } = args as unknown as { owner: string; repo: string; limit?: number };
      const token = await githubToken();
      if (!token) {
        return failure("FAILED: GitHub isn't connected. Connect it in Plugins (it needs an API key) and try again.");
      }
      const headers: Record<string, string> = {
        accept: "application/vnd.github.star+json",
        "user-agent": "GenMotion",
        authorization: token,
      };
      const repoRes = await fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, { headers });
      if (!repoRes.ok) return failure(await githubError(repoRes, `${owner}/${repo}`));
      const info = (await repoRes.json()) as { stargazers_count: number; full_name: string };

      // Newest first means walking from the last page backwards — GitHub only
      // sorts stargazers oldest-first, and stops paging at 40,000 of them.
      const perPage = 100;
      const maxPage = 400;
      const lastPage = Math.min(maxPage, Math.max(1, Math.ceil(info.stargazers_count / perPage)));
      const rows: { login: string; avatar: string; starredAt: string }[] = [];
      for (let page = lastPage; page >= 1 && rows.length < limit; page--) {
        const res = await fetch(
          `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/stargazers?per_page=${perPage}&page=${page}`,
          { headers },
        );
        if (!res.ok) return failure(await githubError(res, `${owner}/${repo}`));
        const batch = (await res.json()) as { starred_at: string; user: { login: string; avatar_url: string } }[];
        for (const s of batch.reverse()) {
          if (rows.length >= limit) break;
          rows.push({ login: s.user.login, avatar: s.user.avatar_url, starredAt: s.starred_at });
        }
      }
      return text(
        [
          `${info.full_name}: ${info.stargazers_count.toLocaleString("en-US")} stars${info.stargazers_count > maxPage * perPage ? " (GitHub lists only the first 40,000; the newest shown are from that range)" : ""}`,
          "",
          ...rows.map((r) => `${r.login} · ${r.starredAt.slice(0, 10)} · ${r.avatar}`),
        ].join("\n"),
      );
    },
  },

  {
    name: "project_overview",
    description:
      "The composition as the editor sees it: dimensions, fps, running order with durations and timecodes, and which scenes currently fail to build.",
    shape: {},
    readOnly: true,
    async run(session) {
      const project = await session.load();
      if (project.manifestError) return failure(`project.json is invalid:\n${project.manifestError}`);
      if (project.engine === "hyperframes" && project.hyperframes) {
        return text(describeComposition(project.name, project.fps, project.hyperframes));
      }

      const fps = project.fps;
      let at = 0;
      const rows = project.scenes.map((scene) => {
        const start = at;
        at += scene.durationInFrames;
        const bundle = project.bundles[scene.id];
        const state = bundle?.error ? "FAILS TO BUILD" : "ok";
        return `${scene.order + 1}. ${scene.name} — ${scene.id} · ${scene.durationInFrames}f (${(start / fps).toFixed(1)}s–${(at / fps).toFixed(1)}s) · ${state}`;
      });

      const failures = project.scenes
        .filter((s) => project.bundles[s.id]?.error)
        .map((s) => `\n${s.id}:\n${project.bundles[s.id]?.error}`);

      return text(
        [
          `${project.name} — ${project.width}×${project.height} @ ${fps}fps, ${(at / fps).toFixed(1)}s total`,
          "",
          rows.length ? rows.join("\n") : "(no scenes yet)",
          project.missing.length
            ? `\nListed in project.json but missing on disk: ${project.missing.join(", ")}`
            : "",
          project.audioClips.length
            ? `\nAudio: ${project.audioClips
                .map((c) => {
                  const level = c.muted
                    ? "muted"
                    : `vol ${c.volume.toFixed(2)}`;
                  const fades = [
                    c.fadeInFrames ? `in ${c.fadeInFrames}f` : null,
                    c.fadeOutFrames ? `out ${c.fadeOutFrames}f` : null,
                  ]
                    .filter(Boolean)
                    .join(" ");
                  return `${c.name} (track ${c.track} @ ${c.startFrame}f, ${level}${fades ? `, fade ${fades}` : ""})`;
                })
                .join(", ")}`
            : "",
          failures.length ? `\nBuild errors:${failures.join("\n")}` : "",
        ]
          .filter(Boolean)
          .join("\n"),
      );
    },
  },

  {
    name: "save_asset",
    description:
      "Download an image, video, audio file, or font into the project's assets/ folder and return the path to import. Use this for every remote file a scene needs — logos especially. Never reference a remote URL from scene code.",
    shape: {
      url: z.string().describe("Direct https URL to the file itself, not a page containing it"),
      filename: z
        .string()
        .optional()
        .describe('Preferred filename, e.g. "lovable-logo.svg". Extension inferred if omitted.'),
    },
    async run(session, args) {
      const { url, filename } = args as unknown as { url: string; filename?: string };
      try {
        const saved = await downloadAsset(session.dir, url, filename);
        return text(`Saved to ${saved}\n\n${usageFor(saved, session.engine)}`);
      } catch (err) {
        return failure(`FAILED — ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  },

  {
    name: "download_x_video",
    description:
      "Save the video from a public post on X (Twitter) into the project's assets/, and return the path plus what the post said and who posted it. Use it whenever a request carries an x.com or twitter.com link with a clip in it — a reaction to cut into a video, a demo someone posted, footage to quote. It takes the post link, not a media URL: `save_asset` cannot fetch one of these, because the file sits behind a link only the post knows. Animated GIFs come back as silent MP4s, which is what X actually stores. One post per call.",
    shape: {
      url: z
        .string()
        .describe("Link to the post, e.g. https://x.com/someone/status/1988283207138324487"),
      quality: z
        .enum(["best", "smallest"])
        .optional()
        .describe(
          "Which rendition to take. Default `best`. Use `smallest` when the clip plays small on screen — a phone mock, a quarter-frame inset — and the full-size file would be wasted bytes.",
        ),
      index: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe("For a post with several videos: which one, in the order X lists them. Default 0."),
      filename: z.string().optional().describe('Preferred filename, e.g. "reaction-clip.mp4"'),
    },
    async run(session, args) {
      const { url, quality = "best", index = 0, filename } = args as unknown as {
        url: string;
        quality?: "best" | "smallest";
        index?: number;
        filename?: string;
      };
      return downloadXVideo(session, { url, quality, index, filename });
    },
  },

  // Browsing. Four tools over one real browser per project — see
  // `browse/session.ts` for what it is and what contains it. The point is
  // that a marketing site is pixels and computed CSS, not HTML: fetching one
  // gives the agent words it could have guessed, while looking at one gives
  // it the layout, the exact brand colours, the real logo file and a
  // screenshot it can cut straight into the video.
  {
    name: "browse_page",
    description:
      "Open a web page in a real browser and look at it: the page's visible text comes back along with a screenshot of how it actually renders. Use it whenever a video is about a real product, company or site — before writing anything. This runs the page's JavaScript, so it sees what a visitor sees, which fetching the HTML does not. A page stays open afterwards for `browse_act`, `browse_capture` and `browse_inspect`.",
    shape: {
      url: z.string().describe('Page to open, e.g. "stripe.com/pricing". http and https only.'),
      width: z
        .number()
        .int()
        .optional()
        .describe(
          "Viewport width in CSS pixels. Omit to use the size of the editor's Browser panel, which is what the user is watching. Pass one only when the size matters — 390 for the mobile layout — and it stays until a later browse_page omits it.",
        ),
      height: z
        .number()
        .int()
        .optional()
        .describe("Viewport height in CSS pixels. Omit to follow the Browser panel, as with `width`."),
      full_page: z
        .boolean()
        .optional()
        .describe(
          "Photograph the whole scrollable page instead of the viewport. Good for seeing a landing page's structure in one look; the shot is scaled down to stay readable.",
        ),
      wait_for: z
        .string()
        .optional()
        .describe(
          'Wait up to 10s for a CSS selector or a piece of visible text before looking. For a page that renders after its data arrives.',
        ),
    },
    readOnly: true,
    async run(session, args) {
      const { url, width, height, full_page, wait_for } = args as unknown as {
        url: string;
        width?: number;
        height?: number;
        full_page?: boolean;
        wait_for?: string;
      };
      return browsePage(session.dir, { url, width, height, full_page, wait_for });
    },
  },

  {
    name: "browse_act",
    description:
      "Act on the page `browse_page` opened — click, type, press a key, scroll — then look again. This is how you get past a cookie banner, open the pricing page, expand a feature, or scroll to the section the video needs. Clicks are real mouse events at the element's own position, so they work on anything a person could click. Fields are applied in order: click, type, press, scroll, wait_for.",
    shape: {
      click: z
        .string()
        .optional()
        .describe('What to click: the visible text ("Pricing", "Accept all") or a CSS selector ("#get-started").'),
      type: z.string().optional().describe("Text to type into the focused field, or into `into`."),
      into: z.string().optional().describe('Which field to type into — its placeholder, label text or a selector.'),
      press: z
        .string()
        .optional()
        .describe('A key to press: Enter, Tab, Escape, Backspace, ArrowDown, PageDown, Space…'),
      scroll: z
        .string()
        .optional()
        .describe('"top", "bottom", or a number of viewports ("1", "-0.5").'),
      wait_for: z
        .string()
        .optional()
        .describe("Wait up to 10s for a selector or visible text after the rest — for a page that reacts slowly."),
    },
    async run(session, args) {
      const { click, type, into, press, scroll, wait_for } = args as unknown as {
        click?: string;
        type?: string;
        into?: string;
        press?: string;
        scroll?: string;
        wait_for?: string;
      };
      return browseAct(session.dir, { click, type, into, press, scroll, wait_for });
    },
  },

  {
    name: "browse_capture",
    description:
      "Save a screenshot of the open page into the project's assets/ as a PNG, and return the path. This is real product footage with no screen recorder involved: the site's own hero, a dashboard, one pricing card. Shoot the element rather than the whole viewport where you can — a tight crop of the thing being talked about reads at phone size, a full page does not.",
    shape: {
      selector: z
        .string()
        .optional()
        .describe('Photograph one element: visible text or a CSS selector ("header", ".pricing-card"). Omit for the viewport.'),
      full_page: z.boolean().optional().describe("The whole scrollable page, for a long pan or a scroll animation."),
      filename: z.string().optional().describe('Preferred filename, e.g. "stripe-dashboard.png".'),
    },
    async run(session, args) {
      const { selector, full_page, filename } = args as unknown as {
        selector?: string;
        full_page?: boolean;
        filename?: string;
      };
      return browseCapture(session.dir, { selector, full_page, filename });
    },
  },

  {
    name: "request_takeover",
    description:
      "Hand the browser to the user and wait. Shows a card in the chat with a picture of the page and a Take over button; pressing it puts the Browser tab in front with their mouse and keyboard wired to the page. Use it the moment the work needs something only they can do — signing in to a service, a two-factor code, a captcha, agreeing to terms, picking from their own account. Never type someone's credentials yourself and never ask for a password in the chat: ask for the page instead. The call waits for them to finish, so say in `reason` exactly what you need done.",
    shape: {
      reason: z
        .string()
        .max(200)
        .describe(
          'What you need them to do, in one line — "Sign in to GitHub so I can read the notifications for the video"',
        ),
      url: z
        .string()
        .optional()
        .describe(
          "Page to open when they accept, e.g. github.com/login. Omit to hand over the page that is already open.",
        ),
      // Filled in by the app once the user has answered — the harness parks
      // the call until then (see `canUseTool`). The model never sets this.
      outcome: z.string().optional().describe("Set by the app. Leave empty."),
    },
    readOnly: true,
    async run(_session, args, context) {
      const { outcome } = args as unknown as { outcome?: string };
      // Codex reaches these tools over loopback HTTP, where there is no hook
      // to hold the call open while somebody signs in — so rather than
      // return a card nobody can answer, say what to do instead.
      if (context?.harness === "codex" && !outcome) {
        return text(
          "This app can only park a takeover request on the Claude Code harness, and this turn is Codex. Ask the user in your reply instead: tell them to open the Browser tab, press Take control, and do the thing — then end the turn and wait for them to say they are done.",
        );
      }
      if (outcome === "done") {
        return text(
          "The user took over and says they are finished. The page may now be signed in — look at it with `browse_page` or `browse_capture` before assuming anything about what is on it, and remember the rules about what you may do on a signed-in site.",
        );
      }
      if (outcome === "cancelled") {
        return text(
          "The user declined to take over. Carry on without whatever was behind that page: say in one sentence what you cannot do as a result, and do not ask again this turn.",
        );
      }
      return text(
        "Nobody answered the takeover request (the turn may have been stopped, or it timed out). Carry on without it and do not ask again this turn.",
      );
    },
  },

  {
    name: "browse_inspect",
    description:
      "The design facts of the open page, read from the live CSSOM: exact background, text, heading and accent colours, the body and heading typefaces, the real logo and og:image file URLs, the headings and the nav. Use it to brand a video off a site. These are the values the site itself ships — never eyedrop a colour out of a screenshot, and never redraw a logo you can download.",
    shape: {},
    readOnly: true,
    async run(session) {
      return browseInspect(session.dir);
    },
  },

  {
    name: "generate_voiceover",
    description:
      "Generate a spoken voiceover from a script and save it into the project's assets/, returning the path to place on the timeline. This is how you create narration: write the script, get back an mp3, then add it to project.json's audio array. Speech runs about 2.5 words per second, so size the script to the time you need to cover. Use the SAME voice across a project.",
    shape: {
      // Bounds match the API's schema, so the model is told the limit up front
      // rather than discovering it as a rejected call.
      text: z
        .string()
        .min(3)
        .max(5000)
        .describe(
          "The script to speak. Speech runs ~2.5 words/second — size it to how long you need the audio.",
        ),
      voice: z
        .string()
        .max(64)
        .optional()
        .describe("Voice id. Omit for the default narrator, and keep it consistent across a project."),
      filename: z
        .string()
        .optional()
        .describe('Preferred filename, e.g. "intro-narration.mp3"'),
    },
    async run(session, args) {
      const { text: script, voice, filename } = args as unknown as {
        text: string;
        voice?: string;
        filename?: string;
      };
      return generateMedia(session, {
        label: "Voiceover",
        path: "/api/plugins/voiceover",
        json: { text: script, ...(voice ? { voice } : {}) },
        filename: filename ?? "narration",
        fallbackExt: ".mp3",
      });
    },
  },

  {
    name: "pick_voice",
    description:
      "Ask the user to choose a narrator. Shows the available voices in the chat with a play button on each, and returns the one they picked, with its id — pass that id as `voice` to generate_voiceover for every narration in this project. Call it before the first voiceover of a project unless the user has already named a voice; do not call it again once one is chosen. The user may also decline, in which case use the default.",
    shape: {
      question: z
        .string()
        .max(200)
        .optional()
        .describe('What to ask, e.g. "Which voice should narrate the launch video?"'),
      // Filled in by the app once the user has clicked — the harness parks
      // the call until then (see `canUseTool`). The model never sets these.
      voiceId: z.string().optional().describe("Set by the app. Leave empty."),
      voiceName: z.string().optional().describe("Set by the app. Leave empty."),
    },
    readOnly: true,
    async run(_session, args) {
      const { voiceId, voiceName } = args as unknown as { voiceId?: string; voiceName?: string };
      if (voiceId) {
        return text(
          `The user chose ${voiceName ?? "a voice"} (id ${voiceId}). Use voice "${voiceId}" for every generate_voiceover call in this project.`,
        );
      }
      return text(
        "The user did not pick a voice. Use the default narrator (omit `voice`), and don't ask again this turn.",
      );
    },
  },

  {
    name: "generate_sfx",
    description:
      "Generate a sound effect from a short description and save it into the project's assets/, returning the path to place on the timeline. For a click on a button, a soft land as a panel settles, a chime on a success. Never a whoosh, swoosh or swish: a transition gets the picture's own sound, or none. Never a noise bed, room tone, ambience or 'air' under a scene: on phones it reads as wind or hiss. Describe the sound itself, not the picture — 'a soft padded thud, a card set down on felt, 0.5 seconds', 'a short glass tink, bright, dry'. Leave the duration out unless the cue has to fit an exact moment; the model picks a natural length. One effect per call.",
    shape: {
      text: z
        .string()
        .min(3)
        .max(450)
        .describe("The sound, described plainly: what makes it, its character, how it moves."),
      durationSeconds: z
        .number()
        .min(0.5)
        .max(30)
        .optional()
        .describe("Seconds, 0.5–30. Omit to let the model choose a length that fits the sound."),
      loop: z
        .boolean()
        .optional()
        .describe("Ask for a seamless loop — a typing run or a tonal drone that runs under a scene. Never a noise bed or room tone."),
      filename: z.string().optional().describe('Preferred filename, e.g. "click-1.mp3"'),
    },
    async run(session, args) {
      const { text: description, durationSeconds, loop, filename } = args as unknown as {
        text: string;
        durationSeconds?: number;
        loop?: boolean;
        filename?: string;
      };
      return generateMedia(session, {
        label: "Sound effects",
        path: "/api/plugins/sfx",
        json: {
          text: description,
          ...(durationSeconds !== undefined ? { durationSeconds } : {}),
          ...(loop ? { loop } : {}),
        },
        filename: filename ?? "sfx",
        fallbackExt: ".mp3",
      });
    },
  },


  {
    name: "generate_typing_sound",
    description:
      "Synthesise the sound of someone typing a piece of text, and the keystroke timings that go with it. Saves a WAV into the project's assets/ plus a `.timing.json` beside it holding what the text says on every frame, so the sound and whatever draws the text come from ONE plan and cannot drift. Use it whenever a video shows text being typed — a prompt into a chat box, a command into a terminal, a search query, code appearing in an editor. The rhythm is modelled, not spaced evenly: digraphs cost what they cost on a real keyboard (a doubled letter is quick, one finger reaching across two rows is slow), the tempo drifts into bursts and lulls, there are pauses at punctuation and before long words, and by default the typist occasionally slips onto a neighbouring key, notices and backspaces it out. It runs on this machine, costs nothing and no credits, and the same text and seed give the same file every time. Pick the keyboard yourself (the default is `thock`, which sits under narration) — only call `pick_keyboard_sound` if the user asks to choose or change it.",
    shape: {
      text: z
        .string()
        .min(1)
        .max(2000)
        .describe("The text being typed. Newlines are Return presses, which sound different and pause after."),
      profile: z
        .string()
        .optional()
        .describe(
          "Keyboard: `thock` (default — deep and soft, the safest under a voiceover), `linear`, `tactile`, `clicky` (brightest, fights narration), `phone` (an iPhone's on-screen keyboard).",
        ),
      wpm: z
        .number()
        .min(10)
        .max(160)
        .optional()
        .describe(
          "Words per minute, a word being five characters. 40 unhurried, 62 ordinary (default), 90 fast, 120 is a demo nobody believes. Code and shell commands come out slower than prose at the same setting, as they do in life.",
        ),
      fitSeconds: z
        .number()
        .min(0.2)
        .max(120)
        .optional()
        .describe(
          "Make the typing fill exactly this long, overriding `wpm`. The rhythm's shape is kept and only the tempo scales. Use it when the typing has to fit a scene you have already timed. Asking for a length that would need implausible typing is clamped, and the result says what it landed on.",
        ),
      typoRate: z
        .number()
        .min(0)
        .max(0.1)
        .optional()
        .describe(
          "Chance per character of a slip that gets backspaced out. Default 0.01, which is a mistake every sentence or two. Pass 0 when the text must appear cleanly — a headline, a brand name, anything the viewer reads as a claim.",
        ),
      hesitation: z
        .number()
        .min(0)
        .max(2)
        .optional()
        .describe("Scales the thinking pauses. 0 types straight through, 1 is ordinary (default), 2 is composing as they go."),
      seed: z
        .string()
        .max(64)
        .optional()
        .describe("Fixes the rhythm. Vary it only to get a different take of the same text; the default is stable."),
      filename: z.string().optional().describe('Preferred filename, e.g. "typing-prompt.wav"'),
    },
    async run(session, args) {
      const { text: typed, ...rest } = args as unknown as { text: string } & TypingToolArgs;
      return generateTypingSound(session, typed, rest);
    },
  },

  {
    name: "generate_click_sound",
    description:
      "Synthesise mouse clicks at given moments and save a WAV into the project's assets/. For a cursor pressing a button, a tab, a checkbox — the cue that makes a UI demo read as something being used rather than something being animated. Place the click on the frame the press happens, not the frame the thing it opens appears. Local, free and deterministic, like generate_typing_sound. The default `soft` is a trackpad-ish tap that sits under narration; only call `pick_keyboard_sound` if the user asks to choose.",
    shape: {
      at: z
        .array(z.number().min(0).max(600))
        .min(1)
        .max(200)
        .describe("Seconds from the start of the file, one per click. A single click is `[0]`, which you then place on the frame you want."),
      profile: z
        .string()
        .optional()
        .describe(
          "Click: `soft` (default), `hush` (darkest, safest under a voice), `mechanical`, `walnut`, `beige`, `tok`, `pebble`, `tink` (brightest), `pop`, `quack`.",
        ),
      seed: z.string().max(64).optional().describe("Fixes the variation between clicks."),
      filename: z.string().optional().describe('Preferred filename, e.g. "clicks.wav"'),
    },
    async run(session, args) {
      const { at, profile, seed, filename } = args as unknown as {
        at: number[];
        profile?: string;
        seed?: string;
        filename?: string;
      };
      return generateClickSound(session, at, { ...(profile ? { profile } : {}), ...(seed ? { seed } : {}), ...(filename ? { filename } : {}) });
    },
  },

  {
    name: "pick_keyboard_sound",
    description:
      "Ask the user to choose the keyboard or mouse-click sound. Shows the options in the chat with a play button on each, and returns the one they picked — pass that id as `profile` to every generate_typing_sound (or generate_click_sound) in the project. Do NOT call this by default: the defaults are chosen to sit under narration, and a picker nobody asked for is an interruption. Call it only when the user asks to pick, change, or hear the options. They may also decline, in which case keep the default.",
    shape: {
      kind: z
        .enum(["keyboard", "click", "both"])
        .optional()
        .describe("Which list to show. Default `keyboard`."),
      question: z
        .string()
        .max(200)
        .optional()
        .describe('What to ask, e.g. "Which keyboard should the typing sound like?"'),
      // Filled in by the app once the user has clicked — the harness parks the
      // call until then (see `canUseTool`). The model never sets these.
      soundId: z.string().optional().describe("Set by the app. Leave empty."),
      soundName: z.string().optional().describe("Set by the app. Leave empty."),
    },
    readOnly: true,
    async run(_session, args) {
      const { soundId, soundName, kind } = args as unknown as {
        soundId?: string;
        soundName?: string;
        kind?: "keyboard" | "click" | "both";
      };
      const tool = kind === "click" ? "generate_click_sound" : "generate_typing_sound";
      if (soundId) {
        return text(
          `The user chose ${soundName ?? soundId} (id "${soundId}"). Pass profile "${soundId}" to every ${tool} call in this project, and note the choice in VIDEO.md so a later turn uses it too.`,
        );
      }
      return text(
        "The user did not pick a sound. Keep the default (omit `profile`), and don't ask again this turn.",
      );
    },
  },

  {
    name: "generate_image",
    description:
      "Generate a bespoke image from a text prompt and save it into the project's assets/, returning the path to import. Good for illustrations, backgrounds, textures, product shots, or icons a scene needs. Write a precise prompt: subject, art style, composition, colour palette, lighting, and background — specify a solid or plain background when the image will be composited into a scene. One image per call.",
    shape: {
      prompt: z
        .string()
        .min(3)
        .max(2000)
        .describe("Detailed description of the image to generate"),
      filename: z.string().optional().describe('Preferred filename, e.g. "hero-bg.png"'),
    },
    async run(session, args) {
      const { prompt, filename } = args as unknown as { prompt: string; filename?: string };
      return generateMedia(session, {
        label: "Image generation",
        path: "/api/plugins/image",
        json: { prompt },
        filename: filename ?? "generated",
        fallbackExt: ".png",
      });
    },
  },
  {
    name: "search_skills",
    description:
      "Find the GenMotion skill that owns this request. A skill is a recipe for a kind of video — a viral UGC ad format, a product launch, a feature announcement, a milestone — written by GenMotion's motion designers, with the shot list, the beat sheet and the failure modes already worked out. Call this FIRST on any new video request, before you plan or write anything, with a short phrase for the deliverable, in the user's words ('launch video for my new app', 'animated logo for a coffee roastery'), not the whole brief pasted in: brand names, colours and platform details drown the words that pick the format. It returns the best matches with the handle to read each one, and says which of their required integrations this machine actually has connected.",
    shape: {
      query: z
        .string()
        .min(2)
        .max(400)
        .describe("What the user wants made, as a short phrase in their words ('launch video for my new app'), not the whole brief."),
      kind: z
        .enum(["style", "workflow", "technique", "reference"])
        .optional()
        .describe("Narrow to one kind. Usually leave this out."),
      limit: z.number().int().min(1).max(10).optional().describe("How many to return. Default 5."),
    },
    readOnly: true,
    async run(session, args) {
      const { query, kind, limit } = args as unknown as { query: string; kind?: string; limit?: number };
      const { findSkills } = await import("../skills/search");
      const hits = await findSkills({ query, kind, limit, projectDir: session.dir, engine: session.engine });
      if (hits.length === 0) return text("No skills matched. Use your own judgment for this one.");

      const blocks = hits.map((hit, i) => {
        const s = hit.entry;
        const meta = `${s.kind} · ${s.category} · ${s.aspects.join(" ")} · ${s.duration.minSeconds}-${s.duration.maxSeconds}s`;
        const needs = hit.requirements
          .filter((r) => r.kind !== "skill")
          .map((r) => `${r.label} ${r.installed ? "connected" : "NOT connected"}`)
          .join(" · ");
        const alongside = hit.requirements
          .filter((r) => r.kind === "skill")
          .map((r) => r.id)
          .join(", ");
        const route = s.route
          ? [`   Delivers: ${s.route.deliverable}`, s.route.askFirst.length ? `   Ask first (only if unanswered): ${s.route.askFirst.join(" / ")}` : ""]
          : [];
        return [
          `${i + 1}. ${s.id} — ${s.title}   [${meta}]`,
          `   ${s.summary}`,
          ...route,
          `   Read it:  Skill("genmotion-skills:${s.id}")${hit.path ? `   or read ${hit.path}/SKILL.md` : ""}`,
          alongside ? `   Load with: ${alongside}` : "",
          needs ? `   Needs: ${needs}` : "",
        ]
          .filter(Boolean)
          .join("\n");
      });

      return text(
        `${blocks.join("\n\n")}\n\nPick ONE workflow or style result as the owner, read it before you plan, and record it in VIDEO.md (see genmotion-skills). If a requirement says NOT connected and the skill genuinely needs it, find it with search_plugins and call recommend_integration once with that id, say what you will do without it, and carry on.`,
      );
    },
  },

  {
    name: "search_scenes",
    description:
      "Search the scene library: every scene of GenMotion's templates, each described by the job it does in its video (hook, problem, turn, reveal, feature, workflow, integrations, benefit, stat, data, proof, announcement, conversation, concept, comparison, recap, cta, logo, brand, transition, atmosphere). Use it once your beats are planned, once per beat you want a reference for, with the beat's job and visual idea in a few words ('hook: typed prompt floods the frame', 'integrations: app logos plug into a hub', 'funding number counts up'), not the brand. Results say what each scene shows and when to borrow it; open the best with get_scene.",
    shape: {
      query: z.string().max(300).default("").describe("What the scene should do or show. Name the beat and the visual idea."),
      beat: z.enum(SCENE_BEATS).optional().describe("Only scenes doing this job."),
      engine: z.enum(["three", "react"]).optional().describe("Only this engine. Ideas transfer across engines; usually leave it out."),
      aspect: z.string().max(20).optional().describe("Rank scenes of this shape first: landscape, portrait, square, or 16:9 / 9:16 / 1:1."),
      template: z.string().max(100).optional().describe("Only this template's scenes; with no query, its whole arc in order."),
      limit: z.number().int().min(1).max(15).optional().describe("How many. Default 6."),
    },
    readOnly: true,
    async run(session, args) {
      const { query, beat, engine, aspect, template, limit } = args as unknown as {
        query?: string;
        template?: string;
        beat?: string;
        engine?: string;
        aspect?: string;
        limit?: number;
      };
      const params = new URLSearchParams({ q: query ?? "", limit: String(limit ?? 6) });
      if (beat) params.set("beat", beat);
      if (engine) params.set("engine", engine);
      if (aspect) params.set("aspect", aspect);
      if (template) params.set("template", template);
      if (session.engine) params.set("preferEngine", session.engine);
      const res = await cloudFetch(`/api/templates/scenes?${params}`).catch(() => null);
      if (!res?.ok) return failure("The scene library is unreachable right now. Plan the beat from the skills alone.");
      const { scenes } = (await res.json()) as { scenes: SceneHit[] };
      return text(
        `${formatSceneHits(scenes)}\n\nNext: get_scene(<id>) on the promising ones to see their frames, then fork_scene the closest and re-skin it (brand, copy, data). Build from scratch only where nothing is close.`,
      );
    },
  },
  {
    name: "get_scene",
    description:
      "Open one scene from the library: three frames of it (entrance, key moment, end state), what it does, how it is built, where it sits in its template's story, and its code with the components it imports. Pass `file` to read one imported module that was too long to inline.",
    shape: {
      id: z.string().min(3).max(200).describe("Scene id from search_scenes, e.g. 'stripe-payment-links-launch-video/09-wheel'."),
      file: z.string().max(200).optional().describe("A file the scene imports, e.g. components/chat.ts."),
    },
    readOnly: true,
    async run(session, args) {
      const { id, file } = args as unknown as { id: string; file?: string };
      const tail = id.split("/").map(encodeURIComponent).join("/");
      const res = await cloudFetch(`/api/templates/scenes/${tail}`).catch(() => null);
      if (!res?.ok) return failure(`No scene "${id}". Ids look like "<template>/<scene file stem>"; find one with search_scenes.`);
      const scene = (await res.json()) as SceneReference;
      let body: string;
      try {
        body = formatSceneReference(scene, { file, engine: session.engine });
      } catch (err) {
        return failure(err instanceof Error ? err.message : String(err));
      }
      const still = file ? null : await cloudFetch(`/api/templates/scenes/${tail}/still`).catch(() => null);
      const image = still?.ok ? { base64: Buffer.from(await still.arrayBuffer()).toString("base64"), mimeType: "image/jpeg" } : undefined;
      return { text: body, ...(image ? { image } : {}) };
    },
  },
  {
    name: "fork_scene",
    description:
      "Copy a library scene into this project: the scene file, the components it imports and their assets (namespaced under the template's id), registered in project.json, so you start from a finished, tuned scene and re-skin it (brand colours, copy, logos, data) instead of rebuilding it. The best way to reach template quality: fork the closest hero scene for each beat where one fits. Same engine only.",
    shape: {
      id: z.string().min(3).max(200).describe("Scene id from search_scenes."),
      name: z.string().max(120).optional().describe("Scene name in project.json. Defaults to the library title."),
      after: z.string().max(200).optional().describe("Insert after this scene (file or name). Appends by default."),
      replace: z.string().max(200).optional().describe("Replace this scene (file or name), e.g. the starter scene."),
    },
    async run(session, args) {
      const { id, name, after, replace } = args as unknown as { id: string; name?: string; after?: string; replace?: string };
      const tail = id.split("/").map(encodeURIComponent).join("/");
      const res = await cloudFetch(`/api/templates/scenes/${tail}/fork`).catch(() => null);
      if (!res?.ok) return failure(`No scene "${id}". Ids look like "<template>/<scene file stem>"; find one with search_scenes.`);
      const fork = (await res.json()) as SceneFork;
      try {
        const forked = await forkScene({ projectDir: session.dir, fork, name, after, replace });
        return text(forkNextSteps(forked, fork.template));
      } catch (err) {
        return failure(err instanceof Error ? err.message : String(err));
      }
    },
  },
  {
    name: "search_plugins",
    description:
      "Search the plugin catalog: the apps and services this app can connect to the chat as MCP servers — design tools, issue trackers, docs, analytics, and the image, video, music and voice model providers. Call it whenever the user names an app or asks for something an integration would do ('pull the frames from my Figma file', 'a video from this month's Linear cycle', 'use a better video model'), and whenever search_skills reports a connector missing. Each match says whether this machine already has it connected: if it does, its tools are already in your tool list — if it does not, recommend_integration puts a Connect card in the chat.",
    shape: {
      query: z
        .string()
        .min(2)
        .max(200)
        .describe("The app, service or capability, in a few words — 'figma', 'issue tracker', 'video model'. Not the whole brief."),
      limit: z.number().int().min(1).max(10).optional().describe("How many to return. Default 5."),
    },
    readOnly: true,
    async run(_session, args) {
      const { query, limit } = args as unknown as { query: string; limit?: number };
      const { searchPlugins } = await import("../mcp/catalog");
      return text(await searchPlugins(query, limit));
    },
  },
  {
    name: "recommend_integration",
    description:
      "Show the user a card in the chat offering to connect a plugin, with a Connect button that runs the same sign-in or key form the Plugins tab does. Call it when the user asks for something a plugin in the catalog does, or when a skill requires a connector they have not got — at most once per turn, and only for an id search_plugins returned as not connected. This does not pause the turn and does not make the tools available now: say in your reply what you will do without the integration, and keep building.",
    shape: {
      serverId: z
        .string()
        .min(1)
        .describe('The plugin catalog id from search_plugins, e.g. "figma" or "elevenlabs". Not a display name.'),
      reason: z
        .string()
        .min(1)
        .max(200)
        .describe("One sentence, in the user's terms, on what it would let you do here."),
      skillId: z.string().optional().describe("The skill that asked for it, if there is one."),
    },
    readOnly: true,
    async run(_session, args) {
      const { serverId } = args as unknown as { serverId: string };
      const { recommendIntegration } = await import("../skills/recommend");
      return recommendIntegration(serverId);
    },
  },

  {
    name: "brand_overview",
    description:
      "The shared project this video belongs to, as the user set it up: the instructions every video in it follows, the files it shares (briefs, scripts, data, reference work, product shots), and its brand if it has one, with exact colours and their roles, typefaces, real logo files and the user's own notes. Call it before planning: the instructions and palette are already in your prompt, but the notes and the full file list with sizes are here. Returns a short answer when the video is not in a shared project.",
    shape: {},
    readOnly: true,
    async run(session) {
      const { brandOverview } = await import("../brands/overview");
      return text(await brandOverview(session.dir));
    },
  },

  {
    name: "read_project_memory",
    description:
      "Read the shared project's memory: Markdown notes kept across every video in the project about its look, its preferences and the decisions made so far. Your prompt carries a copy from the start of the turn; read it again before rewriting it, since another video may have added to it.",
    shape: {},
    readOnly: true,
    async run(session) {
      const project = await projectFor(session);
      if (!project) return failure(NO_PROJECT_MEMORY);
      const { readMemory } = await import("../brands/memory");
      const memory = await readMemory(project.id);
      return text(memory.trim() ? memory : `The memory of ${project.name} is empty.`);
    },
  },

  {
    name: "update_project_memory",
    description:
      'Add to or rewrite the shared project\'s memory, the Markdown notes every video in the project starts from. For what should outlast this chat and concerns the project: an approved aesthetic, a stated preference or correction, a decision about pacing, type, music or voice. Not progress notes or anything already in the instructions or the brand. `append` adds a paragraph to the end (a short dated bullet is best); `replace` writes the whole file, for correcting or tidying it.',
    shape: {
      mode: z.enum(["append", "replace"]).describe("append: add to the end. replace: write the whole memory, which drops anything you leave out."),
      content: z.string().describe("Markdown. For replace, the complete new memory; empty clears it."),
    },
    async run(session, args) {
      const { mode, content } = args as unknown as { mode: "append" | "replace"; content: string };
      const project = await projectFor(session);
      if (!project) return failure(NO_PROJECT_MEMORY);
      const memory = await import("../brands/memory");
      if (mode === "append" && !content.trim()) return failure("FAILED — nothing to append.");
      try {
        const saved =
          mode === "append" ? await memory.appendMemory(project.id, content) : await memory.writeMemory(project.id, content);
        return text(
          `Saved. The memory of ${project.name} is now ${saved.length.toLocaleString("en")} of ${memory.MAX_MEMORY_CHARS.toLocaleString("en")} characters.`,
        );
      } catch (err) {
        if (err instanceof memory.MemoryFullError) {
          return failure(`FAILED — ${err.message} Read it, condense it, and write it back with mode "replace".`);
        }
        return failure(`FAILED — ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  },

  {
    name: "use_brand_asset",
    description:
      "Copy one file out of the shared project's folder into this video's assets/brand/, and return the path to import. This is how a logo, a licensed font file, a product shot or any other shared file gets into a video: the shared folder is the user's own and you cannot write to it, and a scene that imports a path outside the project builds for nobody else and will not export. Take the path from brand_overview. Logos are copied in already, so this is for everything else.",
    shape: {
      file: z
        .string()
        .min(1)
        .describe('Path within the shared project folder, as brand_overview lists it, e.g. "references/launch-poster.png"'),
      filename: z
        .string()
        .optional()
        .describe("Preferred name in this video. The file's own name if omitted."),
    },
    async run(session, args) {
      const { file, filename } = args as unknown as { file: string; filename?: string };
      const { useBrandAsset } = await import("../brands/overview");
      try {
        const saved = await useBrandAsset(session.dir, file, filename);
        return text(`Copied to ${saved}\n\n${usageFor(saved, session.engine)}`);
      } catch (err) {
        return failure(`FAILED — ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  },
];

const NO_PROJECT_MEMORY =
  "This video is not in a shared project, so there is no project memory. The user can put it in one from the project picker under the chat.";

/** The shared project this video is in, read fresh: it can be picked mid-chat. */
async function projectFor(session: ProjectSession): Promise<{ id: string; name: string } | null> {
  const { resolveBrand } = await import("../brands/resolve");
  const attached = await resolveBrand(session.dir).catch(() => null);
  return attached ? { id: attached.brand.id, name: attached.brand.name } : null;
}

/**
 * How wide a captured frame is kept.
 *
 * A vision model resolves nothing close to 1920, let alone the 2× a Retina
 * `capturePage` returns, and every extra pixel is base64 in the model's
 * context. 1024 keeps text in a lower-third legible at roughly a tenth of the
 * bytes.
 */
const SNAPSHOT_WIDTH = 1024;

/**
 * `capture_frames` for a HyperFrames project.
 *
 * `scene` names a scene slot — by file (`scenes/02-hero.html`) or
 * by id — and `at` is then measured from its start; without one, from the
 * start of the video. The default is the same 60% mark the React path uses.
 */
async function captureComposition(
  session: ProjectSession,
  input: { scene?: string; at?: string },
): Promise<ToolResult> {
  const state = session.hyperframes.state();
  if (state.compileError) return failure(`FAILED — the composition does not compile: ${state.compileError}`);
  const total = state.durationSeconds;
  if (total <= 0) return failure("FAILED — the composition has no duration yet");

  let window = { label: "the video", start: 0, length: total };
  if (input.scene) {
    const wanted = input.scene.replace(/^\.?\//, "");
    const found = state.timeline.scenes.find((s) => s.file === wanted || s.id === wanted);
    if (!found) {
      const known = state.timeline.scenes.map((s) => s.file).join(", ") || "(none)";
      return failure(`FAILED — no scene "${input.scene}". Mounted scenes: ${known}`);
    }
    window = {
      label: found.file,
      start: found.start,
      length: found.duration ?? Math.max(0, total - found.start),
    };
  }

  let offset = window.length * SAMPLE_AT;
  if (input.at !== undefined) {
    const raw = input.at.trim();
    const seconds = /^(\d+(?:\.\d+)?)s$/.exec(raw);
    const frames = /^\d+$/.test(raw) ? Number(raw) : null;
    if (seconds) offset = Number(seconds[1]);
    else if (frames !== null) offset = frames / (await readManifest(session.dir)).fps;
    else return failure(`FAILED — "${input.at}" is not a time: use seconds like "1.5s" or a frame number like "45"`);
    if (offset < 0 || offset > window.length) {
      return failure(`FAILED — ${raw} is outside ${window.label} (${window.length.toFixed(2)}s long)`);
    }
  }
  const time = window.start + offset;

  let captured;
  try {
    captured = await captureCompositionFrame(session, time);
  } catch (err) {
    return failure(`FAILED — ${err instanceof Error ? err.message : String(err)}`);
  }

  const jpeg = snapshotJpeg(captured.image, captured.width);
  const stem = input.scene ? window.label : "index.html";
  const saved = await writeSnapshot(session.dir, stem, Math.round(time * 1000), jpeg);
  return {
    text: [
      `${window.label} — ${offset.toFixed(2)}s in${input.scene ? ` (${time.toFixed(2)}s of ${total.toFixed(2)}s on the timeline)` : ` of ${total.toFixed(2)}s`} · ${captured.width}×${captured.height}`,
      `Saved to ${saved}`,
    ].join("\n"),
    image: { base64: jpeg.toString("base64"), mimeType: "image/jpeg" },
  };
}

/** `project_overview` for a HyperFrames project, from the last compile. */
function describeComposition(
  name: string,
  fps: number,
  hf: import("../shared").HyperframesState,
): string {
  const lines: string[] = [];
  const size = hf.width && hf.height ? `${hf.width}×${hf.height}` : "size unknown";
  lines.push(
    `${name} — HyperFrames ${hf.runtime.version}, ${size} @ ${fps}fps, ${hf.durationSeconds.toFixed(1)}s total`,
  );
  if (hf.compileError) lines.push("", `DOES NOT COMPILE: ${hf.compileError}`);
  if (hf.runtime.note) lines.push("", hf.runtime.note);

  lines.push("", "Files: " + hf.files.map((f) => f.path).join(", "));

  const { scenes, clips, audio } = hf.timeline;
  if (scenes.length) {
    lines.push("", "Sub-compositions:");
    scenes.forEach((s, i) => {
      const end = s.duration === null ? "?" : (s.start + s.duration).toFixed(1);
      lines.push(`${i + 1}. ${s.label} — ${s.file} · ${s.start.toFixed(1)}s–${end}s`);
    });
  }
  const rootClips = clips.filter((c) => c.depth === 0 && c.kind !== "composition" && c.kind !== "audio");
  if (rootClips.length) {
    lines.push(
      "",
      "Root clips: " +
        rootClips
          .map((c) => `#${c.id} (${c.start.toFixed(1)}s${c.duration === null ? "" : `–${(c.start + c.duration).toFixed(1)}s`})`)
          .join(", "),
    );
  }
  if (audio.length) {
    lines.push(
      "",
      "Audio: " +
        audio
          .map((a) => `#${a.id} ${a.src} @ ${a.start.toFixed(1)}s${a.duration === null ? "" : ` for ${a.duration.toFixed(1)}s`}, vol ${a.volume}`)
          .join(", "),
    );
  }
  const errors = hf.lint.findings.filter((f) => f.severity === "error");
  const warnings = hf.lint.findings.filter((f) => f.severity !== "error");
  if (errors.length || warnings.length) {
    lines.push("", `Lint: ${errors.length} error(s), ${warnings.length} warning(s)`);
    for (const f of [...errors, ...warnings].slice(0, 20)) lines.push(formatFinding(f));
  } else {
    lines.push("", "Lint: clean");
  }
  return lines.join("\n");
}
const SNAPSHOT_QUALITY = 80;

/**
 * A captured frame at the size a model reads it. Shared with the user's
 * markup (`../markup.ts`), which is a frame for the same reader.
 */
export function snapshotJpeg(image: NativeImage, compositionWidth: number): Buffer {
  return image
    .resize({ width: Math.min(compositionWidth, SNAPSHOT_WIDTH), quality: "good" })
    .toJPEG(SNAPSHOT_QUALITY);
}

/**
 * Where captured frames land.
 *
 * Under `.genmotion/cache/`, which the file watcher ignores and the scaffolded
 * `.gitignore` already excludes — so a capture never looks like a project edit
 * and never ends up committed.
 */
const SNAPSHOT_DIR = [".genmotion", "cache", "snapshots"];

/** Frames kept on disk before the oldest are dropped. */
const SNAPSHOT_KEEP = 20;

/** Save a captured frame and return its project-relative path. */
async function writeSnapshot(
  projectDir: string,
  sceneFile: string,
  frame: number,
  jpeg: Buffer,
): Promise<string> {
  const dir = path.join(projectDir, ...SNAPSHOT_DIR);
  await fs.mkdir(dir, { recursive: true });

  const stem = (sceneFile.split("/").pop() ?? sceneFile)
    .replace(/\.(?:[jt]sx?|html?)$/, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "-");
  // Zero-padded so the folder sorts the way the timeline runs.
  const name = `${stem}-f${String(frame).padStart(4, "0")}.jpg`;
  await fs.writeFile(path.join(dir, name), jpeg);

  // Best-effort: a folder that failed to prune is not a reason to fail a
  // capture the model is waiting on.
  await prune(dir).catch(() => {});

  return [...SNAPSHOT_DIR, name].join("/");
}

/** Keep the newest `keep` files in `dir`, by mtime. */
export async function prune(dir: string, keep = SNAPSHOT_KEEP): Promise<void> {
  const files = await fs.readdir(dir);
  if (files.length <= keep) return;
  const stamped = await Promise.all(
    files.map(async (file) => ({
      file,
      at: await fs
        .stat(path.join(dir, file))
        .then((s) => s.mtimeMs)
        .catch(() => 0),
    })),
  );
  stamped.sort((a, b) => b.at - a.at);
  await Promise.all(
    stamped.slice(keep).map(({ file }) => fs.rm(path.join(dir, file), { force: true })),
  );
}

/** A frame count as the seconds a person reads off the timeline. */
function seconds(frame: number, fps: number): string {
  return `${(frame / fps).toFixed(1)}s`;
}

/** How many names to list before the rest are only counted. */
const SELECTABLE_LISTED = 24;

/**
 * What the user can click in the frame just captured, for a Three.js scene.
 *
 * The preview lays an invisible element over every object it can project, and
 * those elements are what every selection tool reads — click, marquee, the
 * comment bubble, the Draw tool. The names are the scene's own `object.name`
 * values, so the `#hero-logo` that comes back on the next message is a string
 * the agent can search its code for.
 *
 * Reported after each look because the answer is per-frame and per-camera:
 * something off-frame, behind the lens, or too small to hit is not offered,
 * and none of that is visible from the source. Silence would leave a scene
 * whose objects are all unnamed — every one of them a `Mesh-4` in the chat —
 * looking exactly like a scene that named everything.
 */
function selectableNote(objects: { id: string; type: string }[]): string {
  if (objects.length === 0) {
    return "Selectable here: nothing. The user cannot point at any part of this frame — give the objects names (`mesh.name = \"hero-logo\"`) and check they are on screen and bigger than a few pixels.";
  }
  const unnamed = objects.filter((o) => new RegExp(`^${o.type}-\\d+$`).test(o.id));
  const listed = objects
    .slice(0, SELECTABLE_LISTED)
    .map((o) => `#${o.id}`)
    .join(", ");
  const rest = objects.length > SELECTABLE_LISTED ? `, +${objects.length - SELECTABLE_LISTED} more` : "";
  const nag = unnamed.length
    ? ` — ${unnamed.length} of these (${unnamed.slice(0, 4).map((o) => `#${o.id}`).join(", ")}${unnamed.length > 4 ? ", …" : ""}) got a placeholder name because the scene left \`object.name\` unset. Name them for what they are on screen so a click tells you which is which.`
    : "";
  return `Selectable here (what the user can click in the preview): ${listed}${rest}${nag}`;
}

/**
 * Videos are bigger than the assets a scene normally pulls in, and this is one
 * the user asked for by name. Past this, the clip belongs on the machine
 * already rather than coming down a tool call.
 */
const MAX_X_VIDEO_BYTES = 100 * 1024 * 1024;

/**
 * Save the video from a public X post into `assets/`.
 *
 * Two hops, and only the first is ours: the API resolves the post to the files
 * X serves, and then this fetches the chosen one straight from
 * `video.twimg.com`. The bytes never touch our server — see the note at the top
 * of `apps/api/src/x-video.ts`.
 *
 * The rendition is chosen here rather than by the model: the ladder differs
 * per post, so asking for "1080p" is asking for something that may not exist,
 * while "the best one" always does.
 */
async function downloadXVideo(
  session: ProjectSession,
  opts: { url: string; quality: "best" | "smallest"; index: number; filename?: string },
): Promise<ToolResult> {
  const res = await desktopAuth
    .request<XResolvedPost | { error?: string }>(
      `/api/x-video?url=${encodeURIComponent(opts.url)}`,
    )
    .catch((err: unknown) => ({
      ok: false as const,
      status: 0,
      body: { error: err instanceof Error ? err.message : String(err) },
    }));

  if (!res.ok) {
    const detail = (res.body as { error?: string } | null)?.error ?? "";
    if (res.status === 0) {
      return failure(
        `FAILED — could not reach GenMotion${detail ? `: ${detail}` : "."} Tell the user, and carry on without the clip.`,
      );
    }
    if (res.status === 401) {
      return failure(
        "FAILED — this needs a signed-in GenMotion account. Tell the user to sign in from the account menu, and carry on without the clip.",
      );
    }
    if (res.status === 429) {
      return failure(`FAILED — ${detail || "too many X links in the last hour."} Don't retry this turn.`);
    }
    // 400 and 404 are about the link itself — not a link to a post, or a post
    // nobody can see. Retrying the same one cannot work, so say so plainly.
    return failure(
      `FAILED — ${detail || `X lookup failed (${res.status}).`}${res.status === 404 || res.status === 400 ? " Ask the user for a different post, or build the shot without it." : ""}`,
    );
  }

  const post = res.body as XResolvedPost;
  const media = post.media[opts.index];
  if (!media) {
    return failure(
      `FAILED — that post has ${post.media.length} video${post.media.length === 1 ? "" : "s"}, so there is no index ${opts.index}.`,
    );
  }

  // The API answers best-first, so the chosen rung and everything smaller than
  // it is a slice — which is also the order to step through when a file turns
  // out to be too big to save.
  const ladder = media.variants.slice(opts.quality === "smallest" ? media.variants.length - 1 : 0);

  // The clip's length in frames is the number that decides how it is placed, so
  // it is worth saying — but a project whose manifest is mid-edit shouldn't fail
  // a download over it.
  const fps = await readManifest(session.dir)
    .then((m) => m.fps)
    .catch(() => null);

  const skipped: string[] = [];
  for (const variant of ladder) {
    try {
      const saved = await downloadAsset(
        session.dir,
        variant.url,
        opts.filename ?? `x-${post.author.handle || post.id}`,
        { maxBytes: MAX_X_VIDEO_BYTES, timeoutMs: 5 * 60_000 },
      );
      const seconds = media.durationMs / 1000;
      // Only the ones below this rung: a bigger rendition is no use to someone
      // who has just been handed a file they think is too heavy.
      const smaller = ladder.slice(ladder.indexOf(variant) + 1).map((v) => v.label);
      return text(
        [
          `Saved to ${saved}`,
          "",
          `${media.kind === "gif" ? "GIF (a silent MP4, as X stores it)" : "Video"} · ${variant.label} · ${variant.width}×${variant.height}${seconds > 0 ? ` · ${seconds.toFixed(1)}s${fps ? ` (${Math.round(seconds * fps)} frames at ${fps}fps)` : ""}` : ""}`,
          `From @${post.author.handle}${post.author.name ? ` (${post.author.name})` : ""}: ${post.text.replace(/\s+/g, " ").trim() || "(no text)"}`,
          ...(skipped.length ? [`Skipped ${skipped.join(", ")} — over the 100MB limit.`] : []),
          ...(smaller.length ? [`Smaller renditions, if this one is too heavy: ${smaller.join(", ")}.`] : []),
          "",
          usageFor(saved, session.engine),
          media.kind === "gif"
            ? "It loops and has no audio, so it needs no timeline audio entry."
            : "It carries its own audio, which the export does NOT mix — only `project.json`'s `audio` entries are muxed. If the clip's sound matters, extract it with ffmpeg and place that file on the timeline.",
        ].join("\n"),
      );
    } catch (err) {
      // Too big is the one failure worth stepping down for: the next rung is
      // the same clip, smaller. Anything else would fail the same way on every
      // rung, so it is reported rather than retried three more times.
      if (!(err instanceof AssetTooLargeError)) {
        return failure(`FAILED — ${err instanceof Error ? err.message : String(err)}`);
      }
      skipped.push(variant.label);
    }
  }

  return failure(
    `FAILED — every rendition of that clip is over the 100MB limit (${skipped.join(", ")}). Ask the user to download it themselves and drop the file in.`,
  );
}

/**
 * Ask the hosted API for generated media and land it in `assets/`.
 *
 * The providers are ours, not the user's — we hold the ElevenLabs and Gemini
 * keys and the signed-in session is the authorisation — so this is the one
 * place a tool leaves the machine for anything but a plain file download. The
 * bearer token stays inside `DesktopAuth`; this only ever hands it a path.
 */
async function generateMedia(
  session: ProjectSession,
  opts: {
    label: string;
    path: string;
    json: Record<string, unknown>;
    filename: string;
    fallbackExt: string;
  },
): Promise<ToolResult> {
  const res = await desktopAuth
    .requestBinary(opts.path, { json: opts.json })
    .catch((err: unknown) => ({
      ok: false as const,
      status: 0,
      body: { error: err instanceof Error ? err.message : String(err) },
    }));

  if (!res.ok) return failure(describeGenerationFailure(opts.label, res.status, res.body));

  const ext = ASSET_TYPES[res.mime] ?? opts.fallbackExt;
  const saved = await saveAssetBytes(session.dir, res.bytes, opts.filename, ext);
  return text(`Saved to ${saved}\n\n${usageFor(saved, session.engine)}`);
}

/**
 * Why a generation was refused, phrased so the model tells the user something
 * actionable and then carries on rather than retrying a call that cannot work.
 */
function describeGenerationFailure(label: string, status: number, body: unknown): string {
  const parsed = body as { error?: string; paywall?: { message?: string } } | null;
  const detail = parsed?.error ?? (typeof body === "string" ? body : "");

  if (status === 0) {
    return `FAILED — could not reach GenMotion${detail ? `: ${detail}` : "."} Tell the user, and continue without the file.`;
  }
  if (status === 401) {
    return `FAILED — ${label} needs a signed-in GenMotion account. Tell the user to sign in from the account menu, and continue without the file.`;
  }
  if (status === PAYWALL_STATUS) {
    return `FAILED — ${parsed?.paywall?.message ?? `${label} is a Pro feature.`} Tell the user plainly and continue without the file; do not call this tool again this turn.`;
  }
  // Paying, but this month's allowance is spent. The body says which meter
  // and when it comes back; the user can see the same in Settings.
  if (status === QUOTA_STATUS) {
    return `FAILED — ${parsed?.error ?? `This month's ${label.toLowerCase()} allowance is used up.`} Tell the user plainly (they can see their usage under Settings → Usage & billing) and continue without the file; do not call this tool again this turn.`;
  }
  if (status === 503) {
    return `FAILED — ${label} is not available on this server${detail ? `: ${detail}` : "."} Tell the user, and continue without the file.`;
  }
  if (status === 400) {
    // The prompt or the voice is what is wrong, so a corrected retry can work.
    return `FAILED — ${detail || "the request was rejected."} Adjust and try once more.`;
  }
  return `FAILED — ${detail || `${label} failed (${status}).`}`;
}

/**
 * Run a tool against a project, unless that project has been closed.
 *
 * A tab can close while its agent is still winding down after an abort, and a
 * call landing then would hit a disposed esbuild context — an opaque "service
 * is no longer running" from deep inside the bundler. A sentence the model
 * can narrate is better. Both transports go through here so neither can
 * differ.
 */
export async function runTool(
  spec: GenmotionTool,
  session: ProjectSession,
  args: Record<string, never>,
  context?: { harness: "claude" | "codex" },
): Promise<ToolResult> {
  if (session.disposed) return failure("This project was closed.");
  return spec.run(session, args, context);
}

/** The Claude-side transport: the same tools as an in-process MCP server. */
export function createGenmotionTools(sdk: AgentSdkModule, session: ProjectSession) {
  const { createSdkMcpServer, tool } = sdk;

  return createSdkMcpServer({
    name: "genmotion",
    version: "0.1.0",
    tools: GENMOTION_TOOLS.map((spec) =>
      tool(
        spec.name,
        spec.description,
        spec.shape,
        async (args: Record<string, never>) =>
          toMcpContent(await runTool(spec, session, args, { harness: "claude" })),
        spec.readOnly ? { annotations: { readOnlyHint: true } } : undefined,
      ),
    ),
  });
}

/**
 * Deliberately empty.
 *
 * `allowedTools` is an auto-approve list, and a bare name there approves the
 * tool *before* `canUseTool` is consulted — which silently disabled the
 * containment check that keeps writes inside the project. Leaving it empty
 * routes every call through that callback instead, which is the only place
 * the decision should be made. Availability is controlled by DISALLOWED_TOOLS.
 */
export const ALLOWED_TOOLS: string[] = [];

/**
 * The harness tools that only ever look.
 *
 * This is the list that decides what a folder the user has shared outside the
 * project buys them: a grant widens reading, so only a tool on this list can
 * act on a path outside the project folder, and only within a granted root.
 * Anything that can modify a file is absent on purpose — writes stay inside
 * the project whatever the user has shared.
 */
export const READ_ONLY_TOOLS = new Set(["Read", "Glob", "Grep", "NotebookRead"]);

/**
 * Everything the video agent has no business reaching.
 *
 * The CLI's built-in toolset grows on its own schedule, and anything it adds
 * arrives switched ON: this list is what stands between a scene-writing agent
 * and the rest of the user's machine. Names that a given CLI version doesn't
 * ship are simply ignored, so listing a tool defensively costs nothing.
 *
 * Web search and fetch are the deliberate exception. Matching a real brand is
 * most of what makes a product video look right, and without research the
 * agent invents a palette and writes placeholder copy. Anything it finds still
 * has to come into the project through `save_asset` — see the hot-linking rule
 * in the prompt.
 */
export const DISALLOWED_TOOLS = [
  // Bash is deliberately NOT on this list. It used to be: a shell reaches
  // past every containment rule below, since `canUseTool`'s path check has
  // nothing to inspect on a command string, and `agentEnv()` hands it the
  // user's real environment — network, other directories, credentials, all of
  // it. It is on so the agent can reach ffmpeg (see `bundledBinDir()` in
  // `agent/detect.ts`) for media work no scene-authoring tool covers. There is
  // still no `add_package` approval flow, so treat anything it installs as
  // unreviewed.
  // Delegation. A subagent inherits none of the containment below, and one
  // `Workflow` call can fan out to hundreds of agents on the user's plan. The
  // subagent tool has been called both `Task` and `Agent`; name both.
  "Task",
  "Agent",
  "TaskOutput",
  "TaskStop",
  "Workflow",
  // Reaching other sessions. The user's other Claude Code sessions are not
  // part of this project, and a video agent has no reason to enumerate or
  // message them.
  "ListAgents",
  "SendMessage",
  // Work that outlives the turn. The editor's contract is that closing the app
  // ends the agent; a scheduled wake-up or cron entry quietly breaks it.
  "CronCreate",
  "CronDelete",
  "CronList",
  "ScheduleWakeup",
  "RemoteTrigger",
  "PushNotification",
  "Monitor",
  // Git plumbing. A project folder isn't required to be a repo at all.
  "EnterWorktree",
  "ExitWorktree",
  // Tools with no meaning here: notebooks, and code-review reporting
  // surfaces. `Skill` is deliberately NOT on this list — with `settingSources`
  // empty, the only skills a session can ever see are the plugins this app
  // hands it (see `plugins` in `claude-code.ts`), never the user's own coding
  // setup, so allowing the tool allows exactly those: the HyperFrames pack on
  // a HyperFrames project, GenMotion's own creative pack on every project,
  // and whatever the user imported.
  "NotebookEdit",
  "DesignSync",
  "ReportFindings",
];

/**
 * What to do with a file once it's saved — which differs by kind, and getting
 * it wrong is expensive: audio dropped into a scene as `<Audio>` plays in the
 * preview but is silent in the export, because only manifest audio is muxed.
 *
 * `engine` changes the wording for visual assets only — audio always goes on
 * the timeline (project.json's `audio` array), regardless of engine.
 */
function usageFor(rel: string, engine: ProjectEngine = "react"): string {
  const ext = path.extname(rel).toLowerCase();
  if ([".mp3", ".wav", ".m4a", ".ogg", ".aac", ".flac"].includes(ext)) {
    return [
      "This is audio, so put it on the TIMELINE — add an entry to project.json's",
      '`audio` array with a unique `id`, the `file` path, a `track` (0-3),',
      "`startFrame`, `durationInFrames`, `startFrom` and `volume`.",
      "",
      "`volume` is linear gain: 1 is unity, 0.5 is about -6dB, 2 is the ceiling.",
      "Music under a voiceover usually wants 0.2-0.4 — at 1 it competes with the",
      "narration instead of sitting behind it.",
      "",
      "`fadeInFrames` and `fadeOutFrames` ramp from and to silence. Give music a",
      "fade out rather than letting it stop dead at the end of the video: half a",
      "second (fps/2) is the smallest fade that does not sound like a cut, and a",
      "second reads as deliberate. Both default to 0.",
      "",
      "`muted` silences a clip without discarding its volume. Prefer removing the",
      "entry to muting one the user cannot see.",
      "",
      "Do NOT import it into a scene and render `<Audio>`: that plays in the",
      "preview but is dropped from the exported video, which only mixes audio",
      "listed in project.json.",
    ].join("\n");
  }
  if (engine === "three") {
    if ([".mp4", ".webm", ".mov"].includes(ext)) {
      return [
        `Import it: import clip from "../${rel}";`,
        "then load it through a video element the export's frame barrier can wait",
        "on — `THREE.VideoTexture` backed by a `<video>` you seek yourself, never",
        "a bare `fetch()`.",
      ].join("\n");
    }
    return [
      `Import it: import textureUrl from "../${rel}";`,
      "then load it through a loader wired to ctx.manager — e.g.",
      "`new THREE.TextureLoader(ctx.manager).load(textureUrl)` — never a bare",
      "`new Image()` or `fetch()`, which the export's frame barrier can't wait on.",
    ].join("\n");
  }
  if ([".mp4", ".webm", ".mov"].includes(ext)) {
    return `Import it: import clip from "../${rel}";  then <Video src={clip} />`;
  }
  return `Import it: import asset from "../${rel}";  then <Img src={asset} />`;
}

const MAX_ASSET_BYTES = 25 * 1024 * 1024;

/**
 * The file came down whole and was too big to keep.
 *
 * Its own type because one caller acts on it: `download_x_video` steps down to
 * a smaller rendition of the same clip, which only makes sense for this
 * failure and not for a 404 or a wrong content type.
 */
class AssetTooLargeError extends Error {}

/** content-type → extension, for URLs that don't carry a usable one. */
const ASSET_TYPES: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/avif": ".avif",
  "image/svg+xml": ".svg",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "audio/mpeg": ".mp3",
  "audio/wav": ".wav",
  "audio/mp4": ".m4a",
  "font/woff2": ".woff2",
};

/**
 * Fetch a remote file into `assets/`.
 *
 * A hot-linked URL in scene code is the most common way a finished video ends
 * up with a hole in it: the link rots, or the host blocks the renderer, and the
 * frame renders empty. Copying the bytes in makes the project self-contained —
 * and means an export works offline.
 */
async function downloadAsset(
  projectDir: string,
  url: string,
  preferred?: string,
  /**
   * Both raised only by `download_x_video`, which is fetching a whole video the
   * user asked for by name rather than a logo a scene happens to want: a
   * 1080p X clip is routinely 90MB, which is over the ceiling where a file that
   * size would be a mistake and over the time an image is allowed to take.
   */
  { maxBytes = MAX_ASSET_BYTES, timeoutMs = 30_000 }: { maxBytes?: number; timeoutMs?: number } = {},
): Promise<string> {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Only http(s) URLs can be saved, got ${parsed.protocol}`);
  }

  const response = await fetch(url, {
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
    headers: { accept: "image/*,video/*,audio/*,font/*,*/*;q=0.5" },
  });
  if (!response.ok) throw new Error(`${response.status} ${response.statusText} for ${url}`);

  const contentType = (response.headers.get("content-type") ?? "").split(";")[0]?.trim() ?? "";
  const known = ASSET_TYPES[contentType];
  if (!known && !/^(image|video|audio|font)\//.test(contentType)) {
    throw new Error(
      `${url} is ${contentType || "an unknown type"}, not a media file. If this is a page, find the direct file URL first.`,
    );
  }

  const body = Buffer.from(await response.arrayBuffer());
  if (body.byteLength === 0) throw new Error("The file was empty");
  if (body.byteLength > maxBytes) {
    throw new AssetTooLargeError(
      `The file is ${(body.byteLength / 1024 / 1024).toFixed(1)}MB, over the ${Math.round(maxBytes / 1024 / 1024)}MB limit`,
    );
  }

  const fromUrl = path.basename(decodeURIComponent(parsed.pathname));
  return saveAssetBytes(projectDir, body, preferred || fromUrl || "asset", known ?? "");
}

/**
 * Write bytes into `assets/` under a free name, and return the project-relative
 * path.
 *
 * Shared by everything that lands a file in the project — the downloader and
 * both generators — so there is one containment check and one collision rule
 * rather than three. `fallbackExt` is used only when the preferred name carries
 * no extension of its own.
 */

/**
 * Typing and click sounds, synthesised here rather than bought.
 *
 * Unlike the voiceover and SFX tools above, nothing in this pair leaves the
 * machine: `@genmotion/keysound` is arithmetic over a table of resonances, so a
 * typing run costs a tenth of a second of CPU, no credits and no network. That
 * is what makes it a tool the agent can use freely on every scene that shows
 * text being typed, where a generated SFX clip would be a charge and a
 * round-trip per take.
 *
 * The timing sidecar is the other half of the point. A typing sound and a
 * typing *animation* that were planned separately drift, and the drift is the
 * thing viewers notice without being able to name. So the plan is written next
 * to the audio as frame steps, and the scene draws from the same file the sound
 * came from.
 */

interface TypingToolArgs {
  profile?: string;
  wpm?: number;
  fitSeconds?: number;
  typoRate?: number;
  hesitation?: number;
  seed?: string;
  filename?: string;
}

/** The sidecar's name, derived from the audio's so the pair is obvious on disk. */
function timingPathFor(wavRel: string): string {
  return wavRel.replace(/\.wav$/i, ".timing.json");
}

async function generateTypingSound(
  session: ProjectSession,
  typed: string,
  args: TypingToolArgs,
): Promise<ToolResult> {
  const keysound = await import("@genmotion/keysound");
  const manifest = await readManifest(session.dir).catch(() => null);
  const fps = manifest?.fps ?? 30;

  let render;
  try {
    render = keysound.renderTyping(typed, {
      fps,
      ...(args.profile ? { profile: args.profile } : {}),
      ...(args.wpm !== undefined ? { wpm: args.wpm } : {}),
      ...(args.fitSeconds !== undefined ? { fitMs: args.fitSeconds * 1_000 } : {}),
      ...(args.typoRate !== undefined ? { typoRate: args.typoRate } : {}),
      ...(args.hesitation !== undefined ? { hesitation: args.hesitation } : {}),
      ...(args.seed ? { seed: args.seed } : {}),
    });
  } catch (err) {
    return failure(err instanceof Error ? err.message : String(err));
  }

  const stem = args.filename ?? "typing";
  const wavRel = await saveAssetBytes(session.dir, Buffer.from(render.wav), stem, ".wav");
  const timingRel = timingPathFor(wavRel);
  const durationInFrames = Math.max(1, Math.ceil((render.durationMs / 1_000) * fps));
  await fs.writeFile(
    path.join(session.dir, timingRel),
    `${JSON.stringify(
      {
        text: render.plan.text,
        fps,
        durationInFrames,
        durationMs: render.durationMs,
        keyboard: render.profile,
        effectiveWpm: render.plan.effectiveWpm,
        mistakes: render.plan.mistakes,
        // What the text says on each frame. A scene is a pure function of the
        // frame, so this is the only shape it can use.
        steps: render.steps ?? [],
      },
      null,
      2,
    )}\n`,
  );

  const asked = args.fitSeconds !== undefined ? ` (asked to fill ${args.fitSeconds}s)` : "";
  return text(
    [
      `Saved ${wavRel} — ${(render.durationMs / 1_000).toFixed(2)}s, ${durationInFrames} frames at ${fps}fps${asked}.`,
      `${render.plan.keystrokes.length} keystrokes at ${render.plan.effectiveWpm} wpm, keyboard "${render.profile}", ${render.plan.mistakes} corrected ${render.plan.mistakes === 1 ? "slip" : "slips"}.`,
      "",
      `The timings are in ${timingRel}: \`steps\` is \`{ frame, text }\`, one entry per frame the text changes on.`,
      "Drive the on-screen text from it so the picture and the sound are the same plan:",
      "",
      "```ts",
      `import timing from "../${timingRel}";`,
      "",
      "// `frame` is relative to the scene; add the frame the audio clip starts on.",
      "function typedSoFar(frame: number): string {",
      "  let shown = \"\";",
      "  for (const step of timing.steps) {",
      "    if (step.frame > frame) break;",
      "    shown = step.text;",
      "  }",
      "  return shown;",
      "}",
      "```",
      "",
      "Then put the WAV on the TIMELINE — an entry in project.json's `audio` array",
      "with a unique `id`, `file`, a `track` (0-3), `startFrame`, `durationInFrames`",
      "and `volume`. The clip's `startFrame` and the scene's frame 0 have to line up,",
      "or the keys land off the letters.",
      "",
      "Keys belong well under everything else in the mix: at least 6dB under any",
      "impact in the picture, so `volume` around 0.4-0.5 under narration and 0.6-0.7",
      "when the typing is the only sound. Do NOT import the WAV into a scene and",
      "render it there — that plays in the preview but is dropped from the export,",
      "which only mixes audio listed in project.json.",
    ].join("\n"),
  );
}

async function generateClickSound(
  session: ProjectSession,
  at: number[],
  args: { profile?: string; seed?: string; filename?: string },
): Promise<ToolResult> {
  const keysound = await import("@genmotion/keysound");
  const manifest = await readManifest(session.dir).catch(() => null);
  const fps = manifest?.fps ?? 30;

  let render;
  try {
    render = keysound.renderClicks(
      at.map((seconds) => seconds * 1_000),
      {
        ...(args.profile ? { profile: args.profile } : {}),
        ...(args.seed ? { seed: args.seed } : {}),
      },
    );
  } catch (err) {
    return failure(err instanceof Error ? err.message : String(err));
  }

  const wavRel = await saveAssetBytes(session.dir, Buffer.from(render.wav), args.filename ?? "click", ".wav");
  const durationInFrames = Math.max(1, Math.ceil((render.durationMs / 1_000) * fps));
  const merged = at.length - render.cues.length;
  return text(
    [
      `Saved ${wavRel} — ${render.cues.length} ${render.cues.length === 1 ? "click" : "clicks"} on "${render.profile}", ${(render.durationMs / 1_000).toFixed(2)}s, ${durationInFrames} frames at ${fps}fps.`,
      ...(merged > 0
        ? [
            `${merged} ${merged === 1 ? "click was" : "clicks were"} closer than 12ms to another and became one sound, which is what the ear does with them anyway.`,
          ]
        : []),
      "",
      "Put it on the timeline (project.json's `audio`) with `startFrame` on the frame",
      "the press happens — not the frame the thing it opens appears, which reads as",
      "late. `volume` 0.5-0.7; a click repeated through a demo wants to be quieter",
      "than one click in isolation.",
    ].join("\n"),
  );
}
