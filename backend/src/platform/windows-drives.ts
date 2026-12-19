import { FS_DRIVE_PROBE_TIMEOUT_MS } from "../shared/constants.js";
import { type Scheduler, systemScheduler } from "./clock.js";

/** A probe returns the verified directory's real path, or undefined for an unavailable drive. */
export async function windowsDrives(probe: (root: string) => Promise<string | undefined>, scheduler: Scheduler = systemScheduler) {
  // One deadline for every letter. A disconnected network share must not delay any other drive.
  const deadline = Promise.withResolvers<undefined>();
  const timer = scheduler.scheduleOnce(() => deadline.resolve(undefined), FS_DRIVE_PROBE_TIMEOUT_MS);
  try {
    const drives = await Promise.all(
      Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZ", async (letter) => {
        const path = letter + ":\\";
        // Isolate OS probe failures such as an empty optical drive to that letter.
        const realPath = await Promise.race([probe(path).catch(() => undefined), deadline.promise]);
        return realPath === undefined ? undefined : { path, realPath };
      }),
    );
    return drives.filter((drive) => drive !== undefined);
  } finally {
    timer.cancel();
  }
}
