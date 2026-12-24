import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useRecentProjectsStore } from "../screens/recent-projects-store";
import { useTabActive } from "../tabs/active-tab";
import type { BrandIcon, BrandInspection, BrandSummary } from "@genmotion/shared";
import type { AcceptedInspection, BrandDetail } from "../../electron/brands/service";
import type { RecentProject } from "../../electron/shared";

/**
 * The projects on this machine, which the code calls brands: see the note at
 * the top of `@genmotion/shared`'s `brands.ts`.
 *
 * A property of the machine, like the harness and the MCP servers, and read
 * from three places: the Projects screen, the start screen's chip picker, and the
 * composer's brand control inside the editor.
 *
 * No push channel and no poll, unlike `use-mcp-servers`: nothing in the main
 * process changes a brand on its own. Every mutation starts in this renderer,
 * so invalidating on success is the whole story — and a brand edited in Finder
 * is picked up the next time the list is fetched, which is the next time
 * somebody looks at it.
 */

export const brandsKey = ["brands"] as const;
export const brandKey = (id: string) => ["brand", id] as const;
/** Keyed by project, because each open tab has its own brand. */
export const attachedBrandKey = (projectId: string | null) => ["attached-brand", projectId] as const;

interface BrandsResponse {
  brands: BrandSummary[];
}

export function useBrands() {
  return useQuery({
    queryKey: brandsKey,
    queryFn: () => api<BrandsResponse>("/api/brands"),
    staleTime: 5_000,
    select: (data) => data.brands,
  });
}

export function useBrand(id: string | null) {
  return useQuery({
    queryKey: brandKey(id ?? ""),
    queryFn: () => api<BrandDetail>(`/api/brands/${encodeURIComponent(id!)}`),
    enabled: id !== null,
  });
}

/**
 * Ask again when Home comes back to the front, and whenever the session's
 * pending list changes: making, renaming and deleting a video all write there.
 * Home stays mounted behind the tabs, so nothing else would refresh it.
 */
export function useRefetchWithVideos(refetch: () => unknown): void {
  const tabActive = useTabActive();
  const pending = useRecentProjectsStore((s) => s.pending);
  useEffect(() => {
    if (tabActive) void refetch();
  }, [tabActive, pending, refetch]);
}

/** The videos made inside a project. */
export function useProjectVideos(id: string) {
  const query = useQuery({
    queryKey: ["project-videos", id],
    queryFn: () => api<{ videos: RecentProject[] }>(`/api/brands/${encodeURIComponent(id)}/videos`),
    select: (data) => data.videos,
  });
  useRefetchWithVideos(query.refetch);
  return query;
}

/** One place to invalidate from, so a change is never half-reflected. */
function useRefresh() {
  const queryClient = useQueryClient();
  return (detail?: BrandDetail) => {
    if (detail) queryClient.setQueryData(brandKey(detail.id), detail);
    void queryClient.invalidateQueries({ queryKey: brandsKey });
    // A brand's values are also in `components/brand.ts`, which the main
    // process rewrites for every open project using it: the code view and the
    // preview follow the file watcher, so there is nothing to invalidate here.
    void queryClient.invalidateQueries({ queryKey: ["attached-brand"] });
  };
}

export function useBrandMutations() {
  const refresh = useRefresh();

  /**
   * Everything the import dialog collected, in one request.
   *
   * Create-then-patch would leave a brand with a name and nothing else behind
   * whenever the second call failed, and the list cannot tell that apart from
   * a finished one.
   */
  const create = useMutation({
    mutationFn: (input: {
      name: string;
      site?: string;
      description?: string;
      instructions?: string;
      icon?: BrandIcon;
      thirdParty?: boolean;
      accepted?: AcceptedInspection;
    }) => api<BrandDetail>("/api/brands", { json: input }),
    onSuccess: refresh,
  });

  const save = useMutation({
    // One at a time, in the order they were made. A field saves as it loses
    // focus, so two can start together, and the last one asked for must win.
    scope: { id: "brand-save" },
    mutationFn: ({
      id,
      ...patch
    }: { id: string; icon?: BrandIcon | null; memory?: string } & Partial<Omit<BrandSummary, "icon">>) =>
      api<BrandDetail>(`/api/brands/${encodeURIComponent(id)}`, { method: "PATCH", json: patch }),
    onSuccess: refresh,
  });

  /** Add what the website importer found to a project that exists. */
  const importBrand = useMutation({
    mutationFn: ({
      id,
      ...input
    }: {
      id: string;
      site: string;
      description?: string;
      thirdParty: boolean;
      accepted: AcceptedInspection;
    }) => api<BrandDetail>(`/api/brands/${encodeURIComponent(id)}/import`, { json: input }),
    onSuccess: refresh,
  });

  const remove = useMutation({
    mutationFn: (id: string) =>
      api<{ ok: true }>(`/api/brands/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: () => refresh(),
  });

  const removeAsset = useMutation({
    // In line with the saves: a logo's row is in the list those write.
    scope: { id: "brand-save" },
    mutationFn: ({ id, file }: { id: string; file: string }) =>
      api<BrandDetail>(
        `/api/brands/${encodeURIComponent(id)}/assets?file=${encodeURIComponent(file)}`,
        { method: "DELETE" },
      ),
    onSuccess: refresh,
  });

  const reveal = useMutation({
    mutationFn: (id: string) =>
      api<{ ok: true }>(`/api/brands/${encodeURIComponent(id)}/reveal`, { json: {} }),
  });

  /**
   * Read a site and report what it looks like the brand is. Writes nothing.
   *
   * The reading happens on our API, against Firecrawl: that key is billable,
   * so it is not in this build.
   */
  const inspect = useMutation({
    mutationFn: (site: string) => api<BrandInspection>("/api/brands/inspect", { json: { site } }),
  });

  return { create, save, importBrand, remove, removeAsset, reveal, inspect };
}

/**
 * Upload a file into one of a brand's folders.
 *
 * Streamed as a raw body rather than multipart, matching the project asset
 * upload: the filename and the destination travel in the query string so the
 * main process can write the bytes straight to disk without buffering a
 * reference video in memory first.
 */
export function useBrandUpload() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: async ({ id, dir, file, asIcon }: { id: string; dir: string; file: File; asIcon?: boolean }) => {
      const search = new URLSearchParams({ dir, filename: file.name, ...(asIcon ? { icon: "1" } : {}) });
      return api<BrandDetail>(
        `/api/brands/${encodeURIComponent(id)}/assets?${search.toString()}`,
        { method: "POST", body: file, headers: { "content-type": file.type || "application/octet-stream" } },
      );
    },
    onSuccess: refresh,
  });
}

/** Which brand a project is being made for, and the control to change it. */
export function useAttachedBrand(projectId: string | null) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: attachedBrandKey(projectId),
    queryFn: () => api<{ brand: BrandSummary | null }>(`/api/brands/attached?projectId=${encodeURIComponent(projectId!)}`),
    enabled: projectId !== null,
  });

  const attach = useMutation({
    mutationFn: (brandId: string | null) =>
      api<{ brand: BrandSummary | null; moduleSkipped?: boolean }>(
        `/api/brands/attach?projectId=${encodeURIComponent(projectId!)}`,
        { json: { brandId } },
      ),
    onSuccess: (result) => {
      queryClient.setQueryData(attachedBrandKey(projectId), { brand: result.brand });
      void queryClient.invalidateQueries({ queryKey: brandsKey });
    },
  });

  return { brand: query.data?.brand ?? null, isLoading: query.isLoading, attach };
}
