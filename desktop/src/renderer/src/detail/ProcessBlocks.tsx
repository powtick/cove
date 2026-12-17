// A run of process items as the conversation draws it (components §6 Process group): commentary, creations and
// still-actionable calls on their own lines; the tool calls and thinking between them as one line that opens to them.

import { Brain, ChevronRight } from "lucide-react";
import { Fragment } from "react";
import { blocksOf, failedStep, groupCounts, type ProcessBlock, type ProcessRow, sections, sentenceCase, stepFailure } from "../data/process";
import { useT } from "../i18n";
import { toolTime } from "../shared";
import type { Step, Turn } from "../transcript";
import { Icon } from "../ui/Icon";
import { Presence } from "../ui/Presence";
import { useOpened } from "./opened";
import { FoldToggle, foldKeyOf, ProcessLine, StepClock, stepKeyOf, TOOL_ICON } from "./ToolSteps";

type StepContext = { id: string; index: number; turn: Turn };

/** The latest step of a running group: what it is doing now, or why it just failed. */
function CurrentStep({ step }: { step: Step }) {
  const t = useT();
  const tool = step.tool;
  const think = tool === "think";
  const title = think ? (step.ms === undefined ? t("detail.thinking") : t("detail.thought", { time: toolTime(step.ms, t) })) : step.label;
  const icon = tool === "think" ? Brain : TOOL_ICON[tool === "create" ? "other" : tool];
  if (failedStep(step)) {
    return (
      <>
        <Icon icon={icon} className="text-text3" />
        <span className="min-w-0 truncate text-err" data-group-failure="">
          {stepFailure(t, title, step)}
        </span>
      </>
    );
  }
  const running = step.running === true;
  return (
    <>
      <Icon icon={icon} className={running ? "text-text2" : "text-text3"} />
      <span className={`min-w-0 truncate ${running ? "shimmer font-medium" : "text-text2"}`}>{title}</span>
      {running && step.since && <StepClock since={step.since} />}
    </>
  );
}

/**
 * One line for the tool calls and thinking between two standalone items. While it holds the running turn's latest
 * step it shows that step, then what came before; otherwise only the counts. Its steps are built only while open.
 */
function GroupLine({ block, current, ...ctx }: StepContext & { block: Extract<ProcessBlock, { kind: "group" }>; current: boolean }) {
  const t = useT();
  const [first] = block.rows;
  const key = `${stepKeyOf(ctx.id, ctx.index, ctx.turn, first?.step ?? block.summary.current, first?.at ?? 0)}/group`;
  const open = useOpened((s) => s.open[key] === true);
  const toggle = useOpened((s) => s.toggle);
  const counts = groupCounts(t, current ? block.summary.beforeCurrent : block.summary.all);
  return (
    <div className="flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        data-group={key}
        data-current={current ? "" : undefined}
        onClick={() => toggle(key)}
        className="flex h-row items-center gap-1 self-start rounded-item text-base text-text3 outline-none hover:text-text2 focus-visible:inset-ring focus-visible:inset-ring-ring"
      >
        {current ? (
          <>
            <CurrentStep step={block.summary.current} />
            {counts && <span className="min-w-0 truncate">· {counts}</span>}
          </>
        ) : (
          <span className="min-w-0 truncate">{sentenceCase(counts)}</span>
        )}
        <Icon icon={ChevronRight} className={`size-icon-sm ${open ? "rotate-90" : ""}`} />
      </button>
      <Presence className="step-detail">
        {open && (
          <div className="ml-3 flex flex-col" data-group-steps={key}>
            {block.rows.map((row) => (
              <ProcessLine key={stepKeyOf(ctx.id, ctx.index, ctx.turn, row.step, row.at)} {...ctx} row={row} />
            ))}
          </div>
        )}
      </Presence>
    </div>
  );
}

/** A run of process items in order. `live` marks the run that ends the running turn, whose last group is current. */
export function ProcessBlocks({ rows, live, ...ctx }: StepContext & { rows: readonly ProcessRow[]; live: boolean }) {
  const blocks = blocksOf(rows);
  return (
    <>
      {blocks.map((block, i) => {
        if (block.kind === "item") return <ProcessLine key={stepKeyOf(ctx.id, ctx.index, ctx.turn, block.row.step, block.row.at)} {...ctx} row={block.row} />;
        const first = block.rows[0];
        return <GroupLine key={`group:${first?.step.id ?? first?.at}`} {...ctx} block={block} current={live && i === blocks.length - 1} />;
      })}
    </>
  );
}

/** “Worked for 2m 14s ›”: opens to the turn's process. Open or not is kept per session (opened.ts). */
export function FoldedSteps({ id, index, turn, took }: StepContext & { took: number }) {
  const key = foldKeyOf(id, index, turn);
  const open = useOpened((s) => s.open[key] === true);
  return (
    <div className="flex flex-col">
      <FoldToggle foldKey={key} took={took} />
      <StepList id={id} index={index} turn={turn} expanded={open} />
    </div>
  );
}

/** A turn's process outside the conversation (a background agent's transcript), grouped the same way. */
export function StepList({ expanded, ...ctx }: StepContext & { expanded?: boolean }) {
  const all = sections(ctx.turn.steps ?? []);
  const running = ctx.turn.took === undefined;
  return (
    <div className="flex flex-col">
      {all.map((section, i) => {
        const rows = <ProcessBlocks {...ctx} rows={section.rows} live={running && i === all.length - 1} />;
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
