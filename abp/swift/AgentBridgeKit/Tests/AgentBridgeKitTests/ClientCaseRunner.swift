import AgentBridgeKit
import Foundation

/// Runs a client case from `spec/client-cases/` against ``ClientEngine``, as `runClientCase` in
/// `@agent-bridge/conformance` runs it against the TypeScript engine: bytes in, outputs, final
/// snapshots and terminal channels out. An empty list of mismatches means the case passed.
struct ClientCaseRunner {
    struct Mismatch: CustomStringConvertible {
        let what: String
        let expected: JSONValue?
        let actual: JSONValue?

        var description: String {
            "\(what): expected \(expected.map(\.description) ?? "nothing"), got \(actual.map(\.description) ?? "nothing")"
        }
    }

    enum CaseError: Error, CustomStringConvertible {
        case malformed(String)
        var description: String {
            switch self {
            case .malformed(let message): return message
            }
        }
    }

    /// Runs a case; throws when the case file itself is malformed.
    static func run(_ testCase: JSONValue) throws -> [Mismatch] {
        let config = testCase["config"]
        var configuration = ClientConfiguration()
        if let timeout = config?["request_timeout_ms"]?.intValue { configuration.requestTimeoutMs = timeout }
        if let max = config?["max_frame_payload"]?.intValue { configuration.maxFramePayload = max }
        if let capabilities = config?["capabilities"] { configuration.capabilities = try capabilities.decode(as: Capabilities.self) }
        var engine = ClientEngine(configuration: configuration)
        var mismatches: [Mismatch] = []
        var over = Set<String>()
        for (index, step) in (testCase["steps"]?.arrayValue ?? []).enumerated() {
            guard let kind = step["do"]?.stringValue else { throw CaseError.malformed("step \(index) has no `do`") }
            var outputs: [ClientOutput] = []
            switch kind {
            case "command":
                guard let command = step["command"] else { throw CaseError.malformed("step \(index) has no command") }
                outputs = engine.command(try command.decode(as: Command.self))
            case "request":
                guard let method = step["method"]?.stringValue else { throw CaseError.malformed("step \(index) has no method") }
                outputs = engine.request(method: method, params: step["params"] ?? .object([:]))
            case "receive":
                var bytes = Data()
                for frame in step["frames"]?.arrayValue ?? [] { bytes.append(try encodeFrame(frame)) }
                let size = step["chunk"]?.intValue ?? max(bytes.count, 1)
                var at = 0
                while at < bytes.count {
                    let end = min(at + size, bytes.count)
                    outputs += engine.receive(bytes.subdata(in: at..<end))
                    at = end
                }
            case "receive_hex":
                outputs = engine.receive(Data(hex: step["hex"]?.stringValue ?? ""))
            case "tick":
                guard let now = step["now_ms"]?.intValue else { throw CaseError.malformed("step \(index) has no now_ms") }
                outputs = engine.tick(nowMs: now)
            case "terminal_input":
                guard let channel = step["channel"]?.intValue.flatMap(UInt16.init(exactly:)) else {
                    throw CaseError.malformed("step \(index) has no channel")
                }
                outputs = engine.terminalInput(channel: channel, bytes: Data((step["text"]?.stringValue ?? "").utf8))
            default:
                throw CaseError.malformed("step \(index): unknown step \(kind)")
            }
            let actual = try outputs.map(outputJSON)
            let expected = step["expect"]?.arrayValue ?? []
            for i in 0..<max(actual.count, expected.count) {
                let a = i < actual.count ? actual[i] : nil
                let e = i < expected.count ? expected[i] : nil
                if a != e { mismatches.append(Mismatch(what: "step \(index) (\(kind)) output \(i)", expected: e, actual: a)) }
            }
            mismatches += invariants(engine, step: index, over: &over)
        }
        for (id, expected) in testCase["sessions"]?.objectValue ?? [:] {
            let actual = try engine.session(id).map { try JSONValue(encoding: $0) } ?? .null
            if actual != expected { mismatches.append(Mismatch(what: "session \(id)", expected: expected, actual: actual)) }
        }
        for (id, expected) in testCase["terminals"]?.objectValue ?? [:] {
            let actual = engine.terminalChannel(session: id).map { JSONValue.number(Double($0)) } ?? .null
            if actual != expected { mismatches.append(Mismatch(what: "terminal \(id)", expected: expected, actual: actual)) }
        }
        return mismatches
    }

    /// Encodes a spelled-out frame `{ kind, channel, json | text | hex }`.
    static func encodeFrame(_ frame: JSONValue) throws -> Data {
        guard let kind = frame["kind"]?.intValue.flatMap(UInt8.init(exactly:)) else { throw CaseError.malformed("a frame without kind") }
        let channel = frame["channel"]?.intValue.flatMap(UInt16.init(exactly:)) ?? 0
        let payload: Data
        if let json = frame["json"] {
            payload = try json.serialized()
        } else if let text = frame["text"]?.stringValue {
            payload = Data(text.utf8)
        } else {
            payload = Data(hex: frame["hex"]?.stringValue ?? "")
        }
        return Frame(kind: FrameKind(rawValue: kind), channel: channel, payload: payload).encoded
    }

    /// Spells out the frames in a byte string.
    static func framesJSON(_ bytes: Data) -> JSONValue {
        var decoder = FrameDecoder()
        return .array(
            decoder.push(bytes).frames.map { frame in
                var out: JSONObject = ["kind": .number(Double(frame.kind.rawValue)), "channel": .number(Double(frame.channel))]
                let text = String(data: frame.payload, encoding: .utf8)
                if frame.kind == .rpc, let text, let json = try? JSONValue(parsing: Data(text.utf8)) {
                    out["json"] = json
                } else if let text {
                    out["text"] = .string(text)
                } else {
                    out["hex"] = .string(frame.payload.hex)
                }
                return .object(out)
            }
        )
    }

    /// The JSON form of an output, as in the case files. Free-text diagnostics are left out.
    static func outputJSON(_ output: ClientOutput) throws -> JSONValue {
        switch output {
        case .send(let bytes, let request):
            var out: JSONObject = ["type": "send", "frames": framesJSON(bytes)]
            if let request { out["request"] = request.json }
            return .object(out)
        case .response(let request, .success(let result)):
            return ["type": "response", "request": request.json, "result": result]
        case .response(let request, .failure(let error)):
            return ["type": "response", "request": request.json, "error": try JSONValue(encoding: error)]
        case .timedOut(let request):
            return ["type": "timed_out", "request": request.json]
        case .inputClosed(let session, let input):
            return ["type": "input_closed", "session": .string(session), "input": try JSONValue(encoding: input)]
        case .sessionChanged(let session):
            return ["type": "session_changed", "session": .string(session)]
        case .resync(let session, let reason, let after):
            var out: JSONObject = ["type": "resync", "session": .string(session), "reason": .string(reason.rawValue)]
            if let after { out["after"] = try JSONValue(encoding: after) }
            return .object(out)
        case .synced(let session):
            return ["type": "synced", "session": .string(session)]
        case .status(let session):
            return ["type": "status", "session": .string(session)]
        case .stream(let session, let item):
            return ["type": "stream", "session": .string(session), "item": .string(item)]
        case .listChanged:
            return ["type": "list_changed"]
        case .listReset:
            return ["type": "list_reset"]
        case .hostChanged(let host):
            return ["type": "host_changed", "host": try JSONValue(encoding: host)]
        case .notification(let method, let params):
            var out: JSONObject = ["type": "notification", "method": .string(method)]
            if let params { out["params"] = params }
            return .object(out)
        case .terminal(let channel, let bytes):
            return ["type": "terminal", "channel": .number(Double(channel)), "text": .string(String(decoding: bytes, as: UTF8.self))]
        case .terminalState(let state):
            return ["type": "terminal_state", "state": try JSONValue(encoding: state)]
        case .inputDropped(let dropped):
            return ["type": "input_dropped", "dropped": try JSONValue(encoding: dropped)]
        case .protocolError:
            return ["type": "protocol_error"]
        case .fatal(.unsupportedVersion(let version)):
            return ["type": "fatal", "error": ["kind": "version", "version": .number(Double(version))]]
        case .fatal(.tooLarge(let length, let max)):
            return ["type": "fatal", "error": ["kind": "too_large", "len": .number(Double(length)), "max": .number(Double(max))]]
        }
    }

    /// The invariants that hold after every step: an input never shows up twice (by id, among
    /// pending inputs and delivered user messages); an interaction that is over never becomes
    /// pending again (`over` holds the ones seen over so far).
    static func invariants(_ engine: ClientEngine, step: Int, over: inout Set<String>) -> [Mismatch] {
        var out: [Mismatch] = []
        for snapshot in engine.sessions {
            var ids = snapshot.inputs.map(\.id)
            for item in snapshot.items {
                switch item.body {
                case .userMessage(let message):
                    if let id = message.inputID { ids.append(id) }
                case .unknown(let body) where body["type"] == "user_message":
                    if let id = body["input_id"]?.stringValue { ids.append(id) }
                default:
                    break
                }
            }
            if Set(ids).count != ids.count {
                out.append(Mismatch(what: "step \(step): invariant 1", expected: nil, actual: .string("an input shows up twice in \(snapshot.session.id)")))
            }
            for interaction in snapshot.interactions {
                let key = "\(snapshot.session.id)\u{0}\(interaction.id)"
                if !interaction.state.isOpen {
                    over.insert(key)
                } else if over.contains(key) {
                    out.append(Mismatch(what: "step \(step): invariant 2", expected: nil, actual: .string("interaction \(interaction.id) is pending again")))
                }
            }
        }
        return out
    }
}
