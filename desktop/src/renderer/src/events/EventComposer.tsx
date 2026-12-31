import type { OpParams, PluginEvent } from "@cove/backend/ops";
import { useEffect, useRef, useState } from "react";
import { useStore as useZustand } from "zustand";
import { agentIdOf } from "../../../shared/agents";
import { runDetached } from "../../../shared/detached";
import { placeFor } from "../data/create-ops";
import { type HubDataRuntime, NO_HUB } from "../data/hub";
import { NO_LAUNCH } from "../data/launch";
import { CoveError } from "../data/link";
import { live } from "../data/live";
import { unscoped } from "../data/view";
import { AgentPill } from "../detail/Choices";
import { useNewSession } from "../detail/NewSessionBody";
import { TargetChips } from "../detail/NewSessionTarget";
import { madeWith, startAgent, useAgentsOn } from "../detail/new-session";
import { useLaunch } from "../detail/use-launch";
import { WorkingLine } from "../detail/WorkingLine";
import { useT } from "../i18n";
import { moveSample } from "../inbox/sample";
import { moveEntry } from "../inbox/store";
import { ask, newRequestId } from "../plugins/api";
import { failureText } from "../plugins/text";
import { type Agent, connectionOf, deviceTarget, hasChat, hasModel, type Matter, type Target } from "../shared";
import { Button, TextArea } from "../ui/Form";
import { DestinationPicker } from "./DestinationPicker";
import type { Choice, Destination } from "./destinations";
import { dismissEvent } from "./panel";
import { sampleDelivery } from "./sample-delivery";

type TargetParams = OpParams<"plugin/deliver">["target"];
interface Props {
  domain: string;
  events: PluginEvent[];
  previous: Choice | undefined;
  prompt: string | undefined;
  row: Matter | undefined;
  editing: boolean;
  edit: (active: boolean) => void;
  onSent: (session: string) => void;
}

const defaults = new Map<string, { agent: Agent; target: Target }>();
function useStart(domain: string) {
  const page = useNewSession(null, domain, "delivery/" + domain);
  const initial = useRef(defaults.get(domain));
  const { target, setTarget, setAgent } = page;
  useEffect(() => {
    const saved = initial.current;
    if (saved && page.snap.machines.some((m) => m.id === saved.target.machine)) {
      initial.current = undefined;
      setTarget(saved.target);
      setAgent(saved.agent);
    }
  }, [setTarget, setAgent, page.snap.machines]);
  const agents: Agent[] = useAgentsOn(target.machine).filter(hasChat);
  const agent = agents.includes(page.agent) ? page.agent : (agents[0] ?? page.agent);
  const device = unscoped(target.machine)?.id ?? target.machine;
  const data = useZustand(live?.store ?? NO_HUB, (s) => s.domains[domain]?.data);
  const place = live ? placeFor(Object.values(data?.workspaces ?? {}), device, target, data?.devices[device]?.platform) : { workspace: target.project ?? target.repo };
  const launch = useOptions(target.machine, agent);
  const locked = connectionOf(page.snap, target.machine) !== "online";
  return { ...page, agent, agents, locked, params: !locked && place && hasChat(agent) && launch ? { device, agent: agentIdOf(agent), place, ...launch } : undefined };
}

function options(runtime: HubDataRuntime) {
  return (machine: string, agent: Agent) => {
    const launch = useLaunch(runtime, machine, agent, { values: {} });
    if (hasModel(agent) && !launch.online) return;
    return { config: launch.values, ...(launch.choice.service && { service: launch.choice.service }) };
  };
}
const useOptions = live ? options(live) : () => ({ config: {} });

function destination(value: Destination, start: ReturnType<typeof useStart>): TargetParams | undefined {
  const { mode, topic, session } = value;
  if (mode === "session") return session ? { kind: mode, session: session.id } : undefined;
  if (mode === "topic") return topic ? { kind: mode, topic: topic.id } : undefined;
  if (mode === "same" || !start.params) return;
  return { kind: mode, ...start.params };
}

function versionOf(row?: Matter) {
  return row ? { entry: unscoped(row.id)?.id ?? row.id, version: row.version } : {};
}

function winningSession(err: unknown) {
  if (err instanceof CoveError && err.name === "conflict" && typeof err.data.session === "string") return err.data.session;
}

function uncertain(err: unknown) {
  return err instanceof CoveError && ["timed_out", "timeout", "connection_lost", "bad_response", "result_unknown"].includes(err.name);
}

export function EventComposer({ domain, events, previous, prompt, row, editing, edit, onSent }: Props) {
  const t = useT();
  const [text, setText] = useState(prompt ?? "");
  const [choice, choose] = useState<Destination>(() => (previous ? { mode: "session", session: previous } : { mode: "new_session" }));
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [request, reset] = useState(newRequestId);
  const inFlight = useRef(false);
  const field = useRef<HTMLDivElement>(null);
  const promptField = () => field.current?.querySelector("textarea") ?? null;
  const start = useStart(domain);
  const target = destination(choice, start);
  const launches = live?.link(domain)?.launches;
  const progress = useZustand(launches?.store ?? NO_LAUNCH, (s) => s.requests.get(request));
  const send = async () => {
    if (!target || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(undefined);
    const membership = versionOf(row);
    const deliver = () => ask(domain, "plugin/deliver", { request_id: request, events: events.map((e) => e.id), target, text, ...membership });
    try {
      const result = await (launches ? launches.delivery(request, deliver) : sampleDelivery(domain, choice, start, events, text));
      if ("agent" in target) {
        madeWith(start.agent);
        defaults.set(domain, { agent: start.agent, target: start.target });
      }
      finishSample(row);
      onSent(result.session);
    } catch (err) {
      const winning = winningSession(err);
      if (winning) {
        onSent(winning);
        return;
      }
      setError(err);
      if (!uncertain(err)) reset(newRequestId());
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  const failure = error ? failureText(t, error, "detail.answerRejected") : undefined;
  const mark = (to: "later" | "open" | "done") => {
    if (row) moveEntry(row, to);
    dismissEvent();
  };
  return (
    <>
      {failure && (
        <div role="alert" className="text-base text-err">
          {failure.message} {failure.detail}
        </div>
      )}
      {progress && <WorkingLine work={progress} />}
      {editing && (
        <div className="flex flex-wrap items-center gap-tight">
          <DestinationPicker domain={domain} value={choice} onChange={choose} />
          {(choice.mode === "new_session" || choice.mode === "new_topic") && (
            <>
              <AgentPill agent={start.agent} agents={start.agents} onPick={start.setAgent} />
              <TargetChips
                snap={start.snap}
                target={start.target}
                locked={start.locked}
                prompt={promptField}
                onDevice={(device) => {
                  start.setTarget(deviceTarget(start.snap, device));
                  start.setAgent(startAgent(device, start.agent));
                }}
                onTarget={start.setTarget}
              />
            </>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-end gap-1">
        <div className="min-w-0 flex-1" ref={field}>
          <TextArea
            onFocus={() => edit(true)}
            onBlur={(e) => {
              if (text || busy) return;
              const next = e.relatedTarget;
              if (!next || (!field.current?.parentElement?.parentElement?.contains(next) && !next.closest('[role="menu"]'))) edit(false);
            }}
            grow
            rows={1}
            label={t("eventsUI.caption")}
            // design-lint: allow H13 Event card caption (states 4)
            placeholder={t("eventsUI.caption")}
            value={text}
            onChange={setText}
          />
        </div>
        {editing ? (
          <Button tone="primary" disabled={busy || !target} onClick={() => runDetached("events.deliver", send())}>
            {t("detail.send")}
          </Button>
        ) : (
          row && (
            <>
              <Button onClick={() => mark(row.state === "later" ? "open" : "later")}>{t(row.state === "later" ? "inbox.back" : "inbox.later")}</Button>
              <Button onClick={() => mark("done")}>{t("inbox.done")}</Button>
            </>
          )
        )}
      </div>
    </>
  );
}

function finishSample(row?: Matter) {
  if (!live && row) moveSample(row, "done");
}
