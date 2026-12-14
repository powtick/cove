// An avatar uses the attachment store. Pin it in the same transaction that changes the profile.
import type { OpParams, OpResult } from "../../ops/index.js";
import { AVATAR_MAX_BYTES } from "../../shared/constants.js";
import { changeProfile, pinAvatar, readProfile } from "../db/repos/profile.js";
import { type Outcome, ok, refuse } from "../outcome.js";
import { commitTx, type Handled, type HandlerDeps } from "./context.js";

export async function profileGet(deps: HandlerDeps): Promise<Outcome<Handled<OpResult<"profile/get">>>> {
  const profile = await readProfile(deps.db);
  if (!profile) throw new Error("the domain has no profile");
  return ok({ result: { profile, avatar_max_bytes: AVATAR_MAX_BYTES } });
}

export async function profileUpdate(deps: HandlerDeps, change: OpParams<"profile/update">): Promise<Outcome<Handled<OpResult<"profile/update">>>> {
  const now = deps.clock.now();
  return commitTx(deps)(async (tx) => {
    if (change.field === "avatar" && change.avatar !== undefined) {
      const pinned = await pinAvatar(tx, change.avatar, now);
      if (pinned === "invalid_params") return refuse(pinned, { field: "avatar" });
      if (pinned === "attachment_too_large") return refuse(pinned, { max_bytes: AVATAR_MAX_BYTES });
    }
    const profile = await changeProfile(tx, change, now);
    if (!profile) throw new Error("the domain has no profile");
    return ok({ result: { profile }, effects: { domain: true } });
  });
}
