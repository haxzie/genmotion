import { useEffect, useRef, useState } from "react";
import { cx } from "@/components/ui";
import type { BrandSummary } from "@genmotion/shared";
import { useAttachedBrand, useBrands } from "./lib/use-brands";
import { usePendingBrandStore } from "./screens/pending-brand-store";
import { BrandMark, Swatches } from "./screens/brands/brand-swatches";
import { useTabsStore } from "./tabs/tabs-store";

/**
 * Which project this video belongs to, and so which instructions, files and
 * brand the agent works from.
 *
 * Sits with the harness, engine and folder pickers rather than being an
 * attachment chip, because that is what it is: a setting on the video, in the
 * same family as "what can the agent see". It is the control `FolderAccess` is
 * the sibling of, and for the same stated reason — a brand chosen weeks ago
 * should not be invisible while the agent is building from it.
 *
 * Two modes, one component. With a `projectId` it reads and writes the real
 * attachment through the loopback, taking effect on the next turn, and only
 * once: a video that has a project shows it locked. Without one
 * — the start screen, where no project exists yet — it holds the choice in a
 * store and the create call carries it, so nothing is written for somebody who
 * browses the list and types nothing.
 */

function FolderIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M3.5 18V6a2 2 0 0 1 2-2h3.6a2 2 0 0 1 1.6.8l.9 1.2a2 2 0 0 0 1.6.8h5.3a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />
    </svg>
  );
}

function CheckIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="m5 13 4 4L19 7" />
    </svg>
  );
}

function Row({
  brand,
  selected,
  onPick,
}: {
  brand: BrandSummary;
  selected: boolean;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onPick}
      className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left transition-colors hover:bg-surface-hover"
    >
      <BrandMark brand={brand} className="size-7 shrink-0" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[0.929rem] text-text-primary">{brand.name}</span>
        {brand.colors.length > 0 && (
          <span className="mt-0.5 block">
            <Swatches colors={brand.colors} max={5} />
          </span>
        )}
      </span>
      {selected && <CheckIcon className="size-3.5 shrink-0 text-accent" />}
    </button>
  );
}

/**
 * The project, where it is settled: said, not offered.
 *
 * On a project's own page, and in the editor once a video has one. Its
 * instructions and files have shaped the video by then, so there is no menu.
 */
export function LockedProject({ project }: { project: BrandSummary }) {
  return (
    <div
      title={`In ${project.name}`}
      className="flex h-8 min-w-0 items-center gap-1.5 px-2.5 text-[0.929rem] text-text-secondary"
    >
      <BrandMark brand={project} className="size-[1.1rem]" />
      <span className="min-w-0 max-w-56 truncate">{project.name}</span>
      <svg viewBox="0 0 24 24" className="size-3.5 shrink-0 text-text-tertiary" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" role="img" aria-label="Locked">
        <rect x="5" y="11" width="14" height="9" rx="2" />
        <path d="M8 11V8a4 4 0 0 1 8 0v3" />
      </svg>
    </div>
  );
}

export function BrandPicker({
  placement = "up",
  projectId = null,
  bare,
}: {
  placement?: "up" | "down";
  /** The editor's project. Null on the start screen, where none exists yet. */
  projectId?: string | null;
  /** Words and a chevron, for the row under the start screen's composer. */
  bare?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const { data: brands } = useBrands();

  const attached = useAttachedBrand(projectId);
  const pending = usePendingBrandStore((s) => s.brand);
  const pick = usePendingBrandStore((s) => s.pick);
  const clear = usePendingBrandStore((s) => s.clear);

  const setHomeView = useTabsStore((s) => s.setHomeView);
  const setBrandId = useTabsStore((s) => s.setBrandId);
  const activate = useTabsStore((s) => s.activate);

  const selected = projectId ? attached.brand : pending;

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const choose = (brand: BrandSummary | null) => {
    if (projectId) attached.attach.mutate(brand?.id ?? null);
    else if (brand) pick(brand);
    else clear();
    setOpen(false);
  };

  /** Send the user to the Projects screen, for the list or for this one. */
  const openBrands = (id: string | null) => {
    setOpen(false);
    activate("home");
    setBrandId(id);
    setHomeView("projects");
  };

  if (projectId) {
    // Nothing until it is known: "No project" over a video that has one would
    // be a menu that should not open.
    if (attached.isLoading) return <div className="h-8" />;
    if (attached.brand) return <LockedProject project={attached.brand} />;
  }

  return (
    // Bare shares a row as narrow as the chat panel, so a long name gives way.
    <div ref={ref} className={cx("relative", bare ? "min-w-0" : "shrink-0")}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={attached.attach.isPending}
        title={selected ? `In ${selected.name}` : "Pick the project this video belongs to"}
        className={cx(
          "flex h-8 max-w-full items-center gap-1.5 rounded-full transition-colors",
          bare
            ? "px-2.5 text-[0.929rem] text-text-primary hover:bg-white/[0.06]"
            : "px-2 text-[0.786rem] text-text-secondary hover:bg-surface-hover hover:text-text-primary",
          open && (bare ? "bg-white/[0.06]" : "bg-surface-hover text-text-primary"),
        )}
      >
        {selected ? (
          <BrandMark brand={selected} className="size-[1.1rem]" />
        ) : (
          !bare && <FolderIcon className="size-[0.95rem] shrink-0" />
        )}
        <span className={cx("min-w-0 truncate", bare ? "max-w-56" : "max-w-32")}>{selected?.name ?? (projectId ? "No project" : "Project")}</span>
        {bare && (
          <svg viewBox="0 0 16 16" className={cx("size-3.5 shrink-0 text-text-tertiary transition-transform", open && "rotate-180")} fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
            <path d="M4 6.5L8 10.5 12 6.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </button>

      {open && (
        <div
          className={cx(
            "absolute left-0 z-50 max-h-[min(60vh,24rem)] w-72 overflow-y-auto overflow-x-hidden overscroll-contain rounded-xl border border-border bg-surface-raised shadow-[0_16px_50px_rgba(0,0,0,0.5)]",
            placement === "up" ? "bottom-full mb-2" : "top-full mt-2",
          )}
        >
          <p className="px-3 pb-1 pt-2.5 text-[0.72rem] uppercase tracking-wider text-text-tertiary">
            Project
          </p>

          {(brands?.length ?? 0) === 0 ? (
            <div className="px-3 pb-2">
              <p className="text-[0.786rem] leading-snug text-text-tertiary">
                A project holds instructions, files and a brand. Put a video in one and the agent
                works from all of it.
              </p>
              <button
                type="button"
                onClick={() => openBrands(null)}
                className="mt-2 text-[0.786rem] text-accent hover:underline"
              >
                Create a project
              </button>
            </div>
          ) : (
            <>
              <button
                type="button"
                onClick={() => choose(null)}
                className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left transition-colors hover:bg-surface-hover"
              >
                <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-surface text-text-tertiary">
                  <FolderIcon className="size-3.5" />
                </span>
                <span className="min-w-0 flex-1 truncate text-[0.929rem] text-text-primary">No project</span>
                {!selected && <CheckIcon className="size-3.5 shrink-0 text-accent" />}
              </button>
              {brands!.map((brand) => (
                <Row
                  key={brand.id}
                  brand={brand}
                  selected={selected?.id === brand.id}
                  onPick={() => choose(brand)}
                />
              ))}
            </>
          )}

          <div className="mt-1 border-t border-border px-3 py-2">
            {selected ? (
              <button
                type="button"
                onClick={() => openBrands(selected.id)}
                className="text-[0.786rem] text-text-secondary hover:text-text-primary"
              >
                Open {selected.name}
              </button>
            ) : (
              (brands?.length ?? 0) > 0 && (
                <button
                  type="button"
                  onClick={() => openBrands(null)}
                  className="text-[0.786rem] text-text-secondary hover:text-text-primary"
                >
                  All projects
                </button>
              )
            )}
          </div>
        </div>
      )}
    </div>
  );
}
