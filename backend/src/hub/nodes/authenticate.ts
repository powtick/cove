// Who dials `/node` and `/node/link/{link}` (docs/architecture/api.md §6): a node credential that is not revoked,
// of a node that is not removed. Only the hash of the secret is looked up (`hub/auth/secrets.ts`).
import type { SqlRunner } from "../../platform/db.js";
import { hashSecret, secretKind } from "../auth/secrets.js";
import { presentedCredential } from "../db/repos/credentials.js";
import { getNode } from "../db/repos/nodes.js";

export interface NodeIdentity {
  readonly device: string;
  /** The node's ABP host id. */
  readonly host: string;
  /** Set only after verifying the complete credential issued for the Docker host. */
  readonly dockerHost?: true;
}

export type NodeAuth = { readonly kind: "node"; readonly node: NodeIdentity } | { readonly kind: "invalid" } | { readonly kind: "removed" };

/**
 * Unknown or revoked credentials are `invalid`; a node taken off the domain is `removed` (it is told so). Removing
 * a node revokes its credential, so a node that was offline then still presents it: it is told it was removed, not
 * refused, so it ends its agents when it comes back.
 */
export async function authenticateNode(db: SqlRunner, secret: string | undefined): Promise<NodeAuth> {
  if (secret === undefined) return { kind: "invalid" };
  const kind = secretKind(secret);
  if (kind !== "node" && kind !== "docker_node") return { kind: "invalid" };
  const found = await presentedCredential(db, hashSecret(secret));
  if (found === undefined || found.kind !== "node" || found.node_device_id === null) return { kind: "invalid" };
  const node = await getNode(db, found.node_device_id);
  if (node === undefined) return { kind: "invalid" };
  if (node.removed_at !== null) return { kind: "removed" };
  if (found.revoked_at !== null) return { kind: "invalid" };
  return { kind: "node", node: { device: node.device_id, host: node.host_id, ...(kind === "docker_node" && { dockerHost: true }) } };
}
