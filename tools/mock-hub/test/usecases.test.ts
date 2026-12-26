// Validates the shared cross-platform JSON use-case suites in `design/usecases/` (schedule-text.json is in
// desktop/test/schedule.test.ts, against the wording the desktop shows) against
// `@cove/backend/ops`, `@agent-bridge/protocol`, and pure reference evaluators.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type AttachmentParams, AttachmentParamsSchema, type SessionState, SessionStateSchema } from "@agent-bridge/protocol";
import { type Device, DeviceSchema, domainLabel, domainNameFits, domainTint, type Resources, ResourcesSchema, SHARED_CONSTANTS } from "@cove/backend/ops";

const USECASES_DIR = resolve(import.meta.dir, "../../../design/usecases");

function loadJson<T>(dir: string, name: string): T {
  return JSON.parse(readFileSync(resolve(dir, name), "utf8")) as T;
}

const RANK = { needs_you: 0, error: 1, done: 2, working: 3, idle: 4 } as const;
type Attention = keyof typeof RANK;

describe("design/usecases/session-list.json", () => {
  interface Case {
    id: string;
    input: {
      domains: { id: string; name: string; reachable: boolean }[];
      devices: { id: string; domain: string; name: string; online: boolean }[];
      workspaces: { id: string; domain: string; device: string; repo: string; worktrees: { id: string; branch: string; main: boolean }[] }[];
      sessions: {
        id: string;
        domain: string;
        device: string;
        workspace: string;
        worktree: string;
        branch: string;
        opened_at: string;
        archived_at: string | null;
        attention: Attention;
        since: string;
      }[];
    };
    expected: {
      groups: {
        domain: string;
        device: string;
        workspace: string;
        repo: string;
        branches: { worktree: string; branch: string; session_ids: string[]; lead_session_id: string }[];
      }[];
      archived_ids: string[];
    };
  }

  const suite = loadJson<{ version: number; cases: Case[] }>(USECASES_DIR, "session-list.json");

  test("all session-list cases match reference grouping and ordering", () => {
    expect(suite.version).toBe(1);
    expect(suite.cases.length).toBeGreaterThanOrEqual(3);

    for (const c of suite.cases) {
      const { domains, devices, workspaces, sessions } = c.input;
      const domMap = new Map(domains.map((d) => [d.id, d]));
      const devMap = new Map(devices.map((d) => [d.id, d]));

      const isOnline = (domId: string, devId: string) => Boolean(domMap.get(domId)?.reachable && devMap.get(devId)?.online);

      type SessionItem = Case["input"]["sessions"][number];
      const urgencyKey = (s: SessionItem): [number, number, string] => {
        const eff: Attention = isOnline(s.domain, s.device) ? s.attention : "idle";
        return [RANK[eff], -Date.parse(s.since), s.id];
      };
      const openedKey = (s: SessionItem | undefined): [number, number, string] => (s ? [0, Date.parse(s.opened_at), s.id] : [1, 0, ""]);
      const cmp = (a: [number, number, string], b: [number, number, string]) => a[0] - b[0] || a[1] - b[1] || (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0);

      const active = sessions.filter((s) => s.archived_at === null);
      const archived = sessions.filter((s) => s.archived_at !== null).sort((a, b) => Date.parse(b.archived_at!) - Date.parse(a.archived_at!) || (b.id < a.id ? -1 : b.id > a.id ? 1 : 0));

      const groups = workspaces
        .map((w) => {
          const branches = w.worktrees.flatMap((wt) => {
            const list = active.filter((s) => s.domain === w.domain && s.device === w.device && s.workspace === w.id && s.worktree === wt.id).sort((a, b) => cmp(openedKey(a), openedKey(b)));
            if (list.length === 0) return [];
            const lead = list.reduce((best, cur) => (cmp(urgencyKey(cur), urgencyKey(best)) < 0 ? cur : best));
            return [
              {
                wt,
                sessions: list,
                out: {
                  worktree: wt.id,
                  branch: wt.branch,
                  session_ids: list.map((s) => s.id),
                  lead_session_id: lead.id,
                },
              },
            ];
          });
          branches.sort(
            (a, b) => cmp(openedKey(a.sessions[0]), openedKey(b.sessions[0])) || (a.wt.main ? -1 : 0) - (b.wt.main ? -1 : 0) || (a.wt.branch < b.wt.branch ? -1 : a.wt.branch > b.wt.branch ? 1 : 0),
          );
          return {
            key: `${w.domain}/${w.device}/${w.id}`,
            firstSession: branches[0]?.sessions[0],
            out: { domain: w.domain, device: w.device, workspace: w.id, repo: w.repo, branches: branches.map((b) => b.out) },
          };
        })
        .sort((a, b) => cmp(openedKey(a.firstSession), openedKey(b.firstSession)) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

      expect({ groups: groups.map((g) => g.out), archived_ids: archived.map((s) => s.id) }, c.id).toEqual(c.expected);
    }
  });
});

describe("design/usecases/session-status.json", () => {
  interface Case {
    id: string;
    input: {
      state: SessionState;
      last_activity_at: string;
      seen_at: string | null;
      device_online: boolean;
      hub_reachable: boolean;
      archived: boolean;
    };
    expected: {
      attention: Attention;
      dot: "amber" | "red" | "done" | "working" | "hollow" | "none";
      rank: number;
      offline: boolean;
    };
  }

  const suite = loadJson<{ version: number; cases: Case[] }>(USECASES_DIR, "session-status.json");

  test("all session-status inputs conform to SessionStateSchema and match expected dots", () => {
    expect(suite.version).toBe(1);
    expect(suite.cases.length).toBeGreaterThanOrEqual(10);

    for (const c of suite.cases) {
      const parsed = SessionStateSchema.safeParse(c.input.state);
      expect(parsed.success, `${c.id}: valid SessionState`).toBe(true);

      const { state, last_activity_at, seen_at, device_online, hub_reachable, archived } = c.input;
      let actual: Case["expected"];
      if (archived) {
        actual = { attention: "idle", dot: "none", rank: RANK.idle, offline: false };
      } else if (!hub_reachable || !device_online) {
        actual = { attention: "idle", dot: "hollow", rank: RANK.idle, offline: true };
      } else if (state.activity === "waiting") {
        actual = { attention: "needs_you", dot: "amber", rank: RANK.needs_you, offline: false };
      } else if (state.error !== undefined) {
        actual = { attention: "error", dot: "red", rank: RANK.error, offline: false };
      } else if (state.activity === "working" || (state.background?.count ?? 0) > 0) {
        actual = { attention: "working", dot: "working", rank: RANK.working, offline: false };
      } else if (state.activity === "idle" && (seen_at === null || Date.parse(last_activity_at) > Date.parse(seen_at))) {
        actual = { attention: "done", dot: "done", rank: RANK.done, offline: false };
      } else {
        actual = { attention: "idle", dot: "none", rank: RANK.idle, offline: false };
      }

      expect(actual, c.id).toEqual(c.expected);
    }
  });
});
describe("design/usecases/resources.json", () => {
  const suite = loadJson<{
    version: number;
    thresholds: { warn_percent: number; critical_percent: number };
    meter_cases: { id: string; input: { percent: number }; expected: { level: string } }[];
    sample_cases: {
      id: string;
      input: Resources;
      expected: { cpu_percent: number; cpu_level: string; memory_percent: number; memory_level: string; disk_percent: number; disk_level: string };
    }[];
    domain_dot_cases: {
      id: string;
      input: {
        hub_reachable: boolean;
        domain_unavailable: boolean;
        backup_failed: boolean;
        update_failed: boolean;
        devices: { online: boolean; cpu_percent: number; memory_percent: number; disk_percent: number }[];
      };
      expected: { error_dot: boolean };
    }[];
  }>(USECASES_DIR, "resources.json");

  const levelOf = (pct: number) => (pct >= SHARED_CONSTANTS.resource_critical_percent ? "critical" : pct >= SHARED_CONSTANTS.resource_warn_percent ? "warn" : "ok");

  test("thresholds match SHARED_CONSTANTS and all meter, sample, and domain-dot cases pass", () => {
    expect(suite.thresholds.warn_percent).toBe(SHARED_CONSTANTS.resource_warn_percent);
    expect(suite.thresholds.critical_percent).toBe(SHARED_CONSTANTS.resource_critical_percent);

    for (const c of suite.meter_cases) {
      expect({ level: levelOf(c.input.percent) }, c.id).toEqual(c.expected);
    }

    for (const c of suite.sample_cases) {
      expect(ResourcesSchema.safeParse(c.input).success, `${c.id}: valid Resources`).toBe(true);
      const cores = c.input.cpu.per_core;
      const cpuPct = cores.length > 0 ? Math.round(cores.reduce((sum, v) => sum + v, 0) / cores.length) : 0;
      const memPct = c.input.memory.total_bytes > 0 ? Math.round((c.input.memory.used_bytes / c.input.memory.total_bytes) * 100) : 0;
      const diskPct = c.input.disk.total_bytes > 0 ? Math.round((c.input.disk.used_bytes / c.input.disk.total_bytes) * 100) : 0;
      expect(
        {
          cpu_percent: cpuPct,
          cpu_level: levelOf(cpuPct),
          memory_percent: memPct,
          memory_level: levelOf(memPct),
          disk_percent: diskPct,
          disk_level: levelOf(diskPct),
        },
        c.id,
      ).toEqual(c.expected);
    }

    for (const c of suite.domain_dot_cases) {
      const { hub_reachable, domain_unavailable, backup_failed, update_failed, devices } = c.input;
      const errorDot =
        hub_reachable &&
        !domain_unavailable &&
        (backup_failed ||
          update_failed ||
          devices.some((d) => d.online && (d.memory_percent >= SHARED_CONSTANTS.resource_critical_percent || d.disk_percent >= SHARED_CONSTANTS.resource_critical_percent)));
      expect({ error_dot: errorDot }, c.id).toEqual(c.expected);
    }
  });
});

describe("design/usecases/device-card.json", () => {
  interface Case {
    id: string;
    input: {
      hub_reachable: boolean;
      backup_failed: boolean;
      hub_update: "pending" | "updating" | "done" | "failed" | null;
      device: Device;
    };
    expected: {
      roles: string[];
      usage_role: string | null;
      hub_card: { status: string; dimmed: boolean; show_backup_failed: boolean; update_badge: string | null } | null;
      node_card: {
        status: string;
        dimmed: boolean;
        wire: string;
        show_resources: boolean;
        update_badge: string | null;
        tags: string[];
        agents: { agent: string; dimmed: boolean }[];
        controls: { can_rename: boolean; can_manage_agents: boolean; can_remove_node: boolean };
      } | null;
      client_cards: { id: string; is_current: boolean; can_revoke: boolean }[];
    };
  }

  const suite = loadJson<{ version: number; cases: Case[] }>(USECASES_DIR, "device-card.json");

  const mapUpdateBadge = (u: string | null | undefined) => (u === "updating" ? "updating" : u === "done" ? "updated" : u === "failed" ? "failed" : null);

  test("all device-card inputs conform to DeviceSchema and match expected card projection", () => {
    expect(suite.version).toBe(1);
    expect(suite.cases.length).toBeGreaterThanOrEqual(5);

    for (const c of suite.cases) {
      expect(DeviceSchema.safeParse(c.input.device).success, `${c.id}: valid Device`).toBe(true);
      const { hub_reachable, backup_failed, hub_update, device } = c.input;
      const roles: string[] = [];
      if (device.is_hub) roles.push("hub");
      if (device.node) roles.push("node");
      if (device.clients.length > 0) roles.push("client");

      const usage_role = device.node ? "node" : device.is_hub ? "hub" : null;
      const hub_card = device.is_hub
        ? {
            status: hub_reachable ? "online" : "unreachable",
            dimmed: !hub_reachable,
            show_backup_failed: hub_reachable && backup_failed,
            update_badge: hub_reachable ? mapUpdateBadge(hub_update) : null,
          }
        : null;

      let node_card: Case["expected"]["node_card"] = null;
      if (device.node) {
        const status = !hub_reachable ? "unreachable" : !device.node.online ? "offline" : "online";
        const tags: string[] = [];
        if (device.local) tags.push("local");
        node_card = {
          status,
          dimmed: status !== "online",
          wire: status === "online" ? "solid" : "dashed",
          show_resources: status === "online" && device.resources !== undefined,
          update_badge: status === "online" ? mapUpdateBadge(device.node.update) : null,
          tags,
          agents: status === "online" ? device.node.agents.filter((a) => a.installed).map((a) => ({ agent: a.agent, dimmed: a.login.state !== "ok" })) : [],
          controls: {
            can_rename: hub_reachable,
            can_manage_agents: status === "online",
            can_remove_node: hub_reachable && !device.is_hub,
          },
        };
      }

      // One user: every paired client but the caller's own can be revoked.
      const client_cards = device.clients.map((cl) => ({
        id: cl.id,
        is_current: cl.current,
        can_revoke: hub_reachable && !cl.current,
      }));

      expect({ roles, usage_role, hub_card, node_card, client_cards }, c.id).toEqual(c.expected);
    }
  });
});

describe("design/usecases/attachments.json", () => {
  interface Case {
    id: string;
    input: {
      capabilities: AttachmentParams | null;
      domain_attachment_max_bytes: number;
      existing_count: number;
      file: { name: string; mime: string; size_bytes: number; as_file: boolean };
    };
    expected: { ok: true; part: "image" | "attachment" } | { ok: false; reason: "unsupported" | "too_large" | "too_many"; limit_bytes?: number };
  }

  const suite = loadJson<{ version: number; max_attachments_per_message: number; cases: Case[] }>(USECASES_DIR, "attachments.json");

  test("all attachment inputs conform to AttachmentParamsSchema and match routing decision", () => {
    expect(suite.version).toBe(1);
    expect(suite.max_attachments_per_message).toBe(SHARED_CONSTANTS.max_attachments_per_message);
    expect(suite.cases.length).toBeGreaterThanOrEqual(10);

    for (const c of suite.cases) {
      const { capabilities: cap, domain_attachment_max_bytes: domainLimit, existing_count, file } = c.input;
      if (cap !== null) {
        expect(AttachmentParamsSchema.safeParse(cap).success, `${c.id}: valid AttachmentParams`).toBe(true);
      }

      let actual: Case["expected"];
      if (cap === null) {
        actual = { ok: false, reason: "unsupported" };
      } else if (existing_count >= Math.min(cap.max_count, SHARED_CONSTANTS.max_attachments_per_message)) {
        actual = { ok: false, reason: "too_many" };
      } else if (file.size_bytes > domainLimit) {
        actual = { ok: false, reason: "too_large", limit_bytes: domainLimit };
      } else {
        const isImageCandidate = !file.as_file && cap.images && file.mime.startsWith("image/") && (cap.image_formats === undefined || cap.image_formats.includes(file.mime));
        const canFile = cap.files && (cap.file_formats === undefined || cap.file_formats.includes(file.mime));
        const imageLimit = Math.min(cap.image_max_bytes ?? cap.max_bytes ?? domainLimit, domainLimit);
        const fileLimit = Math.min(cap.file_max_bytes ?? cap.max_bytes ?? domainLimit, domainLimit);

        if (isImageCandidate) {
          if (file.size_bytes <= imageLimit) actual = { ok: true, part: "image" };
          else if (canFile && file.size_bytes <= fileLimit) actual = { ok: true, part: "attachment" };
          else actual = { ok: false, reason: "too_large", limit_bytes: imageLimit };
        } else if (!canFile) {
          actual = { ok: false, reason: "unsupported" };
        } else if (file.size_bytes > fileLimit) {
          actual = { ok: false, reason: "too_large", limit_bytes: fileLimit };
        } else {
          actual = { ok: true, part: "attachment" };
        }
      }

      expect(actual, c.id).toEqual(c.expected);
    }
  });
});

describe("design/usecases/domain-name.json", () => {
  const suite = loadJson<{ version: number; cases: { id: string; input: string; expected: { fits: boolean; label: string } }[]; tints: { id: string; joined: string[]; expected: number[] }[] }>(
    USECASES_DIR,
    "domain-name.json",
  );

  test("every name fits or not, and has its label", () => {
    expect(suite.version).toBe(1);
    expect(suite.cases.length).toBeGreaterThanOrEqual(10);
    for (const c of suite.cases) expect({ fits: domainNameFits(c.input), label: domainLabel(c.input) }, c.id).toEqual(c.expected);
  });

  test("every joined domain has its tint, whatever the order", () => {
    for (const c of suite.tints)
      expect(
        c.joined.map((id) => domainTint(id, c.joined)),
        c.id,
      ).toEqual(c.expected);
  });
});
