import { Plus } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import type { ProviderRow } from "../data/model-ops";
import { useT } from "../i18n";
import { Logo } from "../marks/AgentMark";
import type { Agent } from "../shared";
import { useStore } from "../store";
import { Button } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { Group } from "./DrawerParts";
import { type Editing, ModelDialog } from "./ModelDialogs";
import { useRegistrationRows } from "./providers";

/*
 * The hub's “Model Services” (modules §4): one card per provider in the order they were registered, its models under it and
 * “+ Add Model” last; “+ Add Provider” under the cards. A row opens its form in a dialog; while the hub is out of reach
 * the list stays as it was and nothing in it can be pressed.
 */

const ROW = "group-row flex min-h-option items-center gap-1 px-2 py-tight text-left outline-none disabled:opacity-40";

export function ModelsPage({ domain, out }: { domain: string; out: boolean }) {
  const t = useT();
  const { providers, disabled, retry } = useRegistrationRows(domain);
  const off = out || disabled;
  const [editing, setEditing] = useState<Editing | null>(null);
  // The row a form was opened from gets the focus back; one deleted with it leaves it to “Add Provider”.
  const opener = useRef<HTMLElement | null>(null);
  const add = useRef<HTMLButtonElement>(null);
  const open = (e: Editing) => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setEditing(e);
  };
  const close = () => setEditing(null);
  const back = () => (opener.current?.isConnected ? opener.current : add.current);
  return (
    <>
      {retry && !out && (
        <div className="flex items-center justify-between px-2">
          <span role="alert" className="text-small text-err">
            {t("devices.models.unavailable")}
          </span>
          <Button onClick={retry}>{t("devices.retry")}</Button>
        </div>
      )}
      {providers.map((p) => (
        <ProviderCard key={p.id} provider={p} off={off} onOpen={open} />
      ))}
      <div className="flex px-1">
        <button ref={add} type="button" data-add="provider" disabled={off} onClick={() => open({ kind: "provider", provider: null })} className={`${ROW} -ml-1 px-1 text-text2`}>
          <Icon icon={Plus} />
          <span className="text-base">{t("devices.models.addProvider")}</span>
        </button>
      </div>
      <ModelDialog domain={domain} providers={providers} editing={editing} off={off} finalFocus={back} onClose={close} />
    </>
  );
}

/** A provider: its agent's mark, its name and its key's last four; its models indented to the name; “+ Add Model”. */
function ProviderCard({ provider, off, onOpen }: { provider: ProviderRow; off: boolean; onOpen: (e: Editing) => void }) {
  const t = useT();
  const mono = useStore((s) => s.marks === "mono");
  const lead = (mark: ReactNode) => <span className="flex size-mark shrink-0 items-center justify-center text-text2">{mark}</span>;
  return (
    <div data-provider={provider.id} className="contents">
      <Group>
        <button type="button" disabled={off} onClick={() => onOpen({ kind: "provider", provider })} className={ROW}>
          {lead(<Logo agent={provider.agent as Agent} mono={mono} />)}
          <span className="min-w-0 flex-1 truncate text-base text-text">{provider.name}</span>
          {provider.key_last4 && <span className="shrink-0 font-mono text-code text-text2">{`…${provider.key_last4}`}</span>}
        </button>
        {provider.models.map((m) => (
          <button key={m.id} type="button" data-model={m.id} disabled={off} onClick={() => onOpen({ kind: "model", provider, model: m })} className={ROW}>
            {lead(null)}
            <span className="min-w-0 flex-1 truncate text-base text-text">{m.name}</span>
          </button>
        ))}
        <button type="button" data-add="model" disabled={off} onClick={() => onOpen({ kind: "model", provider, model: null })} className={`${ROW} text-text2`}>
          {lead(<Icon icon={Plus} />)}
          <span className="text-base">{t("devices.models.addModel")}</span>
        </button>
      </Group>
    </div>
  );
}
