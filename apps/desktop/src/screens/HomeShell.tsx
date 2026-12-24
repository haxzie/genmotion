import { useState } from "react";
import { AppSidebar } from "../components/app-sidebar";
import { UpdateModal } from "../components/update-modal";
import { useUpdate } from "../lib/use-update";
import { useTabsStore } from "../tabs/tabs-store";
import { Home } from "./Home";
import { Videos } from "./Videos";
import { Exports } from "./Exports";
import { Settings } from "./settings";
import { Plugins } from "./plugins";
import { Projects } from "./brands";
import type { AuthOrganization, AuthUser, DesktopProject } from "../../electron/shared";

/**
 * Everything that is not the editor — the Home tab.
 *
 * The destinations share one frame — a nav rail and a panel — so
 * moving between them changes only what is inside the panel. The frameless
 * window's drag strip is the tab strip above, which every screen sits under.
 */
export function HomeShell({
  busy,
  onOpen,
  onCreate,
  onAdopt,
  onOpenProject,
  user,
  organization,
}: {
  busy: boolean;
  onOpen: (dir: string) => void;
  onCreate: (input: {
    prompt: string;
    width: number;
    height: number;
    files: File[];
    templateId?: string;
    /** The shared project it belongs to, attached before the project opens. */
    brandId?: string;
  }) => void;
  /** A remixed template or a cloned repository arrives as a whole project, ready to open. */
  onAdopt: (project: DesktopProject) => void;
  /** From the Exports page or the sidebar: bring that project's tab up, opening it if need be. */
  onOpenProject: (dir: string) => void;
  user: AuthUser;
  organization: AuthOrganization | null;
}) {
  const tab = useTabsStore((s) => s.homeView);
  const setTab = useTabsStore((s) => s.setHomeView);
  const brandId = useTabsStore((s) => s.brandId);
  const setBrandId = useTabsStore((s) => s.setBrandId);
  const update = useUpdate();
  const [updateOpen, setUpdateOpen] = useState(false);

  return (
    <div className="flex h-full overflow-hidden bg-black text-text-primary">
      {updateOpen && <UpdateModal state={update} onClose={() => setUpdateOpen(false)} />}

      <AppSidebar
        tab={tab}
        onSelect={(next) => {
          // Already inside a project, its nav item is the way back to the list.
          if (next === "projects" && tab === "projects") setBrandId(null);
          setTab(next);
        }}
        onOpenProject={onOpenProject}
        user={user}
        organization={organization}
        update={update}
        onOpenUpdate={() => setUpdateOpen(true)}
      />

      {/* Flush with the window's right and bottom edges: only the corner where
          the panel meets the tab strip and the sidebar is rounded. */}
      <main className="min-w-0 flex-1">
        <div className="h-full overflow-hidden rounded-tl-xl border-l border-t border-border bg-surface">
          {tab === "create" ? (
            <Home
              busy={busy}
              onCreate={onCreate}
              onAdopt={onAdopt}
              onOpenUpdate={() => setUpdateOpen(true)}
            />
          ) : tab === "projects" ? (
            <Projects projectId={brandId} onSelect={setBrandId} busy={busy} onCreate={onCreate} onOpen={onOpen} />
          ) : tab === "videos" ? (
            <Videos onOpen={onOpen} onAdopt={onAdopt} />
          ) : tab === "plugins" ? (
            <Plugins />
          ) : tab === "exports" ? (
            <Exports onOpenProject={onOpenProject} />
          ) : (
            <Settings user={user} organization={organization} />
          )}
        </div>
      </main>
    </div>
  );
}
