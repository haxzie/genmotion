import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { hasBrandIdentity } from "@genmotion/shared";
import { HeroComposer } from "@/components/composer";
import { Modal } from "@/components/modal";
import { Button, Input, Spinner, cx } from "@/components/ui";
import { api as loopback } from "@/lib/api";
import { LockedProject } from "../../brand-picker";
import { HarnessPicker } from "../../harness-picker";
import { useBrand, useBrandMutations, useBrandUpload, useProjectVideos } from "../../lib/use-brands";
import { useDismiss } from "../../lib/use-dismiss";
import { usePendingBrandStore } from "../pending-brand-store";
import { BrandModal } from "./brand-detail";
import { BrandMark, Swatches } from "./brand-swatches";
import { DraftIconPicker, ProjectIcon, type DraftIcon } from "./project-icon";
import type { BrandDetail } from "../../../electron/brands/service";
import type { RecentProject } from "../../../electron/shared";

/**
 * One project: the videos in it, and what they all share.
 *
 * Making a video is the main thing anyone comes here to do, so the composer
 * leads and the videos sit under it. What they share (instructions, files,
 * brand) is set once and read often, so it keeps to a column beside them.
 */

export interface CreateVideoInput {
  prompt: string;
  width: number;
  height: number;
  files: File[];
  brandId?: string;
}

function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function FilmIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M7 4v16M17 4v16M3 12h18M3 8h4M3 16h4M17 8h4M17 16h4" />
    </svg>
  );
}

function CloseIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

function LineIcon({ className, children }: { className?: string; children: React.ReactNode }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {children}
    </svg>
  );
}

const ICONS = {
  instructions: <path d="M5 6h14M5 10.5h14M5 15h9M5 19.5h5" />,
  memory: (
    <>
      <path d="M6 3.5h10.5a1.5 1.5 0 0 1 1.5 1.5v15l-6.5-3.5L5 20.5V5A1.5 1.5 0 0 1 6.5 3.5" />
      <path d="M9 8h6M9 11.5h4" />
    </>
  ),
  files: (
    <>
      <path d="M9 3.5h6.5L20 8v7a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V5.5a2 2 0 0 1 2-2z" />
      <path d="M15 3.5V8.5h5M4 8v10.5a2 2 0 0 0 2 2h9" />
    </>
  ),
  brand: (
    <>
      <path d="M12 3.5a8.5 8.5 0 1 0 0 17c1.4 0 2-.9 2-1.8 0-1.3-1-1.6-1-2.7 0-.9.7-1.5 1.7-1.5H17a3.5 3.5 0 0 0 3.5-3.5c0-4.2-3.8-7.5-8.5-7.5z" />
      <path d="M7.5 12v.01M9.5 8v.01M14.5 8v.01" />
    </>
  ),
};

/**
 * One of the things the project's videos share: what it is, how much of it
 * there is, and the one thing to do about it. Anything longer opens below.
 */
function SharedRow({
  icon,
  label,
  detail,
  onOpen,
  expanded,
  action,
  children,
}: {
  icon: keyof typeof ICONS;
  label: string;
  detail?: React.ReactNode;
  onOpen: () => void;
  /** Set on a row that opens in place rather than into a dialog or a page. */
  expanded?: boolean;
  action: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <section className="border-b border-border last:border-b-0">
      <div className="flex h-14 items-center gap-3">
        <button
          type="button"
          onClick={onOpen}
          aria-expanded={expanded}
          className="group flex h-full min-w-0 flex-1 items-center gap-3 text-left outline-none"
        >
          <LineIcon className="size-[18px] shrink-0 text-text-tertiary transition-colors group-hover:text-text-primary">
            {ICONS[icon]}
          </LineIcon>
          <span className="text-[0.929rem] text-text-primary group-focus-visible:underline">{label}</span>
          {detail && <span className="min-w-0 truncate text-[0.786rem] text-text-tertiary">{detail}</span>}
        </button>
        {action}
      </div>
      {children}
    </section>
  );
}

function RowAction({ onClick, disabled, children }: { onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="shrink-0 rounded text-[0.929rem] text-text-secondary outline-none transition-colors hover:text-text-primary focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-50"
    >
      {children}
    </button>
  );
}

/** "1 hour ago" today, then a date: past a day, which day is what matters. */
function when(ms: number): string {
  const minutes = Math.floor((Date.now() - ms) / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const date = new Date(ms);
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }),
  });
}

const HINT = "text-[0.857rem] leading-snug text-text-tertiary";

/* ------------------------------------------------------------ instructions */

/**
 * A dialog with a Save button, where the brand's fields save on blur: this is
 * prose people rewrite, and half a sentence should not reach the agent because
 * somebody clicked away to check something.
 */
function Instructions({ project }: { project: BrandDetail }) {
  const { save } = useBrandMutations();
  const [draft, setDraft] = useState<string | null>(null);
  const close = () => setDraft(null);

  return (
    <>
      <SharedRow
        icon="instructions"
        label="Instructions"
        detail={project.instructions}
        onOpen={() => setDraft(project.instructions ?? "")}
        action={
          <RowAction onClick={() => setDraft(project.instructions ?? "")}>
            {project.instructions ? "Edit" : "Add"}
          </RowAction>
        }
      />

      <Modal open={draft !== null} onClose={close} dismissible={!save.isPending} size="xl" labelledBy="instructions-title">
        <div className="p-5">
          <h2 id="instructions-title" className="text-[1.05rem] font-medium text-text-primary">
            Project instructions
          </h2>
          <p className={cx(HINT, "mt-1")}>The agent reads these before every message, in every video here.</p>
          <textarea
            value={draft ?? ""}
            onChange={(e) => setDraft(e.target.value)}
            maxLength={20_000}
            autoFocus
            rows={12}
            aria-label="Project instructions"
            placeholder="Keep videos under 30 seconds. Speak to engineering managers. Always end on the logo and the URL."
            className={TEXTAREA}
          />
          {save.isError && <p className="mt-2 text-[0.857rem] text-danger">{save.error.message}</p>}
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="ghost" onClick={close} disabled={save.isPending}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={save.isPending}
              onClick={() =>
                save.mutate({ id: project.id, instructions: (draft ?? "").trim() }, { onSuccess: close })
              }
            >
              {save.isPending ? <Spinner className="size-3.5" /> : "Save"}
            </Button>
          </div>
        </div>
      </Modal>
    </>
  );
}

/* ------------------------------------------------------------------ memory */

/** The first line with words in it, without the Markdown around it. */
function firstLine(markdown: string): string | undefined {
  return markdown
    .split("\n")
    .map((line) => line.replace(/^\s*(?:#+|[-*+]|\d+\.)\s*/, "").trim())
    .find(Boolean);
}

/**
 * What the agent has noted about the project, open to read and correct.
 *
 * The same dialog as the instructions, saved with a button for the same
 * reason. Written by the agent as it works, so the row says when it is empty
 * rather than offering to add: the user may, but mostly they will be reading.
 */
function Memory({ project }: { project: BrandDetail }) {
  const { save } = useBrandMutations();
  const [draft, setDraft] = useState<string | null>(null);
  const close = () => setDraft(null);
  const open = () => setDraft(project.memory);

  return (
    <>
      <SharedRow
        icon="memory"
        label="Memory"
        detail={firstLine(project.memory) ?? "Nothing yet"}
        onOpen={open}
        action={<RowAction onClick={open}>{project.memory.trim() ? "Edit" : "Add"}</RowAction>}
      />

      <Modal open={draft !== null} onClose={close} dismissible={!save.isPending} size="xl" labelledBy="memory-title">
        <div className="p-5">
          <h2 id="memory-title" className="text-[1.05rem] font-medium text-text-primary">
            Project memory
          </h2>
          <p className={cx(HINT, "mt-1")}>
            What the agent has learned about this project, like the look you settled on and what you liked. It keeps this up
            to date as it works, and every video here starts from it.
          </p>
          <textarea
            value={draft ?? ""}
            onChange={(e) => setDraft(e.target.value)}
            maxLength={20_000}
            autoFocus
            rows={14}
            spellCheck={false}
            aria-label="Project memory"
            placeholder={"- Dark backgrounds, film grain, one accent colour\n- Cuts on the beat; no slow fades"}
            className={cx(TEXTAREA, "font-mono text-[0.857rem]")}
          />
          {save.isError && <p className="mt-2 text-[0.857rem] text-danger">{save.error.message}</p>}
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="ghost" onClick={close} disabled={save.isPending}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={save.isPending}
              onClick={() => save.mutate({ id: project.id, memory: draft ?? "" }, { onSuccess: close })}
            >
              {save.isPending ? <Spinner className="size-3.5" /> : "Save"}
            </Button>
          </div>
        </div>
      </Modal>
    </>
  );
}

export const TEXTAREA =
  "mt-3 w-full resize-none rounded-md border border-border bg-background p-3 text-[0.929rem] leading-relaxed text-text-primary placeholder:text-text-tertiary outline-none focus:border-accent/60 focus:ring-2 focus:ring-accent/20";

/* ------------------------------------------------------------------- files */

function Files({ project }: { project: BrandDetail }) {
  const { removeAsset } = useBrandMutations();
  const upload = useBrandUpload();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string[]>([]);
  // Logos and fonts are the brand's, and are managed with it.
  const files = [...project.files.files, ...project.files.references, ...project.files.assets];

  async function add(list: File[]) {
    if (list.length === 0) return;
    setBusy(true);
    const missed: string[] = [];
    for (const file of list) {
      await upload.mutateAsync({ id: project.id, dir: "files", file }).catch(() => missed.push(file.name));
    }
    setFailed(missed);
    setBusy(false);
    setExpanded(true);
  }

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        void add(Array.from(e.dataTransfer.files));
      }}
      className={cx("border-b border-border", over && "rounded-md bg-accent/5 ring-2 ring-accent/60")}
    >
      <SharedRow
        icon="files"
        label="Files"
        detail={files.length > 0 ? `${files.length} file${files.length === 1 ? "" : "s"}` : undefined}
        expanded={expanded}
        onOpen={() => setExpanded((v) => !v)}
        action={
          <RowAction disabled={busy} onClick={() => input.current?.click()}>
            {busy ? <Spinner className="size-3.5" /> : "Add"}
          </RowAction>
        }
      >
        {expanded && files.length === 0 && (
          <p className={cx(HINT, "pb-4")}>
            Drop in briefs, scripts, screenshots or data. Every video here can use them.
          </p>
        )}
        {expanded && files.length > 0 && (
          <ul className="-mx-2 max-h-72 overflow-y-auto pb-3">
            {files.map((file) => (
              <li key={file.file} className="group flex h-9 items-center gap-2.5 rounded-md px-2 hover:bg-surface-hover">
                <span className="w-9 shrink-0 truncate rounded bg-surface-hover px-1 py-0.5 text-center text-[0.643rem] uppercase text-text-tertiary">
                  {file.name.includes(".") ? file.name.split(".").pop() : "file"}
                </span>
                <span className="min-w-0 flex-1 truncate text-[0.857rem] text-text-secondary" title={file.file}>
                  {file.name}
                </span>
                <span className="shrink-0 text-[0.786rem] text-text-tertiary group-focus-within:hidden group-hover:hidden">
                  {bytes(file.bytes)}
                </span>
                <button
                  type="button"
                  aria-label={`Remove ${file.name}`}
                  onClick={() => removeAsset.mutate({ id: project.id, file: file.file })}
                  className="w-0 shrink-0 overflow-hidden text-text-tertiary hover:text-danger focus-visible:w-auto group-hover:w-auto"
                >
                  <CloseIcon className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
        {failed.length > 0 && (
          <p className="pb-3 text-[0.786rem] text-danger">Could not add {failed.join(", ")}.</p>
        )}
        <input
          ref={input}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            void add(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
      </SharedRow>
    </div>
  );
}

/* ------------------------------------------------------------------- brand */

function Brand({ project, onEdit }: { project: BrandDetail; onEdit: () => void }) {
  const set = hasBrandIdentity(project);
  return (
    <SharedRow
      icon="brand"
      label="Brand"
      detail={
        project.colors.length > 0 ? (
          <Swatches colors={project.colors} max={5} />
        ) : set ? (
          "Set up"
        ) : undefined
      }
      onOpen={onEdit}
      action={<RowAction onClick={onEdit}>{set ? "Edit" : "Add"}</RowAction>}
    />
  );
}

/* ------------------------------------------------------------------ videos */

function VideoRow({ video, onOpen }: { video: RecentProject; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="group flex h-14 w-full items-center gap-3 border-b border-border text-left outline-none last:border-b-0"
    >
      <span className="flex h-7 w-11 shrink-0 items-center justify-center overflow-hidden rounded bg-surface-hover text-text-tertiary">
        {video.thumbnail ? (
          <img src={video.thumbnail} alt="" className="size-full object-cover" draggable={false} />
        ) : (
          <FilmIcon className="size-4 opacity-60" />
        )}
      </span>
      <span className="min-w-0 flex-1 truncate text-[0.929rem] text-text-primary group-hover:underline group-focus-visible:underline">
        {video.name}
      </span>
      <span className="shrink-0 text-[0.857rem] text-text-tertiary">{when(video.openedAt || video.createdAt)}</span>
    </button>
  );
}

/* ------------------------------------------------------------------ header */

/** The three dots beside the project's name. */
function ProjectMenu({ items }: { items: { label: string; danger?: boolean; onPick: () => void }[] }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useDismiss(root, open, () => setOpen(false));

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        aria-label="Project options"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={cx(
          "flex size-7 items-center justify-center rounded-md text-text-secondary outline-none transition-colors",
          "hover:bg-surface-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-accent/40",
          open && "bg-surface-hover text-text-primary",
        )}
      >
        <svg className="size-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
          <circle cx="5" cy="12" r="1.6" />
          <circle cx="12" cy="12" r="1.6" />
          <circle cx="19" cy="12" r="1.6" />
        </svg>
      </button>
      {open && (
        <div
          role="menu"
          className="absolute left-0 top-full z-50 mt-1 w-44 rounded-lg border border-border bg-surface-raised p-1 shadow-[0_12px_40px_rgba(0,0,0,0.45)]"
        >
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                item.onPick();
              }}
              className={cx(
                "block w-full rounded px-2.5 py-1.5 text-left text-[0.857rem] outline-none transition-colors hover:bg-surface-hover focus-visible:bg-surface-hover",
                item.danger ? "text-danger" : "text-text-secondary hover:text-text-primary",
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Its name, and the line under it. */
function DetailsModal({ project, open, onClose }: { project: BrandDetail; open: boolean; onClose: () => void }) {
  const { save } = useBrandMutations();
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description ?? "");
  useEffect(() => {
    if (!open) return;
    setName(project.name);
    setDescription(project.description ?? "");
    // Only as it opens: a refetch must not overwrite what is being typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  return (
    <Modal open={open} onClose={onClose} dismissible={!save.isPending} size="lg" labelledBy="details-title">
      <form
        className="p-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim() || save.isPending) return;
          save.mutate(
            { id: project.id, name: name.trim(), description: description.trim() },
            { onSuccess: onClose },
          );
        }}
      >
        <h2 id="details-title" className="text-[1.05rem] font-medium text-text-primary">
          Edit details
        </h2>
        <label className="mt-4 block">
          <span className="text-[0.857rem] text-text-secondary">Name</span>
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoFocus className="mt-1.5" />
        </label>
        <label className="mt-4 block">
          <span className="text-[0.857rem] text-text-secondary">Description</span>
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={600}
            rows={3}
            placeholder="What these videos are for"
            className={TEXTAREA}
          />
        </label>
        {save.isError && <p className="mt-2 text-[0.857rem] text-danger">{save.error.message}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={!name.trim() || save.isPending}>
            {save.isPending ? <Spinner className="size-3.5" /> : "Save"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/* -------------------------------------------------------------------- page */

export function ProjectPage({
  id,
  busy,
  onBack,
  onCreate,
  onOpen,
}: {
  id: string;
  busy: boolean;
  onBack: () => void;
  onCreate: (input: CreateVideoInput) => void;
  onOpen: (dir: string) => void;
}) {
  const { data: project, isLoading, error } = useBrand(id);
  const { data: videos } = useProjectVideos(id);
  const { remove, reveal } = useBrandMutations();
  const { data: defaults } = useQuery({
    queryKey: ["preferences"],
    queryFn: () => loopback<{ width: number; height: number; fps: number }>("/api/preferences"),
  });
  const [editingBrand, setEditingBrand] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [editingDetails, setEditingDetails] = useState(false);

  if (isLoading) {
    return (
      <div className="flex h-40 items-center justify-center">
        <Spinner className="size-4 text-text-tertiary" />
      </div>
    );
  }
  if (error || !project) {
    return (
      <div className="mx-auto w-full max-w-6xl px-6 py-8">
        <Button variant="ghost" size="sm" onClick={onBack}>
          Back to projects
        </Button>
        <p className="mt-4 text-[0.857rem] text-danger">
          {error instanceof Error ? error.message : "That project could not be read."}
        </p>
        <p className="mt-1 text-[0.786rem] text-text-tertiary">
          Its <code>brand.json</code> may have been edited by hand. Open the folder and fix or delete it.
        </p>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      {/* Outside the scroll, so the way back is always in view. */}
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-5 text-[0.929rem]">
        <button
          type="button"
          onClick={onBack}
          className="rounded text-text-secondary outline-none transition-colors hover:text-text-primary focus-visible:ring-2 focus-visible:ring-accent/40"
        >
          Projects
        </button>
        <span className="text-text-tertiary">/</span>
        <span className="min-w-0 truncate text-text-primary">{project.name}</span>
        <ProjectMenu
          items={[
            { label: "Edit details", onPick: () => setEditingDetails(true) },
            { label: "Show in Finder", onPick: () => reveal.mutate(id) },
            { label: "Delete", danger: true, onPick: () => setDeleting(true) },
          ]}
        />
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-6xl px-8 pb-16 pt-9">
          <div className="flex items-center gap-3">
            <ProjectIcon project={project} />
            <h1 className="min-w-0 font-display text-3xl tracking-tight text-text-primary">{project.name}</h1>
          </div>
          {project.description && (
            <p className="mt-2.5 max-w-3xl text-[0.929rem] leading-relaxed text-text-tertiary">{project.description}</p>
          )}

          <div className="mt-8 grid items-start gap-x-14 gap-y-10 lg:grid-cols-[minmax(0,1fr)_18rem]">
            <div className="min-w-0">
              <HeroComposer
                onSubmit={(prompt, dims, files) => onCreate({ prompt, ...dims, files, brandId: id })}
                pending={busy}
                defaultAspect={defaults}
                placeholder={`New video in ${project.name}`}
              />
              {/* Laid out as on the start screen. The project is locked: a
                  video made here goes in this one. */}
              <div className="mt-2 flex items-center justify-between gap-2 px-1">
                <LockedProject project={project} />
                <HarnessPicker placement="down" bare />
              </div>

              <h2 className="mt-6 text-[0.857rem] text-text-tertiary">Videos</h2>
              {videos && videos.length > 0 ? (
                <div className="mt-2">
                  {videos.map((video) => (
                    <VideoRow key={video.dir} video={video} onOpen={() => onOpen(video.dir)} />
                  ))}
                </div>
              ) : (
                videos && (
                  <p className={cx(HINT, "mt-3")}>
                    None yet. Describe one above, or open a video that has no project and pick this one under its chat.
                  </p>
                )
              )}
            </div>

            <aside className="min-w-0">
              <Instructions project={project} />
              <Memory project={project} />
              <Files project={project} />
              <Brand project={project} onEdit={() => setEditingBrand(true)} />
            </aside>
          </div>
        </div>
      </div>

      <BrandModal brand={project} open={editingBrand} onClose={() => setEditingBrand(false)} />
      <DetailsModal project={project} open={editingDetails} onClose={() => setEditingDetails(false)} />
      <Modal open={deleting} onClose={() => setDeleting(false)} labelledBy="delete-project-title">
        <div className="p-5">
          <h2 id="delete-project-title" className="text-[1.05rem] font-medium text-text-primary">
            Delete {project.name}?
          </h2>
          <p className="mt-2 text-[0.857rem] leading-relaxed text-text-secondary">
            Its instructions, files and brand are deleted for good. The videos in it are kept, and stay in Videos.
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setDeleting(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={remove.isPending}
              onClick={() =>
                remove.mutate(id, {
                  onSuccess: () => {
                    const pending = usePendingBrandStore.getState();
                    if (pending.brand?.id === id) pending.clear();
                    onBack();
                  },
                })
              }
            >
              Delete project
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

/** Name it, optionally say what it is for, and land on its page. */
export function NewProjectModal({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const { create } = useBrandMutations();
  const upload = useBrandUpload();
  const [icon, setIcon] = useState<DraftIcon | null>(null);
  const [picking, setPicking] = useState(false);
  /** Set when the project was made but its image was not: it must not be made twice. */
  const [madeWithoutIcon, setMadeWithoutIcon] = useState<{ id: string; why: string } | null>(null);
  const busy = create.isPending || upload.isPending;
  const [name, setName] = useState("");
  const [instructions, setInstructions] = useState("");
  const reset = create.reset;
  useEffect(() => {
    if (!open) return;
    setName("");
    setInstructions("");
    setIcon(null);
    setPicking(false);
    setMadeWithoutIcon(null);
    reset();
  }, [open, reset]);

  // A press on the backdrop closes the icon picker on the way down; the click
  // that follows must not also close the dialog and lose what was typed.
  const closedPicker = useRef(false);
  useEffect(() => {
    if (!open) return;
    const onDown = () => {
      closedPicker.current = picking;
    };
    const onClick = () => {
      closedPicker.current = false;
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("click", onClick);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("click", onClick);
    };
  }, [open, picking]);

  const submit = async () => {
    if (madeWithoutIcon) return onCreated(madeWithoutIcon.id);
    if (!name.trim() || busy) return;
    const project = await create
      .mutateAsync({
        name: name.trim(),
        ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
        ...(icon && "emoji" in icon ? { icon } : {}),
      })
      // Shown from `create.error` below.
      .catch(() => null);
    if (!project) return;
    if (icon && "file" in icon) {
      try {
        await upload.mutateAsync({ id: project.id, dir: "logos", file: icon.file, asIcon: true });
      } catch (err) {
        setMadeWithoutIcon({ id: project.id, why: err instanceof Error ? err.message : String(err) });
        return;
      }
    }
    onCreated(project.id);
  };

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!closedPicker.current) onClose();
      }}
      dismissible={!busy && !picking}
      size="lg"
      labelledBy="new-project-title"
      // The icon picker hangs below the panel's edge.
      className="!overflow-visible"
    >
      <form
        className="p-5"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h2 id="new-project-title" className="text-[1.05rem] font-medium text-text-primary">
          New project
        </h2>
        <p className={cx(HINT, "mt-1")}>Videos you make in it share its instructions, files and brand.</p>
        <div className="mt-5 flex justify-center">
          <DraftIconPicker icon={icon} onChange={setIcon} onOpenChange={setPicking} />
        </div>
        <label className="mt-4 block">
          <span className="text-[0.857rem] text-text-secondary">Name</span>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={120}
            autoFocus
            placeholder="Spring launch"
            className="mt-1.5"
          />
        </label>
        <label className="mt-4 block">
          <span className="text-[0.857rem] text-text-secondary">Instructions (optional)</span>
          <textarea
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            maxLength={20_000}
            rows={5}
            placeholder="Keep videos under 30 seconds. Speak to engineering managers."
            className={TEXTAREA}
          />
        </label>
        {create.isError && <p className="mt-2 text-[0.857rem] text-danger">{create.error.message}</p>}
        {madeWithoutIcon && (
          <p className="mt-2 text-[0.857rem] text-danger">
            The project was created, but its image could not be added: {madeWithoutIcon.why}
          </p>
        )}
        <div className="mt-4 flex justify-end gap-2">
          {!madeWithoutIcon && (
            <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
          )}
          <Button type="submit" variant="primary" disabled={!name.trim() || busy}>
            {busy ? <Spinner className="size-3.5" /> : madeWithoutIcon ? "Open project" : "Create project"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
