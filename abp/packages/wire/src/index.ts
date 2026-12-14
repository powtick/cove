/**
 * Wire format of the Agent Bridge Protocol, without any I/O.
 *
 * - Frames: the 8-byte binary frame header and an incremental decoder that
 *   turns a byte stream into frames.
 * - JSON-RPC 2.0: message types, strict parsing and encoding.
 *
 * The caller owns the transport: it pushes received bytes into a
 * {@link FrameDecoder} and writes the bytes returned by {@link encodeFrame}.
 */

export * from "./frame.js";
export * from "./jsonrpc.js";
