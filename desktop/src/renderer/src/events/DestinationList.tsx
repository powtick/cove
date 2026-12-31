import { Check } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { runDetached } from "../../../shared/detached";
import { Loading } from "../detail/Loading";
import { useT } from "../i18n";
import { Logo } from "../marks/AgentMark";
import { failureText } from "../plugins/text";
import { Icon } from "../ui/Icon";
import { InlineError } from "../ui/InlineError";
import { MenuFilter } from "../ui/MenuFilter";
import { type Choice, ICONS, type Kind, targets } from "./destinations";

/** A query's rest between keys: what is typed in one go is asked for once. */
const TYPING_MS = 120;

interface Found {
  readonly query: string;
  readonly items: readonly Choice[];
  readonly next?: string | undefined;
  readonly turn: number;
}

/** The hub finds; what it found last stands until the next answer, and an answer to an older query is dropped. */
function useTargets(domain: string, kind: Kind, selected: Choice | undefined) {
  const [found, setFound] = useState<Found>();
  const [query, setQuery] = useState("");
  const [error, setError] = useState<unknown>();
  const asked = useRef(0);
  const more = useRef(false);
  const ask = useCallback(
    (text: string, after?: string) => {
      const ticket = ++asked.current;
      more.current = after !== undefined;
      runDetached(
        "events.targets",
        targets(domain, kind, { query: text, after }).then(
          (page) => {
            if (ticket !== asked.current) return;
            more.current = false;
            setError(undefined);
            setFound((before) => {
              if (after === undefined || !before) return { query: text, items: page.items, next: page.next, turn: (before?.turn ?? 0) + 1 };
              const known = new Set(before.items.map((item) => item.id));
              return { ...before, items: [...before.items, ...page.items.filter((item) => !known.has(item.id))], next: page.next };
            });
          },
          (failed: unknown) => {
            if (ticket !== asked.current) return;
            more.current = false;
            setError(failed);
          },
        ),
      );
    },
    [domain, kind],
  );
  useEffect(() => {
    const timer = window.setTimeout(() => ask(query), query ? TYPING_MS : 0);
    return () => window.clearTimeout(timer);
  }, [ask, query]);
  const onQuery = useCallback((text: string) => {
    // Whatever is under way answers a query that is no longer there.
    asked.current += 1;
    setQuery(text.trim());
  }, []);
  // The current one leads where the first page does not have it.
  const lead = selected && found && found.query === "" && !found.items.some((item) => item.id === selected.id) ? [selected] : [];
  const hits = [...lead, ...(found?.items ?? [])];
  return {
    hits,
    turn: found?.turn ?? 0,
    start: Math.max(
      0,
      hits.findIndex((item) => item.id === selected?.id),
    ),
    pending: found?.query !== query,
    onQuery,
    error,
    loaded: found !== undefined,
    follow: () => {
      if (found?.next !== undefined && !more.current && found.query === query) ask(query, found.next);
    },
  };
}

/** The sessions or topics there are, the last active first: as high with one of them as with hundreds (components §11). */
export function DestinationList({ domain, kind, selected, onPick }: { domain: string; kind: Kind; selected: Choice | undefined; onPick: (choice: Choice) => void }) {
  const t = useT();
  const { error, loaded, follow, ...given } = useTargets(domain, kind, selected);
  return (
    <div
      className="event-targets"
      data-destination-list={kind}
      onScroll={({ currentTarget: at }) => {
        if (at.scrollTop + at.clientHeight >= at.scrollHeight - 1) follow();
      }}
    >
      <MenuFilter
        always
        given={given}
        keyOf={(choice) => choice.id}
        onPick={onPick}
        row={(choice) => (
          <>
            <ChoiceMark kind={kind} choice={choice} />
            <span className="min-w-0 flex-1 truncate">{choice.title || t("detail.untitled")}</span>
            <span className="max-w-label shrink-0 truncate text-text3">{choice.detail}</span>
            {choice.id === selected?.id && <Icon icon={Check} className="shrink-0 text-text2" />}
          </>
        )}
      >
        {() => (
          <div className="px-1 empty:hidden">
            {error !== undefined ? (
              <InlineError {...failureText(t, error, "eventsUI.unlisted")} />
            ) : !loaded ? (
              <Loading label={t("sidebar.loading")} />
            ) : (
              given.hits.length === 0 && (
                <div role="status" className="flex min-h-menu-item items-center text-text3">
                  {t(kind === "topic" ? "eventsUI.noTopic" : "eventsUI.noSession")}
                </div>
              )
            )}
          </div>
        )}
      </MenuFilter>
    </div>
  );
}

/** Whose session it is, or a topic's mark. */
export function ChoiceMark({ kind, choice, small = false }: { kind: Kind; choice: Choice | undefined; small?: boolean }) {
  return kind === "session" && choice?.agent ? (
    <span className={`shrink-0 ${small ? "size-icon-sm" : "size-icon"}`}>
      <Logo agent={choice.agent} />
    </span>
  ) : (
    <Icon icon={ICONS[kind]} className={`shrink-0 text-text3 ${small ? "size-icon-sm" : ""}`} />
  );
}
