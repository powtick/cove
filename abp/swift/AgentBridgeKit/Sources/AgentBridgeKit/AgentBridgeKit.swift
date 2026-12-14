/// Agent Bridge Protocol client kit.
///
/// - The wire types (`Session`, `Item`, `Event`, `Command`, …) are generated from the JSON Schema
///   in `schema/` by `bun run codegen`.
/// - ``ClientEngine`` is the client sync engine: a state machine with no I/O that turns bytes from
///   the bridge into session snapshots, and requests into bytes. It passes the language-neutral
///   cases in `spec/client-cases/`.
/// - The frames (``Frame``, ``FrameDecoder``), JSON-RPC (``RPCMessage``) and the reducer
///   (``SessionSnapshot/applying(_:)``) are available on their own.
public enum AgentBridgeKit {
    /// Protocol version this package speaks.
    public static let protocolVersion = "draft"
}
