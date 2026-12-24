import { cx } from "@/components/ui";
import { brandIcon, type BrandColor, type BrandManifest } from "@genmotion/shared";
import { LogoTile } from "./logo-image";

/**
 * The two things that say "this is that brand" at a glance: the mark and the
 * palette. Shared by the cards, the detail header and the composer's chip, so
 * a brand looks the same wherever it is named.
 */

/** Loopback URL for a file inside a brand. The renderer never builds a path. */
export function brandAssetUrl(brandId: string, file: string): string {
  const path = file
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");
  return `${window.__GM_API_URL__}/api/brands/${encodeURIComponent(brandId)}/asset/${path}`;
}

/** The project's icon, or its initials. Never a placeholder logo. */
export function BrandMark({
  brand,
  className,
}: {
  brand: Pick<BrandManifest, "id" | "name" | "icon" | "logos">;
  className?: string;
}) {
  const icon = brandIcon(brand);
  if (icon && "emoji" in icon) {
    return (
      // Sized off the box, because this is drawn anywhere from 15px up.
      <span className={cx("flex items-center justify-center [container-type:size]", className)}>
        <span className="text-[80cqh] leading-none">{icon.emoji}</span>
      </span>
    );
  }
  if (!icon) {
    const initials = brand.name
      .split(/\s+/)
      .slice(0, 2)
      .map((word) => word[0] ?? "")
      .join("")
      .toUpperCase();
    return (
      <div
        className={cx(
          "flex items-center justify-center rounded-lg bg-surface-raised text-text-secondary",
          "text-[0.786rem] font-medium tracking-wide",
          className,
        )}
      >
        {initials || "?"}
      </div>
    );
  }
  // The ground is picked from the mark itself — see `logo-image.tsx`. On the
  // app's own surface a near-black mark like Stripe's was simply not there.
  return <LogoTile src={brandAssetUrl(brand.id, icon.file)} className={cx("rounded-lg", className)} />;
}

/**
 * The palette as a row of chips.
 *
 * Hex on the chip rather than on hover: these are values somebody is going to
 * want to read and copy, and a tooltip is a worse place to put a number than
 * next to the colour it names.
 */
export function Swatches({ colors, max = 6 }: { colors: BrandColor[]; max?: number }) {
  if (colors.length === 0) {
    return <p className="text-[0.786rem] text-text-tertiary">No colours yet</p>;
  }
  const shown = colors.slice(0, max);
  return (
    <div className="flex items-center gap-1.5">
      {shown.map((color, i) => (
        <span
          key={`${color.hex}-${i}`}
          className="size-4 rounded-full border border-border"
          style={{ backgroundColor: color.hex }}
          title={`${color.hex}${color.name ? ` — ${color.name}` : ""} (${color.role})`}
        />
      ))}
      {colors.length > shown.length && (
        <span className="text-[0.786rem] text-text-tertiary">+{colors.length - shown.length}</span>
      )}
    </div>
  );
}
