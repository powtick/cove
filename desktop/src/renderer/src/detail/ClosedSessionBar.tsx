// Bottom bar for an archived/closed session (`components §7`): resume preview, worktree/branch choice, and replacement model picker.

import { Archive } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { agentIdOf } from "../../../shared/agents";
import { runDetached } from "../../../shared/detached";
import { configPills } from "../data/config-pills";
import { fetchResumePreviewOnHub, resumeSessionOnHub, useListsState } from "../data/lists-state";
import { live as hubLive } from "../data/live";
import { type ModelPick, menuItem, modelConfig, stampedModel } from "../data/model-menu";
import { useSessionFeed } from "../data/page";
import { unscoped } from "../data/view";
import { useT } from "../i18n";
import { relativeTime, restoreNeeds, type Session, topicOfSession } from "../shared";
import { useStore } from "../store";
import { Button, Select } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { ModelPicker } from "./Choices";
import { useModelMenu } from "./use-model-menu";

/** A closed terminal has only the closing time. Resume controls and their preview belong to conversations. */
export function ClosedBar({ session, children }: { session: Session; children?: ReactNode }) {
  const t = useT();
  const lang = useStore((s) => s.lang);
  const now = useStore((s) => s.snap.now);
  const zone = useStore((s) => s.snap.time_zone);
  const closedWhen = relativeTime(session.closed_at ?? now, now, lang, t, zone);
  return (
    <div className="bottom-area flex min-h-hit flex-wrap items-center gap-1 rounded-composer bg-surface py-tight pr-tight pl-2 text-base text-text2 shadow-dock">
      <Icon icon={Archive} className="text-text3" />
      <span>{t("detail.closedAt", { when: closedWhen })}</span>
      {children}
    </div>
  );
}

export function ClosedSessionBar({ session }: { session: Session }) {
  const t = useT();
  const restore = useStore((s) => s.restore);
  const isHub = hubLive !== null && unscoped(session.id) !== null;
  const previewState = useListsState((s) => (isHub ? s.resumePreviews[session.id] : undefined));
  useEffect(() => {
    if (isHub) runDetached("session.resume_preview", fetchResumePreviewOnHub(session.id));
  }, [isHub, session.id]);

  const fallbackNeeds = useStore((s) => restoreNeeds(s.snap, session.id));
  const needs = isHub ? (previewState?.locationRequiredBranch !== undefined ? "location" : (previewState?.preview?.needs ?? fallbackNeeds)) : fallbackNeeds;
  const branchName = previewState?.locationRequiredBranch || previewState?.preview?.branch || session.branch;
  const main = useStore((s) => s.snap.worktrees.find((w) => w.machine === session.machine && w.repo === session.repo && w.main)?.branch);
  const deviceOffline = isHub && previewState?.preview?.device_online === false;
  const serviceRemoved = isHub && previewState?.preview?.service_removed === true;
  const restoring = previewState?.restoring === true;
  const { canResume, selection, picker } = useReplacement(session, serviceRemoved, deviceOffline || restoring);

  const previewOptions = [...(main ? [main] : []), session.branch];
  // The main session of a topic can be replaced instead: the topic goes on with another.
  const led = useStore((s) => {
    const topic = topicOfSession(s.snap, session.id);
    return topic?.main === session.id ? topic.id : undefined;
  });
  const [previewPlace, setPreviewPlace] = useState(previewOptions[0] ?? session.branch);
  const [hubLocation, setHubLocation] = useState<"main" | "new_branch">("main");

  const onRestore = () => {
    if (!canResume) return;
    if (!isHub) {
      restore(session.id, needs === "location" ? previewPlace : undefined);
      return;
    }
    runDetached(
      "session.resume",
      resumeSessionOnHub(session.id, {
        ...(needs === "location" ? { location: hubLocation } : {}),
        ...selection,
      }),
    );
  };

  return (
    <ClosedBar session={session}>
      {deviceOffline && <span className="text-text3">· {t("restore.deviceOffline")}</span>}
      {previewState?.error === "already_live" && <span className="text-text3">· {t("errors.alreadyLive")}</span>}
      {picker}
      {needs === "checkout" && <span className="text-text3">· {t("restore.checkout", { branch: branchName })}</span>}
      {needs === "location" && (
        <>
          <span className="text-text3">· {t("restore.gone", { branch: branchName })}</span>
          <span className="text-text3">· {t("restore.pick")}</span>
          {isHub ? (
            <Select
              label={t("restore.pick")}
              value={hubLocation}
              options={["main", "new_branch"] as const}
              name={(loc) => (loc === "main" ? (main ?? "main") : t("restore.newBranch", { branch: branchName }))}
              onChange={(loc) => setHubLocation(loc)}
            />
          ) : (
            <Select
              label={t("restore.pick")}
              value={previewPlace}
              options={previewOptions}
              name={(b) => (b === session.branch ? t("restore.newBranch", { branch: b }) : b)}
              onChange={setPreviewPlace}
            />
          )}
        </>
      )}
      <span className="flex-1" />
      {led && <Button onClick={() => useStore.getState().replaceMain(led)}>{t("topics.replace")}</Button>}
      <Button disabled={deviceOffline || restoring || !canResume || !!previewState?.loading || previewState?.error === "already_live"} onClick={onRestore}>
        {t("detail.resumeSession")}
      </Button>
    </ClosedBar>
  );
}

function useReplacement(session: Session, serviceRemoved: boolean, disabled: boolean) {
  const t = useT();
  const archived = useSessionFeed(session).snapshot?.session;
  const removedName = stampedModel(archived?.ext);
  const menu = useModelMenu(hubLive, session.machine, serviceRemoved ? (archived?.agent.id ?? agentIdOf(session.agent)) : undefined);
  const groups = menu.groupsFor(configPills(menu.config).model);
  const [replacement, setReplacement] = useState<ModelPick>();
  const item = replacement && menuItem(groups, replacement);
  const selected = item && replacement && (item.efforts.length ? item.efforts.includes(replacement.effort) : !replacement.effort) ? replacement : undefined;
  const canResume = !serviceRemoved || (!!selected && menu.online);
  const selection = serviceRemoved && selected ? { service: selected.service, config: modelConfig(selected) } : {};
  const picker = serviceRemoved && (
    <>
      <span className="text-text3">
        · {removedName ? t("restore.modelRemoved", { model: removedName }) : t("restore.serviceRemoved")} · {t("restore.pick")}
      </span>
      <ModelPicker
        choice={selected ?? { service: null, model: "", effort: "" }}
        groups={groups}
        label={menu.label}
        onChoose={(choice) => {
          menu.remember(choice);
          setReplacement(choice);
        }}
        emptyLabel={t("restore.chooseModel")}
        disabled={!menu.online || disabled || (!groups.length && !menu.retry)}
        retry={menu.retry}
      />
    </>
  );
  return { canResume, selection, picker };
}
