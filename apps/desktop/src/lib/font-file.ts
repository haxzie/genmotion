import type { BrandFontFile } from "@genmotion/shared";

/** What an `@font-face` can load. */
export const FONT_FILE = /\.(woff2?|otf|ttf)$/i;

/** Longest names first: "ExtraBold" must not be read as "Bold". */
const WEIGHTS: [RegExp, number][] = [
  [/(?:extra|ultra)[-_ ]?light/i, 200],
  [/(?:extra|ultra)[-_ ]?bold/i, 800],
  [/(?:semi|demi)[-_ ]?bold/i, 600],
  [/thin|hairline/i, 100],
  [/light/i, 300],
  [/regular|normal|book/i, 400],
  [/medium/i, 500],
  [/bold/i, 700],
  [/black|heavy/i, 900],
];
const VARIABLE = /variable|\[[^\]]*\]|(?:^|[-_ ])VF(?=$|[-_ ])/i;
const ITALIC = /italic|oblique/i;
const NUMERIC = /[-_ ]([1-9]00)(?=$|[-_ a-z])/i;

/**
 * What a font file's name says about it: `Inter-BoldItalic.woff2` is Inter,
 * 700, italic. Foundries name files this way, and the agent needs the weight
 * to write the `@font-face`. A name that says nothing leaves the weight out
 * rather than claiming one.
 */
export function readFontFilename(filename: string): { family: string } & Omit<BrandFontFile, "file"> {
  const stem = filename.replace(/\.[^.]+$/, "");
  // The style is what follows the family, so a family called "Black Ops" or
  // "Bookman" keeps its name: only what comes after a separator is read.
  const cut = stem.search(/[-_ []/);
  const style = cut > 0 ? stem.slice(cut) : "";
  const variable = VARIABLE.test(style);
  const numeric = NUMERIC.exec(style);
  const weight = numeric ? Number(numeric[1]) : WEIGHTS.find(([name]) => name.test(style))?.[1];

  const marks = [VARIABLE, ITALIC, NUMERIC, ...WEIGHTS.map(([name]) => name)]
    .map((mark) => style.search(mark))
    .filter((at) => at >= 0);
  const end = marks.length > 0 ? cut + Math.min(...marks) : stem.length;
  const family = stem
    .slice(0, end)
    .replace(/[-_]+/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .trim();

  return {
    family: family || stem,
    ...(weight && !variable ? { weight } : {}),
    style: ITALIC.test(style) ? "italic" : "normal",
    variable,
  };
}
