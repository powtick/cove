import { ChevronRight, FilePlus, FileText, Globe, type LucideIcon, PencilLine, Plug, Search, SquareTerminal, Wrench } from "lucide-react";
import { Fragment, useEffect, useState } from "react";
import { reportDetached, runDetached } from "../../../shared/detached";
import { BackgroundStep } from "../background/Rows";
import { live } from "../data/live";
import { failedStep, type ProcessRow, sections } from "../data/process";
import { itemContent, itemContentLimit } from "../data/session-actions";
import { useT } from "../i18n";
import { Markdown } from "../md/Markdown";
import { machineOf } from "../scenarios";
import { completePart, duration, exampleReader, isLong, type Part, partLines, preview, toolDetail, toolTime } from "../shared";
import { recordAction, useStore } from "../store";
import type { Step, Tool, Turn } from "../transcript";
import { AnsiLine } from "../ui/AnsiLine";
import { Icon } from "../ui/Icon";
import { MiddleText } from "../ui/MiddleText";
import { Presence } from "../ui/Presence";
import { Counts, FileDiffView } from "./Blocks";
import { useOpened } from "./opened";
import { CreateLine } from "./Peers";
import { fadeWhileMore } from "./scroll";

/*
 * A turn's tool calls (components §6): one line each, folded into “Worked for 2m 14s ›” once the turn is
 * done; a line opens to what the tool read, ran or changed (design/fixtures/tools.js).
 */

const TOOL_ICON: Record<Exclude<Tool, "think" | "create">, LucideIcon> = {
  read: FileText,
  run: SquareTerminal,
  edit: PencilLine,
  write: FilePlus,
  search: Search,
  fetch: Globe,
  mcp: Plug,
  other: Wrench,
};

/** “Worked for 2m 14s ›”: opens to the turn's tool lines. Open or not is kept per session (opened.ts). */
export function FoldedSteps({ id, index, turn, took }: { id: string; index: number; turn: Turn; took: number }) {
  const t = useT();
  const key = `${id}/${turn.key ?? index}`;
  const open = useOpened((s) => s.open[key] === true);
  const toggle = useOpened((s) => s.toggle);
  return (
    <div className="flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        data-took=""
        onClick={() => toggle(key)}
        className="flex h-row items-center gap-tight self-start rounded-item text-base text-text3 outline-none hover:text-text2 focus-visible:inset-ring focus-visible:inset-ring-ring"
      >
        <span>{t("detail.took", { d: duration(took, t) })}</span>
        <Icon icon={ChevronRight} className={`size-icon-sm ${open ? "rotate-90" : ""}`} />
      </button>
      <StepList id={id} index={index} turn={turn} expanded={open} />
    </div>
  );
}

type StepContext = { id: string; index: number; turn: Turn };

export function StepList({ expanded, ...ctx }: StepContext & { expanded?: boolean }) {
  return (
    <div className="flex flex-col">
      {sections(ctx.turn.steps ?? []).map((section) => {
        const rows = section.rows.map((row) => <ProcessLine key={row.at} {...ctx} row={row} />);
        if (section.fixed || expanded === undefined) return <Fragment key={section.at}>{rows}</Fragment>;
        return (
          <Presence key={section.at} className="step-detail">
            {expanded && rows}
          </Presence>
        );
      })}
    </div>
  );
}

function ProcessLine({ row, ...ctx }: StepContext & { row: ProcessRow }) {
  const { at, step, group, count } = row;
  if (step.tool === "commentary")
    return (
      <div data-commentary="" className="py-1">
        <Markdown text={step.text} live={step.live === true} />
      </div>
    );
  if (group && count > 1) return <GroupLine {...ctx} row={row} group={group} />;
  return <StepLine {...ctx} at={at} step={step} />;
}

function GroupLine({ row, group, ...ctx }: StepContext & { row: ProcessRow; group: NonNullable<ProcessRow["group"]> }) {
  const t = useT();
  const key = `${ctx.id}/${ctx.turn.key ?? ctx.index}/group/${row.at}`;
  const open = useOpened((s) => !!s.open[key]);
  const toggle = useOpened((s) => s.toggle);
  return (
    <div className="flex flex-col">
      <button
        type="button"
        data-step-group={group}
        aria-expanded={open}
        onClick={() => toggle(key)}
        className="flex h-row items-center gap-1 self-start rounded-item text-base text-text2 outline-none hover:text-text focus-visible:inset-ring focus-visible:inset-ring-ring"
      >
        <Icon icon={group === "web_search" ? Globe : TOOL_ICON[group]} className="text-text3" />
        <span>{t(`process.${group}`, { n: row.count })}</span>
        <Icon icon={ChevronRight} className={`size-icon-sm text-text3 ${open ? "rotate-90" : ""}`} />
      </button>
      <Presence className="step-detail pl-3">
        {open && (
          <>
            {ctx.turn.steps?.slice(row.at, row.at + row.count).map((step, i) =>
              step.tool === "commentary" ? null : (
                // biome-ignore lint/suspicious/noArrayIndexKey: entries append in timeline order.
                <StepLine key={row.at + i} {...ctx} at={row.at + i} step={step} />
              ),
            )}
          </>
        )}
      </Presence>
    </div>
  );
}

/**
 * One tool call: icon, what it did, the result at the end. The whole line is a button: it opens the
 * details below (components §6 tool row details); the chevron shows on hover, on keyboard focus and while open.
 */
function StepLine({ id, index, at, turn, step }: { id: string; index: number; at: number; turn: Turn; step: Step }) {
  const key = `${id}/${turn.key ?? index}/${at}`;
  const open = useOpened((s) => s.open[key] === true);
  const toggle = useOpened((s) => s.toggle);
  if (step.background) return <BackgroundStep id={step.background} />;
  if (step.tool === "think") return <ThinkLine stepKey={key} open={open} onToggle={() => toggle(key)} step={step} />;
  if (step.tool === "create") return <CreateLine step={step} />;
  return (
    <div className="flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        data-step={key}
        onClick={() => toggle(key)}
        className="group/step flex h-row items-center gap-1 rounded-item text-base text-text2 outline-none hover:text-text focus-visible:inset-ring focus-visible:inset-ring-ring"
      >
        <Icon icon={TOOL_ICON[step.tool]} className="text-text3" />
        <span className="min-w-0 flex-1 truncate text-left">{step.label}</span>
        <StepResult step={step} />
        <Icon icon={ChevronRight} className={`size-icon-sm text-text3 ${open ? "rotate-90" : "invisible group-hover/step:visible group-focus-visible/step:visible"}`} />
      </button>
      <Presence className="step-detail">
        {open && (
          <>
            <ToolDetail id={id} index={index} at={at} turn={turn} step={step} />
          </>
        )}
      </Presence>
    </div>
  );
}

/**
 * A thinking step (components §6 Thinking): “Thought for 12s ›” in `text3`, no icon. It opens in place to what
 * the agent thought, in `small` `text2` Markdown behind a 2px `hair` rule.
 */
function ThinkLine({ stepKey, open, onToggle, step }: { stepKey: string; open: boolean; onToggle: () => void; step: Step }) {
  const t = useT();
  const label = step.ms === undefined ? t("detail.thinking") : t("detail.thought", { time: toolTime(step.ms, t) });
  if (!step.thinking?.trim()) {
    return (
      <span data-think="" className="flex h-row items-center text-base text-text3">
        {label}
      </span>
    );
  }
  return (
    <div className="flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        data-step={stepKey}
        data-think=""
        onClick={onToggle}
        className="flex h-row items-center gap-tight self-start rounded-item text-base text-text3 outline-none hover:text-text2 focus-visible:inset-ring focus-visible:inset-ring-ring"
      >
        <span>{label}</span>
        <Icon icon={ChevronRight} className={`size-icon-sm ${open ? "rotate-90" : ""}`} />
      </button>
      <Presence className="step-detail">
        {open && (
          <>
            <div className="thinking mb-1 border-l-2 border-hair pl-2" data-detail={stepKey}>
              <Markdown text={step.thinking} />
            </div>
          </>
        )}
      </Presence>
    </div>
  );
}

/** An edit's or a new file's result is its line counts, in the diff colors; a failure is red; anything else stays quiet. */
function StepResult({ step }: { step: Step }) {
  const t = useT();
  if (failedStep(step)) return <span className="shrink-0 text-caption text-err">{step.result ?? t("process.failed")}</span>;
  if (step.waiting) return <span className="shrink-0 text-caption text-text3">{t("process.waiting")}</span>;
  if (!step.result) return null;
  const counts = step.tool === "edit" || step.tool === "write" ? /^\+(\d+)(?: −(\d+))?$/.exec(step.result ?? "") : null;
  if (counts) return <Counts add={Number(counts[1])} del={Number(counts[2] ?? 0)} />;
  return <span className="shrink-0 text-caption text-text3">{step.result}</span>;
}

/**
 * What a tool line opens to, part by part (design/fixtures/tools.js). A long part shows its first
 * lines and “Expand all N lines”, which opens the rest in place.
 */
function ToolDetail({ id, index, at, turn, step }: { id: string; index: number; at: number; turn: Turn; step: Step }) {
  const key = `${id}/${turn.key ?? index}/${at}`;
  const source = step.source;
  return (
    <div className="mb-1 ml-3 flex flex-col gap-1" data-detail={key}>
      {toolDetail(step, turn).map((part, i) => {
        const partKey = `${key}/${i}`;
        if (part.kind === "diff" ? part.change.pending : "pending" in part && part.pending) {
          const version = source ? `${source.epoch}/${source.item}/${source.rev}` : "sample";
          return <PagedPart key={`${partKey}/${version}`} session={id} part={part} source={source} partKey={partKey} />;
        }
        return <DetailPart key={partKey} part={part} partKey={partKey} />;
      })}
    </div>
  );
}

const moreStyle =
  "flex h-row items-center gap-tight self-start rounded-item px-1 text-caption text-text2 outline-none hover:bg-fill hover:text-text focus-visible:inset-ring focus-visible:inset-ring-ring";

function DetailPart({ part, partKey }: { part: Part; partKey: string }) {
  const t = useT();
  const allKey = `${partKey}/all`;
  const all = useOpened((s) => s.open[allKey] === true);
  const toggle = useOpened((s) => s.toggle);
  return (
    <>
      {"partial" in part && part.partial && <span className="text-caption text-text2">{t("tool.partial")}</span>}
      <PartView part={all ? part : preview(part)} />
      {!all && isLong(part) && (
        <button type="button" onClick={() => toggle(allKey)} className={moreStyle}>
          {t("tool.showAll", { n: partLines(part) })}
        </button>
      )}
    </>
  );
}

// The view is keyed by item revision. Unrelated timeline updates must not restart a read.
function PagedPart(props: { session: string; part: Part; source: Step["source"]; partKey: string }) {
  const t = useT();
  const [{ session, part, source }] = useState(props);
  const [loaded, setLoaded] = useState<Part>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (failed) return;
    const controller = new AbortController();
    const { signal } = controller;
    const read = live && source ? itemContent.bind(null, live, source) : exampleReader({ session, machine: machineOf(useStore.getState().snap, session) }, recordAction);
    const pending = completePart(
      part,
      async (field, offset, length) => {
        // Opening and immediately closing a row cancels even the first page.
        await Promise.resolve();
        signal.throwIfAborted();
        return read(field, offset, length);
      },
      itemContentLimit(live, source?.session ?? session),
    );
    runDetached(
      "item.content",
      pending.then((result) => {
        if (!signal.aborted) setLoaded(result);
      }),
      (task, error) => {
        if (signal.aborted) return;
        reportDetached(task, error);
        setFailed(true);
      },
    );
    return () => controller.abort();
  }, [session, part, source, failed]);
  if (loaded) return <DetailPart part={loaded} partKey={props.partKey} />;
  return (
    <>
      <PartView part={preview(part)} />
      {failed ? (
        <button type="button" className={moreStyle} onClick={() => setFailed(false)}>
          {t("conn.retry")}
        </button>
      ) : (
        <span role="status" className="text-caption text-text3">
          {t("sidebar.loading")}
        </span>
      )}
    </>
  );
}

const monoBox = "tool-scroll m-0 overflow-x-auto rounded-item bg-fill px-1 py-1 font-mono text-code whitespace-pre select-text";

function PartView({ part }: { part: Part }) {
  const t = useT();
  switch (part.kind) {
    case "command":
      return (
        <div className="flex flex-col overflow-hidden rounded-item bg-fill">
          <pre ref={fadeWhileMore} className="tool-scroll m-0 overflow-x-auto px-1 py-1 font-mono text-code whitespace-pre text-text2 select-text">
            <span className="text-text">$ {part.command}</span>
            {part.lines.map((line, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: output lines can repeat.
              <Fragment key={i}>
                {"\n"}
                <AnsiLine line={line} />
              </Fragment>
            ))}
          </pre>
          {(part.exit !== undefined || part.ms !== undefined) && (
            <div className="flex items-center gap-tight border-t border-hair px-1 py-tight text-caption text-text3">
              {part.exit !== undefined && <span className={part.exit === 0 ? "" : "text-err"}>{t("tool.exit", { code: part.exit })}</span>}
              {part.exit !== undefined && part.ms !== undefined && <span>·</span>}
              {part.ms !== undefined && <span>{toolTime(part.ms, t)}</span>}
            </div>
          )}
        </div>
      );
    case "diff":
      return (
        <div className="overflow-hidden rounded-item ring-1 ring-hair">
          <FileDiffView change={part.change} />
        </div>
      );
    case "file":
      return (
        <div className="overflow-hidden rounded-item ring-1 ring-hair">
          <div className="flex h-hit items-center gap-1 border-b border-hair px-2 text-caption text-text2">
            <MiddleText className="flex-1 font-mono" text={part.path} />
          </div>
          <div ref={fadeWhileMore} className="tool-scroll overflow-x-auto py-tight font-mono text-code text-text2 select-text">
            {part.lines.map((line, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: file lines can repeat.
              <div key={i} className="flex min-w-max pr-2 whitespace-pre">
                <span className="w-gutter shrink-0 pr-1 text-right text-text3 tabular-nums select-none" aria-hidden="true">
                  {i + 1}
                </span>
                <span className="pl-1">{line}</span>
              </div>
            ))}
          </div>
        </div>
      );
    case "files":
      return (
        <ul className="m-0 flex flex-col p-0">
          {part.files.map((f) => (
            <li key={f.path} className="flex h-row items-center gap-1">
              <span className="min-w-0 truncate font-mono text-code text-text2">{f.path}</span>
              <span className="shrink-0 text-caption text-text3">{f.from !== undefined && f.to !== undefined ? t("tool.lines", { from: f.from, to: f.to }) : t("tool.whole")}</span>
            </li>
          ))}
        </ul>
      );
    case "matches":
      return (
        <div className="flex flex-col gap-tight">
          <div className="flex h-row items-center gap-1">
            <span className="min-w-0 truncate font-mono text-code text-text">{part.query}</span>
            {part.where && <span className="shrink-0 text-caption text-text3">{t("tool.in", { where: part.where })}</span>}
          </div>
          {part.hits.length === 0 ? (
            <span className="text-caption text-text3">{t("tool.noHits")}</span>
          ) : (
            <div ref={fadeWhileMore} className={monoBox}>
              {part.hits.map((h, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list.
                <div key={i}>
                  <span className="text-text3">
                    {h.path}:{h.line}
                  </span>
                  {"  "}
                  <span className="text-text2">{h.text.trim()}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      );
    case "input":
      return (
        <div className="tool-input">
          {part.entries.map(([k, v]) => (
            <Fragment key={k}>
              <span className="font-mono text-code text-text3">{k}</span>
              <span className="min-w-0 font-mono text-code break-all text-text2 select-text">{v}</span>
            </Fragment>
          ))}
        </div>
      );
    case "output":
      return (
        <pre ref={fadeWhileMore} className={`${monoBox} text-text2`}>
          {part.lines.join("\n")}
        </pre>
      );
    case "thinking":
      return <Markdown text={part.markdown} />;
    case "error":
      return <pre className="m-0 overflow-x-auto rounded-item bg-fill px-1 py-1 font-mono text-code whitespace-pre-wrap text-err select-text">{part.lines.join("\n")}</pre>;
  }
}
