import { Blocks, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useT } from "../i18n";
import { ICON_STROKE } from "../shared";
import { InlineError } from "../ui/InlineError";
import { useIcon } from "./api";
import { usePluginPages } from "./store";
import { failureText } from "./text";

/** A plugin's picture on a small raised square; the module's own mark for one without, nothing yet while its picture is read. `large`: its page's head. */
export function PluginIcon({ domain, icon, large = false, inline = false }: { domain: string; icon: string | undefined; large?: boolean; inline?: boolean }) {
  const url = useIcon(domain, icon);
  return <MarkTile url={url} symbol={url === undefined ? undefined : Blocks} large={large} inline={inline} />;
}
/** `symbol`: what stands in for a picture; none while one is read. */
export function MarkTile({ url, symbol: Glyph, large = false, inline = false }: { url?: string | null | undefined; symbol: LucideIcon | undefined; large?: boolean; inline?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`flex shrink-0 items-center justify-center overflow-hidden relative bg-surface text-text2 after:pointer-events-none after:absolute after:inset-0 after:rounded-plugin after:border after:border-hair rounded-plugin ${large ? "size-hero" : inline ? "size-plugin-inline" : "size-logo"}`}
    >
      {url ? (
        <img src={url} alt="" className="size-full object-cover" />
      ) : (
        Glyph && <Glyph strokeWidth={ICON_STROKE} className={large ? "size-mark-hero" : inline ? "size-icon-sm" : "size-rail-icon"} />
      )}
    </span>
  );
}

/** What went wrong with something done on the row `at`, told there. */
export function RowFailure({ at, fallback = "plugins.errors.change" }: { at: string; fallback?: string }) {
  const t = useT();
  const failure = usePluginPages((s) => (s.failure?.at === at ? s.failure : null));
  if (!failure) return null;
  const { message, detail } = failureText(t, failure.error, fallback);
  return <InlineError message={message} detail={detail} onDismiss={() => usePluginPages.setState({ failure: null })} />;
}

/** A part of a plugin's page: its name over a hairline, then its rows. */
export function Part({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col">
      <h2 className="m-0 mb-tight flex items-baseline gap-tight border-b border-hair pb-1 text-h3 text-text">
        {title}
        {count !== undefined && <span className="text-base text-text3">{count}</span>}
      </h2>
      {children}
    </section>
  );
}

/** What installing a plugin lets it do: said before, never after. */
export function Permissions({ hosts, tools }: { hosts: readonly string[]; tools: boolean }) {
  const t = useT();
  return (
    <ul className="m-0 flex list-none flex-col gap-1 p-0 text-base text-text">
      {hosts.length > 0 && <li className="wrap-anywhere">{t("plugins.visits", { hosts: hosts.join(t("plugins.comma")) })}</li>}
      <li>{t("plugins.onHub")}</li>
      {tools && <li>{t("plugins.allAgents")}</li>}
    </ul>
  );
}

export const eventRow = "flex min-h-option min-w-0 items-center justify-between gap-2 px-2 text-base";
export const eventButton = "flex min-w-0 items-center gap-1 rounded-item text-base outline-none hover:text-text focus-visible:inset-ring focus-visible:inset-ring-ring";
