import { useState } from "react";
import { motion } from "motion/react";
import type { BrandSummary } from "@genmotion/shared";
import { Button, Spinner, cx } from "@/components/ui";
import { useBrands, useRefetchWithVideos } from "../../lib/use-brands";
import { ProjectFolder } from "./project-folder";
import { NewProjectModal, ProjectPage, type CreateVideoInput } from "./project-page";

/**
 * Projects: what a set of videos has in common.
 *
 * Instructions, files and a brand, set up once and shared by every video made
 * inside. This is the list; `project-page.tsx` is one of them.
 */

const enterEase = [0.25, 1, 0.5, 1] as const;

function relativeDay(ms: number): string {
  const days = Math.floor((Date.now() - ms) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 30) return `${days} days ago`;
  const months = Math.floor(days / 30);
  return months < 12 ? `${months} month${months === 1 ? "" : "s"} ago` : "over a year ago";
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

function ProjectCard({ project, onOpen }: { project: BrandSummary; onOpen: () => void }) {
  const files = project.counts.files + project.counts.references + project.counts.assets;
  return (
    <motion.button
      type="button"
      onClick={onOpen}
      title={project.lastUsedAt ? `Last used ${relativeDay(project.lastUsedAt)}` : undefined}
      variants={{ hidden: { opacity: 0, y: 10 }, show: { opacity: 1, y: 0, transition: { duration: 0.3, ease: enterEase } } }}
      className="group min-w-0 rounded-xl text-left outline-none focus-visible:ring-2 focus-visible:ring-accent/40 focus-visible:ring-offset-8 focus-visible:ring-offset-surface"
    >
      <ProjectFolder
        project={project}
        filled={project.videoCount + files > 0}
      />
      <p className="mt-3.5 truncate text-[0.95rem] font-medium text-text-primary">{project.name}</p>
      <p className="mt-0.5 truncate text-[0.786rem] text-text-tertiary">
        {count(project.videoCount, "video")} · {count(files, "file")}
      </p>
    </motion.button>
  );
}

export function Projects({
  projectId,
  onSelect,
  ...page
}: {
  /** From the route, so `#/projects/acme` opens that project on a reload. */
  projectId: string | null;
  onSelect: (id: string | null) => void;
  busy: boolean;
  onCreate: (input: CreateVideoInput) => void;
  onOpen: (dir: string) => void;
}) {
  // Keyed, so an open dialog or a half-edited brand never carries over.
  if (projectId) return <ProjectPage key={projectId} id={projectId} onBack={() => onSelect(null)} {...page} />;
  return <ProjectList onSelect={onSelect} />;
}

/** Its own component so that coming back from a project mounts, and refreshes, it. */
function ProjectList({ onSelect }: { onSelect: (id: string) => void }) {
  const { data: projects, isLoading, error, refetch } = useBrands();
  useRefetchWithVideos(refetch);
  const [creating, setCreating] = useState(false);

  const empty = !isLoading && !error && (projects?.length ?? 0) === 0;
  const newProject = (
    <Button variant="primary" onClick={() => setCreating(true)} className="shrink-0">
      New project
    </Button>
  );

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-6xl px-6 py-8">
      <div className="flex items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl tracking-tight">Projects</h1>
          <p className="mt-1 text-[0.857rem] text-text-tertiary">
            Instructions, files and a brand, shared by every video you make inside.
          </p>
        </div>
        {!empty && newProject}
      </div>

      <div className="mt-6">
        {isLoading ? (
          <div className="flex h-32 items-center justify-center">
            <Spinner className="size-4 text-text-tertiary" />
          </div>
        ) : error ? (
          <p className="text-[0.857rem] text-danger">
            {error instanceof Error ? error.message : "Could not read your projects."}
          </p>
        ) : empty ? (
          <div className="rounded-lg border border-dashed border-border px-6 py-12 text-center">
            <p className="text-[0.95rem] text-text-primary">No projects yet</p>
            <p className="mx-auto mb-5 mt-1.5 max-w-md text-[0.857rem] leading-snug text-text-tertiary">
              Set up a project once with your instructions, files, logo and colours. Every video you
              make in it starts from there, so you never explain it twice.
            </p>
            {newProject}
          </div>
        ) : (
          <motion.div
            initial="hidden"
            animate="show"
            variants={{ hidden: {}, show: { transition: { staggerChildren: 0.04 } } }}
            className="grid grid-cols-2 gap-x-8 gap-y-9 pt-2 md:grid-cols-3 xl:grid-cols-4"
          >
            {projects!.map((project) => (
              <ProjectCard key={project.id} project={project} onOpen={() => onSelect(project.id)} />
            ))}
          </motion.div>
        )}
      </div>
      <NewProjectModal
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={(id) => {
          setCreating(false);
          onSelect(id);
        }}
      />
      </div>
    </div>
  );
}
