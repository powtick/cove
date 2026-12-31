import type { CardBlock } from "@cove/backend/ops";
import { MessagesSquare, X } from "lucide-react";
import { type ReactNode, useEffect } from "react";
import { useWhen } from "../devices/model";
import { useT } from "../i18n";
import { Logo } from "../marks/AgentMark";
import { PluginIcon } from "../plugins/Parts";
import { besideRoom } from "../room";
import { type Matter, matterSession, SIZE, sessionTitle, topicOfSession } from "../shared";
import { useStore } from "../store";
import { IconButton } from "../ui/IconButton";
import { ResizeHandle } from "../ui/ResizeHandle";
import { openDecision, useInbox } from "./store";

export function close(id: string) {
  if (useInbox.getState().approval?.id === id) openDecision(undefined);
}
export function CardSession({ entry, device }: { entry: Matter; device?: string | undefined }) {
  const t = useT();
  const session = useStore((s) => matterSession(s.snap, entry));
  const topic = useStore((s) => (session ? topicOfSession(s.snap, session.id) : undefined));
  const { openBeside, openSession, openTopic } = useStore.getState();
  const title = [session ? sessionTitle(session, t) : entry.session ? entry.title : null, device ?? entry.device].filter(Boolean).join(" · ");
  if (!title) return null;
  return (
    <div className="flex min-w-0 items-center gap-1 text-small text-text2">
      {session ? (
        <>
          <button type="button" className="flex min-w-0 items-center gap-1 rounded-item hover:text-text" aria-label={t("inbox.readSession")} title={title} onClick={() => openBeside(session.id)}>
            <span className="size-icon shrink-0">
              <Logo agent={session.agent} />
            </span>
            <span className="truncate">{title}</span>
          </button>
          <IconButton
            icon={MessagesSquare}
            label={t("detail.toSessions")}
            onClick={() => {
              close(entry.id);
              if (topic) openTopic(topic.id, session.id);
              else openSession(session.id, "chat");
            }}
          />
        </>
      ) : (
        title
      )}
    </div>
  );
}
export function Card({
  entry,
  plugin,
  account,
  dismiss,
  onEscape,
  title,
  children,
  footer,
}: {
  entry: Pick<Matter, "id" | "domain" | "pluginName" | "pluginIcon" | "request">;
  dismiss?: () => void;
  onEscape?: () => boolean;
  plugin?: string | undefined;
  account?: string | undefined;
  title: string;
  children: ReactNode;
  footer: ReactNode;
}) {
  const { request, id, domain } = entry;
  const t = useT();
  const width = useStore((s) => besideRoom(s).width);
  const max = useStore((s) => besideRoom(s).max);
  const over = useStore((s) => besideRoom(s).over);
  const { setBesideWidth } = useStore.getState();
  useEffect(() => {
    function back(e: KeyboardEvent) {
      if (e.isComposing || !(e.key === "Escape" || (e.metaKey && e.key === "["))) return;
      if (dismiss && document.querySelector('[role="menu"],[role="dialog"]')) return;
      e.preventDefault();
      e.stopPropagation();
      if (onEscape?.()) return;
      if (dismiss) dismiss();
      else close(id);
    }
    window.addEventListener("keydown", back, true);
    return () => window.removeEventListener("keydown", back, true);
  }, [id, dismiss, onEscape]);
  return (
    <aside
      data-approval={dismiss ? undefined : request}
      data-event-card={dismiss ? request : undefined}
      data-over={over ? "" : undefined}
      className="beside flex-col"
      style={{ width }}
      aria-label={title}
    >
      <div className="flex items-center gap-1 px-2 pt-2">
        <PluginIcon domain={domain} icon={entry.pluginIcon} />
        <span className="min-w-0 flex-1 text-small wrap-anywhere">{[plugin ?? entry.pluginName, account].filter(Boolean).join(" · ")}</span>
        <IconButton icon={X} label={t("detail.closeBeside")} onClick={dismiss ?? (() => close(id))} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2 text-base wrap-anywhere select-text">
        <h2 className="text-h2 font-semibold">{title}</h2>
        {children}
      </div>
      <div className="flex shrink-0 flex-col gap-1 border-t border-hair p-2">{footer}</div>
      {!over && (
        <ResizeHandle
          label={t("detail.resizeBeside")}
          side="left"
          width={width}
          min={SIZE["content-drag-min"]}
          max={max}
          reset={width}
          onWidth={(next) => setBesideWidth(Math.min(max, Math.max(SIZE["content-drag-min"], next)))}
          onReset={() => setBesideWidth(null)}
        />
      )}
    </aside>
  );
}

type Selections = Record<string, string | string[]>;
export function selection(block: Extract<CardBlock, { kind: "choice" }>, choices: Selections = {}) {
  const picked = Object.hasOwn(choices, block.id) ? choices[block.id] : block.multi ? block.selected : block.selected[0];
  return Array.isArray(picked) ? picked : picked ? [picked] : [];
}
export function Blocks({ blocks, choices, pick }: { blocks: CardBlock[]; choices?: Selections | undefined; pick?: (id: string, v: string | string[]) => void }) {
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
                return (
                  <li key={itemKey} className="flex justify-between gap-1 px-2 py-1">
                    <span className={item.format === "code" ? "font-mono" : ""}>{item.text}</span>
                    <span className="text-text2">{item.note}</span>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      case "choice": {
        const selected = selection(b, choices);
        return (
          <fieldset key={blockKey} className="min-w-0">
            <legend className="pb-1 text-small text-text2">{b.label}</legend>
            {b.options.map((o) => {
              const on = selected.includes(o.id);
              return (
                <label key={o.id} className={on ? "flex items-center gap-1 rounded-item bg-fill2 p-1" : "flex items-center gap-1 rounded-item p-1 hover:bg-fill"}>
                  <input
                    type={b.multi ? "checkbox" : "radio"}
                    name={b.id}
                    checked={on}
                    className="accent-accent"
                    onChange={() => pick?.(b.id, b.multi ? (on ? selected.filter((v) => v !== o.id) : [...selected, o.id]) : o.id)}
                  />
                  {o.label}
                  <span className="text-small text-text2">{o.detail}</span>
                  {o.recommended && <span className="rounded-item bg-fill px-1 text-small text-text2">{t("detail.recommended")}</span>}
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
