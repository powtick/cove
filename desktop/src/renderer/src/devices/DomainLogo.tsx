import { ImageUp, Trash2 } from "lucide-react";
import { useRef } from "react";
import { runDetached } from "../../../shared/detached";
import { useTakesLogo } from "../data/domain-logos";
import { useT } from "../i18n";
import { DomainMark } from "../marks/DomainMark";
import { useStore } from "../store";
import { DropMenu, MenuItem, MenuSeparator } from "../ui/ContextMenu";
import { changeLogo } from "./logo";

const BUTTON = "flex shrink-0 rounded-full outline-none enabled:hover:opacity-80 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40";

/**
 * The logo before the domain's name on the hub's page (modules §4): clicked, a domain without one goes straight to
 * picking a picture; one with a logo asks whether to change or remove it. Only the picture while the hub is out of reach (like
 * the name's pencil) or too old to keep one.
 */
export function DomainLogo({ id, off }: { id: string; off: boolean }) {
  const t = useT();
  const picker = useRef<HTMLInputElement>(null);
  const domain = useStore((s) => s.snap.domains.find((d) => d.id === id));
  const takesLogo = useTakesLogo(id);
  if (!domain) return null;
  const mark = <DomainMark domain={domain} className="size-domain" />;
  if (!takesLogo) return mark;
  const label = t("devices.changeLogo");
  const change = (file: File | null) => runDetached("domain.set_logo", changeLogo(id, file));
  const pick = () => picker.current?.click();
  return (
    <>
      <input
        ref={picker}
        type="file"
        accept="image/*"
        hidden
        data-logo-picker=""
        onChange={(e) => {
          const file = e.target.files?.[0];
          // The same picture can be picked again.
          e.target.value = "";
          if (file) change(file);
        }}
      />
      {domain.logo ? (
        <DropMenu
          label={label}
          title={label}
          disabled={off}
          className={BUTTON}
          trigger={mark}
          menu={
            <>
              <MenuItem icon={ImageUp} onClick={pick}>
                {t("devices.chooseLogo")}
              </MenuItem>
              <MenuSeparator />
              <MenuItem icon={Trash2} danger onClick={() => change(null)}>
                {t("devices.removeLogo")}
              </MenuItem>
            </>
          }
        />
      ) : (
        <button type="button" aria-label={label} title={label} disabled={off} onClick={pick} className={BUTTON}>
          {mark}
        </button>
      )}
    </>
  );
}
