import { expect, test } from "bun:test";

import { archiveOrphanClose } from "../../../src/hub/sessions/archive.js";
import type { SessionDeps } from "../../../src/hub/sessions/deps.js";
import { InFlightLaunches } from "../../../src/hub/sessions/launches.js";

test("a transport or permission failure is never evidence of an orphan", async () => {
  const unused = () => {
    throw new Error("no I/O for an unconfirmed close");
  };
  const deps: SessionDeps = {
    db: { query: unused, connection: unused, script: unused, transaction: unused, close: unused },
    clock: { now: unused },
    newId: unused,
    nodes: { call: unused },
    abp: { call: unused },
    launches: new InFlightLaunches({ now: unused }),
  };
  for (const failure of ["host_unreachable", "forbidden", "timed_out", undefined]) {
    expect(await archiveOrphanClose(deps, "s1", failure)).toBeUndefined();
  }
});
