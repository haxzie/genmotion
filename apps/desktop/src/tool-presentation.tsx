import { lazy, Suspense, useState, type ReactNode } from "react";
import {
  registerToolPresentation,
  registerToolPresentationFallback,
  type ToolPartLike,
} from "@/components/editor/tool-card";
import { parseMcpToolName } from "@genmotion/shared";
import { useMcpServers } from "./lib/use-mcp-servers";
import { questionsOf } from "./editor/components/ask-question-panel";
import { describeSendFailure, sendAnswers } from "./editor/components/composer-panel";
import { useEditorStore } from "@/stores/editor-store";
import { API_URL } from "@/lib/api";
import { Button } from "@/components/ui";

const CodeBlock = lazy(() => import("@/components/editor/code-block"));

/**
 * How the coding harness's tools read in the chat.
 *
 * The hosted agent has scene-shaped tools (`createScene`, `addAudio`); a Claude
 * Code turn has `Write`, `Edit`, `Grep` and our MCP tools instead. The card
 * chrome is the web app's — only the vocabulary is registered here, so every
 * call shows what it actually did rather than a raw tool name.
 */

function input(part: ToolPartLike): Record<string, unknown> {
  return (part.input ?? {}) as Record<string, unknown>;
}

function str(part: ToolPartLike, ...keys: string[]): string | undefined {
  const values = input(part);
  for (const key of keys) {
    const value = values[key];
    if (typeof value === "string" && value) return value;
  }
  return undefined;
}

/** First `max` characters, with an ellipsis when there was more. */
function truncate(value: string | undefined, max: number): string | undefined {
  if (!value) return undefined;
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/**
 * The agent asking for the browser back.
 *
 * A card in the transcript rather than a panel over the composer, because it
 * is about a specific moment in the conversation and reads as one: here is
 * the page, here is what I need you to do on it. Pressing Take over is three
 * things at once — the Browser tab comes to the front, it starts forwarding
 * the mouse and keyboard, and the page it names is opened — so that signing
 * in is the next thing the user does rather than a thing they have to go and
 * set up.
 *
 * The tool call is parked in the main process until one of these buttons
 * answers it (`waitForAnswer`), which is why it can afford to wait for a real
 * sign-in: the agent is genuinely stopped until then.
 */
function TakeoverCard({ part }: { part: ToolPartLike }) {
  const projectDir = useEditorStore((state) => state.projectDir);
  const requestView = useEditorStore((state) => state.requestView);
  const setBrowserControl = useEditorStore((state) => state.setBrowserControl);
  const [stage, setStage] = useState<"asking" | "handed" | "closed">("asking");
  const [error, setError] = useState<string | null>(null);

  const toolCallId = part.toolCallId;
  const reason = str(part, "reason");
  const url = str(part, "url");
  // The live page, not a cached thumbnail: this is the thing being handed
  // over, and it may have moved since the call was made.
  const preview = projectDir
    ? `${API_URL}/api/browse/frame?projectId=${encodeURIComponent(projectDir)}&for=${toolCallId ?? ""}`
    : null;

  // Once the turn has moved on, the card is history: show what it said and
  // nothing to press.
  if (part.state !== "input-available" || stage === "closed") {
    const text = outputText(part);
    return text ? <Text value={text} /> : null;
  }

  const answer = async (outcome: "done" | "cancelled") => {
    const res = await sendAnswers(toolCallId, { outcome });
    if (!res.ok) {
      setError(describeSendFailure(res));
      return;
    }
    setStage("closed");
  };

  const takeOver = () => {
    // Switch first and navigate behind it. Awaiting the load would leave the
    // button looking dead for the several seconds a sign-in page takes to
    // arrive — and the Browser tab shows the page loading anyway, which is
    // the honest place to watch it.
    if (url && projectDir) {
      void fetch(`${API_URL}/api/browse/navigate?projectId=${encodeURIComponent(projectDir)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url }),
      }).catch(() => {});
    }
    setBrowserControl(true);
    requestView("browser");
    setStage("handed");
  };

  return (
    <Body>
      <div className="flex flex-col gap-2.5 px-3 py-2.5">
        {reason && <p className="text-[0.857rem] text-text-primary">{reason}</p>}
        {url && (
          <p className="truncate font-mono text-[0.786rem] text-text-tertiary">{url}</p>
        )}
        {preview && (
          <div className="overflow-hidden rounded-lg border border-border bg-surface">
            <img
              src={preview}
              alt="The page waiting for you"
              className="block max-h-[180px] w-full object-cover object-top"
              onError={(e) => {
                // No page open yet — there is nothing to show, and the
                // buttons are the point of the card anyway.
                e.currentTarget.style.display = "none";
              }}
            />
          </div>
        )}
        {stage === "asking" ? (
          <div className="flex items-center gap-2">
            <Button size="sm" variant="primary" onClick={takeOver}>
              Take over
            </Button>
            <Button size="sm" variant="ghost" onClick={() => answer("cancelled")}>
              Cancel
            </Button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <span className="text-[0.786rem] text-text-tertiary">
              The browser is yours — press Done here when you have finished.
            </span>
            <Button size="sm" variant="primary" onClick={() => answer("done")}>
              Done
            </Button>
          </div>
        )}
        {error && <p className="text-[0.786rem] text-warning">{error}</p>}
      </div>
    </Body>
  );
}

/** Project-relative where possible, basename otherwise — full paths are noise. */
function shortPath(file: string | undefined): string | undefined {
  if (!file) return undefined;
  const parts = file.split("/");
  const at = parts.lastIndexOf("scenes") >= 0 ? parts.lastIndexOf("scenes") : parts.lastIndexOf("components");
  return at >= 0 ? parts.slice(at).join("/") : parts[parts.length - 1];
}

/** Tool results arrive as a string, or as MCP content blocks. */
function outputText(part: ToolPartLike): string {
  const output = (part as { output?: unknown }).output;
  if (typeof output === "string") return output;
  if (Array.isArray(output)) {
    return output
      .map((block) =>
        block && typeof block === "object" && "text" in block
          ? String((block as { text: unknown }).text)
          : typeof block === "string"
            ? block
            : "",
      )
      .filter(Boolean)
      .join("\n");
  }
  if (output && typeof output === "object" && "text" in output) {
    return String((output as { text: unknown }).text);
  }
  return output === undefined ? "" : JSON.stringify(output, null, 2);
}

function Body({ children }: { children: ReactNode }) {
  return <div className="max-h-[420px] overflow-auto">{children}</div>;
}

function Text({ value, tone }: { value: string; tone?: "warning" }) {
  if (!value.trim()) {
    return <Body><p className="px-3 py-2 text-[0.786rem] text-text-tertiary">No output.</p></Body>;
  }
  return (
    <Body>
      <pre
        className={`whitespace-pre-wrap px-3 py-2 font-mono text-[0.786rem] leading-relaxed ${
          tone === "warning" ? "text-warning" : "text-text-secondary"
        }`}
      >
        {value}
      </pre>
    </Body>
  );
}

function Code({ code }: { code: string }) {
  return (
    <Body>
      <Suspense fallback={<p className="px-3 py-2 text-[0.786rem] text-text-tertiary">Loading…</p>}>
        <CodeBlock code={code} />
      </Suspense>
    </Body>
  );
}

const FileGlyph = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 16 16" className={`size-3.5 shrink-0 ${className ?? ""}`} fill="none" stroke="currentColor" strokeWidth="1.4">
    <path d="M9 1.5H4.5A1.5 1.5 0 0 0 3 3v10a1.5 1.5 0 0 0 1.5 1.5h7A1.5 1.5 0 0 0 13 13V5.5L9 1.5Z" />
    <path d="M9 1.5V5.5H13" />
  </svg>
);
const PencilGlyph = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 16 16" className={`size-3.5 shrink-0 ${className ?? ""}`} fill="none" stroke="currentColor" strokeWidth="1.4">
    <path d="M11.5 2.5l2 2L6 12H4v-2l7.5-7.5Z" strokeLinejoin="round" />
  </svg>
);
const EyeGlyph = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 16 16" className={`size-3.5 shrink-0 ${className ?? ""}`} fill="none" stroke="currentColor" strokeWidth="1.4">
    <path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z" />
    <circle cx="8" cy="8" r="2" />
  </svg>
);
const SearchGlyph = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 16 16" className={`size-3.5 shrink-0 ${className ?? ""}`} fill="none" stroke="currentColor" strokeWidth="1.4">
    <circle cx="7" cy="7" r="4.5" />
    <path d="M10.5 10.5L14 14" strokeLinecap="round" />
  </svg>
);
const CheckGlyph = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 16 16" className={`size-3.5 shrink-0 ${className ?? ""}`} fill="none" stroke="currentColor" strokeWidth="1.4">
    <circle cx="8" cy="8" r="6" />
    <path d="M5.5 8.2l1.8 1.8L10.5 6.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
const GlobeGlyph = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 16 16" className={`size-3.5 shrink-0 ${className ?? ""}`} fill="none" stroke="currentColor" strokeWidth="1.4">
    <circle cx="8" cy="8" r="6.2" />
    <path d="M1.9 8h12.2M8 1.8c1.7 1.9 2.6 4 2.6 6.2S9.7 12.3 8 14.2C6.3 12.3 5.4 10.2 5.4 8S6.3 3.7 8 1.8Z" />
  </svg>
);
// The browser the agent drives, and the one mark on all four browsing tools:
// a run of them in the transcript reads as one trip through a website. A
// browser window rather than Chrome's own wheel because what opens is an
// Electron window, not Chrome — borrowing Google's mark for it would be both
// a trademark to answer for and a thing that is not true.
const BrowserGlyph = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 16 16" className={`size-3.5 shrink-0 ${className ?? ""}`} fill="none" stroke="currentColor" strokeWidth="1.4">
    <rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1.6" />
    <path d="M1.8 6.2h12.4" />
    <circle cx="4.1" cy="4.5" r="0.55" fill="currentColor" stroke="none" />
    <circle cx="6.1" cy="4.5" r="0.55" fill="currentColor" stroke="none" />
  </svg>
);
const DownloadGlyph = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 16 16" className={`size-3.5 shrink-0 ${className ?? ""}`} fill="none" stroke="currentColor" strokeWidth="1.4">
    <path d="M8 2.5v7m0 0L5.2 6.7M8 9.5l2.8-2.8" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M2.5 11v1.5A1.5 1.5 0 0 0 4 14h8a1.5 1.5 0 0 0 1.5-1.5V11" strokeLinecap="round" />
  </svg>
);
const TerminalGlyph = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 16 16" className={`size-3.5 shrink-0 ${className ?? ""}`} fill="none" stroke="currentColor" strokeWidth="1.4">
    <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" />
    <path d="M4.5 6l2 2-2 2M8.5 10.5h3.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
// Heroicons "command-line" (solid) — used for the Bash tool specifically, so
// it reads distinctly from Codex's Shell (TerminalGlyph, above).
const CommandLineGlyph = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 16 16" className={`size-3.5 shrink-0 ${className ?? ""}`} fill="currentColor">
    <path
      fillRule="evenodd"
      clipRule="evenodd"
      d="M2 4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2zm2.22 1.97a.75.75 0 0 0 0 1.06l.97.97l-.97.97a.75.75 0 1 0 1.06 1.06l1.5-1.5a.75.75 0 0 0 0-1.06l-1.5-1.5a.75.75 0 0 0-1.06 0M8.75 8.5a.75.75 0 0 0 0 1.5h2.5a.75.75 0 0 0 0-1.5z"
    />
  </svg>
);
const QuestionGlyph = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 16 16" className={`size-3.5 shrink-0 ${className ?? ""}`} fill="none" stroke="currentColor" strokeWidth="1.4">
    <circle cx="8" cy="8" r="6.2" />
    <path d="M6.2 6.1a1.85 1.85 0 1 1 2.3 1.85c-.4.12-.5.4-.5.75v.4" strokeLinecap="round" />
    <path d="M8 11.6h.01" strokeLinecap="round" />
  </svg>
);
const SoundGlyph = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 16 16" className={`size-3.5 shrink-0 ${className ?? ""}`} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
    <path d="M2.5 6.5v3h2l3 2.5v-8l-3 2.5z" />
    <path d="M10 6a3 3 0 0 1 0 4M12 4a5.5 5.5 0 0 1 0 8" />
  </svg>
);

const KeyboardGlyph = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 16 16" className={`size-3.5 shrink-0 ${className ?? ""}`} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
    <rect x="1" y="4" width="14" height="8" rx="1.5" />
    <path d="M3.5 6.5h.01M6 6.5h.01M8.5 6.5h.01M11 6.5h.01M13 6.5h.01M5 9.5h6" />
  </svg>
);
const MicGlyph = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 16 16" className={`size-3.5 shrink-0 ${className ?? ""}`} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
    <rect x="6" y="1.5" width="4" height="8" rx="2" />
    <path d="M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2.5" />
  </svg>
);
const ImageGlyph = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 16 16" className={`size-3.5 shrink-0 ${className ?? ""}`} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
    <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" />
    <circle cx="5.5" cy="6.5" r="1" />
    <path d="m2 11.5 3.5-3.5 2.5 2.5 2-2 4 4" />
  </svg>
);
const ListGlyph = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 16 16" className={`size-3.5 shrink-0 ${className ?? ""}`} fill="none" stroke="currentColor" strokeWidth="1.4">
    <path d="M5.5 4h8M5.5 8h8M5.5 12h8M2.5 4h.01M2.5 8h.01M2.5 12h.01" strokeLinecap="round" />
  </svg>
);


const PlugGlyph = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 24 24" className={`size-3.5 shrink-0 ${className ?? ""}`} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4" />
  </svg>
);
/** A skill: the recipe, not the search. */
const SkillGlyph = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 16 16" className={`size-3.5 shrink-0 ${className ?? ""}`} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
    <path d="M2 14 9.5 6.5" />
    <path d="M11.4 1.4l.75 1.85 1.85.75-1.85.75-.75 1.85-.75-1.85-1.85-.75 1.85-.75.75-1.85Z" />
    <path d="M5 2.4l.42 1.04 1.04.42-1.04.42L5 5.32l-.42-1.04-1.04-.42 1.04-.42L5 2.4Z" />
  </svg>
);
/**
 * A strip of film: the scene library.
 *
 * The sprockets are the whole glyph. Without them a framed rectangle divided
 * into cells reads as a table at 14px, which is what the first attempt did.
 */
const FilmGlyph = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 16 16" className={`size-3.5 shrink-0 ${className ?? ""}`} fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round">
    <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" />
    <path d="M4.6 2.5v11M11.4 2.5v11" />
    <path d="M2.9 5.1h.4M2.9 8h.4M2.9 10.9h.4M12.7 5.1h.4M12.7 8h.4M12.7 10.9h.4" strokeLinecap="round" strokeWidth="1.5" />
  </svg>
);
/** Two frames, one laid over the other: borrowing a scene rather than reading it. */
const ForkGlyph = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 16 16" className={`size-3.5 shrink-0 ${className ?? ""}`} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round">
    <rect x="5.5" y="5.5" width="9" height="9" rx="1.5" />
    <path d="M10.5 3.5V3a1.5 1.5 0 0 0-1.5-1.5H3A1.5 1.5 0 0 0 1.5 3v6A1.5 1.5 0 0 0 3 10.5h.5" strokeLinecap="round" />
  </svg>
);
/**
 * Three swatches: the brand's palette.
 *
 * A painter's palette was the obvious drawing and the wrong one — at this size
 * the thumb-hole and the paint dots collapse into a broken circle. Swatches
 * survive being small, and one filled chip says which is the primary.
 */
const BrandGlyph = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 16 16" className={`size-3.5 shrink-0 ${className ?? ""}`} fill="none" stroke="currentColor" strokeWidth="1.3">
    <rect x="1.2" y="4.5" width="4.1" height="7" rx="1.1" fill="currentColor" stroke="none" />
    <rect x="6" y="4.5" width="4.1" height="7" rx="1.1" />
    <rect x="10.8" y="4.5" width="4" height="7" rx="1.1" />
  </svg>
);

registerToolPresentation({
  // The card itself lives above the composer (`AskQuestionPanel`), and
  // `chat-panel` keeps the call out of the transcript entirely. The entry is
  // kept for its vocabulary — the label and icon a digest line would use.
  AskUserQuestion: {
    labels: { active: "Waiting for your answer", done: "Asked a question" },
    icon: QuestionGlyph,
    subject: (part) => questionsOf(part.input)[0]?.header,
  },

  Write: {
    labels: { active: "Writing file", done: "Wrote file" },
    icon: FileGlyph,
    subject: (part) => shortPath(str(part, "file_path")),
    body: (part) => {
      const content = str(part, "content");
      return content ? <Code code={content} /> : <Text value={outputText(part)} />;
    },
  },

  Edit: {
    labels: { active: "Editing file", done: "Edited file" },
    icon: PencilGlyph,
    subject: (part) => shortPath(str(part, "file_path")),
    body: (part) => {
      const before = str(part, "old_string");
      const after = str(part, "new_string");
      if (!before && !after) return <Text value={outputText(part)} />;
      return (
        <Body>
          <div className="divide-y divide-border">
            <pre className="whitespace-pre-wrap bg-danger/5 px-3 py-2 font-mono text-[0.786rem] text-danger/90">
              {before}
            </pre>
            <pre className="whitespace-pre-wrap bg-success/5 px-3 py-2 font-mono text-[0.786rem] text-success/90">
              {after}
            </pre>
          </div>
        </Body>
      );
    },
  },

  Read: {
    labels: { active: "Reading file", done: "Read file" },
    icon: EyeGlyph,
    subject: (part) => shortPath(str(part, "file_path")),
    body: (part) => <Text value={outputText(part)} />,
  },

  Glob: {
    labels: { active: "Finding files", done: "Found files" },
    icon: SearchGlyph,
    subject: (part) => str(part, "pattern"),
    body: (part) => <Text value={outputText(part)} />,
  },

  Grep: {
    labels: { active: "Searching the project", done: "Searched the project" },
    icon: SearchGlyph,
    subject: (part) => str(part, "pattern"),
    body: (part) => <Text value={outputText(part)} />,
  },

  TodoWrite: {
    labels: { active: "Planning", done: "Updated the plan" },
    icon: ListGlyph,
    subject: () => undefined,
    body: (part) => {
      const todos = input(part).todos;
      if (!Array.isArray(todos)) return <Text value={outputText(part)} />;
      return (
        <Body>
          <ul className="px-3 py-2 text-[0.786rem]">
            {todos.map((todo, i) => {
              const item = todo as { content?: string; status?: string };
              const done = item.status === "completed";
              return (
                <li
                  key={i}
                  className={done ? "text-text-tertiary line-through" : "text-text-secondary"}
                >
                  {done ? "✓" : "○"} {item.content ?? ""}
                </li>
              );
            })}
          </ul>
        </Body>
      );
    },
  },

  ToolSearch: {
    labels: { active: "Loading tools", done: "Loaded tools" },
    icon: SearchGlyph,
    subject: (part) => str(part, "query"),
    body: (part) => <Text value={outputText(part)} />,
  },

  WebSearch: {
    labels: { active: "Searching the web", done: "Searched the web" },
    icon: GlobeGlyph,
    subject: (part) => str(part, "query"),
    body: (part) => <Text value={outputText(part)} />,
  },

  WebFetch: {
    labels: { active: "Reading a page", done: "Read a page" },
    icon: GlobeGlyph,
    subject: (part) => {
      const url = str(part, "url");
      try {
        return url ? new URL(url).hostname.replace(/^www\./, "") : undefined;
      } catch {
        return url;
      }
    },
    body: (part) => <Text value={outputText(part)} />,
  },

  /**
   * The command itself is rarely the news — the model's own `description` of
   * what it does (see `BashInput`) is, so that's what shows both collapsed
   * (as the subject, in place of the raw command) and first in the expanded
   * body, with the actual command right under it for anyone who wants the
   * literal invocation.
   */
  Bash: {
    labels: { active: "Running a command", done: "Ran a command" },
    icon: CommandLineGlyph,
    subject: (part) =>
      str(part, "description") ?? str(part, "command")?.split("\n")[0]?.slice(0, 80),
    body: (part) => {
      const description = str(part, "description");
      const command = str(part, "command");
      const output = [part.output?.stdout, part.output?.stderr].filter(Boolean).join("\n");
      return (
        <Body>
          <div className="divide-y divide-border">
            {description && (
              <p className="px-3 py-2 text-[0.786rem] leading-relaxed text-text-secondary">
                {description}
              </p>
            )}
            {command && (
              <pre className="whitespace-pre-wrap px-3 py-2 font-mono text-[0.786rem] text-text-primary">
                {command}
              </pre>
            )}
            {output.trim() ? (
              <pre className="whitespace-pre-wrap px-3 py-2 font-mono text-[0.786rem] leading-relaxed text-text-secondary">
                {output}
              </pre>
            ) : (
              <p className="px-3 py-2 text-[0.786rem] text-text-tertiary">No output.</p>
            )}
          </div>
        </Body>
      );
    },
  },

  /**
   * Codex edits through a sandboxed shell rather than Read/Write/Edit tools, so
   * a turn shows commands and patches where a Claude turn shows file calls.
   */
  Shell: {
    labels: { active: "Running a command", done: "Ran a command" },
    icon: TerminalGlyph,
    subject: (part) => {
      const command = str(part, "command");
      // Codex wraps everything in `/bin/zsh -lc '…'`; the shell isn't the news.
      const inner = command?.match(/^\S*sh\s+-l?c\s+(['"])([\s\S]*)\1$/)?.[2] ?? command;
      return inner?.split("\n")[0]?.slice(0, 80);
    },
    body: (part) => <Text value={outputText(part)} />,
  },

  FileChange: {
    labels: { active: "Editing files", done: "Edited files" },
    icon: PencilGlyph,
    subject: (part) => {
      const changes = input(part).changes;
      if (!Array.isArray(changes) || changes.length === 0) return undefined;
      const first = shortPath(String((changes[0] as { path?: string })?.path ?? ""));
      return changes.length > 1 ? `${first} +${changes.length - 1}` : first;
    },
    body: (part) => {
      const changes = input(part).changes;
      if (!Array.isArray(changes)) return <Text value={outputText(part)} />;
      return (
        <Body>
          <ul className="px-3 py-2 font-mono text-[0.786rem] text-text-secondary">
            {changes.map((change, i) => {
              const item = change as { path?: string; kind?: string };
              return (
                <li key={i}>
                  <span className="text-text-tertiary">{item.kind ?? "update"}</span>{" "}
                  {item.path ?? ""}
                </li>
              );
            })}
          </ul>
        </Body>
      );
    },
  },

  mcp__genmotion__save_asset: {
    labels: { active: "Saving asset", done: "Saved asset" },
    icon: DownloadGlyph,
    subject: (part) => {
      const url = str(part, "url");
      return str(part, "filename") ?? (url ? url.split("/").pop() : undefined);
    },
    body: (part) => {
      const text = outputText(part);
      return <Text value={text} tone={text.startsWith("FAILED") ? "warning" : undefined} />;
    },
  },

  mcp__genmotion__download_x_video: {
    labels: { active: "Getting video from X", done: "Got video from X" },
    icon: DownloadGlyph,
    subject: (part) => str(part, "filename") ?? str(part, "url"),
    body: (part) => {
      const text = outputText(part);
      return <Text value={text} tone={text.startsWith("FAILED") ? "warning" : undefined} />;
    },
  },

  mcp__genmotion__validate_scene: {
    labels: { active: "Checking scene", done: "Checked scene" },
    icon: CheckGlyph,
    subject: (part) => shortPath(str(part, "file")),
    body: (part) => {
      const text = outputText(part);
      return <Text value={text} tone={text.startsWith("INVALID") ? "warning" : undefined} />;
    },
  },

  mcp__genmotion__capture_frames: {
    labels: { active: "Looking at the video", done: "Looked at the video" },
    icon: ImageGlyph,
    subject: (part) => shortPath(str(part, "scene")) ?? str(part, "at"),
    // The frame itself isn't here — it goes to the model and is stripped before
    // the transcript, so what's left is where it landed and which moment it was.
    body: (part) => {
      const text = outputText(part);
      return <Text value={text} tone={text.startsWith("FAILED") ? "warning" : undefined} />;
    },
  },

  mcp__genmotion__github_stargazers: {
    labels: { active: "Fetching stargazers", done: "Fetched stargazers" },
    icon: ListGlyph,
    subject: (part) => {
      const owner = str(part, "owner");
      const repo = str(part, "repo");
      return owner && repo ? `${owner}/${repo}` : undefined;
    },
    body: (part) => {
      const text = outputText(part);
      return <Text value={text} tone={text.startsWith("FAILED") ? "warning" : undefined} />;
    },
  },

  mcp__genmotion__project_overview: {
    labels: { active: "Reading the timeline", done: "Read the timeline" },
    icon: ListGlyph,
    subject: () => undefined,
    body: (part) => <Text value={outputText(part)} />,
  },

  mcp__genmotion__generate_voiceover: {
    labels: { active: "Recording voiceover", done: "Recorded voiceover" },
    icon: MicGlyph,
    // The script itself, trimmed — it is what the user actually wants to check,
    // and a filename they did not choose tells them nothing.
    subject: (part) => truncate(str(part, "text"), 60),
    body: (part) => {
      const text = outputText(part);
      return <Text value={text} tone={text.startsWith("FAILED") ? "warning" : undefined} />;
    },
  },

  // Like `AskUserQuestion`, the picker itself lives above the composer
  // (`VoicePickerPanel`) and `chat-panel` keeps the call out of the transcript.
  mcp__genmotion__pick_voice: {
    labels: { active: "Waiting for you to pick a voice", done: "Picked a voice" },
    icon: MicGlyph,
    subject: () => undefined,
  },

  mcp__genmotion__generate_sfx: {
    labels: { active: "Making a sound effect", done: "Made a sound effect" },
    icon: SoundGlyph,
    subject: (part) => truncate(str(part, "text"), 60),
    body: (part) => {
      const text = outputText(part);
      return <Text value={text} tone={text.startsWith("FAILED") ? "warning" : undefined} />;
    },
  },

  mcp__genmotion__generate_typing_sound: {
    labels: { active: "Typing it out", done: "Made the typing sound" },
    icon: KeyboardGlyph,
    // The text being typed, which is what the user wants to check — the
    // keyboard it used is in the output.
    subject: (part) => truncate(str(part, "text"), 60),
    body: (part) => {
      const text = outputText(part);
      return <Text value={text} tone={text.startsWith("FAILED") ? "warning" : undefined} />;
    },
  },

  mcp__genmotion__generate_click_sound: {
    labels: { active: "Making the clicks", done: "Made the clicks" },
    icon: SoundGlyph,
    subject: () => undefined,
    body: (part) => {
      const text = outputText(part);
      return <Text value={text} tone={text.startsWith("FAILED") ? "warning" : undefined} />;
    },
  },

  // Like the voice picker, the list itself lives above the composer
  // (`KeyboardPickerPanel`) and `chat-panel` keeps the call out of the transcript.
  mcp__genmotion__pick_keyboard_sound: {
    labels: { active: "Waiting for you to pick a sound", done: "Picked a sound" },
    icon: KeyboardGlyph,
    subject: () => undefined,
  },

  mcp__genmotion__search_skills: {
    labels: { active: "Finding the right skill", done: "Found the right skill" },
    icon: SkillGlyph,
    subject: (part) => truncate(str(part, "query"), 60),
    body: (part) => <Text value={outputText(part)} />,
  },

  mcp__genmotion__search_scenes: {
    labels: { active: "Searching the scene library", done: "Searched the scene library" },
    icon: FilmGlyph,
    // The query if there is one; a bare template means "show me its whole arc".
    subject: (part) => truncate(str(part, "query"), 60) ?? str(part, "template") ?? str(part, "beat"),
    body: (part) => <Text value={outputText(part)} />,
  },

  mcp__genmotion__get_scene: {
    labels: { active: "Reading a scene", done: "Read a scene" },
    icon: EyeGlyph,
    subject: (part) => str(part, "id"),
    body: (part) => <Text value={outputText(part)} />,
  },

  mcp__genmotion__fork_scene: {
    labels: { active: "Borrowing a scene", done: "Borrowed a scene" },
    icon: ForkGlyph,
    subject: (part) => str(part, "name") ?? str(part, "id"),
    body: (part) => {
      const text = outputText(part);
      return <Text value={text} tone={text.startsWith("FAILED") ? "warning" : undefined} />;
    },
  },

  mcp__genmotion__brand_overview: {
    labels: { active: "Reading the project", done: "Read the project" },
    icon: BrandGlyph,
    subject: () => undefined,
    body: (part) => <Text value={outputText(part)} />,
  },

  mcp__genmotion__read_project_memory: {
    labels: { active: "Reading the project's memory", done: "Read the project's memory" },
    icon: BrandGlyph,
    subject: () => undefined,
    body: (part) => <Text value={outputText(part)} />,
  },

  mcp__genmotion__update_project_memory: {
    labels: { active: "Updating the project's memory", done: "Updated the project's memory" },
    icon: BrandGlyph,
    subject: () => undefined,
    // What was written, which is the part worth reading back; the tool's own
    // answer is only a character count.
    body: (part) => {
      const text = outputText(part);
      return text.startsWith("FAILED") ? <Text value={text} tone="warning" /> : <Text value={str(part, "content") ?? text} />;
    },
  },

  mcp__genmotion__use_brand_asset: {
    labels: { active: "Taking a project file", done: "Took a project file" },
    icon: BrandGlyph,
    subject: (part) => shortPath(str(part, "filename", "file")),
    body: (part) => {
      const text = outputText(part);
      return <Text value={text} tone={text.startsWith("FAILED") ? "warning" : undefined} />;
    },
  },

  mcp__genmotion__validate_composition: {
    labels: { active: "Checking the composition", done: "Checked the composition" },
    icon: CheckGlyph,
    subject: () => undefined,
    body: (part) => {
      const text = outputText(part);
      return <Text value={text} tone={/^(FAILED|INVALID)/.test(text) ? "warning" : undefined} />;
    },
  },

  mcp__genmotion__search_plugins: {
    labels: { active: "Looking for an integration", done: "Looked for an integration" },
    icon: PlugGlyph,
    subject: (part) => truncate(str(part, "query"), 60),
    body: (part) => <Text value={outputText(part)} />,
  },

  // Like `pick_voice`, the thing the user acts on is not a tool line: the
  // offer is a callout `chat-panel` renders in the transcript on its own, and
  // it keeps the call out of the accordion entirely. A Connect button folded
  // inside a collapsed row is a button nobody presses.
  mcp__genmotion__recommend_integration: {
    labels: { active: "Suggesting an integration", done: "Suggested an integration" },
    icon: PlugGlyph,
    subject: (part) => str(part, "serverId"),
  },

  // Browsing. The screenshot goes to the model and is stripped before the
  // transcript, so the card carries the page it looked at and what the tool
  // read there — enough for the user to see where a colour or a line of copy
  // in their video came from.
  mcp__genmotion__browse_page: {
    labels: { active: "Opening page", done: "Looked at page" },
    icon: BrowserGlyph,
    subject: (part) => str(part, "url"),
    body: (part) => {
      const text = outputText(part);
      return <Text value={text} tone={text.startsWith("FAILED") ? "warning" : undefined} />;
    },
  },

  mcp__genmotion__browse_act: {
    labels: { active: "Using the page", done: "Used the page" },
    icon: BrowserGlyph,
    subject: (part) => {
      const values = input(part);
      const scroll = typeof values.scroll === "string" ? `scroll ${values.scroll}` : undefined;
      return (
        str(part, "click") ??
        (str(part, "type") ? `type "${truncate(str(part, "type"), 30)}"` : undefined) ??
        str(part, "press") ??
        scroll ??
        str(part, "wait_for")
      );
    },
    body: (part) => {
      const text = outputText(part);
      return <Text value={text} tone={text.startsWith("FAILED") ? "warning" : undefined} />;
    },
  },

  mcp__genmotion__browse_capture: {
    labels: { active: "Screenshotting page", done: "Screenshotted page" },
    icon: BrowserGlyph,
    subject: (part) => str(part, "selector") ?? str(part, "filename"),
    body: (part) => {
      const text = outputText(part);
      return <Text value={text} tone={text.startsWith("FAILED") ? "warning" : undefined} />;
    },
  },

  mcp__genmotion__request_takeover: {
    labels: { active: "Asking you to take over", done: "Asked you to take over" },
    icon: BrowserGlyph,
    // The card *is* the request: a Take over button folded inside an
    // accordion is a button nobody presses, and the turn is parked behind it.
    expandWhileRunning: true,
    subject: (part) => truncate(str(part, "reason"), 70),
    body: (part) => <TakeoverCard part={part} />,
  },

  mcp__genmotion__browse_inspect: {
    labels: { active: "Reading the design", done: "Read the design" },
    icon: BrowserGlyph,
    subject: () => undefined,
    body: (part) => {
      const text = outputText(part);
      return <Text value={text} tone={text.startsWith("FAILED") ? "warning" : undefined} />;
    },
  },

  mcp__genmotion__generate_image: {
    labels: { active: "Generating image", done: "Generated image" },
    icon: ImageGlyph,
    subject: (part) => truncate(str(part, "prompt"), 60),
    body: (part) => {
      const text = outputText(part);
      return <Text value={text} tone={text.startsWith("FAILED") ? "warning" : undefined} />;
    },
  },
});

/**
 * The mark on a call to a user's MCP server: the server's own icon, looked up
 * from the same list the Plugins tab draws, with the plug for a server that
 * has since been removed — the transcript outlives the config.
 */
function McpServerGlyph({ server, className }: { server: string; className?: string }) {
  const { servers } = useMcpServers();
  const iconUrl = servers?.find((s) => s.id === server)?.iconUrl;
  return iconUrl ? (
    <img src={iconUrl} alt="" className={`size-3.5 shrink-0 rounded-[3px] object-contain ${className ?? ""}`} />
  ) : (
    <PlugGlyph className={className} />
  );
}

/**
 * A tool from one of the user's MCP servers. Nothing here knows what it does,
 * so the card says who it belongs to and shows what came back — which, for a
 * server the user chose, is usually what they want to read anyway.
 */
registerToolPresentationFallback((name) => {
  const mcp = parseMcpToolName(name);
  if (!mcp || mcp.server === "genmotion") return undefined;
  const tool = mcp.tool.replace(/[_-]+/g, " ");
  return {
    labels: { active: `Using ${tool}`, done: `Used ${tool}` },
    icon: (props) => <McpServerGlyph server={mcp.server} {...props} />,
    subject: () => mcp.server,
    body: (part) => <Text value={outputText(part)} />,
  };
});

/** A wrench: one of ours with no card of its own yet. */
const ToolGlyph = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 16 16" className={`size-3.5 shrink-0 ${className ?? ""}`} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
    <path d="M10.3 1.9a3.6 3.6 0 0 0-4.2 4.7L2 10.7a1.6 1.6 0 0 0 2.3 2.3l4.1-4.1a3.6 3.6 0 0 0 4.7-4.2l-2 2-1.8-.5-.5-1.8 2-2Z" />
  </svg>
);

/**
 * One of ours that nothing above claims.
 *
 * Every GenMotion tool deserves its own card, and the eight that reach the
 * chat have one. This is for the next one somebody adds: a readable label and
 * a mark, rather than `mcp__genmotion__whatever` beside a grey dot, which is
 * what the transcript showed for months because the MCP fallback skipped our
 * own server on purpose.
 */
registerToolPresentationFallback((name) => {
  const mcp = parseMcpToolName(name);
  if (!mcp || mcp.server !== "genmotion") return undefined;
  const tool = mcp.tool.replace(/[_-]+/g, " ");
  return {
    labels: { active: `Using ${tool}`, done: `Used ${tool}` },
    icon: ToolGlyph,
    subject: () => undefined,
    body: (part) => {
      const text = outputText(part);
      return <Text value={text} tone={/^(FAILED|INVALID)/.test(text) ? "warning" : undefined} />;
    },
  };
});
