// `device_agents` (docs/architecture/tables.md): what a node last probed, kept for when it is offline.
import { enumOr } from "@agent-bridge/protocol";

import type { SqlRow, SqlRunner } from "../../../platform/db.js";
import { AGENT_LOGIN_STATES, AgentLoginStateSchema, type DeviceAgent, DeviceAgentSchema } from "../../../shared/schemas/device.js";
import { flag, IDS, idList, iso, isoOrNull, json, text, textOrNull } from "./row.js";

function agent(row: SqlRow): DeviceAgent {
  const login: DeviceAgent["login"] = { state: AgentLoginStateSchema.parse(text(row, "login_state")) };
  const method = textOrNull(row, "login_method");
  const account = textOrNull(row, "login_account");
  const expires = isoOrNull(row, "login_expires_at");
  if (method !== null) login.method = method;
  if (account !== null) login.account = account;
  if (expires !== null) login.expires_at = expires;
  const view: DeviceAgent = { agent: text(row, "agent"), name: text(row, "name"), installed: flag(row, "installed"), installable: flag(row, "installable"), login, checked_at: iso(row, "checked_at") };
  const version = textOrNull(row, "version");
  if (version !== null) view.version = version;
  const models = json(row, "models");
  if (models != null) view.models = DeviceAgentSchema.shape.models.parse(models);
  return view;
}

const COLUMNS = "device_id, agent, name, installed, installable, version, login_state, login_method, login_account, login_expires_at, checked_at, models";

/** Agents on these devices, by device, by agent id. */
export async function agentsOf(db: SqlRunner, deviceIds: readonly string[]): Promise<Map<string, DeviceAgent[]>> {
  const map = new Map<string, DeviceAgent[]>();
  if (deviceIds.length === 0) return map;
  const rows = (await db.query(`select ${COLUMNS} from device_agents where device_id in ${IDS} order by device_id, agent`, [idList(deviceIds)])).rows;
  for (const row of rows) {
    const id = text(row, "device_id");
    map.set(id, [...(map.get(id) ?? []), agent(row)]);
  }
  return map;
}

/** `agents_probed`: the whole set replaces the old one, in one transaction. A login state this version does not know is kept as `unknown`. */
export async function replaceAgents(tx: SqlRunner, deviceId: string, agents: readonly DeviceAgent[], now: Date): Promise<void> {
  const at = now.toISOString();
  await tx.query("delete from device_agents where device_id = $1", [deviceId]);
  for (const a of agents) {
    await tx.query(
      `insert into device_agents (device_id, agent, name, installed, installable, version, login_state, login_method, login_account, login_expires_at, checked_at, created_at, updated_at, models)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12, $13::text::jsonb)`,
      [
        deviceId,
        a.agent,
        a.name,
        a.installed,
        a.installable,
        a.version ?? null,
        enumOr(a.login.state, AGENT_LOGIN_STATES, "unknown"),
        a.login.method ?? null,
        a.login.account ?? null,
        a.login.expires_at ?? null,
        a.checked_at,
        at,
        JSON.stringify(a.models ?? null),
      ],
    );
  }
}
