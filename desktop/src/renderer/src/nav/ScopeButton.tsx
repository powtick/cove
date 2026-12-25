import { useT } from "../i18n";
import { DomainMark, DomainMarks } from "../marks/DomainMark";
import { scopeOf } from "../shared";
import { useStore } from "../store";
import { DropMenu, MenuItem, MenuSeparator } from "../ui/ContextMenu";

/**
 * The domain filter (modules §1 “Domain filter”), above the gear in the icon rail and nowhere else: the filtered
 * domain's logo, or every domain's side by side. Its menu picks one domain or all of them, for every page at once. Not
 * there with a single domain.
 */
export function ScopeButton({ onPick }: { onPick?: (() => void) | undefined }) {
  const t = useT();
  const domains = useStore((s) => s.snap.domains);
  const scope = useStore((s) => scopeOf(s.snap.domains, s.scope));
  if (domains.length < 2) return null;
  const only = domains.find((d) => d.id === scope);
  const name = only?.name ?? t("nav.allDomains");
  const pick = (id: string | null) => {
    useStore.getState().setScope(id);
    onPick?.();
  };
  return (
    <DropMenu
      side="right"
      align="end"
      label={t("nav.labelWith", { name: t("settings.domainLabel"), state: name })}
      title={name}
      className="pressable flex size-rail-item items-center justify-center rounded-row hover:bg-fill data-popup-open:bg-fill"
      trigger={
        <span data-scope={scope ?? "all"} className="flex">
          {only ? <DomainMark domain={only} className="size-domain" /> : <DomainMarks domains={domains} />}
        </span>
      }
      menu={
        <>
          <MenuItem checked={!only} onClick={() => pick(null)}>
            {t("nav.allDomains")}
          </MenuItem>
          <MenuSeparator />
          {domains.map((d) => (
            <MenuItem key={d.id} mark={<DomainMark domain={d} className="size-domain-item" />} checked={d.id === scope} onClick={() => pick(d.id)}>
              {d.name}
            </MenuItem>
          ))}
        </>
      }
    />
  );
}
