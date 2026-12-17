import { Compartment, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { DiffLines } from "../detail/Blocks";
import { useT } from "../i18n";
import { diffHunks, type Hunk, hunkHeader, type Language, lineMarks } from "../shared";
import { IconButton } from "../ui/IconButton";
import { baseExtensions, openHunk, setMarks } from "./codemirror";
import { LANGUAGE_PACKS } from "./languages";
import { editFile, type Opened, readMore, setDiff } from "./store";

/**
 * CodeMirror over the open file. The text goes back to the panel's state on every change; the marks follow the
 * text as it is typed; the language colors arrive once its pack has loaded, and change with the language menu. A
 * hunk opened shows its diff under its lines, drawn with the tool line's renderer; Esc closes it.
 */
export function Editor({ id, file, readOnly, language }: { id: string; file: Opened; readOnly: boolean; language: Language | null }) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const editable = useRef(new Compartment());
  const colors = useRef(new Compartment());
  const [diffHost] = useState(() => document.createElement("div"));
  const latest = useRef(file);
  latest.current = file;

  // biome-ignore lint/correctness/useExhaustiveDependencies: one editor per file; what changes later is dispatched below.
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const v = new EditorView({
      parent: el,
      state: EditorState.create({
        doc: file.text.join("\n"),
        extensions: [
          baseExtensions(
            (hunk) => setDiff(id, latest.current.diff === hunk ? null : hunk),
            () => {
              if (latest.current.diff === null) return false;
              setDiff(id, null);
              return true;
            },
          ),
          editable.current.of([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]),
          colors.current.of([]),
          EditorView.updateListener.of((u) => {
            if (!u.docChanged || u.state.readOnly) return;
            const value = u.state.doc.toString();
            if (value === latest.current.text.join("\n")) return;
            editFile(id, value.split("\n"));
          }),
        ],
      }),
    });
    view.current = v;
    // An open hunk spans what shows of the text, whatever the longest line: it stays put as the text scrolls sideways.
    const fit = () => {
      const gutters = v.dom.querySelector<HTMLElement>(".cm-gutters")?.offsetWidth ?? 0;
      el.style.setProperty("--gutters-w", `${gutters}px`);
      el.style.setProperty("--hunk-w", `${v.scrollDOM.clientWidth - gutters}px`);
    };
    fit();
    const resized = new ResizeObserver(fit);
    resized.observe(v.scrollDOM);
    return () => {
      resized.disconnect();
      v.destroy();
      view.current = null;
    };
  }, [file.path]);

  // The language's colors once its pack has loaded; plain text until then, and for none.
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    if (!language) {
      v.dispatch({ effects: colors.current.reconfigure([]) });
      return;
    }
    let gone = false;
    LANGUAGE_PACKS[language]()
      .then((pack) => {
        if (!gone) v.dispatch({ effects: colors.current.reconfigure(pack) });
      })
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [language]);

  const hunks = useMemo(() => file.hunks ?? (file.head ? diffHunks(file.head, file.text) : []), [file.hunks, file.head, file.text]);
  const marks = useMemo(() => lineMarks(hunks), [hunks]);

  // Text from outside (reloaded, let go, saved as a copy): put in place, the scroll left where it was.
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const now = file.text.join("\n");
    const changes = v.state.doc.toString() === now ? [] : { from: 0, to: v.state.doc.length, insert: now };
    v.dispatch({ changes, effects: setMarks.of(marks) });
  }, [file.text, marks]);

  // Read through a line anchor or one screen ahead. A short, very wide file can
  // reach the byte boundary without ever producing a vertical scrollbar.
  useEffect(() => {
    const scroller = view.current?.scrollDOM;
    if (!scroller || !file.more || !readOnly) return;
    const nearEnd = () => {
      const vertical = scroller.scrollHeight > scroller.clientHeight;
      const remaining = vertical ? scroller.scrollHeight - scroller.scrollTop : scroller.scrollWidth - scroller.scrollLeft;
      if ((file.at && file.at > file.text.length) || remaining <= 2 * (vertical ? scroller.clientHeight : scroller.clientWidth)) readMore(id);
    };
    scroller.addEventListener("scroll", nearEnd);
    const frame = requestAnimationFrame(nearEnd);
    return () => {
      cancelAnimationFrame(frame);
      scroller.removeEventListener("scroll", nearEnd);
    };
  }, [file.more, file.at, file.text.length, id, readOnly]);

  // Only center once the target exists. Reading another page must not pull the user back.
  const target = file.at && (!file.more || file.at <= file.text.length) ? file.at : undefined;
  useEffect(() => {
    const v = view.current;
    if (!v || !target) return;
    const line = v.state.doc.line(Math.min(v.state.doc.lines, target));
    v.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: "center" }) });
  }, [target]);

  useEffect(() => {
    view.current?.dispatch({ effects: editable.current.reconfigure([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]) });
  }, [readOnly]);

  // The diff is part of this React tree even while CodeMirror places its DOM.
  const hunk = file.diff === null ? undefined : hunks[file.diff];
  const after = hunk && (hunk.new_lines === 0 ? hunk.new_start : hunk.new_start + hunk.new_lines - 1);
  useEffect(() => {
    view.current?.dispatch({ effects: openHunk.of(after === undefined ? null : { after, dom: diffHost }) });
  }, [after, diffHost]);

  return (
    <div ref={host} className="file-editor min-h-0 flex-1" data-file-editor="">
      {hunk && createPortal(<HunkDiff hunk={hunk} onClose={() => setDiff(id, null)} />, diffHost)}
    </div>
  );
}

/** One hunk against HEAD under its lines: the tool line's diff renderer with its numbers, × at the upper right. */
function HunkDiff({ hunk, onClose }: { hunk: Hunk; onClose: () => void }) {
  const t = useT();
  return (
    <div className="git-hunk relative border-y border-hair bg-surface" data-hunk="">
      <div className="absolute top-0 right-tight z-10">
        <IconButton icon={X} small label={t("files.closeDiff")} onClick={onClose} />
      </div>
      <DiffLines diff={[hunkHeader(hunk), ...hunk.lines]} />
    </div>
  );
}
