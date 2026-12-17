import Foundation

/// Settings of a ``ClientEngine``.
public struct ClientConfiguration: Hashable, Sendable {
    /// How long a request may stay unanswered, in milliseconds.
    public var requestTimeoutMs: Int
    /// Largest frame payload accepted, in bytes.
    public var maxFramePayload: Int
    /// Client capabilities sent with `initialize` (see ``ClientEngine/initialize(client:protocolVersions:)``):
    /// `stream.delta@1`, `session.status@1`.
    public var capabilities: Capabilities

    public init(requestTimeoutMs: Int = 30_000, maxFramePayload: Int = Frame.defaultMaxPayload, capabilities: Capabilities = Capabilities()) {
        self.requestTimeoutMs = requestTimeoutMs
        self.maxFramePayload = maxFramePayload
        self.capabilities = capabilities
    }
}

/// Something the caller of a ``ClientEngine`` has to act on.
public enum ClientOutput: Hashable, Sendable {
    /// Write these bytes to the transport. `request` is set when they carry a request.
    case send(Data, request: RequestID?)
    /// A request was answered.
    case response(request: RequestID, outcome: Result<JSONValue, RPCError>)
    /// A request was not answered in time; a late response is ignored.
    case timedOut(request: RequestID)
    /// A session's snapshot changed: read it with ``ClientEngine/session(_:)``.
    case sessionChanged(session: String)
    /// A failed or cancelled input left the pending list without a delivered message.
    case inputClosed(session: String, input: PendingInput)
    /// Subscribe to the session again: after `after` (to replay missed events) or without a cursor
    /// (a new snapshot: the epoch changed, or the bridge reset the session).
    case resync(session: String, reason: ResetReason, after: Cursor?)
    /// A replay finished; live events follow.
    case synced(session: String)
    /// The transient status changed: read it with ``ClientEngine/status(_:)``.
    case status(session: String)
    /// Streamed text of an item changed: read it with ``ClientEngine/streamText(session:item:)``.
    case stream(session: String, item: String)
    /// The session list changed: read it with ``ClientEngine/list``.
    case listChanged
    /// List the sessions again and watch from the new cursor.
    case listReset
    /// An upstream bridge's state or capabilities changed (`hosts/changed`).
    case hostChanged(HostInfo)
    /// An extension notification (`_<ns>/<method>`) from the bridge.
    case notification(method: String, params: JSONValue?)
    /// Terminal output on a channel.
    case terminal(channel: UInt16, bytes: Data)
    /// The size or the controller of an attached terminal changed.
    case terminalState(TerminalState)
    /// Terminal input frames did not reach the terminal; they are never sent again.
    case inputDropped(TerminalInputDropped)
    /// The bridge sent something malformed; the stream is still usable. (Also returned, instead of
    /// a request, for a command that cannot be encoded: one holding a number that is not finite.)
    case protocolError(String)
    /// The byte stream is broken: close the connection.
    case fatal(FrameError)
}

/// Streamed text of an item beyond its stored version (`stream.delta@1`).
public struct StreamedText: Hashable, Sendable {
    /// Which text it extends: `body.text` or `body.output.text`.
    public var field: ItemStream.Field
    /// The text streamed so far.
    public var text: String
}

/// The client sync engine: a state machine with no I/O.
///
/// The caller owns the transport and the clock. Bytes from the bridge go into ``receive(_:)``,
/// requests into ``command(_:)``, the time into ``tick(nowMs:)``; every call returns the outputs to
/// act on. Snapshots are kept with the protocol reducer: the epoch is compared first, then the
/// seq, and an event of another epoch is never a duplicate. There is one way to recover: drop the
/// session's state and take a new snapshot.
///
/// ```swift
/// var engine = ClientEngine(configuration: .init(capabilities: ["stream.delta@1": [:]]))
/// for output in engine.initialize(client: ClientInfo(name: "atrium-ios")) { handle(output) }
/// for output in engine.command(.sessionSubscribe(SubscribeParams(session: id))) { handle(output) }
/// // when bytes arrive:      for output in engine.receive(bytes) { handle(output) }
/// // every second or so:     for output in engine.tick(nowMs: now) { handle(output) }
/// ```
public struct ClientEngine: Sendable {
    /// What the answer to a request does.
    private enum PendingKind: Sendable {
        case initialize, subscribe, unsubscribe, history, turn, list, watch, attach, detach, other
    }

    private struct Pending: Sendable {
        let kind: PendingKind
        /// The session the request names; empty when it names none.
        let session: String
        let deadlineMs: Int
    }

    private struct Stream: Sendable {
        var rev: Int
        var chunk: Int
        var field: ItemStream.Field
        var text: String
    }

    private struct SessionState: Sendable {
        /// The snapshot, kept event by event.
        var draft: SnapshotDraft
        /// Waiting for `session/synced` after a replay.
        var replaying = false
        /// Told to resubscribe; events are ignored until a new snapshot or replay arrives.
        var stale = false
        var status: SessionStatus?
        /// Streamed text by item.
        var streams: [String: Stream] = [:]
    }

    /// A map that keeps the order keys were first added in.
    private struct Ordered<Key: Hashable & Sendable, Value: Sendable>: Sendable {
        private(set) var keys: [Key] = []
        private var values: [Key: Value] = [:]

        subscript(key: Key) -> Value? {
            get { values[key] }
            set {
                if let newValue {
                    if values.updateValue(newValue, forKey: key) == nil { keys.append(key) }
                } else if values.removeValue(forKey: key) != nil {
                    keys.removeAll { $0 == key }
                }
            }
        }

        var orderedValues: [Value] { keys.compactMap { values[$0] } }
        var count: Int { values.count }

        /// Changes the value of `key` in place, so that what it holds is not copied; nil when
        /// there is none. `body` must not touch the engine.
        @discardableResult
        mutating func modify<R>(_ key: Key, _ body: (inout Value) -> R) -> R? {
            guard values[key] != nil else { return nil }
            return body(&values[key]!)
        }
    }

    private static let pendingKinds: [String: PendingKind] = [
        "initialize": .initialize,
        "session/subscribe": .subscribe,
        "session/unsubscribe": .unsubscribe,
        "session/history": .history,
        "session/turn": .turn,
        "sessions/list": .list,
        "sessions/watch": .watch,
        "terminal/attach": .attach,
        "terminal/take_control": .attach,
        "terminal/detach": .detach,
    ]

    private let configuration: ClientConfiguration
    private var frames: FrameDecoder
    private var nowMs = 0
    private var nextID = 1
    private var pending = Ordered<RequestID, Pending>()
    private var states = Ordered<String, SessionState>()
    /// Terminal channel by session, while attached; a client may attach without subscribing.
    private var channels: [String: UInt16] = [:]
    private var listCursor: Cursor?
    private var summaries = Ordered<String, SessionSummary>()
    private var watching = false

    /// The bridge's answer to `initialize`, once received.
    public private(set) var initialized: InitializeResult?

    public init(configuration: ClientConfiguration = ClientConfiguration()) {
        self.configuration = configuration
        frames = FrameDecoder(maxPayload: configuration.maxFramePayload)
    }

    // MARK: State

    /// The snapshot of a subscribed session, kept current.
    public func session(_ id: String) -> SessionSnapshot? {
        states[id]?.draft.snapshot
    }

    /// Restore a snapshot from the same bridge before subscribing after its cursor.
    /// Older requests still receive responses, but cannot change the restored session.
    public mutating func restoreSession(_ snapshot: SessionSnapshot) {
        let id = snapshot.session.id
        for request in pending.keys {
            guard let entry = pending[request], entry.session == id else { continue }
            pending[request] = Pending(kind: .other, session: id, deadlineMs: entry.deadlineMs)
        }
        channels[id] = nil
        states[id] = SessionState(draft: SnapshotDraft(snapshot), stale: true)
    }

    /// True after a fresh snapshot or the matching session/synced at the end of replay.
    public func isSessionSynced(_ id: String) -> Bool {
        guard let state = states[id] else { return false }
        return !state.stale && !state.replaying
    }

    /// All subscribed sessions, in the order they were first subscribed.
    public var sessions: [SessionSnapshot] {
        states.orderedValues.map(\.draft.snapshot)
    }

    /// The latest transient status of a session (`session.status@1`).
    public func status(_ id: String) -> SessionStatus? {
        states[id]?.status
    }

    /// Streamed text of an item beyond its stored version (`stream.delta@1`), if any.
    public func streamText(session: String, item: String) -> StreamedText? {
        guard let stream = states[session]?.streams[item] else { return nil }
        return StreamedText(field: stream.field, text: stream.text)
    }

    /// The session list as listed and pushed (`bridge.sessions@1`), latest activity first.
    public var list: [SessionSummary] {
        summaries.orderedValues.enumerated()
            .sorted { a, b in
                let x = a.element.lastActivityAt.rawValue
                let y = b.element.lastActivityAt.rawValue
                return x != y ? x > y : a.offset < b.offset
            }
            .map(\.element)
    }

    /// The frame channel of a session's terminal plane, if attached: named by the answer to
    /// `session/subscribe { terminal: true }`, `terminal/attach` or `terminal/take_control`; gone
    /// after `terminal/detach`, `session/unsubscribe` or subscribing again without the terminal.
    public func terminalChannel(session: String) -> UInt16? {
        channels[session]
    }

    /// Number of requests waiting for a response.
    public var pendingRequestCount: Int { pending.count }

    // MARK: Inputs

    /// Sends `initialize` with this engine's client capabilities.
    public mutating func initialize(client: ClientInfo, protocolVersions: [String] = [AgentBridgeKit.protocolVersion]) -> [ClientOutput] {
        let capabilities = configuration.capabilities
        let params = InitializeParams(protocolVersions: protocolVersions, client: client, capabilities: capabilities.isEmpty ? nil : capabilities)
        return command(.initialize(params))
    }

    /// Issues a request.
    public mutating func command(_ command: Command) -> [ClientOutput] {
        guard case .object(let object)? = try? JSONValue(encoding: command) else {
            return [.protocolError("the command cannot be encoded")]
        }
        return request(method: command.method, params: object["params"] ?? .object([:]))
    }

    /// Issues a request for any method, extension methods (`_<ns>/<method>`) included.
    public mutating func request(method: String, params: JSONValue = .object([:])) -> [ClientOutput] {
        let id = RequestID.int(nextID)
        nextID += 1
        let session = params["session"]?.stringValue ?? ""
        let kind = ClientEngine.pendingKinds[method] ?? .other
        pending[id] = Pending(kind: kind, session: session, deadlineMs: nowMs + configuration.requestTimeoutMs)
        if kind == .subscribe, states[session] != nil {
            states[session]?.stale = true  // nothing applies until the answer
        }
        let message = RPCMessage.request(id: id, method: method, params: params)
        return [.send(Frame(kind: .rpc, payload: message.encoded).encoded, request: id)]
    }

    /// Sends terminal input on a terminal channel. Terminal input is never sent again after a
    /// reconnect.
    public func terminalInput(channel: UInt16, bytes: Data) -> [ClientOutput] {
        [.send(Frame(kind: .terminalInput, channel: channel, payload: bytes).encoded, request: nil)]
    }

    /// Advances the clock (milliseconds; it never goes back) and expires overdue requests.
    public mutating func tick(nowMs: Int) -> [ClientOutput] {
        self.nowMs = max(self.nowMs, nowMs)
        var out: [ClientOutput] = []
        for key in pending.keys {
            guard let entry = pending[key], entry.deadlineMs <= self.nowMs else { continue }
            pending[key] = nil
            out.append(.timedOut(request: key))
        }
        return out
    }

    /// Handles bytes received from the bridge.
    public mutating func receive<Bytes: Sequence<UInt8>>(_ bytes: Bytes) -> [ClientOutput] {
        var out: [ClientOutput] = []
        let (decoded, error) = frames.push(bytes)
        for frame in decoded {
            switch frame.kind {
            case .rpc:
                let packet: RPCPacket
                do {
                    packet = try RPCPacket(parsing: frame.payload)
                } catch {
                    out.append(.protocolError(error.description))
                    continue
                }
                guard case .single(let message) = packet else {
                    out.append(.protocolError("the bridge sent a batch"))
                    continue
                }
                onMessage(message, &out)
            case .terminalOutput:
                out.append(.terminal(channel: frame.channel, bytes: frame.payload))
            default:
                break  // clients do not receive terminal input; unknown kinds are skipped
            }
        }
        if let error { out.append(.fatal(error)) }
        return out
    }

    // MARK: Messages

    private mutating func onMessage(_ message: RPCMessage, _ out: inout [ClientOutput]) {
        switch message {
        case .response(let id, let outcome):
            onResponse(id: id, outcome: outcome, &out)
        case .notification(let method, let params):
            onNotification(method, params: params, &out)
        case .request(let id, let method, _):
            // The bridge pings; anything else is not a client method.
            let reply: RPCMessage =
                method == "ping"
                ? .response(id: id, outcome: .success(.object([:])))
                : .response(
                    id: id,
                    outcome: .failure(
                        RPCError(code: RPCError.methodNotFound, message: "method \(method) is not supported by this client", data: ["name": "method_not_found"])
                    )
                )
            out.append(.send(Frame(kind: .rpc, payload: reply.encoded).encoded, request: nil))
        }
    }

    private mutating func onNotification(_ method: String, params: JSONValue?, _ out: inout [ClientOutput]) {
        func parse<T: Decodable>(_ type: T.Type) -> T? {
            do {
                return try (params ?? .object([:])).decode(as: type)
            } catch {
                out.append(.protocolError("bad \(method): \(error)"))
                return nil
            }
        }
        switch method {
        case "session/event":
            if let envelope = parse(EventEnvelope.self) { onEvent(envelope, &out) }
        case "session/reset":
            guard let reset = parse(SessionReset.self), let state = states[reset.session], !state.stale else { return }
            states[reset.session]?.stale = true
            out.append(.resync(session: reset.session, reason: reset.reason, after: nil))
        case "session/synced":
            guard let synced = parse(SessionSynced.self), let state = states[synced.session], state.replaying else { return }
            states[synced.session]?.replaying = false
            if synced.cursor != state.draft.cursor {
                states[synced.session]?.stale = true
                out.append(.resync(session: synced.session, reason: .gap, after: nil))
                return
            }
            out.append(.synced(session: synced.session))
        case "session/status":
            guard let status = parse(SessionStatus.self), let state = states[status.session] else { return }
            states[status.session]?.status = state.status.map { $0.merging(status) } ?? status
            out.append(.status(session: status.session))
        case "session/item_stream":
            guard let stream = parse(ItemStream.self) else { return }
            states.modify(stream.session) { state in
                guard !state.stale else { return }
                let item = state.draft.item(stream.item)
                let current = state.streams[stream.item]
                let expected = current.map { $0.rev == stream.rev && $0.field == stream.field ? $0.chunk + 1 : 1 } ?? 1
                guard let item, item.rev == stream.rev, stream.chunk == expected else {
                    // Out of step: drop the streamed text and wait for the stored version.
                    if state.streams.removeValue(forKey: stream.item) != nil {
                        out.append(.stream(session: stream.session, item: stream.item))
                    }
                    return
                }
                let text = (expected > 1 ? current?.text ?? "" : "") + stream.append
                state.streams[stream.item] = Stream(rev: stream.rev, chunk: stream.chunk, field: stream.field, text: text)
                out.append(.stream(session: stream.session, item: stream.item))
            }
        case "sessions/changed":
            guard let changed = parse(SessionsChanged.self), watching else { return }
            guard let cursor = listCursor else {
                watching = false
                out.append(.listReset)
                return
            }
            if changed.cursor.epoch == cursor.epoch, changed.cursor.seq <= cursor.seq { return }  // seen
            guard changed.cursor.epoch == cursor.epoch, changed.cursor.seq == cursor.seq + 1 else {
                watching = false
                out.append(.listReset)
                return
            }
            listCursor = changed.cursor
            for summary in changed.upsert ?? [] { summaries[summary.id] = summary }
            for id in changed.remove ?? [] { summaries[id] = nil }
            out.append(.listChanged)
        case "hosts/changed":
            if let changed = parse(HostsChangedParams.self) { out.append(.hostChanged(changed.host)) }
        case "terminal/state":
            if let state = parse(TerminalState.self) { out.append(.terminalState(state)) }
        case "terminal/input_dropped":
            if let dropped = parse(TerminalInputDropped.self) { out.append(.inputDropped(dropped)) }
        default:
            if ClientEngine.isExtensionMethod(method) {
                out.append(.notification(method: method, params: params))
            }
        }
    }

    /// Matches `/^_[a-z][a-z0-9_]*\/[A-Za-z0-9_./-]+$/`, the wire rule for extension methods (`_<ns>/<method>`).
    private static func isExtensionMethod(_ method: String) -> Bool {
        let bytes = Array(method.utf8)
        guard bytes.count >= 4, bytes[0] == UInt8(ascii: "_") else { return false }
        let isLower: (UInt8) -> Bool = { $0 >= UInt8(ascii: "a") && $0 <= UInt8(ascii: "z") }
        let isUpper: (UInt8) -> Bool = { $0 >= UInt8(ascii: "A") && $0 <= UInt8(ascii: "Z") }
        let isDigit: (UInt8) -> Bool = { $0 >= UInt8(ascii: "0") && $0 <= UInt8(ascii: "9") }
        guard isLower(bytes[1]) else { return false }
        var i = 2
        while i < bytes.count, isLower(bytes[i]) || isDigit(bytes[i]) || bytes[i] == UInt8(ascii: "_") { i += 1 }
        guard i < bytes.count, bytes[i] == UInt8(ascii: "/"), i + 1 < bytes.count else { return false }
        for b in bytes[(i + 1)...] {
            guard isLower(b) || isUpper(b) || isDigit(b) || b == UInt8(ascii: "_") || b == UInt8(ascii: ".") || b == UInt8(ascii: "/") || b == UInt8(ascii: "-")
            else {
                return false
            }
        }
        return true
    }

    private mutating func onResponse(id: RequestID?, outcome: Result<JSONValue, RPCError>, _ out: inout [ClientOutput]) {
        guard let id else {
            switch outcome {
            case .failure(let error): out.append(.protocolError(error.message))
            case .success: out.append(.protocolError("result without id"))
            }
            return
        }
        guard let entry = pending[id] else { return }  // late or unknown
        pending[id] = nil
        switch outcome {
        case .success(let result):
            switch entry.kind {
            case .initialize:
                do {
                    initialized = try result.decode(as: InitializeResult.self)
                } catch {
                    out.append(.protocolError("bad initialize result: \(error)"))
                }
            case .subscribe:
                onSubscribed(entry.session, result: result, &out)
            case .unsubscribe:
                states[entry.session] = nil
                channels[entry.session] = nil
            case .attach:
                do {
                    let info = try result.decode(as: TerminalInfo.self)
                    channels[entry.session] = UInt16(exactly: info.channel)
                } catch {
                    out.append(.protocolError("bad terminal info: \(error)"))
                }
            case .detach:
                channels[entry.session] = nil
            case .history, .turn:
                onPage(entry.kind, entry.session, result: result, &out)
            case .list:
                if let list = try? result.decode(as: SessionsListResult.self) {
                    for summary in list.sessions { summaries[summary.id] = summary }
                    if listCursor == nil { listCursor = list.cursor }
                    out.append(.listChanged)
                }
            case .watch:
                if let watch = try? result.decode(as: SessionsWatchResult.self) {
                    watching = true
                    listCursor = watch.cursor
                    if watch.reset == true { out.append(.listReset) }
                }
            case .other:
                break
            }
        case .failure:
            if entry.kind == .subscribe, states[entry.session] != nil { states[entry.session]?.stale = true }
        }
        out.append(.response(request: id, outcome: outcome))
    }

    private mutating func onSubscribed(_ session: String, result: JSONValue, _ out: inout [ClientOutput]) {
        let value: SubscribeResult
        do {
            value = try result.decode(as: SubscribeResult.self)
        } catch {
            out.append(.protocolError("bad subscribe result: \(error)"))
            return
        }
        switch value {
        case .replay(let replay):
            guard states[session] != nil else {
                out.append(.protocolError("a replay for a session without a snapshot"))
                return
            }
            states[session]?.stale = false
            states[session]?.replaying = true
            channels[session] = replay.terminal.flatMap { UInt16(exactly: $0.channel) }
        case .snapshot(let value):
            guard value.snapshot.session.id == session else {
                out.append(.protocolError("subscribe result is for another session"))
                return
            }
            // The first snapshot after (re)connecting is taken as it is.
            states[session] = SessionState(draft: SnapshotDraft(value.snapshot), status: value.snapshot.status)
            // Subscribing again replaces the terminal channel: the new one, or none.
            channels[session] = value.terminal.flatMap { UInt16(exactly: $0.channel) }
            out.append(.sessionChanged(session: session))
        case .unknown:
            out.append(.protocolError("bad subscribe result: unknown mode"))
        }
    }

    private mutating func onPage(_ kind: PendingKind, _ session: String, result: JSONValue, _ out: inout [ClientOutput]) {
        guard states[session] != nil else { return }
        do {
            // A page merges in one pass; the draft starts again from the merged snapshot.
            if kind == .history {
                let page = try result.decode(as: HistoryResult.self)
                states.modify(session) { $0.draft = SnapshotDraft($0.draft.snapshot.merging(page)) }
            } else {
                let turn = try result.decode(as: TurnResult.self)
                states.modify(session) { $0.draft = SnapshotDraft($0.draft.snapshot.expanding(turn)) }
            }
        } catch {
            out.append(.protocolError(kind == .history ? "bad history page: \(error)" : "bad turn: \(error)"))
            return
        }
        out.append(.sessionChanged(session: session))
    }

    private mutating func onEvent(_ envelope: EventEnvelope, _ out: inout [ClientOutput]) {
        let session = envelope.session
        // In place: the draft's lists are not copied for the event.
        states.modify(session) { state in
            guard !state.stale else { return }  // waiting for a new snapshot
            let closed: PendingInput?
            if case .inputUpdated(let input) = envelope.event, input.state != .delivered, input.isFinal,
                let pending = state.draft.input(input.id), pending.rev < input.rev
            {
                closed = input
            } else {
                closed = nil
            }
            switch state.draft.apply(envelope) {
            case .applied:
                switch envelope.event {
                case .itemAdded(let item), .itemUpdated(let item):
                    if state.streams.removeValue(forKey: item.id) != nil {
                        out.append(.stream(session: session, item: item.id))
                    }
                default:
                    break
                }
                if let closed { out.append(.inputClosed(session: session, input: closed)) }
                out.append(.sessionChanged(session: session))
            case .gap:
                state.stale = true
                // During a replay there is no partial stitching: start over from a snapshot.
                out.append(.resync(session: session, reason: .gap, after: state.replaying ? nil : state.draft.cursor))
            case .epochChanged:
                state.stale = true
                out.append(.resync(session: session, reason: .epochChanged, after: nil))
            case .duplicate:
                return
            }
        }
    }
}
