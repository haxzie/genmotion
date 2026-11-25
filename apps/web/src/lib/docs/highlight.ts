import { createHighlighter, type Highlighter } from "shiki";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";

/**
 * Shiki at build time: docs pages ship highlighted HTML and no highlighter
 * JavaScript. One instance per server process; loading grammars is the slow
 * part, so only the languages the docs actually use are loaded.
 *
 * The regex engine is Shiki's JavaScript one rather than the default
 * Oniguruma. Oniguruma compiles its WASM at runtime, and Cloudflare Workers
 * refuse that outright — `WebAssembly.instantiate(): Wasm code generation
 * disallowed by embedder`, which took every `/docs/*` page to a 500. The
 * JavaScript engine needs no WASM at all and highlights these eleven
 * languages identically.
 */
const LANGS = ["sh", "bash", "json", "jsonc", "ts", "tsx", "js", "yaml", "md", "html", "css"] as const;
const THEME = "github-dark-default";

let highlighter: Promise<Highlighter> | null = null;

export async function highlight(code: string, lang: string | undefined): Promise<string> {
  highlighter ??= createHighlighter({
    themes: [THEME],
    langs: [...LANGS],
    engine: createJavaScriptRegexEngine(),
  });
  const h = await highlighter;
  const known = lang && (h.getLoadedLanguages() as string[]).includes(lang) ? lang : "text";
  return h.codeToHtml(code, { lang: known, theme: THEME });
}
