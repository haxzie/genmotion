import { useMemo } from "react";
import { EMOJI_GROUPS, searchEmoji, type EmojiEntry } from "../../lib/emoji";

/** Default export, and its own file, so `React.lazy` can leave the data out of the main bundle. */
export default function EmojiGrid({
  query,
  disabled,
  onPick,
}: {
  query: string;
  disabled: boolean;
  onPick: (emoji: string) => void;
}) {
  const hits = useMemo(() => (query.trim() ? searchEmoji(query) : null), [query]);

  const grid = (emojis: EmojiEntry[]) => (
    <div className="grid grid-cols-8">
      {emojis.map(({ emoji, label }) => (
        <button
          key={emoji}
          type="button"
          title={label}
          aria-label={label}
          disabled={disabled}
          onClick={() => onPick(emoji)}
          className="flex aspect-square items-center justify-center rounded-md text-[1.45rem] leading-none outline-none hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent/40"
        >
          {emoji}
        </button>
      ))}
    </div>
  );

  return (
    <div className="h-72 overflow-y-auto p-2">
      {hits ? (
        hits.length > 0 ? (
          grid(hits)
        ) : (
          <p className="px-1 py-6 text-center text-[0.857rem] text-text-tertiary">No emoji match that.</p>
        )
      ) : (
        EMOJI_GROUPS.map((group) => (
          // Skipped until scrolled near: there are well over a thousand glyphs.
          <section key={group.label} className="[content-visibility:auto] [contain-intrinsic-size:auto_500px]">
            <h3 className="px-1 pb-1 pt-2 text-[0.786rem] text-text-tertiary">{group.label}</h3>
            {grid(group.emojis)}
          </section>
        ))
      )}
    </div>
  );
}
