import type { CSSProperties } from "react";
import { brandIcon, type BrandColor, type BrandManifest } from "@genmotion/shared";
import { cx } from "@/components/ui";
import { brandAssetUrl } from "./brand-swatches";
import { useMarkIsLight } from "./logo-image";

/**
 * A project drawn as the folder it is: a solid back with a tab, the sheets
 * inside, and a frosted front with the project's logo on it.
 *
 * Tinted from the brand so a wall of them is told apart at a glance, and
 * opened a little on hover by whichever `group` contains it.
 */

/** A folder with no palette. Grey on purpose: a made-up hue would read as a brand. */
const NEUTRAL = "#8b8d98";

/** The folder's colour, then the one the sheets inside pick up. */
function tints(colors: BrandColor[]): [string, string] {
  const as = (role: BrandColor["role"]) => colors.find((c) => c.role === role)?.hex;
  const main = as("primary") ?? as("accent") ?? as("other") ?? colors[0]?.hex ?? NEUTRAL;
  const second = [as("accent"), as("other"), as("muted")].find((hex) => hex && hex !== main);
  return [main.slice(0, main.length === 9 ? 7 : undefined), second ?? main];
}

export function ProjectFolder({
  project,
  filled,
  className,
}: {
  project: Pick<BrandManifest, "id" | "colors" | "icon" | "logos">;
  /** Whether anything is in it. An empty project shows no sheets. */
  filled: boolean;
  className?: string;
}) {
  const icon = brandIcon(project);
  const src = icon && "file" in icon ? brandAssetUrl(project.id, icon.file) : null;
  const lightMark = useMarkIsLight(src);
  const [main, second] = tints(project.colors);

  return (
    <div
      aria-hidden
      className={cx("relative aspect-[5/4] w-full [perspective:900px]", className)}
      style={
        {
          "--second": second,
          // The hue is the brand's; lightness is held to a range, because a
          // black or a white folder would vanish into the page or glare off it.
          "--tint": `oklch(from ${main} clamp(0.42, l, 0.8) c h)`,
        } as CSSProperties
      }
    >
      {/* Back, with the tab. Stretched to the box; the curves stay gentle
          enough that it does not show. */}
      <svg viewBox="0 0 200 160" preserveAspectRatio="none" className="absolute inset-0 size-full">
        <path
          d="M0 14C0 6.3 6.3 0 14 0h47c4.6 0 8.9 2.2 11.6 6l4.8 6.8c2.6 3.8 6.9 6 11.5 6H186c7.7 0 14 6.3 14 14V146c0 7.7-6.3 14-14 14H14c-7.7 0-14-6.3-14-14z"
          style={{ fill: "color-mix(in oklab, var(--tint) 72%, black)" }}
        />
      </svg>

      {filled && (
        <>
          <span
            className="absolute inset-x-[11%] top-[17%] h-[60%] -rotate-2 rounded-lg shadow-md transition-transform duration-300 ease-out group-hover:-translate-y-[7%] motion-reduce:transition-none"
            style={{ background: "color-mix(in oklab, var(--second) 45%, white)" }}
          />
          <span className="absolute inset-x-[8%] top-[21%] h-[60%] rotate-1 rounded-lg bg-white/90 shadow-md transition-transform duration-300 ease-out group-hover:-translate-y-[4%] motion-reduce:transition-none" />
        </>
      )}

      {/* The front. The blur is what makes it glass, so the tint over it has
          to stay translucent enough for the sheets to show through. */}
      <div
        className={cx(
          "absolute inset-x-0 bottom-0 flex h-[70%] items-center justify-center overflow-hidden rounded-[7%/9%]",
          "border border-white/25 backdrop-blur-md backdrop-saturate-150",
          "shadow-[inset_0_1px_0_rgba(255,255,255,0.35),0_-6px_18px_rgba(0,0,0,0.18)]",
          "origin-bottom transition-transform duration-300 ease-out group-hover:[transform:rotateX(-14deg)] motion-reduce:transition-none",
        )}
        style={{
          background:
            "linear-gradient(165deg, color-mix(in oklab, color-mix(in oklab, var(--tint) 80%, white) 62%, transparent), color-mix(in oklab, var(--tint) 80%, transparent))",
        }}
      >
        {icon && "emoji" in icon && (
          <span className="flex size-full items-center justify-center [container-type:size]">
            {/* Straight on the glass: an emoji brings its own colour, so it
                needs no plate to be seen against. */}
            <span className="text-[46cqh] leading-none drop-shadow-[0_4px_8px_rgba(0,0,0,0.25)]">{icon.emoji}</span>
          </span>
        )}
        {src && (
          <span
            className={cx(
              "flex aspect-square h-[52%] items-center justify-center rounded-[24%] border p-[4.5%] shadow-[0_4px_16px_rgba(0,0,0,0.18)]",
              // Chosen for the mark: one drawn for a dark page is invisible on white.
              lightMark ? "border-white/15 bg-black/55" : "border-white/50 bg-white/85",
            )}
          >
            <img src={src} alt="" draggable={false} className="max-h-full max-w-full object-contain" />
          </span>
        )}
      </div>
    </div>
  );
}
