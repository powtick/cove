import AgentBridgeKit
import Foundation

/// A terminal a page shows as text.
struct TerminalReading {
    let id = UUID()
    let texts: AsyncStream<String>.Continuation
    /// The terminal wrote something since the last picture.
    var stale = true
    /// The attach that is due or on its way. Once answered, it voids the channel of the one before.
    var attach: Task<Void, Never>?
}

extension DomainClient {
    /// Output comes in bursts: the text follows at most this often.
    private static let terminalRedrawMs = 1_000

    /// Gives `show` a terminal's text, now and as it changes, until the calling task is cancelled. Its node draws the
    /// text for every attach (``TerminalPicture``); output after that only tells that it is time to attach again.
    public func readTerminal(_ session: String, show: @MainActor @Sendable (String) -> Void) async {
        let (texts, continuation) = AsyncStream.makeStream(of: String.self, bufferingPolicy: .bufferingNewest(1))
        let reading = TerminalReading(texts: continuation)
        terminals[session]?.texts.finish()
        terminals[session] = reading
        attachTerminal(session)
        for await text in texts { await show(text) }
        guard terminals[session]?.id == reading.id else { return }
        terminals[session] = nil
        _ = try? await callABPVoid(.terminalDetach(TerminalDetachParams(session: session)))
    }

    /// Types a line into a terminal that is being read: the text, then Return as a write of its own, because a prompt
    /// may take one write with both for a paste. Control characters in the text would press keys and are left out.
    public func typeLine(_ line: String, into session: String) async throws {
        // An attach on its way would void the channel; one scheduled after it waits for `terminalRedrawMs`.
        await terminals[session]?.attach?.value
        let text = String(
            String.UnicodeScalarView(line.unicodeScalars.filter { $0.properties.generalCategory != .control }))
        for bytes in [text.trimmingCharacters(in: .whitespaces), "\r"] {
            guard engine.phase == .ready, let output = engine.terminalInput(session: session, bytes: Data(bytes.utf8))
            else { throw CoveCallError.notConnected }
            await processEngineOutputs(output)
        }
    }

    /// The terminal stream is not resumed: a new connection attaches again.
    func reattachTerminals() {
        for session in terminals.keys {
            terminals[session]?.stale = true
            attachTerminal(session)
        }
    }

    func receiveTerminal(channel: UInt16, bytes: Data) {
        guard let session = terminals.keys.first(where: { engine.abp.terminalChannel(session: $0) == channel }) else {
            return
        }
        if TerminalPicture.opens(bytes) {
            terminals[session]?.stale = false
            terminals[session]?.texts.yield(TerminalPicture.text(bytes))
        } else {
            terminals[session]?.stale = true
            attachTerminal(session, afterMs: Self.terminalRedrawMs)
        }
    }

    private func attachTerminal(_ session: String, afterMs delay: Int = 0) {
        guard let reading = terminals[session], reading.attach == nil else { return }
        terminals[session]?.attach = Task {
            if delay > 0 { try? await sleepMs(delay) }
            guard terminals[session]?.id == reading.id else { return }
            var attached = false
            if terminals[session]?.stale == true {
                let params = TerminalAttachParams(session: session)
                let info: TerminalInfo? = try? await callABP(.terminalAttach(params))
                attached = info != nil
            }
            guard terminals[session]?.id == reading.id else { return }
            terminals[session]?.attach = nil
            // Without an answer the terminal has ended, or the next connection attaches.
            if attached, terminals[session]?.stale == true {
                attachTerminal(session, afterMs: Self.terminalRedrawMs)
            }
        }
    }
}
