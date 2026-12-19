import { ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { branchesOf, type Fresh, formCheck, formError, isWindowsPlatform, joinPathFor, type Project, type Snapshot } from "../shared";
import { DropMenu, MenuGroup, MenuItem, MenuSeparator } from "../ui/ContextMenu";
import { Button, Field, FormFoot, FormHead, Segmented, TextField } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { Modal } from "../ui/Modal";

/** The form while it is open: what it opened with, and whether the branch was edited by hand (then it stops following the name). */
interface Form extends Fresh {
  /** The branch picked when checking one out; until one is, the first nobody has checked out (a hub's list arrives after the form opens). */
  checkout: string | null;
  edited: boolean;
}

/**
 * “New Worktree…” (components §11): a small window in the middle, “New Worktree” at its top left and the two ways at its
 * top right; the name (with “Another”), the new branch and what it is based on, or the name and the branch to check out;
 * where it will be, under them; Cancel and Done at the lower right. The name opens selected; Enter is Done, Esc Cancel. Done
 * only sets the target: the worktree is made with the session.
 */
export function NewWorktreeDialog({
  snap,
  project,
  start,
  reroll,
  finalFocus,
  onDone,
  onClose,
}: {
  snap: Snapshot;
  /** The project it is for; null: closed. */
  project: Project | null;
  start: Fresh | null;
  /** “Another”: the next name the project does not have (from the counter the page keeps). */
  reroll: () => string;
  finalFocus: () => HTMLElement | null | undefined;
  onDone: (fresh: Fresh) => void;
  onClose: () => void;
}) {
  const t = useT();
  return (
    <Modal open={project !== null} onClose={onClose} label={t("newSession.newWorktreeTitle")} className="h-fit w-dialog-browse max-w-full" finalFocus={finalFocus}>
      {project && start && <WorktreeForm snap={snap} project={project} start={start} reroll={reroll} onDone={onDone} onClose={onClose} />}
    </Modal>
  );
}

function WorktreeForm({
  snap,
  project,
  start,
  reroll,
  onDone,
  onClose,
}: {
  snap: Snapshot;
  project: Project;
  start: Fresh;
  reroll: () => string;
  onDone: (fresh: Fresh) => void;
  onClose: () => void;
}) {
  const t = useT();
  const branches = branchesOf(snap, project);
  const [form, setForm] = useState<Form>(() => ({ ...start, checkout: null, edited: false }));
  const checkout = form.checkout ?? branches.find((b) => b.in === null)?.name ?? "";
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    nameRef.current?.focus();
    nameRef.current?.select();
  }, []);
  // Spaces around what is typed do not count (as on the phone): `fix-login ` is `fix-login`.
  const name = form.name.trim();
  const fresh: Fresh = form.mode === "new" ? { name, mode: "new", branch: form.branch.trim(), base: form.base } : { name, mode: "checkout", branch: checkout, base: "" };
  const bad = formCheck(snap, project, fresh);
  const error = formError(t, bad, fresh);
  const ok = bad.name === null && bad.branch === null;
  const platform = snap.machines.find((m) => m.id === project.machine)?.platform;
  const dir = project.git?.worktrees_dir ?? "";
  const sep = isWindowsPlatform(platform) ? "\\" : "/";
  const location = name ? joinPathFor(platform, dir, name) : dir.endsWith(sep) ? dir : `${dir}${sep}`;
  const setName = (name: string) => setForm((f) => ({ ...f, name, branch: f.edited ? f.branch : name }));
  const done = () => {
    if (ok) onDone(fresh);
  };
  return (
    <div className="form-fields p-2">
      <FormHead title={t("newSession.newWorktreeTitle")}>
        <Segmented
          value={form.mode}
          options={["new", "checkout"] as const}
          name={(m) => t(m === "new" ? "newSession.modeNew" : "newSession.modeCheckout")}
          label={t("newSession.branch")}
          onChange={(mode) => setForm((f) => ({ ...f, mode }))}
        />
      </FormHead>
      <Field label={t("newSession.name")} error={error?.field === "name" ? error.message : null}>
        <TextField ref={nameRef} label={t("newSession.name")} value={form.name} invalid={error?.field === "name"} onChange={setName} onEnter={done} />
        <Button tone="ghost" onClick={() => setName(reroll())}>
          {t("newSession.reroll")}
        </Button>
      </Field>
      {form.mode === "new" ? (
        <>
          <Field label={t("newSession.newBranch")} error={error?.field === "branch" ? error.message : null}>
            <TextField
              label={t("newSession.newBranch")}
              value={form.branch}
              invalid={error?.field === "branch"}
              onChange={(branch) => setForm((f) => ({ ...f, branch, edited: true }))}
              onEnter={done}
            />
          </Field>
          <Field label={t("newSession.base")} last>
            <BranchMenu label={t("newSession.base")} value={form.base} branches={branches} busyOff={false} onPick={(base) => setForm((f) => ({ ...f, base }))} />
          </Field>
        </>
      ) : (
        <Field label={t("newSession.branch")} last>
          <BranchMenu label={t("newSession.branch")} value={checkout} branches={branches} busyOff onPick={(picked) => setForm((f) => ({ ...f, checkout: picked }))} />
        </Field>
      )}
      <p data-worktree-path="" className="col-span-2 m-0 truncate pt-1 font-mono text-code text-text3" title={location}>
        {location}
      </p>
      <FormFoot submit={t("newSession.done")} onClose={onClose} onDone={done} ready={ok} />
    </div>
  );
}

/**
 * The branches to pick from (Local, then “Remote”): to check one out, those another worktree has are greyed and say where
 * they are (“in xx”).
 */
function BranchMenu({ label, value, branches, busyOff, onPick }: { label: string; value: string; branches: ReturnType<typeof branchesOf>; busyOff: boolean; onPick: (name: string) => void }) {
  const t = useT();
  const item = (b: (typeof branches)[number]) => {
    const busy = busyOff && b.in !== null;
    return (
      <MenuItem
        key={b.name}
        checked={b.name === value}
        disabled={busy}
        end={busy ? <span className="shrink-0 truncate pl-1 text-text3">{t("newSession.checkedOutIn", { name: b.in ?? "" })}</span> : undefined}
        onClick={() => onPick(b.name)}
      >
        {b.name}
      </MenuItem>
    );
  };
  const local = branches.filter((b) => !b.remote);
  const remote = branches.filter((b) => b.remote);
  return (
    <DropMenu
      label={label}
      className="rounded-item"
      trigger={
        <span className="flex h-hit min-w-0 items-center gap-tight rounded-item px-1 text-base text-text hover:bg-fill">
          <span className="truncate">{value}</span>
          <Icon icon={ChevronDown} className="size-icon-sm shrink-0 text-text3" />
        </span>
      }
      menu={
        <>
          {local.map(item)}
          {remote.length > 0 && (
            <>
              <MenuSeparator />
              <MenuGroup label={t("newSession.remote")}>{remote.map(item)}</MenuGroup>
            </>
          )}
        </>
      }
    />
  );
}
