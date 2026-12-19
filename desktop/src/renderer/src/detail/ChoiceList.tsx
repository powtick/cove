import { File, Folder } from "lucide-react";
import { type RefObject, useCallback, useLayoutEffect, useState } from "react";
import { runDetached } from "../../../shared/detached";
import { useT } from "../i18n";
import { insertMention, isCurrentMention, type Mention, type MentionRequest, mentionAt } from "../shared";
import { Icon } from "../ui/Icon";
import { MiddleText } from "../ui/MiddleText";

/** A row of the list above the box: one of the agent's commands (name and what it does) or a file or folder `@` found. */
export type SlashChoice = { name: string; desc: string; interactive?: boolean | undefined };
export type Choice = ({ kind: "command" } & SlashChoice) | { kind: "mention"; mention: Mention };

export type MentionSearch = { root: string; platform?: string | undefined; search: (query: string) => Mention[] | Promise<Mention[]> };

/** Keep the original word even while waiting for the hub. Moving the caret cancels the pending list too. */
export function useMentions(field: RefObject<HTMLTextAreaElement | null>, lookup?: MentionSearch) {
  const [list, setList] = useState<{ request: MentionRequest; items: Mention[] } | null>(null);
  const search = (text: string, caret: number) => {
    const request = lookup && mentionAt(text, caret, lookup.root);
    if (!request || !lookup) return setList(null);
    const hits = lookup.search(request.query);
    if (Array.isArray(hits)) return setList({ request, items: hits });
    setList({ request, items: [] });
    runDetached(
      "files.search",
      hits.then((items) => {
        setList((current) => (current?.request === request ? { request, items } : current));
      }),
    );
  };
  const root = lookup?.root;
  const active = list?.request;
  const current = useCallback(() => {
    const box = field.current;
    if (!active) return;
    if (box && isCurrentMention(active, box, root)) return { request: active, box };
    setList(null);
  }, [field, active, root]);
  useLayoutEffect(() => {
    const box = field.current;
    if (!box || !current()) return;
    box.addEventListener("selectionchange", current);
    return () => box.removeEventListener("selectionchange", current);
  }, [field, current]);
  const fill = (pick: Mention) => {
    const target = current();
    if (!target) return;
    const { box, request } = target;
    const next = insertMention(request, pick, lookup?.platform);
    // Restore the caret before the next selectionchange, including a folder picked mid-sentence.
    box.value = next.text;
    box.setSelectionRange(next.caret, next.caret);
    return next;
  };
  return { found: list?.items ?? [], search, fill };
}

/** Slash commands only match the entire draft. A mention can start at any word. */
export function choicesFor(text: string, commands: SlashChoice[], found: Mention[]): Choice[] {
  if (/^\/\S*$/.test(text)) return commands.filter((c) => c.name.startsWith(text)).map((c) => ({ kind: "command", ...c }));
  return found.map((mention) => ({ kind: "mention", mention }));
}

// The active descendant changes without moving keyboard focus out of the composer.
function revealChoice(row: HTMLDivElement | null) {
  row?.scrollIntoView({ block: "nearest" });
}

const isDir = (c: Choice) => c.kind === "mention" && c.mention.kind === "dir";

/**
 * The agent's commands, narrowed down by what was typed after the `/`; or the files and folders `@` found, by
 * their path from the session's folder (middle-truncated). In a session they hang above the whole bottom area
 * (its top edge, a card included), so the line being written stays in view (states.md §7).
 */
export function ChoiceList({ listId, choices, active, onPick, onHover }: { listId: string; choices: Choice[]; active: number; onPick: (choice: Choice) => void; onHover: (i: number) => void }) {
  const t = useT();
  const files = choices[0]?.kind === "mention";
  return (
    <div
      id={listId}
      role="listbox"
      aria-label={t(files ? "files.mention" : "detail.commands")}
      className="menu-popup command-list absolute inset-x-0 bottom-full mb-1 flex flex-col rounded-menu p-menu-pad text-small"
    >
      <div className="menu-scroll">
        {choices.map((c, i) => (
          <div
            key={c.kind === "command" ? c.name : c.mention.rel}
            id={`${listId}-${i}`}
            role="option"
            ref={i === active ? revealChoice : undefined}
            tabIndex={-1}
            aria-selected={i === active}
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => onPick(c)}
            onKeyDown={() => undefined}
            onPointerMove={() => onHover(i)}
            className={`${c.kind === "command" ? "command-row" : "col-span-full flex gap-1"} h-menu-item items-center rounded-item px-1 ${i === active ? "bg-sel text-text" : "text-text2"}`}
          >
            {c.kind === "command" ? (
              <>
                <span className="font-mono text-code text-text">{c.name}</span>
                <span className="min-w-0 truncate">{c.desc}</span>
              </>
            ) : (
              <>
                <Icon icon={isDir(c) ? Folder : File} className="text-text3" />
                <MiddleText text={c.mention.rel} className="min-w-0 flex-1 font-mono text-code text-text" />
              </>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
