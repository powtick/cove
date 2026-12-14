# @agent-bridge/wire

Wire format without I/O: the 8-byte frame header (version, kind, channel, length) with `encodeFrame` and the incremental `FrameDecoder`, for which an unknown header version or an oversized payload is fatal; and JSON-RPC 2.0 messages with strict parsing (`parsePacket`, `parseMessage`), constructors (`request`, `notification`, `success`, `failure`) and `encodeMessage`. The caller owns the transport: it pushes received bytes in and writes the returned bytes out. Bad input comes back as a value, never as an exception.
