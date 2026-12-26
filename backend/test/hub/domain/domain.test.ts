import { describe, expect, test } from "bun:test";
import { backupProblem, domainName, initialSettings } from "../../../src/hub/domain/settings.js";
import { type DomainFacts, domainView } from "../../../src/hub/domain/view.js";
import { DomainSchema, SETTING_DEFAULTS } from "../../../src/ops/index.js";

const T = "2026-12-07T03:00:00.000Z";
const settings = initialSettings({ name: "Home", backup_path: "/data/backups", recovery: "random" });
const facts = (over: Partial<DomainFacts> = {}): DomainFacts => ({
  hub_id: "hub1",
  hub_version: "1.0.0",
  install: "direct",
  addrs: ["192.168.1.2:47600"],
  fingerprint: `${"A".repeat(43)}=`,
  name: settings.name.name,
  backup: { value: settings.backup, version: 1 },
  connection: { value: settings.connection, version: 2 },
  automations: { value: settings.automations, version: 1 },
  recovery_method: "random",
  backup_running: false,
  ...over,
});

describe("domainView", () => {
  test("a fresh domain: no backup yet", () => {
    const view = domainView(facts());
    expect(DomainSchema.parse(view)).toEqual(view);
    expect(view.backup).toEqual({ running: false });
    expect(view.settings.connection.version).toBe(2);
    expect(view.update).toEqual({});
  });

  test("a failed backup shows its reason", () => {
    const view = domainView(facts({ last_backup: { state: "failed", started_at: T, finished_at: T, size_bytes: null, error_name: "dir_unwritable" } }));
    expect(view.backup).toEqual({ running: false, last: { at: T, ok: false, error: "dir_unwritable" } });
  });

  test("a backup that runs, with the last one that worked", () => {
    const view = domainView(facts({ backup_running: true, last_backup: { state: "ok", started_at: T, finished_at: T, size_bytes: 1024, error_name: null } }));
    expect(view.backup).toEqual({ running: true, last: { at: T, ok: true, size_bytes: 1024 } });
  });
});

describe("settings", () => {
  test("the first values are the defaults", () => {
    expect(settings.backup).toEqual({ ...SETTING_DEFAULTS.backup, path: "/data/backups" });
    expect(initialSettings({ name: "x", backup_path: "/b", recovery: "passphrase", connection: { attachment_max_bytes: 5 } }).connection.attachment_max_bytes).toBe(5);
  });

  test("the backup directory must be absolute", () => {
    expect(backupProblem(settings.backup, "linux")).toBeUndefined();
    expect(backupProblem({ ...settings.backup, path: "C:\\backups" }, "win32")).toBeUndefined();
    expect(backupProblem({ ...settings.backup, path: "backups" }, "linux")).toEqual({ error: "invalid_settings", field: "path" });
    expect(backupProblem({ ...settings.backup, path: "C:\\backups" }, "linux")).toEqual({ error: "invalid_settings", field: "path" });
  });

  test("a domain name is trimmed and not blank", () => {
    expect(domainName("  Home ")).toEqual({ ok: true, value: "Home" });
    expect(domainName("   ")).toEqual({ ok: false, error: "invalid_params" });
    expect(domainName(" 公司开发测试环境 ")).toEqual({ ok: true, value: "公司开发测试环境" });
    expect(domainName("公司开发测试环境a")).toEqual({ ok: false, error: "name_too_long" });
  });
});
