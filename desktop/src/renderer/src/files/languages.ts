import type { Extension } from "@codemirror/state";
import type { Language } from "../shared";

/*
 * The source view's colors per language (design/files.md §7), each pack loaded the first time a file of its language
 * opens. Languages without a grammar of their own borrow the nearest one (a Makefile reads well as shell); the
 * language menu lists them all, and a file with none is plain text.
 */

type Mode = Parameters<typeof import("@codemirror/language").StreamLanguage.define>[0];

const legacy = (mode: () => Promise<Mode>) => async (): Promise<Extension> => {
  const [{ StreamLanguage }, parser] = await Promise.all([import("@codemirror/language"), mode()]);
  return StreamLanguage.define(parser);
};

const clike = (pick: (m: typeof import("@codemirror/legacy-modes/mode/clike")) => Mode) => legacy(() => import("@codemirror/legacy-modes/mode/clike").then(pick));
const script = (options: { typescript?: boolean; jsx?: boolean }) => () => import("@codemirror/lang-javascript").then((m): Extension => m.javascript(options));
const shell = legacy(() => import("@codemirror/legacy-modes/mode/shell").then((m) => m.shell));

export const LANGUAGE_PACKS: Record<Language, () => Promise<Extension>> = {
  c: clike((m) => m.c),
  cpp: clike((m) => m.cpp),
  csharp: clike((m) => m.csharp),
  css: () => import("@codemirror/lang-css").then((m): Extension => m.css()),
  diff: legacy(() => import("@codemirror/legacy-modes/mode/diff").then((m) => m.diff)),
  dockerfile: legacy(() => import("@codemirror/legacy-modes/mode/dockerfile").then((m) => m.dockerFile)),
  go: legacy(() => import("@codemirror/legacy-modes/mode/go").then((m) => m.go)),
  html: () => import("@codemirror/lang-html").then((m): Extension => m.html()),
  ini: legacy(() => import("@codemirror/legacy-modes/mode/properties").then((m) => m.properties)),
  java: clike((m) => m.java),
  javascript: script({}),
  json: () => import("@codemirror/lang-json").then((m): Extension => m.json()),
  jsx: script({ jsx: true }),
  kotlin: clike((m) => m.kotlin),
  less: legacy(() => import("@codemirror/legacy-modes/mode/css").then((m) => m.less)),
  lua: legacy(() => import("@codemirror/legacy-modes/mode/lua").then((m) => m.lua)),
  makefile: shell,
  markdown: () => import("@codemirror/lang-markdown").then((m): Extension => m.markdown()),
  objectivec: clike((m) => m.objectiveC),
  php: () => import("@codemirror/lang-html").then((m): Extension => m.html()),
  protobuf: legacy(() => import("@codemirror/legacy-modes/mode/protobuf").then((m) => m.protobuf)),
  python: legacy(() => import("@codemirror/legacy-modes/mode/python").then((m) => m.python)),
  ruby: legacy(() => import("@codemirror/legacy-modes/mode/ruby").then((m) => m.ruby)),
  rust: legacy(() => import("@codemirror/legacy-modes/mode/rust").then((m) => m.rust)),
  scss: legacy(() => import("@codemirror/legacy-modes/mode/css").then((m) => m.sCSS)),
  shell,
  sql: legacy(() => import("@codemirror/legacy-modes/mode/sql").then((m) => m.standardSQL)),
  swift: legacy(() => import("@codemirror/legacy-modes/mode/swift").then((m) => m.swift)),
  toml: legacy(() => import("@codemirror/legacy-modes/mode/toml").then((m) => m.toml)),
  tsx: script({ typescript: true, jsx: true }),
  typescript: script({ typescript: true }),
  vue: () => import("@codemirror/lang-vue").then((m): Extension => m.vue()),
  xml: legacy(() => import("@codemirror/legacy-modes/mode/xml").then((m) => m.xml)),
  yaml: legacy(() => import("@codemirror/legacy-modes/mode/yaml").then((m) => m.yaml)),
};
