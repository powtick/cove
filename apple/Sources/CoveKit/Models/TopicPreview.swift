import Foundation

/// The two lines below a topic name come from its main conversation alone (design/topics.md §8).
public struct TopicPreview: Equatable, Sendable {
    public enum Ink: Sendable { case ordinary, waiting, error }

    public let text: String
    public let ink: Ink
    public let date: Date?

    public init(main: SessionListEntry?, inbox: [InboxItem], title: (ScopedSessionID) -> String?) {
        guard let main else {
            (text, ink, date) = ("", .ordinary, nil)
            return
        }
        let running = main.dotState == .running
        let turn = main.lastTurn
        date = running ? nil : TimeFormatter.parseISO8601(turn?.endedAt?.rawValue ?? main.lastActivityAt)
        if main.dotState == .waiting || main.dotState == .error,
            let item = inbox.filter({ item in
                item.session == main.id && item.kind == (main.dotState == .waiting ? .pending : .error)
            }).max(by: { SessionStatusRules.compareTimestamps($0.at, $1.at) < 0 })
        {
            text = item.text
            ink = item.kind == .pending ? .waiting : .error
            return
        }
        ink = .ordinary
        let reply = Self.prose(turn?.reply)
        if !reply.isEmpty {
            text = reply
            return
        }
        let prompt = turn?.prompt?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let working = NSLocalizedString("Running", comment: "Topic preview")
        if prompt.hasPrefix("<cove ") {
            // The summary may end halfway through an envelope. Never quote its payload.
            let prefix = "<cove from=\""
            let source = prompt.dropFirst(prefix.count)
            guard prompt.hasPrefix(prefix), let end = source.firstIndex(of: "\""),
                let sender = title(ScopedSessionID(domainID: main.id.domainID, sessionID: String(source[..<end]))),
                !sender.isEmpty
            else {
                text = working
                return
            }
            text = String(format: NSLocalizedString("Received a message from “%@”", comment: "Topic preview"), sender)
        } else {
            let words = Self.prose(prompt)
            text =
                words.isEmpty
                ? (running ? working : "")
                : String(format: NSLocalizedString("You: %@", comment: "Topic preview"), words)
        }
    }

    /// Preserve inline words, including link labels and inline code, and join successive paragraphs.
    private static func prose(_ source: String?) -> String {
        guard let source, !source.isEmpty else { return "" }
        #if canImport(Darwin)
            let markdown = MarkdownOutline.displaySource(source, streaming: true, filesEnabled: false)
            guard let parsed = try? AttributedString(markdown: markdown) else { return "" }
            var result = ""
            var block: Int?
            for run in parsed.runs {
                let intents = run.presentationIntent?.components ?? []
                if intents.contains(where: {
                    switch $0.kind {
                    case .codeBlock, .tableCell: true
                    default: false
                    }
                }) {
                    continue
                }
                let inline = run.inlinePresentationIntent ?? []
                if !inline.isDisjoint(with: [.inlineHTML, .blockHTML]) || run.imageURL != nil { continue }
                if block != intents.first?.identity || !inline.isDisjoint(with: [.softBreak, .lineBreak]) {
                    result.append(" ")
                    block = intents.first?.identity
                }
                result += parsed.characters[run.range]
            }
            return result.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        #else
            return source.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        #endif
    }
}
