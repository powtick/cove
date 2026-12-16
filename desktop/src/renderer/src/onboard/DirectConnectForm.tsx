// Pairing with a domain (design/modules.md §5, design/flows.md §19): paste a `cove://connect?…&code=…` link
// and it connects; Enter connects too, there is no button. The same column serves first launch (with the brand
// and name above it) and the device module's Join Domain drawer. Nothing is asked but the link: the client names itself.

import { parseConnectLink } from "@cove/backend/ops";
import { Check } from "lucide-react";
import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DomainInfo, HubFailure } from "../../../shared/bridge";
import { runDetached } from "../../../shared/detached";
import { live } from "../data/live";
import { operationError } from "../data/messages";
import { useT } from "../i18n";
import { usePlatform } from "../platform";
import { bridge } from "../platform/electron";
import { AppUpdate } from "../settings/AppUpdate";
import { AppVersion, CopyButton } from "../settings/SettingsParts";
import { useSettings } from "../settings/store";
import { HUB_COMMAND, type Translate } from "../shared";
import { Button, TextField } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { useCopied } from "../ui/useCopied";

/** A failure that has no code of its own on the pairing screen. */
type Problem = HubFailure | { readonly name: "rate_limited"; readonly retryAfter: number };

/** The two pages a pairing turns into when the versions do not meet (modules §5). */
export type VersionPage = "client_outdated" | "hub_outdated";

/** A command to run on another computer: mono, selectable, with copy beside it. */
function CommandLine({ command }: { command: string }) {
  return (
    <span className="flex items-center gap-1 rounded-item bg-fill py-tight pr-tight pl-2">
      <code className="font-mono text-code text-text select-text">{command}</code>
      <CopyButton text={command} />
    </span>
  );
}

/**
 * Drops the pairing update probe once this component truly unmounts (StrictMode remounts synchronously
 * before microtasks drain, so the probe stays intact on initial mount).
 */
function useDismissPairingOnUnmount(shouldDismiss?: { readonly current: boolean }) {
  const platform = usePlatform();
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      queueMicrotask(() => {
        if (!mounted.current && (shouldDismiss === undefined || shouldDismiss.current)) {
          runDetached("update.dismiss_pairing", platform.update.dismissPairing());
        }
      });
    };
  }, [platform, shouldDismiss]);
}

/** Esc on a version page returns to the link field (design/modules.md §5), then Esc again cancels. */
function useVersionPageEscape(page: VersionPage | null, setPage: (page: VersionPage | null) => void) {
  useEffect(() => {
    if (!page) return;
    const onEscape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (document.querySelector('[role="menu"], [role="dialog"], [role="alertdialog"]')) return;
      e.preventDefault();
      setPage(null);
    };
    window.addEventListener("keydown", onEscape, true);
    return () => window.removeEventListener("keydown", onEscape, true);
  }, [page, setPage]);
}

/** Pairing stops here if the hub requires a newer client; when this build can update, it updates in place. */
function ClientOutdatedPage() {
  const t = useT();
  useDismissPairingOnUnmount();
  return (
    <div data-direct-connect className="flex w-full flex-col items-center gap-3">
      <span className="text-title text-text">{t("conn.clientOutdated")}</span>
      <AppVersion />
      <AppUpdate />
    </div>
  );
}

/** “Hub update required”: the command to run on the hub's device, and Retry after it is upgraded. */
function HubOutdatedPage({ busy, onRetry }: { busy: boolean; onRetry: () => void }) {
  const t = useT();
  return (
    <div data-direct-connect className="flex w-full flex-col items-center gap-3">
      <span className="text-title text-text">{t("onboard.errHubOutdated")}</span>
      <CommandLine command={HUB_COMMAND.upgrade} />
      <Button disabled={busy} onClick={onRetry}>
        {t("conn.retry")}
      </Button>
    </div>
  );
}

/** The one status line under the input: connecting, a countdown, or a red failure with Retry when it may pass. */
function StatusLine({ message, alert, retry, busy, onRetry }: { message: string | null; alert: boolean; retry: boolean; busy: boolean; onRetry: () => void }) {
  const t = useT();
  return (
    <span role={alert ? "alert" : "status"} data-connect-status className={`min-h-hit text-small ${alert ? "text-err" : "text-text2"}`}>
      {message}
      {retry && (
        <button
          type="button"
          disabled={busy}
          onClick={onRetry}
          className="ml-1 rounded-item text-small text-text2 underline-offset-2 outline-none hover:text-text hover:underline focus-visible:inset-ring focus-visible:inset-ring-ring"
        >
          {t("conn.retry")}
        </button>
      )}
    </span>
  );
}

function NewHub() {
  const t = useT();
  const [copied, copy] = useCopied("copy_setup");
  return (
    <div className="flex flex-wrap items-center justify-center gap-x-1 text-small text-text2">
      <span>{t("onboard.setup")}</span>
      <span className="inline-flex items-center gap-1">
        <code className="font-mono text-code text-text select-text">{HUB_COMMAND.setup}</code>
        <button
          type="button"
          className="grid min-h-hit place-items-center rounded-item text-text outline-none hover:underline focus-visible:inset-ring focus-visible:inset-ring-ring"
          onClick={() => copy(HUB_COMMAND.setup)}
          aria-label={t("settings.copy")}
        >
          <span className={`col-start-1 row-start-1 ${copied ? "invisible" : ""}`}>{t("settings.copy")}</span>
          {copied && <Icon icon={Check} className="col-start-1 row-start-1 size-icon-sm" />}
        </button>
      </span>
    </div>
  );
}

/** The one line under the input: connecting, a rate-limit countdown, or the failure's words. */
function statusText(t: Translate, busy: boolean, cooldown: number, failure: Problem | null): string | null {
  if (busy) return t("onboard.connecting");
  if (cooldown >= 60) return t("onboard.errRateLimitedMinutes", { n: Math.ceil(cooldown / 60) });
  if (cooldown > 0) return t("onboard.errRateLimited", { s: cooldown });
  return failure !== null && failure.name !== "rate_limited" ? failureKey(t, failure) : null;
}

/** What the pairing screen's one line says for a failure, or the page it turns into. */
function failureKey(t: Translate, error: HubFailure): string {
  switch (error.name) {
    case "link_invalid":
    case "bad_input":
      return t("onboard.errInvalidLink");
    case "pin_mismatch":
    case "wrong_hub":
      return t("onboard.errWrongHub");
    case "setup_not_done":
      return t("onboard.errSetupNotDone");
    case "code_invalid":
    case "code_expired":
      return t("onboard.errCodeInvalid");
    case "unreachable":
      return t("onboard.errUnreachable");
    default:
      return t("onboard.errFailed", { reason: operationError(t, error.name) });
  }
}

export function DirectConnectForm({
  onConnected,
  initialLink,
  onPage,
}: {
  onConnected?: (domain: DomainInfo) => void;
  /** A link handed in from outside (`cove://connect?…`); each new one is connected once, as if pasted. */
  initialLink?: string | null;
  /** Told when a version page takes the form's place and when it goes, so the first launch can drop its name. */
  onPage?: (page: VersionPage | null) => void;
}) {
  const t = useT();
  const [link, setLink] = useState(initialLink ?? "");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Problem | null>(null);
  const [page, setPage] = useState<VersionPage | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const pairingStarted = useRef(false);
  useDismissPairingOnUnmount(pairingStarted);

  const fail = (error: HubFailure) => {
    if (error.name === "link_newer" || error.name === "client_outdated") {
      setPage("client_outdated");
      return;
    }
    if (error.name === "hub_outdated") {
      setPage("hub_outdated");
      return;
    }
    if (error.name === "rate_limited") {
      const seconds = typeof error.data?.retry_after_s === "number" ? error.data.retry_after_s : 30;
      setPage(null);
      setCooldown(seconds);
      setFailure({ name: "rate_limited", retryAfter: seconds });
      return;
    }
    setPage(null);
    setFailure(error);
  };

  /** Connect with the link; Retry on a version page asks again and keeps the page until the answer differs. */
  const submit = (raw: string, retry = false) => {
    const text = raw.trim();
    if (busy || cooldown > 0 || text === "") return;
    pairingStarted.current = true;
    setFailure(null);
    if (!retry) setPage(null);
    const hub = bridge()?.hub;
    if (!hub) {
      // The browser preview has no main process: a readable link stands in for a pairing, which goes as the
      // dev panel's “Pairing” says (it connects, or this App or the hub is too old).
      const parsed = parseConnectLink(text);
      if (!parsed.ok || parsed.target.code === undefined) {
        setPage(null);
        setFailure({ name: "link_invalid" });
        return;
      }
      setBusy(true);
      setTimeout(() => {
        setBusy(false);
        const outcome = useSettings.getState().pairOutcome;
        if (outcome !== "ok") {
          setPage(outcome);
          return;
        }
        pairingStarted.current = false;
        onConnected?.({
          hub_id: parsed.target.hub_id,
          name: parsed.target.hub_id,
          addrs: parsed.target.addrs,
          fingerprint: parsed.target.fingerprint,
          signed_in: true,
          credential_unreadable: false,
        });
      }, 900);
      return;
    }
    setBusy(true);
    runDetached(
      "hub.pair",
      hub
        .pair(text)
        .then(async (res) => {
          if (!res.ok) {
            fail(res.error);
            return;
          }
          pairingStarted.current = false;
          await live?.refresh();
          onConnected?.(res.value.domain);
        })
        .catch(() => setFailure({ name: "unreachable" }))
        .finally(() => setBusy(false)),
    );
  };

  // A link that came in from the OS is connected at once, like a paste: each new link once (not once per mount,
  // and not again for the same link under StrictMode).
  const startedFor = useRef<string | null>(null);
  const submitRef = useRef(submit);
  submitRef.current = submit;
  useEffect(() => {
    if (!initialLink || startedFor.current === initialLink) return;
    startedFor.current = initialLink;
    setLink(initialLink);
    submitRef.current(initialLink);
  }, [initialLink]);

  // FirstLaunch hides its wordmark in the same frame that the version title appears.
  useLayoutEffect(() => onPage?.(page), [page, onPage]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const id = setInterval(() => setCooldown((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(id);
  }, [cooldown]);

  // While counting down, the line shows the seconds left; at zero it goes and the input takes a link again.
  useEffect(() => {
    if (cooldown === 0 && failure?.name === "rate_limited") setFailure(null);
  }, [cooldown, failure]);

  useVersionPageEscape(page, setPage);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement && e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit(link);
    } else if (e.key === "Escape" && e.target instanceof HTMLInputElement) {
      // The paste field's Esc only leaves the field (flows.md, “Key handling”); the × closes the card.
      e.preventDefault();
      e.target.blur();
    }
  };

  if (page === "client_outdated") return <ClientOutdatedPage />;
  if (page === "hub_outdated") return <HubOutdatedPage busy={busy} onRetry={() => submit(link, true)} />;

  const message = statusText(t, busy, cooldown, failure);

  return (
    <form
      data-direct-connect
      onSubmit={(e) => {
        e.preventDefault();
        submit(link);
      }}
      onPaste={(e) => {
        // paste and it connects: the pasted link is the whole gesture, no Enter after it.
        const text = e.clipboardData.getData("text");
        if (text.trim() === "") return;
        e.preventDefault();
        setLink(text);
        submit(text);
      }}
      onKeyDown={onKeyDown}
      className="flex w-full flex-col items-stretch gap-2"
    >
      <div className="flex flex-col gap-1">
        <span className="text-small text-text2">{t("onboard.paste")}</span>
        <TextField
          value={link}
          onChange={(v) => {
            setLink(v);
            if (failure && failure.name !== "rate_limited") setFailure(null);
          }}
          label={t("onboard.link")}
          // design-lint: allow H13 (states §4)
          placeholder={t("onboard.linkExample")}
          mono
          autoFocus
          disabled={busy}
        />
      </div>
      {message !== null && <StatusLine message={message} alert={failure !== null} retry={failure?.name === "unreachable" && cooldown === 0} busy={busy} onRetry={() => submit(link)} />}
      <NewHub />
    </form>
  );
}
