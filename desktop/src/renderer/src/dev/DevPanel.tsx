import { SlidersHorizontal } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useExtras } from "../detail/extras";
import { type Outcome, useDevices } from "../devices/store";
import { useT } from "../i18n";
import { useSettings } from "../settings/store";
import { attentionOf, buildTree, connectionOf, domainOfSession, INTERRUPT_RESULTS, PAIR_OUTCOMES } from "../shared";
import { ACCENTS, useStore, WIDTHS } from "../store";
import { Icon } from "../ui/Icon";
import { useNotice } from "../ui/SystemNotice";

/**
 * Browser-only switches for looking at the prototype: theme, data, language, mark style, popup
 * surface (solid or frosted), the OS accent color, window width, which host to imitate, connections (a machine offline, a hub
 * out of reach, a hub restarting), how Update All and an agent's setup end, a hub that answers slowly, what it answers an interrupt and a pairing with, and simulated events (a session asks or finishes, the first launch, a machine joins, a pairing code runs out, a notification
 * from this domain or another). Not part of the app (never in Electron).
 */
const CONNECTION_NAME = { sample: "dev.sample", machine: "dev.machineOff", hub: "dev.hubOff", restart: "dev.hubRestart" } as const;

export function DevPanel() {
  const t = useT();
  const [open, setOpen] = useState(() => new URLSearchParams(location.search).get("panel") === "open");
  const s = useStore();
  const outcome = useDevices((d) => d.outcome);
  const interruptResult = useExtras((x) => x.interruptResult);
  const setInterruptResult = useExtras((x) => x.setInterruptResult);
  const slow = useExtras((x) => x.slow);
  const setSlow = useExtras((x) => x.setSlow);
  const pairOutcome = useSettings((x) => x.pairOutcome);
  if (!open) {
    return (
      <button
        type="button"
        aria-label={t("dev.panel")}
        title={t("dev.panel")}
        onClick={() => setOpen(true)}
        className="fixed right-2 bottom-2 z-30 flex size-hit items-center justify-center rounded-pill bg-surface text-text2 shadow-pop outline-none hover:text-text"
      >
        <Icon icon={SlidersHorizontal} />
      </button>
    );
  }
  const simulateAsk = () => {
    const groups = buildTree(s.snap).groups;
    const last = groups
      .at(-1)
      ?.branches.findLast((b) => b.sessions.length > 0)
      ?.sessions.at(-1);
    if (last) s.simulate(last.session.id, "asking");
  };
  // The desktop system notification for the first session waiting on you (drawn here; the app hands it to the OS),
  // or for one in another domain than the one the window works in: clicking it opens it there (components §13).
  const notify = (elsewhere: boolean) => {
    const waiting = s.snap.sessions.find((x) => attentionOf(x) === "needs_you" && connectionOf(s.snap, x.machine) === "online" && (domainOfSession(s.snap, x.id) !== s.domain) === elsewhere);
    if (waiting) useNotice.getState().show(waiting.id);
  };
  const simulateFinish = () => {
    const working = s.snap.sessions.find((x) => x.phase === "running");
    if (working) s.simulate(working.id, "stopped");
  };
  const simulateExpiry = () => {
    const { pairing, expire } = useDevices.getState();
    if (pairing) expire(pairing);
  };
  return (
    <section aria-label={t("dev.panel")} className="fixed right-2 bottom-2 z-30 flex w-dialog max-w-full flex-col gap-1 rounded-menu bg-surface p-2 text-caption text-text2 shadow-pop">
      <div className="flex items-center justify-between">
        <span className="text-small font-semibold text-text">{t("dev.panel")}</span>
        <button type="button" aria-label={t("dev.panel")} onClick={() => setOpen(false)} className="flex text-text3 outline-none hover:text-text">
          <Icon icon={SlidersHorizontal} />
        </button>
      </div>
      <Choice label={t("dev.theme")} value={s.theme} options={["dark", "light"]} name={(v) => t(`dev.${v}`)} onChange={s.setTheme} />
      <Choice label={t("dev.data")} value={s.dataset} options={["demo", "topics", "worst", "empty"]} name={(v) => t(`dev.${v}`)} onChange={s.setDataset} />
      <Choice label={t("dev.lang")} value={s.lang} options={["zh", "en"]} name={(v) => t(`dev.${v}`)} onChange={s.setLang} />
      <Choice label={t("dev.marks")} value={s.marks} options={["mono", "brand"]} name={(v) => t(`dev.${v}`)} onChange={s.setMarks} />
      <Choice label={t("dev.popup")} value={s.popup} options={["solid", "blur"]} name={(v) => t(`dev.${v}`)} onChange={s.setPopup} />
      <Choice label={t("dev.accent")} value={s.accent} options={ACCENTS} name={(v) => t(`dev.accents.${v}`)} onChange={s.setAccent} />
      <Choice label={t("dev.width")} value={s.width} options={WIDTHS} name={(v) => (v === "auto" ? t("dev.auto") : String(v))} onChange={s.setWidth} />
      <Choice label={t("dev.host")} value={s.host} options={["electron", "browser"]} name={(v) => t(`dev.${v}`)} onChange={s.setHost} />
      <Choice label={t("dev.connection")} value={s.connection} options={["sample", "machine", "hub", "restart"]} name={(v) => t(CONNECTION_NAME[v])} onChange={s.setConnection} />
      <Choice<Outcome> label={t("dev.outcome")} value={outcome} options={["ok", "node", "hub"]} name={(v) => t(`dev.outcomes.${v}`)} onChange={(o) => useDevices.setState({ outcome: o })} />
      <Choice label={t("dev.slow")} value={slow ? "on" : "off"} options={["off", "on"]} name={(v) => t(`dev.${v}`)} onChange={(v) => setSlow(v === "on")} />
      <Choice label={t("dev.interrupt")} value={interruptResult} options={INTERRUPT_RESULTS} name={(v) => t(`dev.interrupts.${v}`)} onChange={setInterruptResult} />
      <Choice label={t("dev.pair")} value={pairOutcome} options={PAIR_OUTCOMES} name={(v) => t(`dev.pairs.${v}`)} onChange={(pairOutcome) => useSettings.setState({ pairOutcome })} />
      <Row label={t("dev.simulate")}>
        <Button onClick={simulateAsk}>{t("dev.askLast")}</Button>
        <Button onClick={simulateFinish}>{t("dev.finishOne")}</Button>
        <Button onClick={() => s.setFirst(!s.first)} pressed={s.first}>
          {t("dev.first")}
        </Button>
        <Button onClick={() => useDevices.getState().joinMachine()}>{t("dev.joinMachine")}</Button>
        <Button onClick={simulateExpiry}>{t("dev.expire")}</Button>
        <Button onClick={() => notify(false)}>{t("dev.notify")}</Button>
        <Button onClick={() => notify(true)}>{t("dev.notifyOther")}</Button>
      </Row>
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-start gap-1">
      <span className="w-logo shrink-0 py-1 text-text3">{label}</span>
      <div className="flex min-w-0 flex-1 flex-wrap gap-1">{children}</div>
    </div>
  );
}

function Button({ children, onClick, pressed }: { children: ReactNode; onClick: () => void; pressed?: boolean }) {
  return (
    <button type="button" aria-pressed={pressed} onClick={onClick} className={`rounded-item px-1 py-1 outline-none ${pressed ? "bg-fill2 text-text" : "text-text2 hover:bg-fill hover:text-text"}`}>
      {children}
    </button>
  );
}

function Choice<T extends string | number>({ label, value, options, name, onChange }: { label: string; value: T; options: readonly T[]; name: (v: T) => string; onChange: (v: T) => void }) {
  return (
    <Row label={label}>
      {options.map((o) => (
        <Button key={String(o)} pressed={o === value} onClick={() => onChange(o)}>
          {name(o)}
        </Button>
      ))}
    </Row>
  );
}
