import { CoveError } from "../data/link";

/** Crop before upload. A hub can set a smaller byte limit than the default photo edge allows. */
export async function cropAvatar(file: File, maxEdge: number, maxBytes: number): Promise<Blob> {
  const source = await createImageBitmap(file);
  try {
    const side = Math.min(source.width, source.height);
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) throw new CoveError("internal");
    let edge = Math.min(side, maxEdge);
    while (edge > 0) {
      canvas.width = canvas.height = edge;
      context.drawImage(source, (source.width - side) / 2, (source.height - side) / 2, side, side, 0, 0, edge, edge);
      const photo = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg"));
      if (!photo) throw new CoveError("internal");
      if (photo.size <= maxBytes) return photo;
      edge = Math.min(edge - 1, Math.floor(edge * Math.sqrt(maxBytes / photo.size)));
    }
    throw new CoveError("attachment_too_large");
  } finally {
    source.close();
  }
}
