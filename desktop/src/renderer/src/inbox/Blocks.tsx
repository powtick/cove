import type { CardBlock } from "@cove/backend/ops";
import type { Attachment } from "../conversation";
import { useWhen } from "../devices/model";
import { useT } from "../i18n";
import { fileSize } from "../ui/file-size";

type Selections = Record<string, string | string[]>;
export function selection(block: Extract<CardBlock, { kind: "choice" }>, choices: Selections = {}) {
  const picked = Object.hasOwn(choices, block.id) ? choices[block.id] : block.multi ? block.selected : block.selected[0];
  return Array.isArray(picked) ? picked : picked ? [picked] : [];
}
export function Blocks({
  blocks,
  choices,
  locked = false,
  pick,
  openFile,
}: {
  blocks: CardBlock[];
  choices?: Selections | undefined;
  /** What was picked is on its way. */
  locked?: boolean;
  openFile?: (file: Attachment) => void;
  pick?: (id: string, v: string | string[]) => void;
}) {
  const t = useT();
  const when = useWhen("exact");
  return blocks.map((b, i) => {
    const blockKey = b.kind + "-" + i;
    switch (b.kind) {
      case "source":
        return (
          <section key={blockKey} className="rounded-row bg-fill p-2">
            <div className="text-small text-text2">{b.label}</div>
            <div className="whitespace-pre-wrap">{b.text}</div>
            <div className="text-small text-text2">{[b.from, b.at && when(b.at)].filter(Boolean).join(" · ")}</div>
          </section>
        );
      case "text":
        return (
          <section key={blockKey} className="border-t border-hair pt-2 whitespace-pre-wrap">
            {b.label && <div className="text-small text-text2">{b.label}</div>}
            {b.text}
          </section>
        );
      case "fields":
        return (
          <dl key={blockKey} className="grid plugin-fields gap-x-2 gap-y-1">
            {b.items.map((f, j) => {
              const itemKey = f.label + "-" + j;
              const value = (s: string) => (f.format === "time" ? when(s) : s);
              return (
                <div key={itemKey} className="contents">
                  <dt className="text-text2">{f.label}</dt>
                  <dd className={f.format === "code" ? "font-mono" : ""}>
                    {f.before !== undefined && (
                      <>
                        <del className="text-text2">{value(f.before)}</del> →{" "}
                      </>
                    )}
                    {value(f.value)}
                  </dd>
                </div>
              );
            })}
          </dl>
        );
      case "list":
        return (
          <section key={blockKey}>
            {b.label && <div className="mb-1 text-small text-text2">{b.label}</div>}
            <ul className="divide-y divide-hair rounded-row border border-hair">
              {b.items.map((item, j) => {
                const itemKey = item.text + "-" + j;
                if (item.file && item.size !== undefined && openFile) {
                  const file = { name: item.text, size: item.size, ref: item.file, ...(item.type && { mime: item.type }) };
                  return (
                    <li key={itemKey} className="flex items-baseline gap-1 px-2 py-1">
                      <button type="button" className="min-w-0 flex-1 cursor-pointer text-left hover:underline" disabled={locked} onClick={() => openFile(file)} data-approval-file={item.file}>
                        {item.text}
                      </button>
                      <span className="shrink-0 text-text2">{fileSize(item.size)}</span>
                    </li>
                  );
                }
                return (
                  <li key={itemKey} className="flex items-baseline gap-1 px-2 py-1">
                    <span className={`min-w-0 flex-1 ${item.format === "code" ? "font-mono" : ""}`}>{item.text}</span>
                    {item.note && <span className="max-w-1/2 shrink-0 text-right wrap-break-word text-text2">{item.note}</span>}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      case "choice": {
        const selected = selection(b, choices);
        return (
          <fieldset key={blockKey} disabled={locked} className="min-w-0 disabled:opacity-60">
            <legend className="pb-1 text-small text-text2">{b.label}</legend>
            {b.options.map((o) => {
              const on = selected.includes(o.id);
              return (
                <label key={o.id} className="-mx-1 flex items-baseline gap-1 rounded-row px-1 py-tight hover:bg-fill has-checked:bg-sel">
                  <input
                    type={b.multi ? "checkbox" : "radio"}
                    name={b.id}
                    checked={on}
                    className="m-0 shrink-0 accent-accent"
                    onChange={() => pick?.(b.id, b.multi ? (on ? selected.filter((v) => v !== o.id) : [...selected, o.id]) : o.id)}
                  />
                  <span className="min-w-0 flex-1">
                    {o.label}
                    {o.recommended && <span className="ml-1 rounded-tag bg-accent-fill px-tight text-caption whitespace-nowrap">{t("detail.recommended")}</span>}
                    {o.detail && <span className="ml-1 text-text3">{o.detail}</span>}
                  </span>
                </label>
              );
            })}
          </fieldset>
        );
      }
      default:
        return null;
    }
  });
}
