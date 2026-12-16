import { CircleAlert } from "lucide-react";
import { useT } from "../i18n";
import { hasAppUpdate, useAppUpdate } from "../settings/update";
import { Button } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { type Problem, problemAction, problemText } from "./connection";

/**
 * Where there is no bottom area (the terminal face, the new-session page), the one line that says what
 * keeps it from sending (states.md §2): the same sentence as the bottom area's, and Retry or Update App where it helps.
 */
export function ProblemLine({ problem }: { problem: Problem }) {
  const t = useT();
  const action = problemAction(t, problem, hasAppUpdate(useAppUpdate()));
  return (
    <div role="status" data-problem-line="" className="flex min-h-hit shrink-0 items-center gap-1 px-1 text-base text-text2 select-text">
      <Icon icon={CircleAlert} className="shrink-0 text-text3" />
      <span className="min-w-0 flex-1">{problemText(t, problem)}</span>
      {action && <Button onClick={action.run}>{action.label}</Button>}
    </div>
  );
}
