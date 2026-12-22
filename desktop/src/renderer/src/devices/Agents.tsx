import tokens from "@design/tokens/tokens.json";
import { useCallback, useEffect, useRef, useState } from "react";
import { live } from "../data/live";
import { SetupTerminal } from "../data/setup-terminal";
import { unscoped } from "../data/view";
import { OpsBanner } from "../detail/OpsBanner";
import { useXterm } from "../detail/terminal-xterm";
import { useT } from "../i18n";
import { Logo } from "../marks/AgentMark";
import { CopyButton } from "../settings/SettingsParts";
import { useSettings } from "../settings/store";
import type { Agent } from "../shared";
import { useStore } from "../store";
import { Button } from "../ui/Form";
import { Group } from "./DrawerParts";
import { machinesOf } from "./model";
import { setupKey } from "./setup-actions";
import { type AgentInfo, offerOf, type SetupKind, type SetupView, setupView } from "./setups";
import { useDevices } from "./store";

/*
 * A node's agents (modules §4“the node's second level”): each with its mark, name and version (old → new when a newer
 * one is out), and at the row's end what it offers: Install, or Update and Sign In as they apply, else Signed in.
 * A setup runs in a terminal on the node (`agent/install`, `agent/update`, `agent/login`). Started on its own, or a
 * sign-in, it shows right under the row (it types like any terminal); started for all at once it stays folded. Done,
 * it goes and the row shows what the node finds; failed, its output stays with Close and Retry.
 * Offline, or out of reach, the buttons are unavailable.
 */

const useAgents = (id: string) => machinesOf(useSettings((s) => s.data))[id]?.agents;
const useOffline = (id: string) => useStore((s) => s.snap.machines.find((m) => m.id === id)?.status === "offline");

export function AgentsPage({ id, out }: { id: string; out: boolean }) {
  const agents = useAgents(id);
  const offline = useOffline(id);
  if (!agents) return null;
  return (
    <>
      <OpsBanner opKey={`device:${id}`} />
      <Group>
        {agents.map((a) => (
          <AgentRow key={a.id ?? a.agent} node={id} agent={a} off={out || offline} />
        ))}
      </Group>
    </>
  );
}

/** Installs what is missing and updates what is behind, all at once. With fewer than two to do, the rows' own buttons are enough. */
export function AgentsAll({ id, out }: { id: string; out: boolean }) {
  const t = useT();
  const agents = useAgents(id);
  const offline = useOffline(id);
  const own = useDevices((s) => s.setups);
  const closed = useDevices((s) => s.closedSetups);
  const todo = (agents ?? []).flatMap((agent) => {
    const kind = offerOf(agent);
    const setup = setupView(agent, own[setupKey(id, agent)], closed);
    return kind && (setup === null || setup.state === "failed") ? [{ agent, kind }] : [];
  });
  if (todo.length < 2) return null;
  const installs = todo.some((x) => x.kind === "install");
  const updates = todo.some((x) => x.kind === "update");
  const start = () => {
    for (const x of todo) useDevices.getState().setUp(id, x.agent, x.kind, true);
  };
  return (
    <Button disabled={out || offline} onClick={start}>
      {t(installs && updates ? "devices.installUpdateAll" : installs ? "devices.installAll" : "devices.updateAll")}
    </Button>
  );
}

const WORDS: Record<SetupKind, { running: string; failed: string }> = {
  install: { running: "devices.installing", failed: "devices.installFailed" },
  update: { running: "devices.updating", failed: "devices.updateFailed" },
  login: { running: "devices.waitingLogin", failed: "devices.loginFailed" },
};

/** What a setup says at its row's end: Installing, Updating or Waiting for sign-in, and Stop; failed, the red word. */
function SetupEnd({ setup, off, onStop }: { setup: SetupView; off: boolean; onStop: () => void }) {
  const t = useT();
  const words = WORDS[setup.kind];
  if (setup.state === "failed") return <span className="shrink-0 text-base text-err">{t(words.failed)}</span>;
  return (
    <>
      <span className="shrink-0 text-base text-text2">{t(words.running)}</span>
      <Button disabled={off || setup.state === "stopping" || setup.session === undefined} onClick={onStop}>
        {t("devices.stop")}
      </Button>
    </>
  );
}

/** The row's end with nothing being set up. One whose sign-in the node cannot tell offers Sign In without a word. */
function StateEnd({ agent, off, onStart }: { agent: AgentInfo; off: boolean; onStart: (kind: SetupKind) => void }) {
  const t = useT();
  const offer = offerOf(agent);
  const signIn = offer !== "install" && agent.logged_in !== true;
  const word = offer === "install" ? "devices.notInstalled" : offer === "update" ? null : agent.logged_in === false ? "devices.signedOut" : agent.logged_in ? "devices.signedIn" : null;
  return (
    <>
      {word && <span className="shrink-0 text-base text-text2">{t(word)}</span>}
      {offer && (
        <Button disabled={off} onClick={() => onStart(offer)}>
          {t(offer === "install" ? "devices.installAgent" : "devices.update")}
        </Button>
      )}
      {signIn && (
        <Button disabled={off} onClick={() => onStart("login")}>
          {t("devices.login")}
        </Button>
      )}
    </>
  );
}

function AgentRow({ node, agent, off }: { node: string; agent: AgentInfo; off: boolean }) {
  const t = useT();
  const mono = useStore((s) => s.marks === "mono");
  const own = useDevices((s) => s.setups[setupKey(node, agent)]);
  const closed = useDevices((s) => s.closedSetups);
  const setup = setupView(agent, own, closed);
  const { setUp, stopSetup, closeSetup } = useDevices.getState();
  return (
    <div className="flex flex-col" data-agent-row={agent.agent}>
      <div className="flex min-h-option items-center gap-1 px-2 py-tight">
        <span className={`flex size-mark shrink-0 ${agent.installed === false ? "faded" : ""}`}>
          <Logo agent={agent.agent as Agent} mono={mono} />
        </span>
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1">
          <span className="truncate text-base text-text">{agent.name || t(`agent.${agent.agent}`)}</span>
          {agent.version && (
            <span className="min-w-0 font-mono text-code wrap-anywhere text-text3">
              {agent.version}
              {agent.latest && setup?.kind !== "login" && <span className="text-text"> → {agent.latest}</span>}
            </span>
          )}
        </span>
        {setup ? <SetupEnd setup={setup} off={off} onStop={() => stopSetup(node, agent)} /> : <StateEnd agent={agent} off={off} onStart={(kind) => setUp(node, agent, kind)} />}
      </div>
      {setup?.under && <SetupPanel key={setup.session} node={node} setup={setup} off={off} onClose={() => closeSetup(node, agent)} onRetry={() => setUp(node, agent, setup.kind)} />}
    </div>
  );
}

/** The setup's terminal under its row, and below it what a sign-in needs, or Close and Retry once it failed. */
function SetupPanel({ node, setup, off, onClose, onRetry }: { node: string; setup: SetupView; off: boolean; onClose: () => void; onRetry: () => void }) {
  const t = useT();
  const pty = useSetupTerminal(node, setup);
  const sample = useDevices((s) => (setup.session === undefined ? undefined : s.sampleLines[setup.session]));
  const submit = (code: string) => {
    if (pty) return pty.submit(code);
    useDevices.getState().submitCode(setup.session ?? "");
    return true;
  };
  const text = sample?.join("\n") ?? setup.output;
  return (
    <div className="flex flex-col gap-1 px-2 pb-1" data-setup={setup.kind} data-setup-state={setup.state}>
      {pty && (setup.state !== "failed" || pty.drawn) ? (
        <SetupScreen pty={pty} session={setup.session ?? ""} />
      ) : (
        text !== "" && <pre className="setup-term m-0 overflow-auto rounded-item bg-term px-1 py-tight font-mono text-code whitespace-pre-wrap select-text">{text}</pre>
      )}
      {setup.state === "failed" ? (
        <span className="flex justify-end gap-1">
          <Button tone="ghost" onClick={onClose}>
            {t("devices.closeSetup")}
          </Button>
          <Button disabled={off} onClick={onRetry}>
            {t("devices.retry")}
          </Button>
        </span>
      ) : (
        setup.kind === "login" && <SignIn session={setup.session} pastesCode={setup.pastesCode} off={off || setup.state === "stopping"} onSubmit={submit} />
      )}
    </div>
  );
}

/** The terminal of a setup shown as one, attached while it is on screen; null in the sample and for kept output. */
function useSetupTerminal(node: string, setup: SetupView): SetupTerminal | null {
  const key = unscoped(node);
  const session = setup.under === "terminal" ? setup.session : undefined;
  const [pty] = useState(() => (live && key && session !== undefined ? new SetupTerminal(live, key.hub, session) : null));
  useEffect(() => pty?.open(), [pty]);
  return pty;
}

const [CODE_SIZE] = tokens.type.scale.desktop.code;

function SetupScreen({ pty, session }: { pty: SetupTerminal; session: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const shown = useRef(true);
  const theme = useStore((s) => s.theme);
  const source = useCallback(() => pty, [pty]);
  const term = useXterm(ref, session, source, shown, CODE_SIZE);
  useEffect(() => {
    if (term) term.term.options.theme = tokens.terminal[theme];
  }, [term, theme]);
  return (
    <div className="terminal-face setup-term overflow-hidden rounded-item bg-term px-1 py-tight">
      <div ref={ref} className="size-full" data-terminal={session} />
    </div>
  );
}

/** What a sign-in needs besides its terminal: its page in this device's browser, a one-time code to enter there, or a field for the code the page hands back. */
function SignIn({ session, pastesCode, off, onSubmit }: { session: string | undefined; pastesCode: boolean; off: boolean; onSubmit: (code: string) => boolean }) {
  const t = useT();
  const hint = useDevices((s) => (session === undefined ? undefined : s.loginHints[session]));
  const [code, setCode] = useState("");
  const submit = () => {
    if (off || code.trim() === "") return;
    // Not typed anywhere yet, the code stays for another try.
    if (onSubmit(code)) setCode("");
  };
  return (
    <>
      {hint?.code && (
        <span className="flex min-h-button items-center gap-1">
          <span className="min-w-0 flex-1 text-base text-text2">{t("devices.enterCode")}</span>
          <span className="font-mono text-title text-text select-text" data-login-code>
            {hint.code}
          </span>
          <CopyButton text={hint.code} label={t("devices.copy")} tone="secondary" />
        </span>
      )}
      {hint?.link && (
        <span className="flex gap-1">
          <Button tone="primary" onClick={() => window.open(hint.link, "_blank", "noopener")}>
            {t("devices.openLoginPage")}
          </Button>
          <CopyButton text={hint.link} label={t("devices.copyLink")} tone="secondary" />
        </span>
      )}
      {pastesCode && (
        <span className="flex items-center gap-1">
          <input
            value={code}
            onChange={(e) => setCode(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) submit();
            }}
            placeholder={t("devices.pasteCode")} // design-lint: allow H13
            aria-label={t("devices.pasteCode")}
            autoComplete="off"
            spellCheck={false}
            className="h-button min-w-0 flex-1 rounded-item bg-fill2 px-1 font-mono text-code text-text outline-none placeholder:font-sans placeholder:text-small placeholder:text-text3 focus-visible:inset-ring focus-visible:inset-ring-ring"
          />
          <Button disabled={off || code.trim() === ""} onClick={submit}>
            {t("devices.submitCode")}
          </Button>
        </span>
      )}
    </>
  );
}
