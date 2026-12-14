// herdr-core's framed connection (herdr-core `schema/README.md`): every frame is
// `[channel u32 LE][kind u8][len u32 LE][payload]`, payload at most 16 MiB. Pure codec; the stream lives
// in `connection.ts`.

export const HC_FRAME_HEADER_BYTES = 9;
/** The protocol's own limit on one frame's payload. */
export const HC_FRAME_MAX_PAYLOAD = 16 * 1024 * 1024;

export const HC_FRAME_KIND = {
  data: 0,
  credit: 1,
  close: 2,
  resize: 3,
  focus: 4,
  facts: 5,
  automaticInput: 6,
  sizeControl: 7,
} as const;

export interface HcFrame {
  readonly channel: number;
  readonly kind: number;
  readonly payload: Uint8Array;
}

/** Encodes one frame. */
export function encodeHcFrame(channel: number, kind: number, payload: Uint8Array): Uint8Array {
  const frame = new Uint8Array(HC_FRAME_HEADER_BYTES + payload.length);
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  view.setUint32(0, channel, true);
  view.setUint8(4, kind);
  view.setUint32(5, payload.length, true);
  frame.set(payload, HC_FRAME_HEADER_BYTES);
  return frame;
}

/**
 * Decodes the frame at the start of `buffer`; the payload and the rest are views into it. Returns undefined
 * when more bytes are needed, and an error frame whose payload exceeds the protocol limit.
 */
export function decodeHcFrame(buffer: Uint8Array): { readonly frame: HcFrame; readonly rest: Uint8Array } | { readonly error: string; readonly rest: Uint8Array } | undefined {
  if (buffer.length < HC_FRAME_HEADER_BYTES) return undefined;
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const channel = view.getUint32(0, true);
  const kind = view.getUint8(4);
  const length = view.getUint32(5, true);
  if (length > HC_FRAME_MAX_PAYLOAD) {
    return { error: `frame payload of ${length} bytes exceeds ${HC_FRAME_MAX_PAYLOAD}`, rest: new Uint8Array() };
  }
  if (buffer.length < HC_FRAME_HEADER_BYTES + length) return undefined;
  const end = HC_FRAME_HEADER_BYTES + length;
  return {
    frame: { channel, kind, payload: buffer.subarray(HC_FRAME_HEADER_BYTES, end) },
    rest: buffer.subarray(end),
  };
}

/** A frame carrying a u16 little-endian width and height (RESIZE and SIZE_CONTROL payloads). */
export function decodeSize(payload: Uint8Array): { readonly cols: number; readonly rows: number } | undefined {
  if (payload.length < 4) return undefined;
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  return { cols: view.getUint16(0, true), rows: view.getUint16(2, true) };
}

/** The payload of a RESIZE frame. */
export function encodeSize(cols: number, rows: number): Uint8Array {
  const payload = new Uint8Array(4);
  const view = new DataView(payload.buffer);
  view.setUint16(0, cols, true);
  view.setUint16(2, rows, true);
  return payload;
}

/** A CREDIT frame's payload: bytes the receiver consumed. */
export function encodeCredit(bytes: number): Uint8Array {
  const payload = new Uint8Array(4);
  new DataView(payload.buffer).setUint32(0, bytes, true);
  return payload;
}
