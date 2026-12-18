// A run of process items as the conversation draws it (components §6 Process group): commentary, creations and
// still-actionable calls on their own lines; the tool calls and thinking between them as one line that opens to them.

import { Brain, ChevronRight } from "lucide-react";
import { Fragment } from "react";
import { blocksOf, failedStep, groupCounts, type ProcessBlock, type ProcessRow, sections, sentenceCase, stepFailure, stepProgress } from "../data/process";
import { useT } from "../i18n";
import type { Step, Turn } from "../transcript";
import { Icon } from "../ui/Icon";
import { Presence } from "../ui/Presence";
import { useOpened } from "./opened";
import { FoldToggle, foldKeyOf, ProcessLine, StepClock, stepKeyOf, TOOL_ICON } from "./ToolSteps";

type StepContext = { id: string; index: number; turn: Turn };

/** The running turn between two steps (the Working row's moment): its group's line says so instead of a row below. */
export type GroupGap = { interrupting: boolean };

/** The latest step of a running group: what it is doing now, or why it just failed. */
function CurrentStep({ step }: { step: Step }) {
  const t = useT();
  const icon = step.tool === "think" ? Brain : TOOL_ICON[step.tool === "create" ? "other" : step.tool];
  if (failedStep(step)) {
    return (
      <>
        <Icon icon={icon} className="text-text3" />
        <span className="min-w-0 truncate text-err" data-group-failure="">
          {stepFailure(t, step.label, step)}
        </span>
      </>
    );
  }
  return (
    <>
      <Icon icon={icon} className="text-text2" />
      <span className="shimmer min-w-0 truncate font-medium">{stepProgress(t, step)}</span>
      {step.since && <StepClock since={step.since} />}
    </>
  );
}

/** Between two steps of the running turn: thinking about the next one, or stopping. */
function GapStep({ gap }: { gap: GroupGap }) {
  const t = useT();
  return (
    <>
      <Icon icon={Brain} className="text-text2" />
      <span className="shimmer min-w-0 truncate font-medium">{t(gap.interrupting ? "detail.interrupting" : "detail.thinking")}</span>
    </>
  );
}

/**
 * One line for the tool calls and thinking between two standalone items. While the running turn is in it and it is
 * closed, the line leads with what happens now (the running step, the step that just failed, or the thinking between
 * two steps), then counts the finished steps, which grow in place; otherwise it is only the counts of every step.
 * The line never grows past the column: the counts give way, what happens now keeps its place. Its steps are built
 * only while open, and then what happens now is the list's last line.
 */
function GroupLine({ block, live, gap, ...ctx }: StepContext & { block: Extract<ProcessBlock, { kind: "group" }>; live: boolean; gap: GroupGap | undefined }) {
  const t = useT();
  const { current } = block.summary;
  const step = live && (current.running === true || failedStep(current));
  const between = live && !step && gap !== undefined;
  const key = `${stepKeyOf(ctx.id, ctx.index, ctx.turn, block.first.step, block.first.at)}/group`;
  const open = useOpened((s) => s.open[key] === true);
  const toggle = useOpened((s) => s.toggle);
  const leads = (step || between) && !open;
  const counts = groupCounts(t, leads && step ? block.summary.beforeCurrent : block.summary.all);
  return (
    <div className="flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        data-group={key}
        data-current={step || between ? "" : undefined}
        onClick={() => toggle(key)}
        className="flex h-row max-w-full items-center gap-1 self-start rounded-item text-base text-text3 outline-none hover:text-text2 focus-visible:inset-ring focus-visible:inset-ring-ring"
      >
        {leads ? (
          <>
            {step ? <CurrentStep step={current} /> : gap && <GapStep gap={gap} />}
            {/* What happens now keeps its place; the counts take only the room it leaves, never less than “· …” (app.css). */}
            {counts && (
              <span className="flex-1 basis-0 truncate" data-group-counts="">
                · {counts}
              </span>
            )}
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
            {between && gap && (
              <div className="flex h-row items-center gap-1 text-base text-text3" data-group-gap="">
                <GapStep gap={gap} />
              </div>
            )}
          </div>
        )}
      </Presence>
    </div>
  );
}

/**
 * A run of process items in order. `live` marks the run that ends the running turn, whose last group is current;
 * `gap` is set while that turn sits between two steps.
 */
export function ProcessBlocks({ rows, live, gap, ...ctx }: StepContext & { rows: readonly ProcessRow[]; live: boolean; gap?: GroupGap | undefined }) {
  const blocks = blocksOf(rows);
  return (
    <>
      {blocks.map((block, i) => {
        if (block.kind === "item") return <ProcessLine key={stepKeyOf(ctx.id, ctx.index, ctx.turn, block.row.step, block.row.at)} {...ctx} row={block.row} />;
        const last = live && i === blocks.length - 1;
        return <GroupLine key={`group:${block.first.step.id ?? block.first.at}`} {...ctx} block={block} live={last} gap={last ? gap : undefined} />;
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
