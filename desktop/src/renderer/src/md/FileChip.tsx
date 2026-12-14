import { FileText } from "lucide-react";
import { useState } from "react";
import { runDetached } from "../../../shared/detached";
import { problemOf } from "../detail/connection";
import { openLink } from "../files/store";
import { useT } from "../i18n";
import { useStore } from "../store";
import { Icon } from "../ui/Icon";
import { sessionFile } from "./dialect";

/** A link opens on the session device, never as a local URL. */
export function FileChip({ path }: { path: string }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const available = useStore((s) => {
    const detail = s.detail;
    const session = detail.kind === "session" && s.snap.sessions.find((x) => x.id === detail.id);
    return !!session && problemOf(s.snap, session.machine) === null;
  });
  const name = (sessionFile(path, "/") ?? path).split("/").at(-1) || path;
  const open = async () => {
    if (busy) return;
    setError(false);
    const { detail } = useStore.getState();
    if (detail.kind !== "session") return setError(true);
    setBusy(true);
    try {
      setError(!(await openLink(detail.id, path)));
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button
        type="button"
        title={path}
        data-file={path}
        aria-busy={busy}
        disabled={busy || !available}
        className="md-file max-w-full hover:bg-fill2 focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => runDetached("session.file", open())}
      >
        <Icon icon={FileText} className="size-icon-sm shrink-0 text-text3" />
        <span className="truncate">{name}</span>
      </button>
      {error && (
        <span role="alert" className="text-caption text-err">
          {t("detail.fileUnavailable")}
        </span>
      )}
    </>
  );
}
