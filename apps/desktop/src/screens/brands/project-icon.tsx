import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { brandIcon } from "@genmotion/shared";
import { Spinner, cx } from "@/components/ui";
import type { BrandDetail } from "../../../electron/brands/service";
import { useBrandMutations, useBrandUpload } from "../../lib/use-brands";
import { useDismiss } from "../../lib/use-dismiss";
import { BrandMark } from "./brand-swatches";
import { IMAGE_FILE, LogoTile } from "./logo-image";

const EmojiGrid = lazy(() => import("./emoji-grid"));

/**
 * A button showing the current icon, and the popover that changes it: an
 * emoji, or an image of the user's own.
 *
 * It only reports the choice, because a project that does not exist yet has
 * nowhere to save one. It closes when the handler resolves, and shows the
 * message when one throws.
 */
export function IconPicker({
  preview,
  onEmoji,
  onFile,
  reset,
  large,
  onOpenChange,
}: {
  /** The icon as it stands, or null for the "add one" face. */
  preview: ReactNode | null;
  onEmoji: (emoji: string) => Promise<unknown> | void;
  onFile: (file: File) => Promise<unknown> | void;
  /** Offered at the foot of the popover when there is a choice to undo. */
  reset?: { label: string; run: () => Promise<unknown> | void };
  /** A tile to fill in on a form, centred, rather than a mark beside a title. */
  large?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpenState] = useState(false);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<"file" | "other" | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const busy = pending !== null;

  const setOpen = (next: boolean) => {
    setOpenState(next);
    onOpenChange?.(next);
  };
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  useDismiss(root, open, close);

  const run = async (kind: "file" | "other", action: () => Promise<unknown> | void) => {
    setError(null);
    setPending(kind);
    try {
      await action();
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPending(null);
    }
  };

  return (
    <div ref={root} className="relative shrink-0">
      <button
        ref={trigger}
        type="button"
        aria-label="Change project icon"
        title="Change icon"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setQuery("");
          setError(null);
          setOpen(!open);
        }}
        className={cx(
          "flex items-center justify-center outline-none transition-colors",
          large ? "size-16 rounded-2xl border border-border bg-surface-raised" : "size-10 rounded-lg",
          "hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent/40",
          open && "bg-surface-hover",
        )}
      >
        {preview ?? (
          <svg
            className={cx("text-text-tertiary", large ? "size-7" : "size-6")}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            aria-hidden
          >
            <circle cx="12" cy="12" r="8.5" />
            <path d="M8.5 14.2c.8 1.2 2 1.9 3.5 1.9s2.7-.7 3.5-1.9M9.2 9.7v.01M14.8 9.7v.01" />
          </svg>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Project icon"
          className={cx(
            "absolute top-full z-50 mt-2 w-[21rem] rounded-xl border border-border bg-surface-raised shadow-[0_12px_40px_rgba(0,0,0,0.45)]",
            large ? "left-1/2 -translate-x-1/2" : "left-0",
          )}
        >
          <div className="flex items-center gap-2 border-b border-border p-2">
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              // The picker can sit inside a form, which Enter would submit.
              onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
              autoFocus
              placeholder="Search emoji"
              aria-label="Search emoji"
              className="h-8 min-w-0 flex-1 rounded-md bg-transparent px-2 text-[0.857rem] text-text-primary outline-none placeholder:text-text-tertiary"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => input.current?.click()}
              className="flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-border px-2.5 text-[0.857rem] text-text-primary outline-none transition-colors hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-50"
            >
              {pending === "file" ? (
                <Spinner className="size-3.5" />
              ) : (
                <svg className="size-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M12 15.5V4.5M7.5 9 12 4.5 16.5 9M4.5 15.5v2a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-2" />
                </svg>
              )}
              Upload
            </button>
            <input
              ref={input}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file) return;
                if (!IMAGE_FILE.test(file.name)) {
                  setError("Use an SVG, PNG, JPG, WebP, GIF, AVIF or ICO image.");
                  return;
                }
                void run("file", () => onFile(file));
              }}
            />
          </div>

          {error && <p className="px-3 pt-2 text-[0.786rem] text-danger">{error}</p>}

          <Suspense
            fallback={
              <div className="flex h-72 items-center justify-center">
                <Spinner className="size-4" />
              </div>
            }
          >
            <EmojiGrid
              query={query}
              disabled={busy}
              onPick={(emoji) => void run("other", () => onEmoji(emoji))}
            />
          </Suspense>

          {reset && (
            <div className="border-t border-border p-1">
              <button
                type="button"
                disabled={busy}
                onClick={() => void run("other", reset.run)}
                className="w-full rounded-md px-2.5 py-1.5 text-left text-[0.857rem] text-text-secondary outline-none transition-colors hover:bg-surface-hover hover:text-text-primary focus-visible:bg-surface-hover disabled:opacity-50"
              >
                {reset.label}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** The icon beside a project's name. The same one is drawn on its folder. */
export function ProjectIcon({ project }: { project: BrandDetail }) {
  const { save } = useBrandMutations();
  const upload = useBrandUpload();
  const { id, icon } = project;

  return (
    <IconPicker
      preview={brandIcon(project) ? <BrandMark brand={project} className="size-8" /> : null}
      onEmoji={(emoji) => save.mutateAsync({ id, icon: { emoji } })}
      onFile={(file) => upload.mutateAsync({ id, dir: "logos", file, asIcon: true })}
      // Only for a choice somebody made: a logo the app fell back on is
      // removed where the logos are.
      {...(icon
        ? {
            reset: {
              label: "emoji" in icon && project.logos.length > 0 ? "Use the brand logo" : "Reset icon",
              run: () => save.mutateAsync({ id, icon: null }),
            },
          }
        : {})}
    />
  );
}

/** An icon chosen for a project that is still being made. */
export type DraftIcon = { emoji: string } | { file: File };

export function DraftIconPicker({
  icon,
  onChange,
  onOpenChange,
}: {
  icon: DraftIcon | null;
  onChange: (icon: DraftIcon | null) => void;
  onOpenChange: (open: boolean) => void;
}) {
  const file = icon && "file" in icon ? icon.file : null;
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file) return;
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => {
      setUrl(null);
      URL.revokeObjectURL(next);
    };
  }, [file]);

  return (
    <IconPicker
      large
      onOpenChange={onOpenChange}
      preview={
        icon && "emoji" in icon ? (
          <span className="text-[2.2rem] leading-none">{icon.emoji}</span>
        ) : url ? (
          <LogoTile src={url} className="size-12 rounded-xl" />
        ) : null
      }
      onEmoji={(emoji) => onChange({ emoji })}
      onFile={(next) => onChange({ file: next })}
      {...(icon ? { reset: { label: "Remove icon", run: () => onChange(null) } } : {})}
    />
  );
}
