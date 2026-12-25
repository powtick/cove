import type { Milestone } from "../../src/ops/index.js";
import type { ContractTarget } from "./case.js";
import { type Block, type Seed, standard, variant } from "./fixtures.js";
import {
  checkFailedLaunchDoesNotMakeAnotherWorktree,
  checkFileVersions,
  checkForkLocation,
  checkLaunchOwnership,
  checkNodeSampling,
  checkPluginRedaction,
  checkRemovedServiceChoice,
  checkRunningTask,
  checkSchedulePreview,
  checkServiceRedaction,
  checkSessionSearch,
  checkUpgradeRollback,
} from "./flows.js";
import { checkNotifySync, checkPairingBackoff, checkPublicHttp, checkRevokedCredential, checkUploadResume } from "./http.js";

interface Acceptance {
  readonly block: Block;
  readonly milestone: Milestone;
  readonly title: string;
  readonly seed: Seed;
  run(target: ContractTarget): Promise<void>;
}

export const acceptance = {
  public_http: { block: "B1", milestone: "M1", title: "public discovery and health responses", seed: standard, run: checkPublicHttp },
  node_sampling: { block: "B2", milestone: "M1", title: "live resource rates and agent updates", seed: { kind: "topic", topic: "device_resources" }, run: checkNodeSampling },
  pairing_backoff: { block: "B3", milestone: "M1", title: "pairing code limit and recovery on the fake clock", seed: standard, run: checkPairingBackoff },
  revoked_abp: { block: "B3", milestone: "M1", title: "revoked client cannot use /abp", seed: standard, run: (target) => checkRevokedCredential(target, "/abp") },
  upload_resume: { block: "B4", milestone: "M1", title: "attachment resume, offset error, range and access from another client", seed: standard, run: checkUploadResume },
  in_flight_launch: { block: "B4", milestone: "M1", title: "only the right node can read in-flight launch parameters", seed: variant("in_flight_launch"), run: checkLaunchOwnership },
  failed_worktree_launch: {
    block: "B4",
    milestone: "M1",
    title: "repeating a failed start in a touched worktree does not create another worktree",
    seed: variant("launch_fails_in_touched_worktree"),
    run: checkFailedLaunchDoesNotMakeAnotherWorktree,
  },
  session_search: { block: "B4", milestone: "M1", title: "session search is scoped and does not return a subscription cursor", seed: standard, run: checkSessionSearch },
  fork_location: { block: "B4", milestone: "M1", title: "confirming a fork stamps its inherited worktree and records the new session", seed: standard, run: checkForkLocation },
  upgrade_rollback: { block: "B5", milestone: "M7", title: "a failed hub upgrade rolls back before pushing an update to nodes", seed: variant("hub_upgrade_fails"), run: checkUpgradeRollback },
  service_secrets: { block: "B6", milestone: "M6", title: "service write and list never return the secret", seed: standard, run: checkServiceRedaction },
  removed_service: {
    block: "B6",
    milestone: "M6",
    title: "a removed service requires an explicit replacement, not silent subscription fallback",
    seed: standard,
    run: checkRemovedServiceChoice,
  },
  file_versions: { block: "B7", milestone: "M6", title: "large file is read-only and stale write cannot replace another client's edit", seed: standard, run: checkFileVersions },
  task_preview: { block: "B8", milestone: "M4", title: "six rule types and a daylight-saving transition", seed: standard, run: checkSchedulePreview },
  running_task: { block: "B8", milestone: "M4", title: "a second manual run is skipped during an active run", seed: variant("previous_run_active"), run: checkRunningTask },
  revoked_notify: { block: "B9", milestone: "M2", title: "revoked client cannot use /notify", seed: standard, run: (target) => checkRevokedCredential(target, "/notify") },
  plugin_secrets: { block: "B10", milestone: "M5", title: "no plugin operation returns a credential", seed: standard, run: checkPluginRedaction },
  notify_sync: { block: "B9", milestone: "M2", title: "reconnect sync includes the new pending question, not the one answered offline", seed: variant("notify_pending"), run: checkNotifySync },
} satisfies Record<string, Acceptance>;

export type AcceptanceName = keyof typeof acceptance;
export const acceptanceNames = Object.keys(acceptance) as AcceptanceName[];
