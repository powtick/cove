import { useMemo, useState } from "react";
import { useT } from "../../i18n";
import { parseTable, TABLE_PAGE } from "../formats";

/**
 * A CSV or TSV file as a table (design/files.md §7): a header row from the first line that stays on top, row numbers
 * at the left, every column as wide as its content up to a cap, scrolling both ways. Long files draw `TABLE_PAGE`
 * rows at a time.
 */
export function TableView({ text, separator }: { text: string; separator: "," | "\t" }) {
  const t = useT();
  const table = useMemo(() => parseTable(text, separator), [text, separator]);
  const [shown, setShown] = useState<number>(TABLE_PAGE);
  const [head, ...body] = table.rows;
  const rows = body.slice(0, shown);
  const columns = Array.from({ length: table.width }, (_, i) => i);
  return (
    <div className="file-table min-h-0 flex-1 overflow-auto select-text" data-file-view="table">
      <table>
        {head && (
          <thead>
            <tr>
              <th />
              {columns.map((c) => (
                <th key={c} scope="col">
                  {head[c] ?? ""}
                </th>
              ))}
            </tr>
          </thead>
        )}
        <tbody>
          {rows.map((row, r) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: rows of a fixed text, by position.
            <tr key={r}>
              <td>{r + 1}</td>
              {columns.map((c) => (
                <td key={c}>{row[c] ?? ""}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {(body.length > shown || table.cut) && (
        <div className="flex items-center gap-1 px-2 py-1 text-caption text-text3">
          {body.length > shown ? (
            <button
              type="button"
              className="rounded-item px-1 text-text2 outline-none hover:bg-fill hover:text-text focus-visible:inset-ring focus-visible:inset-ring-ring"
              onClick={() => setShown(shown + TABLE_PAGE)}
            >
              {t("files.moreRows", { n: Math.min(TABLE_PAGE, body.length - shown) })}
            </button>
          ) : (
            <span>{t("files.firstRows", { n: body.length + 1 })}</span>
          )}
        </div>
      )}
    </div>
  );
}
