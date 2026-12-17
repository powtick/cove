import { ChevronRight, NotebookText } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useT } from "../i18n";
import { tableOfContents } from "../md/dialect";
import { FileLink } from "../md/FileLink";
import { Markdown } from "../md/Markdown";
import { type DiffRow, diffRows, type Session } from "../shared";
import { useStore } from "../store";
import type { Block, Change, Plan } from "../transcript";
import { Icon } from "../ui/Icon";
import { MiddleText } from "../ui/MiddleText";
import { ErrorCard } from "./ErrorCard";
import { fadeWhileMore } from "./scroll";

/*
 * What an agent's reply is made of (components §6): its Markdown, a plan's document block, or an error
 * card where the turn failed; and a file's diff as an edit's tool line draws it (the file panel's View Diff too).
 */

export function BlockView({ session, block, live, onRetry }: { session: Session; block: Block; live?: boolean | undefined; onRetry?: (() => void) | undefined }) {
  if ("error" in block) return <ErrorCard session={session} error={block.error} onRetry={onRetry} />;
  if ("plan" in block) return <PlanBlock id={session.id} plan={block.plan} />;
  return <Markdown text={block.md} live={live === true} />;
}

const TOC_ROWS = 6;

/**
 * A plan in the conversation: a document block with its title, contents (up to six rows, the rest
 * folded) and “Read in full”. The full text never spreads into the conversation. A version replaced
 * after you asked for changes shrinks to one line.
 */
function PlanBlock({ id, plan }: { id: string; plan: Plan }) {
  const t = useT();
  const [all, setAll] = useState(false);
  const openReader = useStore((s) => s.openReader);
  if (plan.revised)
    return (
      <div className="flex h-row items-center gap-1 text-base text-text3">
        <Icon icon={NotebookText} />
        <span>{t("detail.planRevised")}</span>
      </div>
    );
  const toc = tableOfContents(plan.markdown);
  const shown = all ? toc : toc.slice(0, TOC_ROWS);
  return (
    <div className="flex flex-col gap-1 rounded-card px-2 pt-2 pb-1 inset-ring inset-ring-hair">
      <div className="flex min-w-0 items-center gap-1">
        <Icon icon={NotebookText} className="shrink-0 text-text3" />
        <span className="min-w-0 truncate text-base font-semibold text-text">{plan.title}</span>
      </div>
      <ol className="m-0 flex list-none flex-col p-0">
        {shown.map((h) => (
          <li key={h.id} className={h.level > 2 ? "pl-2" : ""}>
            <button
              type="button"
              onClick={() => openReader({ kind: "plan", id, anchor: h.id })}
              className={`flex h-row w-full min-w-0 items-center rounded-item px-1 text-left text-base outline-none hover:bg-fill focus-visible:inset-ring focus-visible:inset-ring-ring ${h.level > 2 ? "text-text3" : "text-text2"}`}
            >
              <span className="truncate">{h.text}</span>
            </button>
          </li>
        ))}
      </ol>
      <div className="flex items-center gap-1">
        {toc.length > TOC_ROWS && (
          <button
            type="button"
            aria-expanded={all}
            onClick={() => setAll(!all)}
            className="flex h-row items-center rounded-item px-1 text-caption text-text3 outline-none hover:text-text2 focus-visible:underline"
          >
            {all ? t("detail.tocLess") : t("detail.tocMore", { n: toc.length - TOC_ROWS })}
          </button>
        )}
        <span className="flex-1" />
        <button
          type="button"
          onClick={() => openReader({ kind: "plan", id })}
          className="flex h-hit items-center gap-tight rounded-item px-1 text-small text-text outline-none hover:bg-fill focus-visible:inset-ring focus-visible:inset-ring-ring"
        >
          {t("detail.readAll")}
          <Icon icon={ChevronRight} className="size-icon-sm text-text3" />
        </button>
      </div>
    </div>
  );
}

export function Counts({ add, del }: { add: number; del: number }) {
  return (
    <span className="flex shrink-0 gap-tight text-caption">
      {add > 0 && <span className="text-diff-add">+{add}</span>}
      {del > 0 && <span className="text-diff-del">−{del}</span>}
    </span>
  );
}

/**
 * One file's diff: a line-number column (the new file's numbers; a removed line shows its old one),
 * the +/− marker, the code unwrapped. Lines wider than the panel scroll sideways, and the right edge
 * fades while there is more to the right.
 */
export function FileDiffView({ change }: { change: Change }) {
  const t = useT();
  return (
    <div className="flex flex-col">
      <div className="flex h-hit items-center gap-1 border-b border-hair px-2 text-caption text-text2">
        {change.deleted ? (
          <MiddleText className="flex-1 font-mono line-through" text={change.path} />
        ) : (
          <FileLink link={change.path} plain className="flex min-w-0 flex-1">
            <MiddleText className="flex-1 font-mono" text={change.path} tooltip={false} />
          </FileLink>
        )}
        {change.partial ? <span className="shrink-0">{t("tool.partial")}</span> : !change.pending && <Counts add={change.add} del={change.del} />}
      </div>
      <DiffLines diff={change.diff} />
    </div>
  );
}

/** A unified diff's lines with their numbers; the same renderer for a tool line and the file panel's View Diff. */
export function DiffLines({ diff }: { diff: string[] }) {
  return (
    <div ref={fadeWhileMore} className="diff-scroll overflow-x-auto pb-1 font-mono text-code select-text">
      {diffRows(diff).map((row, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: fixed diff text.
        <DiffLine key={i} {...row} />
      ))}
    </div>
  );
}

function DiffLine({ kind, number, sign, text }: DiffRow): ReactNode {
  const tone = kind === "add" ? "bg-diff-add-bg text-text" : kind === "del" ? "bg-diff-del-bg text-text" : kind === "ctx" ? "text-text2" : "text-text3";
  const signTone = kind === "add" ? "text-diff-add" : kind === "del" ? "text-diff-del" : "text-text3";
  const numberTone = kind === "add" || kind === "del" ? "text-text2" : "text-text3";
  return (
    <div className={`flex min-w-max pr-2 whitespace-pre ${tone}`}>
      <span className={`min-w-gutter shrink-0 pr-1 text-right tabular-nums select-none ${numberTone}`} aria-hidden="true">
        {number}
      </span>
      <span className={`w-2 shrink-0 ${signTone}`}>{sign}</span>
      <span>{text}</span>
    </div>
  );
}
