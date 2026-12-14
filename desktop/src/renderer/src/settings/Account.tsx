import { SHARED_CONSTANTS } from "@cove/backend/ops";
import { ImagePlus, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { useStore as useZustand } from "zustand";
import { runDetached } from "../../../shared/detached";
import { NO_HUB } from "../data/hub";
import { CoveError } from "../data/link";
import { live } from "../data/live";
import { operationError } from "../data/messages";
import { useT } from "../i18n";
import { isMultiDomain } from "../shared";
import { useStore } from "../store";
import { Avatar, usePhotoUrl, useProfile } from "../ui/Avatar";
import { DropMenu, MenuItem } from "../ui/ContextMenu";
import { Button } from "../ui/Form";
import { cropAvatar } from "./avatar";
import { NameButton, RenameField, SettingsHeader, SettingsRow, SettingsSection } from "./SettingsParts";

type ProfileChange = { name: string } | { photo: File | null };

function saveSample(domain: string | null, change: ProfileChange) {
  const { updateProfile } = useStore.getState();
  if ("name" in change) return updateProfile(change);
  if (!change.photo) return updateProfile({ photo: null });
  const reader = new FileReader();
  reader.onload = () => {
    if (typeof reader.result === "string" && useStore.getState().domain === domain) updateProfile({ photo: reader.result });
  };
  reader.readAsDataURL(change.photo);
}

/** Switching domains drops the editor and the preview; an outstanding save stays on its original hub. */
export function AccountPage() {
  const domain = useStore((s) => s.domain);
  return <AccountForm key={domain} domain={domain} />;
}

function AccountForm({ domain }: { domain: string | null }) {
  const t = useT();
  const profile = useProfile();
  const domainName = useStore((s) => (isMultiDomain(s.snap) ? s.snap.domains.find((d) => d.id === domain)?.name : undefined));
  const entry = useZustand(live?.store ?? NO_HUB, (s) => (domain ? s.domains[domain] : undefined));
  const account = entry?.data.account;
  const controller = domain ? live?.profile(domain) : undefined;
  const disabled = !!live && (!entry?.ready || !account);
  const [renaming, setRenaming] = useState(false);
  const [savingName, setSavingName] = useState(false);
  const [pending, setPending] = useState<File | null>();
  const preview = usePhotoUrl(pending ?? undefined);
  const [failure, setFailure] = useState<string>();
  const picker = useRef<HTMLInputElement>(null);

  const save = async (change: ProfileChange) => {
    if (!live) return saveSample(domain, change);
    if (!domain || !controller || !account || disabled) return;
    setFailure(undefined);
    try {
      if ("name" in change) {
        setSavingName(true);
        await controller.save(change);
      } else {
        setPending(change.photo);
        const edge = entry.hello?.constants?.photo_max_long_edge_px ?? SHARED_CONSTANTS.photo_max_long_edge_px;
        const photo = change.photo && (await cropAvatar(change.photo, edge, account.avatar_max_bytes));
        if (live.profile(domain) === controller) await controller.save({ photo });
      }
    } catch (error) {
      setFailure(error instanceof CoveError ? error.name : "internal");
    } finally {
      if ("name" in change) setSavingName(false);
      else setPending(undefined);
    }
  };
  const problem = failure ?? entry?.profileError;
  return (
    <>
      <SettingsHeader title={t("settings.groups.account")} />
      <div className="flex justify-center py-2">
        <DropMenu
          label={t("account.avatar")}
          disabled={disabled || pending !== undefined}
          className="rounded-pill"
          trigger={<Avatar profile={preview ? { ...profile, photo: preview } : profile} size="avatar-lg" />}
          menu={
            <>
              <MenuItem icon={ImagePlus} onClick={() => picker.current?.click()}>
                {t("account.choosePicture")}
              </MenuItem>
              {(live ? account?.profile.avatar : profile.photo) && (
                <MenuItem icon={Trash2} onClick={() => runDetached("profile.remove", save({ photo: null }))}>
                  {t("account.removePicture")}
                </MenuItem>
              )}
            </>
          }
        />
        <input
          ref={picker}
          type="file"
          accept="image/*"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) runDetached("profile.photo", save({ photo: file }));
            e.target.value = "";
          }}
        />
      </div>
      <SettingsSection {...(domainName ? { title: domainName } : {})}>
        <SettingsRow label={t("account.name")}>
          {renaming && !disabled ? (
            <RenameField
              initial={profile.name}
              label={t("account.name")}
              onDone={(name) => {
                setRenaming(false);
                runDetached("profile.name", save({ name }));
              }}
              onCancel={() => setRenaming(false)}
            />
          ) : (
            <NameButton text={profile.name} disabled={disabled || savingName} onClick={() => setRenaming(true)} />
          )}
        </SettingsRow>
      </SettingsSection>
      {problem && (
        <div role="status" className="flex items-center gap-1 px-1 text-base text-text2">
          {problem === "attachment_too_large" ? t("attach.tooBig") : operationError(t, problem)}
          {entry?.profileError && (
            <Button
              disabled={!entry.ready}
              onClick={() => {
                setFailure(undefined);
                controller?.refresh();
              }}
            >
              {t("devices.retry")}
            </Button>
          )}
        </div>
      )}
    </>
  );
}
