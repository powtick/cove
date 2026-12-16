import type { OpParams, OpResult } from "../../ops/index.js";
import { pageById, readPageToken } from "../../ops/page-token.js";
import { PAGE_DEFAULT_LIMIT } from "../../shared/constants.js";
import { listAudit } from "../db/repos/audit.js";
import { type Outcome, ok, refuse } from "../outcome.js";
import type { Handled, HandlerDeps } from "./context.js";

/** `audit/list` reads the full log. `session/ops` shows successful operations from other agents. */
export async function auditList(deps: HandlerDeps, params: OpParams<"audit/list">, peersOnly = false): Promise<Outcome<Handled<OpResult<"audit/list">>>> {
  const limit = params.limit ?? PAGE_DEFAULT_LIMIT;
  const after = params.after === undefined ? [] : readPageToken(params.after, 1);
  if (after === null) return refuse("invalid_params");
  const rows = await listAudit(deps.db, { session: params.session, target: params.target, peersOnly, before: after[0], limit: limit + 1 });
  return ok({ result: pageById(rows, limit) });
}

export async function sessionOps(deps: HandlerDeps, params: OpParams<"session/ops">): Promise<Outcome<Handled<OpResult<"session/ops">>>> {
  const page = await auditList(deps, params, true);
  if (!page.ok) return page;
  const { items, next } = page.value.result;
  return ok({ result: { items: items.map(({ id, at, actor, op }) => ({ id, at, actor, method: op })), next } });
}
