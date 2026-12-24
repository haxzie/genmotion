import data from "emojibase-data/en/data.json";

/**
 * Every emoji the picker offers, in the order a keyboard has them.
 *
 * Imported lazily by the picker: it is most of a megabyte of names and tags
 * that nothing else needs.
 */

export interface EmojiEntry {
  emoji: string;
  label: string;
  /** Label and tags, lowercased, for the search to look in. */
  text: string;
}

/**
 * The newest set offered. The glyphs come from the operating system, and an
 * emoji it has not got yet draws as an empty box, so this trails the standard.
 */
const NEWEST = 15;

/** emojibase's group numbers. 2 is skin tones and hair, which are not emoji alone. */
const GROUPS: [number, string][] = [
  [0, "Smileys"],
  [1, "People"],
  [3, "Animals and nature"],
  [4, "Food and drink"],
  [5, "Travel and places"],
  [6, "Activities"],
  [7, "Objects"],
  [8, "Symbols"],
  [9, "Flags"],
];

export const EMOJI_GROUPS: { label: string; emojis: EmojiEntry[] }[] = GROUPS.map(([group, label]) => ({
  label,
  emojis: data
    .filter((e) => e.group === group && e.version <= NEWEST)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .map((e) => ({ emoji: e.emoji, label: e.label, text: [e.label, ...(e.tags ?? [])].join(" ").toLowerCase() })),
}));

/** Every word typed has to start a word of the emoji's name or tags. */
export function searchEmoji(query: string): EmojiEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = EMOJI_GROUPS.flatMap((g) => g.emojis).filter((e) => words.every((w) => ` ${e.text}`.includes(` ${w}`)));
  // A name that starts with the query beats one that merely mentions it.
  const first = words.join(" ");
  return hits.sort((a, b) => Number(b.text.startsWith(first)) - Number(a.text.startsWith(first)));
}
