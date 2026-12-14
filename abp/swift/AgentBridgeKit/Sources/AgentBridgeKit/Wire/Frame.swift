import Foundation

/// What a frame carries.
///
/// A receiver skips frames of a kind it does not know, so any value decodes.
public struct FrameKind: RawRepresentable, Hashable, Sendable, CustomStringConvertible {
    public var rawValue: UInt8

    public init(rawValue: UInt8) {
        self.rawValue = rawValue
    }

    /// One JSON-RPC 2.0 message, UTF-8 JSON.
    public static let rpc = FrameKind(rawValue: 1)
    /// Terminal plane: bytes the terminal program wrote (bridge to client).
    public static let terminalOutput = FrameKind(rawValue: 2)
    /// Terminal plane: bytes to write to the terminal program (client to bridge).
    public static let terminalInput = FrameKind(rawValue: 3)

    public var description: String { String(rawValue) }
}

/// A binary frame: an 8-byte header and the payload.
///
/// ```text
/// offset  size  field
/// 0       1     version   (1)
/// 1       1     kind      (1 = JSON-RPC, 2 = terminal output, 3 = terminal input)
/// 2       2     channel   big-endian; the terminal channel, 0 for JSON-RPC frames
/// 4       4     length    big-endian payload length in bytes
/// ```
public struct Frame: Hashable, Sendable {
    /// Header length in bytes.
    public static let headerLength = 8
    /// Header version written and read by this package.
    public static let version: UInt8 = 1
    /// Default largest payload accepted (16 MiB).
    public static let defaultMaxPayload = 16 * 1024 * 1024

    /// What the payload carries.
    public var kind: FrameKind
    /// The terminal channel for terminal frames, 0 otherwise.
    public var channel: UInt16
    /// The payload.
    public var payload: Data

    public init(kind: FrameKind, channel: UInt16 = 0, payload: Data) {
        self.kind = kind
        self.channel = channel
        self.payload = payload
    }

    /// The frame as bytes. A payload longer than 2^32 - 1 bytes is a programming error.
    public var encoded: Data {
        precondition(payload.count <= Int(UInt32.max), "frame payload longer than 2^32 - 1 bytes")
        let length = UInt32(payload.count)
        var out = Data(capacity: Frame.headerLength + payload.count)
        out.append(contentsOf: [
            Frame.version, kind.rawValue, UInt8(channel >> 8), UInt8(channel & 0xff),
            UInt8(length >> 24), UInt8((length >> 16) & 0xff), UInt8((length >> 8) & 0xff), UInt8(length & 0xff),
        ])
        out.append(payload)
        return out
    }
}

/// A broken frame stream. Both are fatal: the stream cannot be resynchronized, and the
/// connection is closed.
public enum FrameError: Error, Hashable, Sendable, CustomStringConvertible {
    /// A header with a version this package does not read.
    case unsupportedVersion(UInt8)
    /// A payload longer than the limit.
    case tooLarge(length: Int, max: Int)

    public var description: String {
        switch self {
        case .unsupportedVersion(let version): return "unsupported frame version \(version)"
        case .tooLarge(let length, let max): return "frame payload of \(length) bytes exceeds the limit of \(max)"
        }
    }
}

/// Incremental frame decoder: push received bytes, get back every frame they complete.
///
/// Frame boundaries need not match the transport's messages; bytes may arrive one at a time.
public struct FrameDecoder: Sendable {
    /// Largest payload accepted, in bytes.
    public let maxPayload: Int
    private var buffer: [UInt8] = []
    /// Index of the first unread byte.
    private var start = 0
    private var failure: FrameError?

    /// A decoder that refuses payloads longer than `maxPayload` bytes.
    public init(maxPayload: Int = Frame.defaultMaxPayload) {
        self.maxPayload = maxPayload
    }

    /// Bytes received but not yet returned as frames.
    public var buffered: Int { buffer.count - start }

    /// Appends received bytes and returns every frame they complete, and the error that broke
    /// the stream, if any. After an error the buffer is dropped and every call returns the same
    /// error.
    public mutating func push<Bytes: Sequence<UInt8>>(_ bytes: Bytes) -> (frames: [Frame], error: FrameError?) {
        if let failure { return ([], failure) }
        buffer.append(contentsOf: bytes)
        var frames: [Frame] = []
        while buffered >= Frame.headerLength {
            let version = buffer[start]
            guard version == Frame.version else { return fail(frames, .unsupportedVersion(version)) }
            let length =
                Int(buffer[start + 4]) << 24 | Int(buffer[start + 5]) << 16 | Int(buffer[start + 6]) << 8
                | Int(buffer[start + 7])
            guard length <= maxPayload else { return fail(frames, .tooLarge(length: length, max: maxPayload)) }
            guard buffered >= Frame.headerLength + length else { break }
            let payloadStart = start + Frame.headerLength
            frames.append(
                Frame(
                    kind: FrameKind(rawValue: buffer[start + 1]),
                    channel: UInt16(buffer[start + 2]) << 8 | UInt16(buffer[start + 3]),
                    payload: Data(buffer[payloadStart..<payloadStart + length])
                )
            )
            start = payloadStart + length
        }
        if start == buffer.count {
            buffer.removeAll(keepingCapacity: true)
            start = 0
        } else if start >= 4096, start * 2 >= buffer.count {
            buffer.removeFirst(start)
            start = 0
        }
        return (frames, nil)
    }

    private mutating func fail(_ frames: [Frame], _ error: FrameError) -> (frames: [Frame], error: FrameError?) {
        failure = error
        buffer = []
        start = 0
        return (frames, error)
    }
}
