import { Check } from "lucide-react";
import { useState } from "react";
import { runDetached } from "../../../shared/detached";
import { updateBackupSettingsOnHub, updateConnectionSettingsOnHub } from "../data/device-web";
import { live } from "../data/live";
import { operationError } from "../data/messages";
import { OpsBanner } from "../detail/OpsBanner";
import { useT } from "../i18n";
import { SettingsSelect } from "../settings/SettingsParts";
import { useSettings } from "../settings/store";
import { shortFingerprint, sizeLimit } from "../shared";
import { Button, ResultDot, Switch } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { MiddleText } from "../ui/MiddleText";
import { useCopied } from "../ui/useCopied";
import { Group, Row } from "./DrawerParts";
import { type Hub, hubsOf, useWhen } from "./model";
import { patchData, useDevices } from "./store";

/*
 * The hub's second layers (modules §4“the hub's second level”): Backups & Recovery Key and Connection & Messages. Only this category's
 * controls, no resources. Out of reach, what needs the hub is natively unavailable, and the last backup
 * is not shown (it may have changed since).
 */

/** Attachment limits in MB, the 500 MB default in the middle. */
const LIMITS = [100, 250, 500, 1024, 2048];
const DAYS = [3, 7, 14, 30];
const WEEKS = [2, 4, 8, 12];

/** The choices with the current value among them, in order. */
const withCurrent = (list: number[], v: number) => (list.includes(v) ? list : [...list, v].sort((a, b) => a - b));

function useHub(domain: string): [Hub | undefined, (patch: (h: Hub) => Hub) => void] {
  const domains = hubsOf(useSettings((s) => s.data));
  const hub = domains[domain];
  return [hub, (patch) => hub && patchData({ domains: { ...domains, [domain]: patch(hub) } })];
}

/** The last backup: when and how large, or a red dot and why it failed (the one place the reason is written). */
function LastBackup({ busy, last }: { busy: boolean; last: Hub["backup"]["last"] }) {
  const t = useT();
  const when = useWhen();
  if (busy) return <span className="text-base text-text2">{t("devices.backingUp")}</span>;
  if (!last) return <span className="text-base text-text3">{t("devices.neverBackedUp")}</span>;
  if (last.result === "ok") return <span className="text-base text-text">{t("devices.backupOk", { when: when(last.at), size: last.size ?? "" })}</span>;
  const reason = last.reason ? (live ? operationError(t, last.reason) : last.reason) : "";
  return (
    <span className="flex min-w-0 items-center gap-tight" data-backup="failed">
      <ResultDot result="failed" />
      <span className="min-w-0 truncate text-base text-err" title={reason}>
        {t("devices.backupFailedReason", { reason })}
      </span>
    </span>
  );
}

/** A path shown as its value; clicking it edits in place (Enter saves, Esc puts it back). */
function PathField({ value, off, onSave }: { value: string; off: boolean; onSave: (v: string) => void }) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  if (off) return <MiddleText text={value} className="font-mono text-code text-text" />;
  if (!editing)
    return (
      <button
        type="button"
        aria-label={t("devices.editLocation")}
        onClick={() => {
          setDraft(value);
          setEditing(true);
        }}
        className="group-value flex h-field max-w-full min-w-0 items-center font-mono text-code text-text outline-none hover:bg-fill focus-visible:inset-ring focus-visible:inset-ring-ring"
      >
        <MiddleText text={value} />
      </button>
    );
  const done = (save: boolean) => {
    setEditing(false);
    if (save && draft.trim() && draft.trim() !== value) onSave(draft.trim());
  };
  return (
    <input
      value={draft}
      aria-label={t("devices.editLocation")}
      spellCheck={false}
      // biome-ignore lint/a11y/noAutofocus: editing starts typing at once
      autoFocus
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === "Escape") {
          e.preventDefault();
          done(e.key === "Enter");
        }
      }}
      onBlur={() => done(true)}
      className="h-field w-full min-w-0 rounded-item bg-fill px-1 font-mono text-code text-text outline-none focus:inset-ring focus:inset-ring-ring"
    />
  );
}

/** Backups & Recovery Key: the last backup and Back up now; automatic backups and how long they are kept; how the recovery key was made. */
export function BackupPage({ domain, out }: { domain: string; out: boolean }) {
  const t = useT();
  const [hub, update] = useHub(domain);
  const backingUp = useDevices((s) => s.backingUp[domain] === true);
  if (!hub) return null;
  const busy = backingUp || hub.backup.running === true;
  const save = (wire: Parameters<typeof updateBackupSettingsOnHub>[1], local: Partial<Hub["backup"]>) => {
    if (live) runDetached("domain.update_settings", updateBackupSettingsOnHub(domain, wire));
    else update((h) => ({ ...h, backup: { ...h.backup, ...local } }));
  };
  return (
    <>
      <OpsBanner opKey={`domain:${domain}`} />
      <Group>
        {!out && <Row label={t("devices.lastBackup")}>{<LastBackup busy={busy} last={hub.backup.last} />}</Row>}
        <Row label={t("devices.backupNowLabel")}>
          <Button disabled={busy || out} onClick={() => useDevices.getState().backup(domain)}>
            {busy ? t("devices.backingUp") : t("devices.backupNow")}
          </Button>
        </Row>
      </Group>
      <Group title={t("devices.autoBackup")}>
        <Row label={t("devices.daily")}>
          <Switch checked={hub.backup.daily} disabled={out} label={t("devices.daily")} onChange={(v) => save({ auto: v }, { daily: v })} />
        </Row>
        <Row label={t("devices.keepDays")}>
          <SettingsSelect
            label={t("devices.keepDays")}
            value={hub.backup.keep_days}
            options={withCurrent(DAYS, hub.backup.keep_days)}
            name={(n) => t("devices.days", { n })}
            disabled={out}
            onChange={(v) => save({ keep_daily: v }, { keep_days: v })}
          />
        </Row>
        <Row label={t("devices.keepWeeks")}>
          <SettingsSelect
            label={t("devices.keepWeeks")}
            value={hub.backup.keep_weeks}
            options={withCurrent(WEEKS, hub.backup.keep_weeks)}
            name={(n) => t("devices.weeks", { n })}
            disabled={out}
            onChange={(v) => save({ keep_weekly: v }, { keep_weeks: v })}
          />
        </Row>
        <Row label={t("devices.location")}>
          <PathField value={hub.backup.location} off={out} onSave={(path) => save({ path }, { location: path })} />
        </Row>
      </Group>
      {hub.recovery && (
        <Group title={t("devices.recoveryKey")}>
          <Row label={t("devices.keyMethod")}>{t(`devices.keyMethods.${hub.recovery}`)}</Row>
        </Group>
      )}
    </>
  );
}

/** The hub's fingerprint, shortened; clicking it copies the whole one, a check shows by it for a moment (states.md §8). */
function Fingerprint({ hex }: { hex: string }) {
  const [copied, copy] = useCopied("copy_fingerprint");
  return (
    <button
      type="button"
      title={hex}
      onClick={() => copy(hex)}
      className="group-value flex h-field items-center gap-tight font-mono text-code text-text outline-none hover:bg-fill focus-visible:inset-ring focus-visible:inset-ring-ring"
    >
      {copied && <Icon icon={Check} />}
      {shortFingerprint(hex)}
    </button>
  );
}

/** Connection & Messages: the addresses, the certificate's fingerprint, how the hub is installed; how large an attachment may be. */
export function ConnectionPage({ domain, out }: { domain: string; out: boolean }) {
  const t = useT();
  const [hub, update] = useHub(domain);
  if (!hub) return null;
  const addrs = hub.addrs && hub.addrs.length > 0 ? hub.addrs : [hub.address];
  return (
    <>
      <OpsBanner opKey={`domain:${domain}`} />
      <Group title={t("devices.connection")}>
        <Row label={t("devices.address")} mono>
          <span className="min-w-0 truncate" title={addrs.join(", ")}>
            {addrs.join(", ")}
          </span>
        </Row>
        <Row label={t("devices.fingerprint")}>
          <Fingerprint hex={hub.fingerprint} />
        </Row>
        <Row label={t("devices.install")}>{t(`devices.runtime.${hub.hub.runtime}`)}</Row>
      </Group>
      <Group title={t("devices.messages")}>
        <Row label={t("devices.attachmentLimit")}>
          <SettingsSelect
            label={t("devices.attachmentLimit")}
            value={hub.attachment_limit}
            options={withCurrent(LIMITS, hub.attachment_limit)}
            name={(mb) => sizeLimit(mb, t)}
            disabled={out}
            onChange={(v) => {
              if (live) runDetached("domain.update_settings", updateConnectionSettingsOnHub(domain, { attachment_max_bytes: v * 1024 * 1024 }));
              else update((h) => ({ ...h, attachment_limit: v }));
            }}
          />
        </Row>
      </Group>
    </>
  );
}
