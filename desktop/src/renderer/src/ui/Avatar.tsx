import { useLayoutEffect, useState } from "react";
import { useStore as useZustand } from "zustand";
import { NO_HUB } from "../data/hub";
import { live } from "../data/live";
import { useT } from "../i18n";
import { avatarColor, initialOf, type Profile } from "../shared";
import { useStore } from "../store";

/** The eight avatar colors (tokens `avatar-1` … `avatar-8`), written out so the styles are generated. */
const COLORS = ["bg-avatar-1", "bg-avatar-2", "bg-avatar-3", "bg-avatar-4", "bg-avatar-5", "bg-avatar-6", "bg-avatar-7", "bg-avatar-8"];

/** Each size and the type its letter takes (components §16). */
const SIZES = {
  avatar: "size-avatar text-small",
  "avatar-sm": "size-avatar-sm text-caption",
  "avatar-lg": "size-avatar-lg text-title",
} as const;

/**
 * Your avatar in a domain (components §16): the photo, or the name's first character in white on the
 * avatar color the name picks. A circle, never a dot on it; what it does is the owner's (the rail's opens
 * settings, the account page's opens a menu), so it is decoration here.
 */
export function Avatar({ profile, size }: { profile: Profile; size: keyof typeof SIZES }) {
  const shape = `${SIZES[size]} shrink-0 rounded-pill`;
  if (profile.photo) return <img data-avatar={size} src={profile.photo} alt="" aria-hidden="true" className={`${shape} object-cover`} />;
  const color = avatarColor(profile.name);
  return (
    <span data-avatar={size} data-color={color} aria-hidden="true" className={`${shape} flex items-center justify-center font-semibold text-avatar-fg select-none ${COLORS[color - 1]}`}>
      {initialOf(profile.name)}
    </span>
  );
}

/** A file URL belongs to this view only. Never render the previous domain's URL, even for one frame. */
export function usePhotoUrl(photo: Blob | undefined) {
  const [current, setCurrent] = useState<{ photo: Blob; url: string }>();
  useLayoutEffect(() => {
    if (!photo) {
      setCurrent(undefined);
      return;
    }
    const url = URL.createObjectURL(photo);
    setCurrent({ photo, url });
    return () => URL.revokeObjectURL(url);
  }, [photo]);
  return current?.photo === photo ? current?.url : undefined;
}

export function useProfile(): Profile {
  const t = useT();
  const domain = useStore((s) => s.domain);
  const sample = useStore((s) => s.snap.domains.find((d) => d.id === domain)?.profile);
  const account = useZustand(live?.store ?? NO_HUB, (s) => (domain ? s.domains[domain]?.data.account : undefined));
  const photo = usePhotoUrl(account?.photo);
  if (account) return { name: account.profile.name, ...(photo && { photo }) };
  return sample ?? { name: t("account.you") };
}
