import { CheckCircle2, Circle, CircleDot, MinusCircle, XCircle } from "lucide-react";
import { useT } from "../i18n";
import type { TodoItem } from "../transcript";
import { Icon } from "../ui/Icon";

export function todoStatusKey(status: string): "in_progress" | "completed" | "failed" | "skipped" | "cancelled" | "pending" {
  switch (status) {
    case "in_progress":
    case "completed":
    case "failed":
    case "skipped":
    case "cancelled":
      return status;
    default:
      return "pending";
  }
}

export function TodoStatusIcon({ status }: { status: string }) {
  switch (todoStatusKey(status)) {
    case "completed":
      return <Icon icon={CheckCircle2} className="size-icon-sm shrink-0 text-ok" />;
    case "in_progress":
      return <Icon icon={CircleDot} className="size-icon-sm shrink-0 text-text" />;
    case "failed":
      return <Icon icon={XCircle} className="size-icon-sm shrink-0 text-err" />;
    case "skipped":
    case "cancelled":
      return <Icon icon={MinusCircle} className="size-icon-sm shrink-0 text-text3" />;
    default:
      return <Icon icon={Circle} className="size-icon-sm shrink-0 text-text3" />;
  }
}

export function TodoPartView({ entries }: { entries: TodoItem[] }) {
  const t = useT();
  if (entries.length === 0) return <span className="text-caption text-text3">{t("steps.cleared")}</span>;
  return (
    <ol className="m-0 flex list-none flex-col gap-tight p-0">
      {entries.map((entry, i) => {
        const st = todoStatusKey(entry.status);
        const textClass = st === "in_progress" ? "font-medium text-text" : st === "failed" ? "text-err" : st === "completed" ? "text-text2" : "text-text3";
        return (
          <li key={entry.id ?? `${i}-${entry.text}`} className="flex items-center gap-1 text-small">
            <TodoStatusIcon status={st} />
            <span className={`min-w-0 flex-1 ${textClass}`}>{entry.text}</span>
            <span className="shrink-0 text-caption text-text3">{t(`steps.status.${st}`)}</span>
          </li>
        );
      })}
    </ol>
  );
}
