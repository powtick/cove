import { ChevronRight } from "lucide-react";
import { useMemo, useState } from "react";
import { useT } from "../../i18n";
import { Button } from "../../ui/Form";
import { Icon } from "../../ui/Icon";
import { entriesOf, parseJson } from "../formats";

/** Children drawn under one open node before “Show more”. */
const CHILDREN_PAGE = 200;

/**
 * A JSON file as a tree (design/files.md §7): objects and arrays fold, the first two levels open; a folded one shows
 * how many it holds. Text that is not JSON says so once, with the way to its source.
 */
export function JsonView({ text, onSource }: { text: string; onSource: () => void }) {
  const t = useT();
  const parsed = useMemo(() => parseJson(text), [text]);
  if ("error" in parsed)
    return (
      <div className="flex flex-col items-start gap-1 px-3 py-2" data-file-view="json">
        <span role="alert" className="text-small text-text select-text">
          {t("files.notJson")}
        </span>
        <Button onClick={onSource}>{t("files.showSource")}</Button>
      </div>
    );
  return (
    <div className="min-h-0 flex-1 overflow-auto px-2 py-1 font-mono text-code select-text" data-file-view="json">
      <JsonNode name={null} value={parsed.value} depth={0} />
    </div>
  );
}

function JsonNode({ name, value, depth }: { name: string | null; value: unknown; depth: number }) {
  const t = useT();
  const children = entriesOf(value);
  const [open, setOpen] = useState(depth < 2);
  const [shown, setShown] = useState(CHILDREN_PAGE);
  const key = name !== null && <span className="text-syn-function">{Array.isArray(value) || /^\d+$/.test(name) ? name : JSON.stringify(name)}: </span>;
  if (!children)
    return (
      <div className="json-row" style={{ paddingLeft: `calc(var(--spacing-indent) * ${depth} + var(--spacing-icon))` }}>
        {key}
        <JsonLeaf value={value} />
      </div>
    );
  const array = Array.isArray(value);
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="json-row flex w-full items-center text-left outline-none hover:bg-fill focus-visible:inset-ring focus-visible:inset-ring-ring"
        style={{ paddingLeft: `calc(var(--spacing-indent) * ${depth})` }}
      >
        <Icon icon={ChevronRight} className={`size-icon shrink-0 text-text3 ${open ? "rotate-90" : ""}`} />
        {key}
        <span className="text-text2">{array ? "[" : "{"}</span>
        {!open && (
          <span className="pl-tight text-text3">
            {t("files.jsonItems", { n: children.length })} {array ? "]" : "}"}
          </span>
        )}
      </button>
      {open && (
        <div>
          {children.slice(0, shown).map(([k, v]) => (
            <JsonNode key={k} name={k} value={v} depth={depth + 1} />
          ))}
          {children.length > shown && (
            <button
              type="button"
              onClick={() => setShown(shown + CHILDREN_PAGE)}
              className="json-row text-left text-text3 outline-none hover:text-text2 focus-visible:underline"
              style={{ paddingLeft: `calc(var(--spacing-indent) * ${depth + 1} + var(--spacing-icon))` }}
            >
              {t("files.jsonMore", { n: children.length - shown })}
            </button>
          )}
          <div className="json-row text-text2" style={{ paddingLeft: `calc(var(--spacing-indent) * ${depth} + var(--spacing-icon))` }}>
            {array ? "]" : "}"}
          </div>
        </div>
      )}
    </div>
  );
}

function JsonLeaf({ value }: { value: unknown }) {
  if (typeof value === "string") return <span className="text-syn-string break-all">{JSON.stringify(value)}</span>;
  if (typeof value === "number" || typeof value === "boolean" || value === null) return <span className="text-syn-constant">{String(value)}</span>;
  return <span>{String(value)}</span>;
}
