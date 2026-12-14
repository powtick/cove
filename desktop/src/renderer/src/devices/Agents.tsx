import { live } from "../data/live";
import { useT } from "../i18n";
import { Logo } from "../marks/AgentMark";
import { CopyButton } from "../settings/SettingsParts";
import { useSettings } from "../settings/store";
import type { Agent } from "../shared";
import { useStore } from "../store";
import { Button } from "../ui/Form";
import { Group } from "./DrawerParts";
import { type AgentInfo, machinesOf } from "./model";
import { type Setup, useDevices } from "./store";

/*
 * A node's agents (modules §4“the node's second level”): each with its mark, name and version, and at the row's end
 * Signed in, or Signed out and Sign In, or Not installed and Install; one whose sign-in the node cannot tell only offers Sign In.
 * Install and Sign In send one `agent/install` / `agent/login` and open the setup's temporary terminal right
 * under the row (it types like any terminal); a sign-in link it recognizes gets Open Sign-in Page and Copy Link
 * under it. Done, it folds away and the row shows what the node finds; failed, it stays with Close.
 * Offline, or out of reach, the buttons are unavailable.
 */

export function AgentsPage({ id, out }: { id: string; out: boolean }) {
  const info = machinesOf(useSettings((s) => s.data))[id];
  const offline = useStore((s) => s.snap.machines.find((m) => m.id === id)?.status === "offline");
  if (!info) return null;
  return (
    <Group>
      {info.agents.map((a) => (
        <AgentRow key={a.id ?? a.agent} node={id} agent={a} off={out || offline} />
      ))}
    </Group>
  );
}

/** What a setup says at its row's end: Installing / Waiting for sign-in and Stop; failed, the red word (Close is under the terminal). */
function SetupEnd({ setup, onStop }: { setup: Setup; onStop: () => void }) {
  const t = useT();
  const install = setup.kind === "install";
  if (setup.state === "failed") return <span className="text-base text-err">{t(install ? "devices.installFailed" : "devices.loginFailed")}</span>;
  return (
    <>
      <span className="text-base text-text2">{t(install ? "devices.installing" : "devices.waitingLogin")}</span>
      <Button onClick={onStop}>{t("devices.stop")}</Button>
    </>
  );
}

/** The row's end with nothing being set up: Signed in; Signed out and Sign In (only Sign In when the node cannot tell); Not installed and Install. */
function StateEnd({ agent, off, onStart }: { agent: AgentInfo; off: boolean; onStart: (kind: Setup["kind"]) => void }) {
  const t = useT();
  if (agent.installed !== false && agent.logged_in === true) return <span className="text-base text-text2">{t("devices.signedIn")}</span>;
  const kind = agent.installed === false ? "install" : "login";
  const word = kind === "install" ? t("devices.notInstalled") : agent.logged_in === false ? t("devices.signedOut") : null;
  return (
    <>
      {word && <span className="text-base text-text2">{word}</span>}
      {!live && (
        <Button disabled={off} onClick={() => onStart(kind)}>
          {t(kind === "install" ? "devices.installAgent" : "devices.login")}
        </Button>
      )}
    </>
  );
}

function AgentRow({ node, agent, off }: { node: string; agent: AgentInfo; off: boolean }) {
  const t = useT();
  const mono = useStore((s) => s.marks === "mono");
  const setup = useDevices((s) => s.setups[`${node}:${agent.agent}`]);
  const { setUp, dropSetup } = useDevices.getState();
  const drop = () => dropSetup(node, agent.agent);
  return (
    <div className="flex flex-col" data-agent-row={agent.agent}>
      <div className="flex min-h-option items-center gap-1 px-2 py-tight">
        <span className={`flex size-mark shrink-0 ${agent.installed === false ? "faded" : ""}`}>
          <Logo agent={agent.agent as Agent} mono={mono} />
        </span>
        <span className="min-w-0 truncate text-base text-text">{agent.name || t(`agent.${agent.agent}`)}</span>
        {agent.version && <span className="shrink-0 font-mono text-code text-text3">{agent.version}</span>}
        <span className="min-w-0 flex-1" />
        {setup ? <SetupEnd setup={setup} onStop={drop} /> : <StateEnd agent={agent} off={off} onStart={(kind) => setUp(node, agent.agent, kind)} />}
      </div>
      {setup && <SetupTerminal setup={setup} onClose={drop} />}
    </div>
  );
}

/** The setup's temporary terminal under its row: about twelve lines, as wide as the drawer's content. */
function SetupTerminal({ setup, onClose }: { setup: Setup; onClose: () => void }) {
  const t = useT();
  return (
    <div className="flex flex-col gap-1 px-2 pb-1" data-setup={setup.kind} data-setup-state={setup.state}>
      <pre className="setup-term m-0 overflow-auto rounded-item bg-term px-1 py-tight font-mono text-code whitespace-pre-wrap select-text">{setup.lines.join("\n")}</pre>
      {setup.state === "failed" ? (
        <span className="flex justify-end">
          <Button onClick={onClose}>{t("devices.closeSetup")}</Button>
        </span>
      ) : (
        setup.link && (
          <span className="flex gap-1">
            <Button onClick={() => window.open(setup.link, "_blank", "noopener")}>{t("devices.openLoginPage")}</Button>
            <CopyButton text={setup.link} label={t("devices.copyLink")} tone="secondary" />
          </span>
        )
      )}
    </div>
  );
}
