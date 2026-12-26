import { ChevronRight, type LucideIcon, Pencil } from "lucide-react";
import type { ReactNode } from "react";
import { useT } from "../i18n";
import { RenameField } from "../settings/SettingsParts";
import { useConfirm } from "../ui/Confirm";
import { ResultDot } from "../ui/Form";
import { Icon } from "../ui/Icon";
import type { Ask } from "../ui/Modal";
import { type Stop, useDevices } from "./store";

/*
 * The drawer's pieces (modules §4“drawer”): the name row with its pencil, the category rows that lead to a
 * second layer, the version row, and the red stop at the bottom that asks once in the window's
 * confirmation (states.md §6).
 */

/** A group of rows on a `surface` card, an optional small title above it. */
export function Group({ title, children }: { title?: string | undefined; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1">
      {title && <h3 className="m-0 truncate px-1 text-small font-semibold text-text2">{title}</h3>}
      <div className="flex flex-col divide-y divide-hair2 overflow-hidden rounded-card bg-surface shadow-raised">{children}</div>
    </section>
  );
}

/** One name / value row. */
export function Row({ label, children, mono = false }: { label: ReactNode; children?: ReactNode; mono?: boolean }) {
  return (
    <div className="flex min-h-option items-center gap-2 px-2 py-tight">
      <span className="min-w-0 shrink-0 text-base text-text">{label}</span>
      <span className={`flex min-w-0 flex-1 items-center justify-end gap-1 text-right ${mono ? "font-mono text-code" : "text-base"} text-text`}>{children}</span>
    </div>
  );
}

/** A category row: icon, name, its value, ›; it opens the second layer. */
export function CategoryRow({ icon, label, end, page, onOpen }: { icon: LucideIcon; label: string; end?: ReactNode; page: string; onOpen: () => void }) {
  return (
    <button type="button" data-category={page} onClick={onOpen} className="group-row flex min-h-option items-center gap-1 px-2 py-tight text-left outline-none">
      <Icon icon={icon} className="text-text2" />
      <span className="min-w-0 flex-1 truncate text-base text-text">{label}</span>
      {end}
      <Icon icon={ChevronRight} className="text-text3" />
    </button>
  );
}

/** A red dot and a word at a row's end (Backup failed). */
export function Failed({ text }: { text: string }) {
  return (
    <span className="flex shrink-0 items-center gap-tight text-small text-text2">
      <ResultDot result="failed" />
      {text}
    </span>
  );
}

/**
 * The first layer's name row: the mark (a platform logo, or Cove's for the hub), the name, This device, and a
 * pencil that renames in place (Enter saves, Esc puts the old name back). Not while the hub is out of reach.
 */
export function NameRow({
  mark,
  name,
  tag,
  renameKey,
  off,
  problem,
}: {
  mark: ReactNode;
  name: string;
  tag?: ReactNode;
  renameKey: string;
  off: boolean;
  /** What is wrong with a new name (a domain's that is too long). */
  problem?: (v: string) => string | null;
}) {
  const t = useT();
  const renaming = useDevices((s) => s.renaming === renameKey);
  const { set, rename } = useDevices.getState();
  return (
    <div className="flex min-h-button items-center gap-1 px-1" data-name-row>
      {mark}
      {renaming ? (
        <RenameField initial={name} label={t("devices.rename")} title problem={problem} onDone={(v) => rename(renameKey, v)} onCancel={() => set({ renaming: null })} />
      ) : (
        <>
          <span className="min-w-0 text-title break-words text-text">{name}</span>
          {tag}
          <button
            type="button"
            aria-label={t("devices.rename")}
            title={t("devices.rename")}
            disabled={off}
            onClick={() => set({ renaming: renameKey })}
            className="flex size-hit shrink-0 items-center justify-center rounded-item text-text3 outline-none enabled:hover:bg-fill enabled:hover:text-text focus-visible:inset-ring focus-visible:inset-ring-ring disabled:opacity-40"
          >
            <Icon icon={Pencil} className="size-icon-sm" />
          </button>
        </>
      )}
    </div>
  );
}

/** The red stop at the bottom of a first layer (Leave, Remove Node, Revoke Pairing): asked once, Cancel or Esc drops it. */
export function DangerRow({ label, ask, stop, off = false }: { label: string; ask: Ask; stop: Stop; off?: boolean }) {
  const open = () =>
    useConfirm.getState().open({
      ...ask,
      run: () => {
        useDevices.getState().confirmStop(stop);
        return undefined;
      },
    });
  return (
    <div className="flex px-1" data-danger={stop.kind}>
      <button
        type="button"
        disabled={off}
        // The click that opens the confirmation is over before it shows, so it cannot reach its backdrop.
        onClick={() => setTimeout(open, 0)}
        className="flex min-h-option items-center rounded-item px-1 text-base text-err outline-none enabled:hover:bg-fill focus-visible:inset-ring focus-visible:inset-ring-ring disabled:opacity-40"
      >
        {label}
      </button>
    </div>
  );
}
