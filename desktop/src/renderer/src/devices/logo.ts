// Changing a domain's logo (modules §4): the picked picture is cut to a centred square and sent small; the circle is
// only drawn, so the same picture serves every size.

import { recordWriteFailure } from "../data/actions";
import { setDomainLogoOnHub } from "../data/device-web";
import { CoveError } from "../data/link";
import { live } from "../data/live";
import { recordAction, useStore } from "../store";

/** The picture's side in pixels: the largest circle (44 points) at three times, with room to spare. */
const SIDE = 256;

async function squarePicture(file: Blob): Promise<Blob> {
  const picture = await createImageBitmap(file);
  try {
    const canvas = new OffscreenCanvas(SIDE, SIDE);
    const draw = canvas.getContext("2d");
    if (!draw) throw new CoveError("picture_unreadable");
    draw.imageSmoothingQuality = "high";
    const side = Math.min(picture.width, picture.height);
    draw.drawImage(picture, (picture.width - side) / 2, (picture.height - side) / 2, side, side, 0, 0, SIDE, SIDE);
    return await canvas.convertToBlob({ type: "image/png" });
  } finally {
    picture.close();
  }
}

/** Gives the domain the picked picture as its logo; null takes its logo away. */
export async function changeLogo(domain: string, file: Blob | null): Promise<void> {
  const picture = file && (await squarePicture(file).catch(() => undefined));
  if (picture === undefined) {
    recordWriteFailure(`domain:${domain}`, { hubId: domain, op: "_cove/domain/set_logo", error: new CoveError("picture_unreadable") });
    return;
  }
  recordAction({ action: "domain/set_logo", domain });
  if (live) {
    await setDomainLogoOnHub(domain, picture);
    return;
  }
  const { snap } = useStore.getState();
  const changed = ({ logo: _old, ...d }: (typeof snap.domains)[number]) => (picture ? { ...d, logo: URL.createObjectURL(picture) } : d);
  useStore.setState({ snap: { ...snap, domains: snap.domains.map((d) => (d.id === domain ? changed(d) : d)) } });
}
