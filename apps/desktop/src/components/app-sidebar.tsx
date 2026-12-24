import { useEffect, useState } from "react";
import { Button, cx } from "@/components/ui";
import { useUpgrade } from "@/components/upgrade-modal";
import { AccountMenu } from "./account-menu";
import { useFeedback } from "./feedback-modal";
import { api, type RecentProject } from "../api";
import { useRecentProjectsStore } from "../screens/recent-projects-store";
import { useTabActive } from "../tabs/active-tab";
import { hasUpdate } from "../lib/use-update";
import type { AuthOrganization, AuthUser, UpdateState } from "../../electron/shared";

export type HomeTab = "create" | "projects" | "videos" | "plugins" | "exports" | "settings";

type IconProps = { className?: string };

/** The sidebar's one icon style: a thin outline, so the labels carry the weight. */
function LineIcon({ className, children }: IconProps & { children: React.ReactNode }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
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

function CreateIcon({ className }: IconProps) {
  return (
    <LineIcon className={className}>
      <path d="M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6" />
      <path d="M17.6 3.6a2 2 0 0 1 2.8 2.8L12.5 14.3 9 15l.7-3.5z" />
    </LineIcon>
  );
}

function ProjectsIcon({ className }: IconProps) {
  return (
    <LineIcon className={className}>
      <path d="M3.5 18V6a2 2 0 0 1 2-2h3.6a2 2 0 0 1 1.6.8l.9 1.2a2 2 0 0 0 1.6.8h5.3a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />
    </LineIcon>
  );
}

function PluginsIcon({ className }: IconProps) {
  return (
    <LineIcon className={className}>
      <circle cx="7" cy="7" r="3" />
      <circle cx="7" cy="17" r="3" />
      <circle cx="17" cy="17" r="3" />
      <path d="M17 3.5v7M13.5 7h7" />
    </LineIcon>
  );
}

function ExportsIcon({ className }: IconProps) {
  return (
    <LineIcon className={className}>
      <path d="M12 4v11M7.5 10.5 12 15l4.5-4.5" />
      <path d="M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
    </LineIcon>
  );
}

function SettingsIcon({ className }: IconProps) {
  return (
    <LineIcon className={className}>
      <path d="M4 7h9M19 7h1M4 17h1M11 17h9" />
      <circle cx="16" cy="7" r="3" />
      <circle cx="8" cy="17" r="3" />
    </LineIcon>
  );
}

function HelpIcon({ className }: IconProps) {
  return (
    <LineIcon className={className}>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.6 9.4a2.5 2.5 0 0 1 4.8.9c0 1.7-2.4 2.1-2.4 3.5M12 16.8v.01" />
    </LineIcon>
  );
}

function FilmIcon({ className }: IconProps) {
  return (
    <LineIcon className={className}>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M8 5v14M16 5v14" />
    </LineIcon>
  );
}

function ChevronIcon({ className }: IconProps) {
  return (
    <LineIcon className={className}>
      <path d="m6 9 6 6 6-6" />
    </LineIcon>
  );
}

const NAV: readonly { id: HomeTab; label: string; Icon: (props: IconProps) => React.ReactElement }[] = [
  { id: "create", label: "Create", Icon: CreateIcon },
  { id: "projects", label: "Projects", Icon: ProjectsIcon },
  { id: "videos", label: "Videos", Icon: FilmIcon },
  { id: "plugins", label: "Plugins", Icon: PluginsIcon },
  { id: "exports", label: "Exports", Icon: ExportsIcon },
  { id: "settings", label: "Settings", Icon: SettingsIcon },
];

/** Every row in the sidebar, nav or project, is this shape. */
const ROW = cx(
  "flex h-9 w-full shrink-0 items-center gap-3 rounded-lg px-3 text-left text-[0.929rem]",
  "outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-accent/40",
);
const ROW_IDLE = "text-text-secondary hover:bg-white/[0.05] hover:text-text-primary";

/** How many projects the sidebar lists; the Videos page has the rest. */
const RECENT_COUNT = 12;

/**
 * The latest videos, one click from anywhere on Home.
 *
 * Asked again whenever Home comes back to the front or the session's pending
 * list changes: creating, renaming and deleting a project all write there, so
 * it doubles as the signal that this list is out of date.
 */
function RecentProjects({ onOpen }: { onOpen: (dir: string) => void }) {
  const [projects, setProjects] = useState<RecentProject[]>([]);
  const [expanded, setExpanded] = useState(true);
  const pending = useRecentProjectsStore((s) => s.pending);
  const tabActive = useTabActive();

  useEffect(() => {
    if (!tabActive) return;
    let live = true;
    void api
      .recentProjects({ offset: 0, limit: RECENT_COUNT })
      .then((page) => {
        if (live) setProjects(page.items);
      })
      .catch(() => {
        // Keep the list it already had, which is still true enough to click.
      });
    return () => {
      live = false;
    };
  }, [tabActive, pending]);

  if (projects.length === 0) return null;

  return (
    <>
      <div className="mx-3 my-4 h-px shrink-0 bg-border" />
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="mb-1 flex h-6 shrink-0 items-center gap-1 self-start rounded px-3 text-[0.857rem] text-text-tertiary outline-none transition-colors hover:text-text-secondary focus-visible:ring-2 focus-visible:ring-accent/40"
      >
        Recent
        <ChevronIcon
          className={cx("size-3.5 transition-transform duration-150", !expanded && "-rotate-90")}
        />
      </button>
      {expanded &&
        projects.map((project) => (
          <button
            key={project.dir}
            type="button"
            title={project.name}
            onClick={() => onOpen(project.dir)}
            className={cx(ROW, ROW_IDLE)}
          >
            <span className="flex h-5 w-[30px] shrink-0 items-center justify-center overflow-hidden rounded-[3px] bg-white/[0.08] text-text-tertiary">
              {project.thumbnail ? (
                <img src={project.thumbnail} alt="" draggable={false} className="size-full object-cover" />
              ) : (
                <FilmIcon className="size-3" />
              )}
            </span>
            <span className="truncate">{project.name}</span>
          </button>
        ))}
    </>
  );
}

/** Help & feedback: the form that reaches a person, at the foot of the nav. */
function HelpButton() {
  const { openFeedback } = useFeedback();
  return (
    <button
      type="button"
      onClick={() => openFeedback("help")}
      className={cx(ROW, ROW_IDLE, "mb-1")}
    >
      <HelpIcon className="size-[18px] shrink-0" />
      Help &amp; feedback
    </button>
  );
}

/**
 * Free-plan nudge, tucked above the account footer.
 *
 * Renders nothing on a paid plan, nothing while the plan is still loading (so
 * it never flashes in and out), and nothing on the Settings tab, which already
 * offers the same upgrade from its Account section — mirrors the web
 * dashboard's `UpgradeCard`, hidden the same way on its own billing page.
 */
function UpgradeCard({ hidden }: { hidden: boolean }) {
  const { plan, trial, openUpgrade } = useUpgrade();
  if (hidden || plan?.id !== "free") return null;

  // The clock is the whole point of the card, so it says nothing specific
  // until it has one. A card that reads "0 days left" while /limits is still
  // in flight would be a lie for the first second of every launch.
  return (
    <div className="mb-2 rounded-md border border-border bg-surface-raised p-3">
      <p className="text-[0.857rem] font-medium text-text-primary">Free trial</p>
      <p className="mt-0.5 text-[0.786rem] leading-snug text-text-tertiary">
        {!trial
          ? "Upgrade for unlimited exports and chat plugins."
          : trial.active
            ? `${trial.daysLeft} day${trial.daysLeft === 1 ? "" : "s"} left. Upgrade to keep exporting after it ends.`
            : "Your trial has ended. Upgrade to keep exporting."}
      </p>
      <Button
        size="sm"
        variant="primary"
        onClick={() => openUpgrade("trial")}
        className="mt-2.5 w-full"
      >
        Upgrade
      </Button>
    </div>
  );
}

/**
 * The app's navigation.
 *
 * Only the non-editor screens live behind it: opening a project takes the whole
 * window, because the editor already spends its width on a chat column, a
 * preview and a timeline, and a rail beside all three would come out of the
 * preview.
 *
 * It sits under the tab strip, which is what clears the traffic lights.
 */
export function AppSidebar({
  tab,
  onSelect,
  onOpenProject,
  user,
  organization,
  update,
  onOpenUpdate,
}: {
  tab: HomeTab;
  onSelect: (tab: HomeTab) => void;
  onOpenProject: (dir: string) => void;
  user: AuthUser;
  organization: AuthOrganization | null;
  update: UpdateState;
  onOpenUpdate: () => void;
}) {
  return (
    <aside className="flex w-68 shrink-0 flex-col bg-black px-3 pb-4 pt-2">
      <nav className="flex shrink-0 flex-col gap-1">
        {NAV.map(({ id, label, Icon }) => {
          const active = tab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onSelect(id)}
              aria-current={active ? "page" : undefined}
              className={cx(ROW, active ? "bg-surface-hover text-text-primary" : ROW_IDLE)}
            >
              <Icon className="size-[18px] shrink-0" />
              {label}
            </button>
          );
        })}
      </nav>

      {/* Takes the slack, and scrolls on its own so the footer stays put. */}
      <div className="mb-2 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <RecentProjects onOpen={onOpenProject} />
      </div>

      {hasUpdate(update) && (
        <button
          type="button"
          onClick={onOpenUpdate}
          className={cx(
            "mb-2 flex items-center gap-2 rounded-md px-3 py-2 text-left text-[0.857rem]",
            "transition-colors duration-150 hover:bg-surface-raised",
            update.status === "ready" ? "text-green" : "text-accent",
          )}
        >
          <span className="size-1.5 shrink-0 rounded-full bg-current" />
          {update.status === "downloading"
            ? `Downloading · ${update.percent}%`
            : update.status === "ready"
              ? "Restart to update"
              : "Update available"}
        </button>
      )}

      <HelpButton />
      <UpgradeCard hidden={tab === "settings"} />

      <div className="flex items-center gap-2.5 rounded-md px-2.5 py-1.5">
        <AccountMenu user={user} organization={organization} placement="up" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[0.857rem] text-text-secondary">
            {user.name || user.email}
          </div>
          {organization && (
            <div className="truncate text-[0.786rem] text-text-tertiary">
              {organization.name}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
