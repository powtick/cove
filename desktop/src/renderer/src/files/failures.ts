// What a file operation's error means for the file panel (design/files.md §2).
import { CoveError } from "../data/link";
import { UnconfirmedWrite } from "../data/session-file";
import { type FileProblem, type Opened, openProblem } from "./panels";

/** Why a file could not be read; `reload`: it is the one open now. */
export function readFailure(error: unknown, reload = false): FileProblem {
  const problem = openProblem(error instanceof CoveError ? error.name : undefined);
  return reload && problem === "detail.fileUnavailable" ? "errors.readFailed" : problem;
}

/** What a save that failed leaves of the file open. */
export function saveFailure(error: unknown, f: Opened): Partial<Opened> {
  if (error instanceof UnconfirmedWrite) {
    const unknown = f.unknown ?? { requestId: error.requestId, path: error.path, text: f.text };
    return { saving: false, unknown, saveError: "errors.saveUnknown" };
  }
  const e = error instanceof CoveError ? error : undefined;
  if (e?.name === "file_changed" && typeof e.data.current_version === "string") {
    return { saving: false, unknown: null, conflict: e.data.current_version };
  }
  return { saving: false, unknown: null, saveError: failure(e?.name) };
}

function failure(code: string | undefined): FileProblem {
  switch (code) {
    case "host_unreachable":
    case "file_too_large":
    case "file_exists":
    case "read_only_path":
    case "path_denied":
      return `errors.${code}`;
    case "not_connected":
      return "errors.host_unreachable";
    case "rate_limited":
    default:
      return "errors.saveFailed";
  }
}
