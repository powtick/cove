import { Fragment } from "react";
import { ansiRuns } from "../shared";
/** One line of a command's output with its ANSI colors, in the terminal palette. */
export function AnsiLine({ line }: { line: string }) {
  return (
    <>
      {ansiRuns(line).map((run, i) =>
        run.color || run.bold || run.dim ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: runs of one line.
          <span key={i} style={run.color ? { color: run.color } : undefined} className={`${run.bold ? "font-semibold" : ""} ${run.dim ? "ansi-dim" : ""}`}>
            {run.text}
          </span>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: runs of one line.
          <Fragment key={i}>{run.text}</Fragment>
        ),
      )}
    </>
  );
}
