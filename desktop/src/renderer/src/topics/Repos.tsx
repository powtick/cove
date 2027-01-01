import { ChevronRight, Folder, FolderPlus, House, Plus, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { create } from "zustand";
import { runDetached } from "../../../shared/detached";
import { recordWriteFailure } from "../data/actions";
import { addRepoOp, browseFoldersOp, type FolderSource } from "../data/create-ops";
import { live } from "../data/live";
import { useOpsState } from "../data/ops-state";
import { repoInputs, repoKey, saveReposOp } from "../data/topic-ops";
import { projectName, unscoped } from "../data/view";
import { FolderBrowser } from "../detail/FolderBrowser";
import { useSampleFolders } from "../detail/NewSessionPage";
import { OpsBanner } from "../detail/OpsBanner";
import { openFolders } from "../files/store";
import { useT } from "../i18n";
import { HardwareMark } from "../marks/HardwareMark";
import { connectionOf, hardwareOf, type Machine, type Project, projectsOn, type Snapshot, type Topic, type TopicRepo, topicOf, topicReposOn } from "../shared";
import { recordAction, useStore } from "../store";
import { DropMenu, MenuGroup, MenuItem } from "../ui/ContextMenu";
import { Button, ResultDot } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { MiddleText } from "../ui/MiddleText";
import { Modal } from "../ui/Modal";
import { saveSampleRepos } from "./sample";

const useEditor = create<{ id: string | null }>()(() => ({ id: null }));
export const showRepos = (id: string) => useEditor.setState({ id });
const ROW = "flex h-option min-w-0 w-full shrink-0 items-center gap-1 px-1 text-base outline-none enabled:hover:bg-fill2 focus-visible:inset-ring focus-visible:inset-ring-ring";
const repoOf = (machine: Machine, project: Project): TopicRepo => ({
  device: machine.id,
  device_name: machine.name,
  workspace: project.id ?? project.name,
  name: project.name,
  path: project.path,
  removed: false,
});

/** Use the returned workspace immediately. Its worktrees push can arrive after the import reply. */
function ImportRepo({ machine, onSelect, onClose }: { machine: Machine; onSelect: (repo: TopicRepo) => void; onClose: () => void }) {
  const sample = useSampleFolders(machine.id);
  const source = useMemo<FolderSource<TopicRepo>>(() => {
    const at = unscoped(machine.id);
    const runtime = live;
    if (at && runtime)
      return {
        browse: (path, after) => browseFoldersOp(runtime, at.hub, at.id, { ...(path && { path }), ...(after && { after }) }),
        add: async (path, create) => {
          const ws = await addRepoOp(runtime, at.hub, at.id, path, create);
          return repoOf(machine, { machine: machine.id, id: ws.id, name: projectName(ws), path: ws.path });
        },
      };
    return {
      browse: sample.browse,
      add: async (path, create) => {
        const made = await sample.add(path, create);
        return repoOf(machine, { machine: machine.id, name: made.repo, path, ...(made.project && { id: made.project }) });
      },
    };
  }, [machine, sample]);
  return <FolderBrowser open source={source} onSelect={onSelect} onClose={onClose} />;
}

interface Props {
  snap: Snapshot;
  domain: string | undefined;
  repos: TopicRepo[];
  onChange: (next: TopicRepo[]) => void;
  editor?: { topic: Topic; open: () => void };
}

/** The same list for the two ways of making a topic and for its menu. Only the editor shows the home and notes. */
export function Repos({ snap, domain, repos, onChange, editor }: Props) {
  const t = useT();
  const [importing, setImporting] = useState<string>();
  const trigger = useRef<HTMLButtonElement>(null);
  const devices = snap.machines.filter((m) => (domain ? m.domain === domain : topicReposOn(snap, m.domain)));
  const device = devices.find((m) => m.id === importing);
  const limits = snap.domains.find((d) => d.id === domain)?.topicRepos;
  const full = !!limits && repos.length >= limits.max;
  const selected = new Set(repos.map(repoKey));
  const remove = (repo: TopicRepo) => onChange(repos.filter((r) => repoKey(r) !== repoKey(repo)));
  const stopImport = () => {
    setImporting(undefined);
    trigger.current?.focus();
  };
  const home = editor?.topic.home;
  const online = (id: string) => snap.machines.some((m) => m.id === id) && connectionOf(snap, id) === "online";
  if (importing && (!device || !online(device.id))) setImporting(undefined);
  const available = home?.ready && home.files && home.path && online(home.device);
  return (
    <div className="flex min-h-0 max-h-dialog-browse-h flex-col divide-y divide-hair2 overflow-y-auto rounded-card bg-fill" data-repos="">
      {home && (
        <button type="button" className={ROW} disabled={!available} onClick={editor?.open} title={home.path}>
          <Icon icon={House} className="shrink-0 text-text3" />
          <span className="shrink-0 text-text">{t("topics.home")}</span>
          <MiddleText className="ml-auto text-small text-text3" text={devices.find((m) => m.id === home.device)?.name ?? home.device_name} />
          {!home.ready && <span className="shrink-0 text-small text-text3">{t("topics.homeLater")}</span>}
          {!online(home.device) && <Offline />}
          {available && <Icon icon={ChevronRight} className="size-icon-sm shrink-0 text-text3" />}
        </button>
      )}
      {repos.map((repo) => {
        const name = devices.find((m) => m.id === repo.device)?.name ?? repo.device_name;
        return (
          <div key={repoKey(repo)} data-repo={repo.name} className={`flex min-w-0 shrink-0 items-center gap-1 px-1 text-base ${editor ? "py-1" : "min-h-option"}`}>
            <Icon icon={Folder} className="shrink-0 text-text3" />
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-1">
                <MiddleText text={repo.name} keep={5} className="max-w-2/5 text-text" />
                <span className="ml-auto flex min-w-0 items-center gap-tight text-small text-text3">
                  <MiddleText text={name} keep={4} className="max-w-label" />
                  <span>·</span>
                  <MiddleText text={repo.path} keep={6} />
                </span>
                {repo.removed ? <span className="shrink-0 text-small text-text3">{t("topics.repoRemoved")}</span> : !online(repo.device) && <Offline />}
              </div>
              {editor && (
                <input
                  aria-label={`${repo.name} · ${t("topics.repoNote")}`}
                  // design-lint: allow H13 (topic repository note, states §4)
                  placeholder={t("topics.repoNote")}
                  className="w-full min-w-0 rounded-item border-0 bg-transparent p-0 text-small text-text2 outline-none placeholder:text-text3 focus-visible:inset-ring focus-visible:inset-ring-ring"
                  value={repo.note ?? ""}
                  onChange={(e) => {
                    const note = e.target.value;
                    if (limits && note.trim().length > limits.noteMax) return;
                    onChange(repos.map((r) => (r === repo ? { ...r, note } : r)));
                  }}
                />
              )}
            </div>
            <IconButton icon={X} label={t("attach.remove", { name: repo.name })} onClick={() => remove(repo)} />
          </div>
        );
      })}
      <DropMenu
        label={t("topics.addRepo")}
        triggerRef={trigger}
        disabled={!devices.length}
        className={`${ROW} text-text2`}
        trigger={
          <>
            <Icon icon={Plus} className="shrink-0 text-text3" />
            {t("topics.addRepo")}
          </>
        }
        menu={
          <div className="topic-projects">
            {devices.map((m) => (
              <MenuGroup key={m.id} label={m.name} mark={<HardwareMark hardware={hardwareOf(m)} />}>
                {projectsOn(snap, m.id).map((p) => {
                  const repo = repoOf(m, p);
                  const checked = selected.has(repoKey(repo));
                  return (
                    <MenuItem
                      key={repoKey(repo)}
                      icon={Folder}
                      checked={checked}
                      disabled={full && !checked}
                      closeOnClick={false}
                      end={<MiddleText className="max-w-label text-text3" text={p.path} keep={6} />}
                      onClick={() => (checked ? remove(repo) : onChange([...repos, repo]))}
                    >
                      <MiddleText text={p.name} keep={5} />
                    </MenuItem>
                  );
                })}
                <MenuItem icon={FolderPlus} disabled={full || !online(m.id)} onClick={() => setImporting(m.id)}>
                  {t("newSession.importProject")}
                </MenuItem>
              </MenuGroup>
            ))}
          </div>
        }
      />
      {device && online(device.id) && (
        <ImportRepo
          machine={device}
          onClose={stopImport}
          onSelect={(repo) => {
            if (!full && !selected.has(repoKey(repo))) onChange([...repos, repo]);
            stopImport();
          }}
        />
      )}
    </div>
  );
}

function Offline() {
  const t = useT();
  return (
    <span className="flex shrink-0 items-center gap-tight text-small text-text3">
      <ResultDot result="offline" />
      {t("settings.offline")}
    </span>
  );
}

export function TopicRepos() {
  const t = useT();
  const id = useEditor((s) => s.id);
  const snap = useStore((s) => (id ? s.snap : undefined));
  const topic = id && snap && topicOf(snap, id);
  const open = !!(topic && snap && topicReposOn(snap, topic.domain));
  const close = () => {
    useEditor.setState({ id: null });
    if (id) useOpsState.getState().clearError(id + ":repos");
  };
  return (
    <Modal open={open} onClose={close} label={t("topics.repos")} className="h-fit max-h-full w-dialog-browse max-w-full">
      {open && <Editor key={topic.id} snap={snap} topic={topic} close={close} />}
    </Modal>
  );
}

function Editor({ topic, snap, close }: { topic: Topic; snap: Snapshot; close: () => void }) {
  const t = useT();
  const [base] = useState(topic);
  const [repos, setRepos] = useState(() => base.repos ?? []);
  const [saving, setSaving] = useState(false);
  const key = `${topic.id}:repos`;
  const finish = async (files = false) => {
    if (saving) return;
    const opening = useEditor.getState();
    const inputs = repoInputs(repos);
    if (JSON.stringify(inputs) !== JSON.stringify(repoInputs(base.repos ?? []))) {
      setSaving(true);
      useOpsState.getState().clearError(key);
      try {
        if (live) await saveReposOp(live, base, repos);
        else {
          recordAction({ action: "topic/repos", topic: topic.id, version: base.version, repos: inputs });
          saveSampleRepos(base, repos);
        }
      } catch (error) {
        if (useEditor.getState() !== opening) return;
        recordWriteFailure(key, { hubId: topic.domain, op: "_cove/topic/repos", error });
        setSaving(false);
        return;
      }
    }
    if (useEditor.getState() !== opening) return;
    close();
    if (files) {
      const state = useStore.getState();
      const current = topicOf(state.snap, topic.id);
      if (current?.home?.ready && current.home.files) {
        state.openTopic(current.id, current.main);
        openFolders(current.home.files);
      }
    }
  };
  return (
    <div className="flex min-h-0 flex-col gap-2 p-2" inert={saving}>
      <h2 className="m-0 px-1 text-title text-text">{t("topics.repos")}</h2>
      <Repos snap={snap} domain={topic.domain} repos={repos} onChange={setRepos} editor={{ topic, open: () => runDetached("topic.files", finish(true)) }} />
      <OpsBanner opKey={key} />
      <div className="flex justify-end">
        <Button tone="primary" onClick={() => runDetached("topic.repos", finish())}>
          {t("newSession.done")}
        </Button>
      </div>
    </div>
  );
}
