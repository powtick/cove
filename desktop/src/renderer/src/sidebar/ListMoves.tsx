import { useT } from "../i18n";

/** Screen-reader actions to move a row among its siblings, apart from the pointer and ⌥↑ ⌥↓. */
export function ListMoves({ name, at, count, step }: { name: string; at: number; count: number; step: (by: number) => void }) {
  const t = useT();

  return (
    <fieldset aria-label={name} className="sr-only">
      {[-1, 1].map((by) => (
        <button key={by} type="button" tabIndex={-1} disabled={at + by < 0 || at + by >= count} onClick={() => step(by)}>
          {t(by < 0 ? "sidebar.moveUp" : "sidebar.moveDown")}
        </button>
      ))}
    </fieldset>
  );
}
