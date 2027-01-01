import { create } from "zustand";

/** The pictures read so far, as data addresses; null for one that could not be. The id is a picture's hash: the same in every domain, never another picture. */
export const usePictures = create<Readonly<Record<string, string | null>>>()(() => ({}));
const asked = new Set<string>();

/** Reads a picture once. One that could not be read is asked for again with the next that needs it. */
export async function readPicture(icon: string, read: () => Promise<{ readonly png: string }>): Promise<void> {
  if (usePictures.getState()[icon] || asked.has(icon)) return;
  asked.add(icon);
  const url = await read().then(
    ({ png }) => `data:image/png;base64,${png}`,
    () => null,
  );
  asked.delete(icon);
  usePictures.setState({ [icon]: url });
}
