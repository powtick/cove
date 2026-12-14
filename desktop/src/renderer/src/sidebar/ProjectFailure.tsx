import { useT } from "../i18n";
import type { Translate } from "../shared";
import type { RemovalFailure } from "../state";
import { useStore } from "../store";
import { InlineError } from "../ui/InlineError";
import { Presence } from "../ui/Presence";
import { askRemoveProject, canRemoveProject, dismissRemovalError } from "./remove-project";

function sentence(t: Translate, failure: RemovalFailure) {
  const { code, sessions } = failure;
  const reason =
    code === "repo_has_sessions" && sessions !== undefined ? t("errors.repo_has_sessions", { n: sessions }) : code === "host_unreachable" || code === "not_connected" ? t("conn.deviceOffline") : null;
  return reason ? t("errors.removeProjectReason", { reason }) : t("errors.cannotRemoveProject");
}

export function ProjectFailure({ source }: { source: string }) {
  const state = useStore((s) => s.removals[source]);
  return <Presence className="error-in">{state && state !== "pending" && <FailureLine source={source} failure={state} />}</Presence>;
}

/** The same virtual row grows to fit the reason and, on demand, its selectable code. */
function FailureLine({ source, failure }: { source: string; failure: RemovalFailure }) {
  const t = useT();
  const retry = useStore((s) => canRemoveProject(s.snap, source));
  return (
    <div className="mx-2 pb-1" data-project-error="">
      <InlineError message={sentence(t, failure)} detail={failure.code} onDismiss={() => dismissRemovalError(source)}>
        {retry && (
          <button type="button" onClick={() => askRemoveProject(t, source)} className="text-text hover:underline">
            {t("conn.retry")}
          </button>
        )}
      </InlineError>
    </div>
  );
}
