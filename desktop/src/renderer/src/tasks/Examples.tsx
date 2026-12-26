import { Plus } from "lucide-react";
import { useT } from "../i18n";
import { isUsable, type Rule, shortRule } from "../shared";
import { useStore } from "../store";
import { Button } from "../ui/Form";
import { openEditor } from "./store";

const EXAMPLES: readonly { id: string; rule: Rule }[] = [
  { id: "morning", rule: { kind: "weekdays", time: "09:00" } },
  { id: "deps", rule: { kind: "weekly", days: [1], time: "09:00" } },
  { id: "tests", rule: { kind: "daily", time: "02:00" } },
  { id: "changelog", rule: { kind: "weekly", days: [5], time: "17:00" } },
  { id: "links", rule: { kind: "weekly", days: [0], time: "10:00" } },
  { id: "worktrees", rule: { kind: "weekly", days: [0], time: "20:00" } },
];

/** While there is nothing yet: something to begin from. Pressed, the ordinary dialog opens with it filled in. */
export function Examples({ domain }: { domain: string }) {
  const t = useT();
  const out = useStore((s) => !isUsable(s.snap, domain));
  return (
    <section aria-label={t("tasks.examples")} className="flex flex-col items-start gap-2 pt-1">
      <ul className="example-grid m-0 w-full list-none p-0">
        {EXAMPLES.map(({ id, rule }) => {
          const name = t(`tasks.sample.${id}.name`);
          const prompt = t(`tasks.sample.${id}.prompt`);
          return (
            <li key={id} className="flex">
              <button
                type="button"
                disabled={out}
                onClick={() => openEditor({ id: null, domain, example: { name, rule, prompt } })}
                className="flex min-w-0 flex-1 flex-col gap-tight rounded-card bg-surface p-2 text-left shadow-raised outline-none hover:enabled:bg-fill disabled:opacity-40 focus-visible:inset-ring focus-visible:inset-ring-ring"
              >
                <span className="text-base font-semibold text-text">{name}</span>
                <span className="text-small text-text2">{shortRule(rule, t)}</span>
                <span className="line-clamp-2 pt-1 text-base text-text2">{prompt}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <Button icon={Plus} disabled={out} onClick={() => openEditor({ id: null, domain })}>
        {t("tasks.blank")}
      </Button>
    </section>
  );
}
