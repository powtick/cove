import { useMemo } from "react";
import type { FolderSource } from "../data/create-ops";
import { CoveError } from "../data/link";
import { live } from "../data/live";
import { repoInputs } from "../data/topic-ops";
import { foldersAt, HOME, hasChat, hasModel, modelFields, parentPathFor, projectsOn, type Snapshot, samePathFor, type Target, type Topic } from "../shared";
import type { NewFrom } from "../state";
import { recordAction, useStore } from "../store";
import { useHandover } from "../topics/handover";
import type { StartingTopic } from "../topics/NewTopic";
import { besidesDetail, makeSampleTopic, replaceSampleMain } from "../topics/sample";
import { carryChoices, forgetChoices, ModelPill, ModePill, useModel } from "./Choices";
import { useExtras } from "./extras";
import { HubNewSession } from "./HubNewSession";
import { NewSessionBody, useNewSession } from "./NewSessionBody";
import { madeWith } from "./new-session";

/**
 * The new-session page (components §11): in the middle the agent's mark and the question naming where it goes; over
 * the prompt box, on its own line, “Devices ⌄”“Projects ⌄”; ＋ and the permission mode at the box's lower left, the agent and
 * its model at the lower right before send. The cursor is already in the prompt. With no session to show, this is the
 * detail area. The samples and a hub follow the same rules (design/fixtures/targets.js); only where the data comes
 * from and what sending does differ. `replacing`: the session made becomes this topic's main one (topics §5).
 * `starting`: it becomes the main one of a new topic (topics §4), in `domain`.
 */
export function NewSessionPage({ from, domain: asked, replacing, starting }: { from: NewFrom | null; domain?: string; replacing?: Topic; starting?: StartingTopic }) {
  const working = useStore((s) => s.domain);
  const domain = asked ?? replacing?.domain ?? working;
  // Each domain has its own page: its devices, and what was being written there (modules §1“Domain”).
  return live ? (
    <HubNewSession key={domain ?? ""} runtime={live} from={from} domain={domain} replacing={replacing} starting={starting} />
  ) : (
    <PreviewNewSession key={domain ?? ""} from={from} domain={domain} replacing={replacing} starting={starting} />
  );
}

function PreviewNewSession({ from, domain, replacing, starting }: { from: NewFrom | null; domain: string | null; replacing: Topic | undefined; starting: StartingTopic | undefined }) {
  const page = useNewSession(from, domain, useHandover(replacing), starting, replacing);
  const { target, agent } = page;
  const create = useStore((s) => s.create);
  const setFirst = useExtras((s) => s.setFirst);
  const folders = useSampleFolders(target.machine);
  const menu = useModel("new", agent, domain, target.machine);
  return (
    <NewSessionBody
      page={page}
      onAgent={(next) => {
        page.setAgent(next);
        forgetChoices("new");
      }}
      folders={folders}
      left={hasModel(agent) && <ModePill agent={agent} choiceKey="new" />}
      model={hasModel(agent) && <ModelPill menu={menu} choiceKey="new" agent={agent} />}
      imagesAsFiles={hasModel(agent) && !menu.choice.image}
      chatOnly={replacing !== undefined || starting !== undefined}
      onSend={(text, files) => {
        madeWith(agent);
        const name = starting?.begin(text);
        const place = page.home ? { machine: target.machine, repo: name ?? replacing?.name ?? "", branch: "", home_topic: replacing?.id ?? name ?? "" } : target;
        const make = () => create({ ...place, agent }, text, modelFields(menu.choice));
        const id = replacing || starting ? besidesDetail(make) : make();
        carryChoices("new", id, agent, menu.choice);
        if (hasChat(agent)) setFirst(id, text, files);
        if (replacing) {
          recordAction({ action: "topic/replace", topic: replacing.id, replaces: replacing.main, machine: target.machine, agent, ...(!page.home && { place: target }) });
          replaceSampleMain(replacing.id, id);
        }
        if (starting && name) {
          recordAction({ action: "topic/start", name, machine: target.machine, agent, ...(starting.repos ? { repos: repoInputs(starting.repos) } : { place: target }) });
          const topic = makeSampleTopic(id, name, starting.repos, page.home);
          starting.end(true);
          useStore.getState().openTopic(topic);
        }
      }}
    />
  );
}

/** A sample directory can have its own listing, or be a leaf named only in its parent. */
function sampleFolderExists(snap: Snapshot, machine: string, path: string, platform?: string) {
  const matches = (entry: { path: string }) => samePathFor(platform, entry.path, path);
  if (path === HOME || snap.folders?.some((f) => f.machine === machine && matches(f))) return true;
  const up = parentPathFor(platform, path);
  const parent = foldersAt(snap, machine, up ?? HOME);
  return (up ? parent.folders : parent.drives)?.some(matches);
}

/** “Import Project…” in the sample: the device's folders from the sample, new projects appended in import order. */
export function useSampleFolders(machine: string) {
  const importProject = useStore((s) => s.importProject);
  return useMemo<FolderSource<Target>>(
    () => ({
      browse: async (path) => {
        const snap = useStore.getState().snap;
        const platform = snap.machines.find((m) => m.id === machine)?.platform;
        const level = foldersAt(snap, machine, path ?? HOME);
        const projects = projectsOn(snap, machine);
        const imported = projects.some((p) => samePathFor(platform, p.path, level.path));
        if (path && !imported && !sampleFolderExists(snap, machine, path, platform)) throw new CoveError("not_found");
        const items = level.folders.map((f) => ({ name: f.name, path: f.path, isRepo: f.git, imported: f.imported }));
        // A newly created project is absent from the original sample listing.
        for (const project of projects) {
          const parent = parentPathFor(platform, project.path);
          if (parent && samePathFor(platform, parent, level.path) && !items.some((f) => samePathFor(platform, f.path, project.path))) {
            items.push({ name: project.name, path: project.path, isRepo: !!project.git, imported: true });
          }
        }
        return {
          path: level.path,
          ...(platform === undefined ? {} : { platform }),
          parent: level.parent,
          ...(level.drives ? { drives: level.drives } : {}),
          imported,
          items,
        };
      },
      add: async (path, create) => {
        const snap = useStore.getState().snap;
        const platform = snap.machines.find((m) => m.id === machine)?.platform;
        const up = parentPathFor(platform, path) ?? HOME;
        const row = foldersAt(snap, machine, up).folders.find((f) => samePathFor(platform, f.path, path));
        if (create && (sampleFolderExists(snap, machine, path, platform) || projectsOn(snap, machine).some((p) => samePathFor(platform, p.path, path)))) throw new CoveError("file_exists");
        return importProject(machine, path, row?.git ?? false);
      },
    }),
    [machine, importProject],
  );
}
