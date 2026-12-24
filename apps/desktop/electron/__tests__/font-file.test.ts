import { describe, expect, it } from "vitest";
import { readFontFilename } from "../../src/lib/font-file";

describe("readFontFilename", () => {
  it.each([
    ["Inter-BoldItalic.woff2", { family: "Inter", weight: 700, style: "italic", variable: false }],
    ["Inter-ExtraBold.otf", { family: "Inter", weight: 800, style: "normal", variable: false }],
    ["BerkeleyMono-Regular.ttf", { family: "Berkeley Mono", weight: 400, style: "normal", variable: false }],
    ["IBMPlexSans-SemiBold.woff", { family: "IBM Plex Sans", weight: 600, style: "normal", variable: false }],
    ["Inter_Tight-500.woff2", { family: "Inter Tight", weight: 500, style: "normal", variable: false }],
    ["Inter[opsz,wght].ttf", { family: "Inter", style: "normal", variable: true }],
    ["Inter-Italic-VariableFont_wght.ttf", { family: "Inter", style: "italic", variable: true }],
    ["Bookman.otf", { family: "Bookman", style: "normal", variable: false }],
    ["acme.woff2", { family: "acme", style: "normal", variable: false }],
  ])("%s", (name, expected) => expect(readFontFilename(name)).toEqual(expected));
});
