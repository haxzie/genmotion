import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { Button, Spinner } from "@/components/ui";
import { ASPECT_RATIOS } from "@/components/editor/composer";
import { CommandLineHint, useCommandLine } from "../../components/command-line";
import { hasUpdate, useUpdate } from "../../lib/use-update";
import { api as desktop } from "../../api";
import type { ProjectEngine } from "@genmotion/project/schema";
import type { DesktopPaths } from "../../../electron/shared";
import { Choices, Section } from "../../components/section";

interface ProjectDefaults {
  width: number;
  height: number;
  fps: number;
  engine: ProjectEngine;
}

const FPS_CHOICES = [24, 30, 60] as const;

/**
 * What a new video may be written for.
 *
 * "GenMotion" is what the React engine is called to the user: `react` is only
 * what the manifest calls it. HyperFrames is deliberately not here. A video
 * whose manifest names it still opens and exports as before, and
 * `projectDefaults` refuses it as a stored default for the same reason.
 */
const ENGINE_CHOICES: { engine: ProjectEngine; label: string; detail: string }[] = [
  { engine: "three", label: "Three.js", detail: "3D and 2D scenes, driven frame by frame." },
  { engine: "react", label: "GenMotion", detail: "React scenes on GenMotion's own animation runtime." },
];

/**
 * What a new project starts as.
 *
 * The composer already asks for an aspect on the way in; this is the one it
 * opens with, plus the frame rate and the engine, which nothing else asks about.
 */
export function DefaultsSection() {
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: ["preferences"],
    queryFn: () => api<ProjectDefaults>("/api/preferences"),
  });

  const save = useMutation({
    mutationFn: (next: Partial<ProjectDefaults>) =>
      api<ProjectDefaults>("/api/preferences", { json: next }),
    onSuccess: (next) => queryClient.setQueryData(["preferences"], next),
  });

  if (!data) {
    return (
      <Section title="New videos">
        <Spinner className="size-4 text-text-tertiary" />
      </Section>
    );
  }

  return (
    <Section title="New videos" description="What each one starts with. Videos you already have keep theirs.">
      <div className="flex flex-col gap-4">
        <div>
          <div className="mb-2 text-[0.857rem] text-text-secondary">Aspect ratio</div>
          <Choices
            options={[...ASPECT_RATIOS]}
            label={(ratio) => ratio.label}
            isActive={(ratio) => ratio.width === data.width && ratio.height === data.height}
            onPick={(ratio) => save.mutate({ width: ratio.width, height: ratio.height })}
          />
        </div>
        <div>
          <div className="mb-2 text-[0.857rem] text-text-secondary">Frame rate</div>
          <Choices
            options={[...FPS_CHOICES]}
            label={(fps) => `${fps}fps`}
            isActive={(fps) => fps === data.fps}
            onPick={(fps) => save.mutate({ fps })}
          />
        </div>
        <div>
          <div className="mb-2 text-[0.857rem] text-text-secondary">Engine</div>
          <Choices
            options={ENGINE_CHOICES}
            label={(choice) => choice.label}
            isActive={(choice) => choice.engine === data.engine}
            onPick={(choice) => save.mutate({ engine: choice.engine })}
          />
          <p className="mt-2 text-[0.786rem] text-text-tertiary">
            {ENGINE_CHOICES.find((choice) => choice.engine === data.engine)?.detail}
          </p>
        </div>
      </div>
    </Section>
  );
}

export function ProjectsFolderSection() {
  const { data } = useQuery({
    queryKey: ["paths"],
    queryFn: (): Promise<DesktopPaths> => desktop.paths(),
  });

  return (
    <Section
      title="Projects folder"
      description="Where the app puts a project. Creating one never asks — a prompt is enough."
    >
      <div className="flex items-center gap-3">
        <code className="min-w-0 flex-1 truncate rounded border border-border bg-background px-2.5 py-1.5 font-mono text-[0.786rem] text-text-secondary">
          {data?.projectsRoot ?? "…"}
        </code>
        <Button
          size="sm"
          disabled={!data}
          onClick={() => data && void desktop.revealPath(data.projectsRoot)}
        >
          Reveal
        </Button>
      </div>
    </Section>
  );
}

export function CommandLineSection() {
  const { cli, installing, ready, install, label } = useCommandLine();
  if (!cli?.supported) return null;

  return (
    <Section
      title="Command line"
      description="Open a folder straight into the app from your shell."
    >
      <div className="flex items-center gap-3">
        <Button size="sm" disabled={ready || installing} onClick={install}>
          {installing && <Spinner className="size-3.5" />}
          {label}
        </Button>
      </div>
      <CommandLineHint cli={cli} ready={ready} className="mt-2" />
    </Section>
  );
}

export function UpdatesSection() {
  const update = useUpdate();
  const checking = update.status === "checking";

  return (
    <Section title="Updates">
      <div className="flex items-center gap-3">
        <Button size="sm" disabled={checking} onClick={() => void desktop.update.check()}>
          {checking && <Spinner className="size-3.5" />}
          {checking ? "Checking…" : "Check for updates"}
        </Button>
        <span className="text-[0.857rem] text-text-tertiary">
          {update.status === "error"
            ? update.message
            : hasUpdate(update)
              ? `GenMotion ${"version" in update ? update.version : ""} ${
                  update.status === "ready" ? "is ready to install" : "is available"
                }`
              : checking
                ? ""
                : "You’re up to date."}
        </span>
      </div>
    </Section>
  );
}

