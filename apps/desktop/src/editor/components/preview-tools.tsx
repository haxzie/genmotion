"use client";

import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { usePlaybackStoreApi } from "@genmotion/player";
import { api } from "@/lib/api";
import { cx } from "@/components/ui";
import { useEditorStore, type PreviewTool } from "@/stores/editor-store";
import { useTabActive } from "../../tabs/active-tab";
import { flyToExports } from "../../tabs/fly-to-exports";

/**
 * Line icons, one colour, in the stroke the rest of the app is drawn with.
 * The dock used to mix two icon sets, both duotone, which read as a second
 * visual language next to the sidebar and the transport controls.
 */
function LineIcon({ children }: { children: React.ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className="size-[18px]"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {children}
    </svg>
  );
}

/** The pointer a design tool selects with: tip at the top left, notched tail. */
function CursorIcon() {
  return (
    <LineIcon>
      <path d="M5.5 4.5 18.5 9.7l-5.6 2.1a1.5 1.5 0 0 0-.88.88L9.9 18.3z" />
    </LineIcon>
  );
}

function DrawIcon() {
  return (
    <LineIcon>
      <path d="M14.5 5.5l4 4" />
      <path d="M16.3 3.7a2.1 2.1 0 0 1 3 3L8.6 17.4 4 18.5l1.1-4.6z" />
      <path d="M13 20h7" />
    </LineIcon>
  );
}

function CameraIcon() {
  return (
    <LineIcon>
      <path d="M4.5 7.5h2.8l1.5-2.2a1 1 0 0 1 .83-.45h4.74a1 1 0 0 1 .83.45l1.5 2.2h2.8a1.5 1.5 0 0 1 1.5 1.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18V9a1.5 1.5 0 0 1 1.5-1.5z" />
      <circle cx="12" cy="13" r="3.25" />
    </LineIcon>
  );
}

const TOOLS: {
  id: PreviewTool;
  label: string;
  hint: string;
  key: string;
  icon: () => React.ReactElement;
}[] = [
  {
    id: "select",
    label: "Select & comment",
    hint: "Click or drag over elements, then say what to change",
    key: "V",
    icon: CursorIcon,
  },
  {
    id: "draw",
    label: "Draw & comment",
    hint: "Sketch on the frame — hold ⇧ for a box — then say what to change",
    key: "D",
    icon: DrawIcon,
  },
];

/* `outline-none`: the dock says which tool is picked with its own lighter
   chip, and a focus ring on top of that reads as a second, competing state.
   Keyboard focus still announces itself — it opens the button's tooltip. */
export const toolButton =
  "flex size-8 items-center justify-center rounded-lg transition-colors outline-none";
export const toolIdle = "text-text-secondary hover:bg-surface-hover hover:text-text-primary";
/** The picked mode: a step lighter than the row it sits in, and nothing else. */
export const toolActive = "bg-surface-hover text-text-primary";

/** How long the pointer rests on a button before its tooltip shows. */
const TIP_DELAY_MS = 350;

/**
 * Which way a tooltip grows from its button. A dock at the edge of the editor
 * has a tooltip wider than itself, and centring it there puts half of it
 * outside the preview column — where it is clipped (the left dock, against
 * the chat) or off the window entirely (the right dock). So each dock grows
 * its tooltips towards the middle instead.
 */
export type TipAlign = "center" | "start" | "end";

const TIP_POSITION: Record<TipAlign, string> = {
  center: "left-1/2 -translate-x-1/2",
  start: "left-0",
  end: "right-0",
};
// Half of a dock button (size-8), so the arrow keeps pointing at it.
const TIP_ARROW: Record<TipAlign, string> = {
  center: "left-1/2 -translate-x-1/2",
  start: "left-4 -translate-x-1/2",
  end: "right-4 translate-x-1/2",
};

/**
 * A tooltip over a dock button: what it does, a line on how, and its key.
 *
 * Shown above the button since the dock sits under the preview. Its
 * own component rather than a `title` because a native tooltip can't carry
 * the key as a keycap or match the app, and appears on its own slow clock.
 */
export function Tip({
  label,
  hint,
  shortcut,
  align = "center",
}: {
  label: string;
  hint: string;
  shortcut?: string;
  align?: TipAlign;
}) {
  return (
    <motion.div
      role="tooltip"
      initial={{ opacity: 0, y: 4, scale: 0.97 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 4, scale: 0.97 }}
      transition={{ duration: 0.14, ease: [0.25, 1, 0.5, 1] }}
      className={cx(
        "pointer-events-none absolute bottom-full z-50 mb-2.5 w-max max-w-[220px] rounded-lg border border-border bg-surface-raised px-2.5 py-2 text-left shadow-[0_8px_28px_rgba(0,0,0,0.4)]",
        TIP_POSITION[align],
      )}
    >
      <div className="flex items-center gap-2">
        <span className="text-[0.857rem] font-medium text-text-primary">{label}</span>
        {shortcut && (
          <kbd className="rounded border border-border bg-surface px-1.5 py-px font-mono text-[0.7rem] leading-4 text-text-secondary">
            {shortcut}
          </kbd>
        )}
      </div>
      <p className="mt-0.5 text-[0.75rem] leading-snug text-text-tertiary">{hint}</p>
      {/* The little arrow, pointing at the button. */}
      <span
        aria-hidden
        className={cx(
          "absolute top-full size-2 -translate-y-1/2 rotate-45 border-b border-r border-border bg-surface-raised",
          TIP_ARROW[align],
        )}
      />
    </motion.div>
  );
}

/**
 * Hover and keyboard focus each open the tooltip; the pointer waits the
 * delay so sweeping across the dock doesn't flash three of them.
 */
export function useTip() {
  const [open, setOpen] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => clear, []);
  return {
    open,
    props(id: string) {
      return {
        onPointerEnter: () => {
          clear();
          timer.current = setTimeout(() => setOpen(id), TIP_DELAY_MS);
        },
        onPointerLeave: () => {
          clear();
          setOpen((current) => (current === id ? null : current));
        },
        // A click focuses the button too; only keyboard focus should open it,
        // or the tooltip would sit there after every press.
        onFocus: (e: React.FocusEvent<HTMLElement>) => {
          if (!e.currentTarget.matches(":focus-visible")) return;
          clear();
          setOpen(id);
        },
        onPointerDown: () => {
          clear();
          setOpen(null);
        },
        onBlur: () => setOpen((current) => (current === id ? null : current)),
      };
    },
  };
}

/**
 * The preview's tool dock, in the transport row under the stage.
 *
 * Two modes for the pointer and one action. Select is the inspector — hover,
 * click or marquee an element and say what to change about it. Draw is for
 * feedback that isn't about one element: circle a region, scribble where
 * something should go, and the marks go to the agent as a picture with the
 * note. Screenshot is not a mode: it files the frame under the playhead as a
 * PNG with the exports, and the chip flies to the Exports button to say so.
 *
 * Lives in the transport row under the preview, beside the frame readout —
 * never over the picture, so no part of the video is behind a button.
 */
export function PreviewTools({ projectId, className }: { projectId: string; className?: string }) {
  const tool = useEditorStore((s) => s.previewTool);
  const setTool = useEditorStore((s) => s.setPreviewTool);
  const playback = usePlaybackStoreApi();
  const tabActive = useTabActive();
  const [shooting, setShooting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shotRef = useRef<HTMLButtonElement>(null);
  const tip = useTip();

  // Single-letter shortcuts, the way a design tool does it — and only when
  // nothing is being typed and this tab is the one in front.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (!tabActive || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement;
      if (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable) {
        return;
      }
      const hit = TOOLS.find((t) => t.key.toLowerCase() === e.key.toLowerCase());
      if (hit) setTool(hit.id);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tabActive, setTool]);

  // A failed shot says why for a moment, then gets out of the way.
  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => setError(null), 4000);
    return () => clearTimeout(t);
  }, [error]);

  async function screenshot() {
    if (shooting) return;
    setShooting(true);
    setError(null);
    // Hold the frame: the picture is of where the playhead is now.
    playback.getState().pause();
    const frame = playback.getState().frame;
    try {
      await api(`/api/projects/${projectId}/screenshot`, { json: { frame } });
      const from = shotRef.current?.getBoundingClientRect();
      if (from) flyToExports(from, "png");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't capture the frame");
    } finally {
      setShooting(false);
    }
  }

  return (
    <div className={cx("flex flex-col items-center gap-1.5", className)}>
      {error && (
        <span className="max-w-xs truncate rounded-md border border-danger/40 bg-surface/95 px-2 py-1 text-[0.75rem] text-danger backdrop-blur-md">
          {error}
        </span>
      )}
      <div
        data-gm-tools
        className="flex items-center gap-0.5 rounded-xl border border-border bg-surface/90 p-1 shadow-[0_6px_24px_rgba(0,0,0,0.3)] backdrop-blur-md"
      >
        {TOOLS.map(({ id, label, hint, key, icon: Icon }) => (
          <div key={id} className="relative">
            <button
              type="button"
              onClick={() => setTool(id)}
              aria-label={label}
              aria-pressed={tool === id}
              className={cx(toolButton, tool === id ? "bg-accent text-white" : toolIdle)}
              {...tip.props(id)}
            >
              <Icon />
            </button>
            <AnimatePresence>
              {tip.open === id && <Tip label={label} hint={hint} shortcut={key} align="end" />}
            </AnimatePresence>
          </div>
        ))}
        <span aria-hidden className="mx-0.5 h-5 w-px bg-border" />
        <div className="relative">
          <button
            ref={shotRef}
            type="button"
            onClick={() => void screenshot()}
            disabled={shooting}
            aria-label="Screenshot this frame"
            className={cx(toolButton, toolIdle, "disabled:opacity-60")}
            {...tip.props("screenshot")}
          >
            {shooting ? (
              <span className="size-3.5 animate-spin rounded-full border-2 border-text-tertiary/40 border-t-text-primary" />
            ) : (
              <CameraIcon />
            )}
          </button>
          <AnimatePresence>
            {tip.open === "screenshot" && (
              <Tip
                label="Screenshot"
                hint="Save this frame as a PNG, filed with your exports"
                align="end"
              />
            )}
          </AnimatePresence>
        </div>
      </div>
    </div>
  );
}
