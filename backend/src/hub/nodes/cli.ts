// Who a `cove` command is, when a node forwards it with `cli_call` (docs/architecture/api.md §6): an agent in a
// session on that node (the node matched a running terminal), or a person in a terminal on that device. The node is
// trusted only about its own device.

import type { NODE_REQUESTS } from "../../ops/node-control.js";
import type { SqlRunner } from "../../platform/db.js";
import { sessionFacts } from "../db/repos/sessions.js";
import type { Principal } from "../gateway/policy/index.js";

type Identity = (typeof NODE_REQUESTS.cli_call.params)["_output"]["identity"];

/** The caller a node vouches for, or `undefined` when it is not one this node may speak for. */
export async function cliPrincipal(db: SqlRunner, device: string, identity: Identity): Promise<Principal | undefined> {
  switch (identity.kind) {
    case "session": {
      const session = await sessionFacts(db, identity.session);
      if (session === undefined || session.archived || session.device !== device) return undefined;
      return { kind: "agent", session: session.id, device };
    }
    case "device":
      return { kind: "person", device };
  }
}
