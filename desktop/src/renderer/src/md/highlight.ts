import { createCssVariablesTheme, createHighlighterCore, type HighlighterCore, type LanguageRegistration, type ThemedToken } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import { LANGUAGES } from "./dialect";

/*
 * Code highlighting with shiki, loaded the first time a code block is drawn (this module is imported
 * dynamically) and one grammar at a time. The colors are CSS variables (`--shiki-token-*`), which
 * app.css points at the `syn*` tokens, so both themes switch without highlighting again.
 */

const THEME = createCssVariablesTheme({ name: "cove", variablePrefix: "--shiki-", fontStyle: false });

const GRAMMARS: Record<string, () => Promise<{ default: LanguageRegistration[] }>> = {
  typescript: () => import("shiki/langs/typescript.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  shellscript: () => import("shiki/langs/shellscript.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  swift: () => import("shiki/langs/swift.mjs"),
  go: () => import("shiki/langs/go.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
  toml: () => import("shiki/langs/toml.mjs"),
  diff: () => import("shiki/langs/diff.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
};

let core: Promise<HighlighterCore> | undefined;
const loaded = new Map<string, Promise<void>>();

function highlighter(): Promise<HighlighterCore> {
  core ??= createHighlighterCore({ themes: [THEME], langs: [], engine: createJavaScriptRegexEngine() });
  return core;
}

/** The code's lines as colored tokens, or null when the language is not one we highlight. */
export async function highlight(code: string, lang: string): Promise<ThemedToken[][] | null> {
  const name = LANGUAGES[lang.toLowerCase()];
  const grammar = name ? GRAMMARS[name] : undefined;
  if (!name || !grammar) return null;
  const h = await highlighter();
  let ready = loaded.get(name);
  if (!ready) {
    ready = grammar().then((mod) => h.loadLanguage(mod.default));
    loaded.set(name, ready);
  }
  await ready;
  return h.codeToTokensBase(code, { lang: name, theme: "cove" });
}
