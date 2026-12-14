import { history, historyKeymap, defaultKeymap as keys } from "@codemirror/commands";
import { HighlightStyle, type LanguageSupport, syntaxHighlighting } from "@codemirror/language";
import { type Extension, RangeSet, RangeSetBuilder, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, GutterMarker, gutter, keymap, lineNumbers, WidgetType } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import type { lineMarks } from "../shared";

/*
 * The file panel's editor (files.md §2, CodeMirror 6): `code` size, the content palette, no wrapping, line
 * numbers in `text3`, and between them and the text a 3-wide strip of git marks: added lines `gitAdd`,
 * changed ones `gitMod`, a small `text3` triangle where lines were removed. A mark clicked opens that hunk's
 * diff under it, in place (a block widget the panel draws into); clicked again it closes.
 */

export type Mark = ReturnType<typeof lineMarks>[number];

/** The content palette: the same colors code blocks in the conversation have (shiki's, app.css). */
const PALETTE = HighlightStyle.define([
  { tag: [tags.keyword, tags.operatorKeyword, tags.modifier, tags.controlKeyword, tags.definitionKeyword, tags.moduleKeyword], color: "var(--color-syn-keyword)" },
  { tag: [tags.string, tags.special(tags.string), tags.regexp, tags.url], color: "var(--color-syn-string)" },
  { tag: [tags.number, tags.bool, tags.null, tags.atom, tags.self], color: "var(--color-syn-constant)" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment], color: "var(--color-syn-comment)" },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.typeName, tags.className], color: "var(--color-syn-function)" },
  { tag: [tags.heading], color: "var(--color-syn-keyword)", fontWeight: "var(--font-weight-semibold)" },
  { tag: [tags.punctuation, tags.bracket, tags.separator], color: "var(--color-text2)" },
  { tag: [tags.link], color: "var(--color-syn-string)" },
  { tag: [tags.emphasis], fontStyle: "italic" },
  { tag: [tags.strong], fontWeight: "var(--font-weight-semibold)" },
]);

const THEME = EditorView.theme({
  "&": { height: "100%", fontSize: "var(--text-code)", color: "var(--color-text)", backgroundColor: "transparent" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "var(--text-code--line-height)", overflow: "auto" },
  ".cm-content": { caretColor: "var(--color-text)", paddingBlock: "var(--spacing-tight)" },
  ".cm-cursor": { borderLeftColor: "var(--color-text)" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": { backgroundColor: "var(--color-sel)" },
  ".cm-gutters": { backgroundColor: "var(--color-win)", border: "none", color: "var(--color-text3)" },
  ".cm-lineNumbers .cm-gutterElement": { paddingInline: "var(--spacing-tight) 0", minWidth: "var(--spacing-gutter)", textAlign: "right" },
  ".cm-activeLine, .cm-activeLineGutter": { backgroundColor: "transparent" },
});

/** Which languages the editor colors, loaded the first time a file of theirs opens. Others are plain text. */
const LANGS: Record<string, () => Promise<LanguageSupport>> = {
  ts: () => import("@codemirror/lang-javascript").then((m) => m.javascript({ typescript: true })),
  tsx: () => import("@codemirror/lang-javascript").then((m) => m.javascript({ typescript: true, jsx: true })),
  js: () => import("@codemirror/lang-javascript").then((m) => m.javascript()),
  mjs: () => import("@codemirror/lang-javascript").then((m) => m.javascript()),
  cjs: () => import("@codemirror/lang-javascript").then((m) => m.javascript()),
  jsx: () => import("@codemirror/lang-javascript").then((m) => m.javascript({ jsx: true })),
  json: () => import("@codemirror/lang-json").then((m) => m.json()),
  lock: () => import("@codemirror/lang-json").then((m) => m.json()),
  md: () => import("@codemirror/lang-markdown").then((m) => m.markdown()),
};

export function languageOf(path: string): (() => Promise<LanguageSupport>) | undefined {
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  return LANGS[ext];
}

/** `top`: lines removed above the first one, drawn at line 1's top edge (`del` is at its line's bottom edge). */
type StripKind = Mark["kind"] | "top";

class Strip extends GutterMarker {
  constructor(readonly kind: StripKind) {
    super();
  }
  override eq(other: Strip) {
    return other.kind === this.kind;
  }
  override toDOM() {
    const el = document.createElement("span");
    el.className = `git-mark git-${this.kind}`;
    return el;
  }
}

const STRIPS: Record<StripKind, Strip> = { add: new Strip("add"), mod: new Strip("mod"), del: new Strip("del"), top: new Strip("top") };

/** The line a mark is drawn on. */
const lineOf = (m: Mark) => (m.kind === "del" ? Math.max(1, m.line) : m.line);

/** The marks as they are now: set from outside whenever the text or HEAD changes. */
export const setMarks = StateEffect.define<Mark[]>();

const marksField = StateField.define<Mark[]>({
  create: () => [],
  update: (marks, tr) => tr.effects.reduce((m, e) => (e.is(setMarks) ? e.value : m), marks),
});

/** The strip of git marks; a mark clicked calls `onMark` with its hunk. */
function gitStrip(onMark: (hunk: number, line: number) => void): Extension {
  return [
    marksField,
    gutter({
      class: "cm-git",
      markers: (view) => {
        const b = new RangeSetBuilder<GutterMarker>();
        const doc = view.state.doc;
        const byLine = new Map<number, StripKind>();
        for (const m of view.state.field(marksField)) {
          const at = lineOf(m);
          if (at <= doc.lines && !byLine.has(at)) byLine.set(at, m.kind === "del" && m.line === 0 ? "top" : m.kind);
        }
        for (const [n, kind] of [...byLine].sort((a, b) => a[0] - b[0])) b.add(doc.line(n).from, doc.line(n).from, STRIPS[kind]);
        return b.finish();
      },
      initialSpacer: () => STRIPS.add,
      domEventHandlers: {
        mousedown: (view, block) => {
          const n = view.state.doc.lineAt(block.from).number;
          const m = view.state.field(marksField).find((x) => lineOf(x) === n);
          if (!m) return false;
          onMark(m.hunk, n);
          return true;
        },
      },
    }),
  ];
}

/** Where an open hunk's diff goes: under its last line (a removal: under the line it follows). */
export const openHunk = StateEffect.define<{ after: number; dom: HTMLElement } | null>();

class HunkWidget extends WidgetType {
  constructor(readonly dom: HTMLElement) {
    super();
  }
  override eq(other: HunkWidget) {
    return other.dom === this.dom;
  }
  override toDOM() {
    return this.dom;
  }
  override ignoreEvent() {
    return true;
  }
}

const hunkField = StateField.define<DecorationSet>({
  create: () => RangeSet.empty,
  update(deco, tr) {
    let next = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(openHunk)) continue;
      if (!e.value) next = RangeSet.empty;
      else {
        const doc = tr.state.doc;
        const line = e.value.after === 0 ? doc.line(1) : doc.line(Math.min(doc.lines, e.value.after));
        const widget = Decoration.widget({ widget: new HunkWidget(e.value.dom), block: true, side: e.value.after === 0 ? -1 : 1 });
        next = RangeSet.of([widget.range(e.value.after === 0 ? line.from : line.to)]);
      }
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** Everything but the language, the text and whether it can be changed. */
export function baseExtensions(onMark: (hunk: number, line: number) => void, onEscape: () => boolean): Extension {
  return [lineNumbers(), gitStrip(onMark), hunkField, history(), keymap.of([{ key: "Escape", run: onEscape }, ...keys, ...historyKeymap]), syntaxHighlighting(PALETTE), THEME];
}
