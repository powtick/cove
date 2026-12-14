import { ChevronRight, Copy, Square } from "lucide-react";
import { type KeyboardEvent, type ReactElement, useLayoutEffect, useRef, useState } from "react";
import { runDetached } from "../../../shared/detached";
import { useT } from "../i18n";
import { ContextMenu, MenuItem } from "../ui/ContextMenu";
import { DetailPopover } from "../ui/DetailPopover";
import { Button } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { stop } from "./actions";
import { Glyph, mono, StopButton, symbols, Value, WorkError } from "./Item";
import { closeDetail, type Entry, type Group, showAgent, useDetail, type Work } from "./sample";
import { WorkDetail } from "./WorkDetail";

type Open = (item: Entry) => void;
function Row({ work, item, open }: { work: Work; item: Entry; open: Open }) {
  const t = useT();
  const canStop = work.canStop(item);
  const command = item.command;
  const menu = (
    <>
      {canStop && (
        <MenuItem icon={Square} disabled={work.stops.has(item.id) || work.batch.has(item.id)} onClick={() => stop(work, item.id)}>
          {t("background.stop")}
        </MenuItem>
      )}
      {command && (
        <MenuItem icon={Copy} onClick={() => runDetached("background.copy", navigator.clipboard.writeText(command))}>
          {t("background.copyCommand")}
        </MenuItem>
      )}
    </>
  );
  return (
    <ContextMenu canOpen={() => canStop || !!command} menu={menu}>
      <div className="relative flex h-row items-center gap-tight rounded-item px-1 hover:bg-fill has-focus-visible:bg-sel">
        <button type="button" data-bg-row={item.id} onClick={() => open(item)} className="flex h-full min-w-0 flex-1 items-center gap-1 text-left text-base outline-none after:absolute after:inset-0">
          <Glyph group={item.group} dot={item.dot} />
          <span className={`work-name mr-auto truncate ${mono(item)}`} title={item.displayName}>
            {item.displayName}
          </span>
          <Value work={work} item={item} />
        </button>
        <StopButton work={work} item={item} />
        <Icon icon={ChevronRight} className="pointer-events-none size-icon-sm text-text3" />
      </div>
      <WorkError code={work.errors.get(item.id)} fallback="errors.cannotStop" />
    </ContextMenu>
  );
}

function GroupHeader({ work, group }: { work: Work; group: Group }) {
  const t = useT();
  const batch = group === "task" && work.shells.some((x) => !x.parent);
  const pending = !!work.batch.size;
  return (
    <header className="px-1">
      <div className="flex min-h-row items-center gap-1 text-small text-text2">
        <Icon icon={symbols[group]} />
        <span className="mr-auto font-semibold">{t(`background.groups.${group}`)}</span>
        {batch && (
          <span data-stop-all="">
            <Button onClick={() => stop(work)} disabled={pending || work.shells.some((item) => work.stops.has(item.id))}>
              {t(pending ? "background.stopping" : "background.stopAll")}
            </Button>
          </span>
        )}
      </div>
      {batch && <WorkError code={work.errors.get(undefined)} fallback="errors.stopAllUnavailable" />}
    </header>
  );
}

function List({ work, open, focus }: { work: Work; open: Open; focus: (id?: string) => void }) {
  return (
    <div className="min-h-0 overflow-y-auto" onFocusCapture={(event) => focus(event.target.dataset.bgRow ?? event.target.dataset.bgStop)}>
      {work.sections.map(({ group, rows }) => (
        <section key={group} data-bg-group={group} className="border-hair py-tight not-first:border-t">
          <GroupHeader work={work} group={group} />
          {rows.map((item) => (
            <Row key={item.id} item={item} work={work} open={open} />
          ))}
        </section>
      ))}
    </div>
  );
}

function move(e: KeyboardEvent<HTMLDivElement>) {
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  const rows = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("[data-bg-row]")];
  if (!rows.length) return;
  e.preventDefault();
  const target = e.target as HTMLElement;
  const id = target.dataset.bgRow ?? target.dataset.bgStop;
  const index = rows.findIndex((row) => row.dataset.bgRow === id);
  const step = e.key === "ArrowDown" ? 1 : -1;
  const next = index < 0 ? (step > 0 ? 0 : rows.length - 1) : (index + step + rows.length) % rows.length;
  rows[next]?.focus();
}

/** The entry opens a list; tools, wakes and notifications open a particular item directly. */
export function WorkPopup({ work, trigger, direct }: { work: Work; trigger: ReactElement | null; direct?: string }) {
  const t = useT();
  const notice = useDetail();
  const initial = direct ?? notice;
  const [open, setOpen] = useState(false);
  const [selected, select] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const previous = useRef(work.sections);
  const focused = useRef<string | undefined>(undefined);
  const remember = (id?: string) => {
    focused.current = id;
  };
  const leaving = useRef(false);
  const detail = work.byId.get(initial ?? selected ?? "");
  const shown = open || (!direct && !!notice);
  const close = () => {
    setOpen(false);
    if (!direct && notice) closeDetail();
  };
  const choose = (item: Entry) => {
    if (item.group === "agent") {
      leaving.current = true;
      close();
      showAgent(work.session, item.id);
    } else {
      remember(item.id);
      select(item.id);
    }
  };
  const back = !initial && selected ? () => select(null) : undefined;
  const detailId = detail?.id;
  useLayoutEffect(() => {
    if (!shown || !root.current) return;
    if (detailId) root.current.querySelector<HTMLElement>("button")?.focus();
  }, [shown, detailId]);

  useLayoutEffect(() => {
    if (!shown || detailId) return;
    if (!work.sections.length) {
      setOpen(false);
      return;
    }
    // Use the order from before a removal, even when the list was hidden by a detail.
    const prior = previous.current;
    previous.current = work.sections;
    const id = focused.current;
    if (!id || !root.current) return;
    const current = root.current.querySelector<HTMLElement>(`[data-bg-row="${CSS.escape(id)}"]`);
    if (current) {
      if (!root.current.contains(document.activeElement)) current.focus();
      return;
    }
    const rows = new Map([...root.current.querySelectorAll<HTMLElement>("[data-bg-row]")].map((row) => [row.dataset.bgRow, row]));
    const order = prior.flatMap((section) => section.rows.map((row) => row.id));
    const index = order.indexOf(id);
    const next = order.slice(index + 1).find((key) => rows.has(key)) ?? order.slice(0, index).findLast((key) => rows.has(key));
    (rows.get(next) ?? rows.values().next().value)?.focus();
  }, [shown, detailId, work.sections]);

  return (
    <DetailPopover
      popup={root}
      trigger={trigger}
      label={t("background.title")}
      open={shown}
      onOpen={() => {
        leaving.current = false;
        remember();
        select(null);
        setOpen(true);
      }}
      close={close}
      back={back}
      initialFocus={() => root.current?.querySelector<HTMLElement>("[data-bg-row]") ?? root.current?.querySelector("button") ?? true}
      restoreFocus={() => !leaving.current}
      onKeyDown={move}
    >
      {detail ? <WorkDetail key={JSON.stringify([work.session, work.epoch, detail.id])} work={work} item={detail} close={close} back={back} /> : <List work={work} open={choose} focus={remember} />}
    </DetailPopover>
  );
}
