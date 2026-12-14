import Foundation

/// The terminal features for which the composer already has a native picker.
public enum SessionCommandMenu: String, Identifiable, Sendable {
    case model, mode
    public var id: Self { self }
}

struct SlashInput {
    let name: String
    let args: String?

    init?(_ text: String) {
        guard text.first == "/" else { return nil }
        let word = text.dropFirst().prefix { !$0.isWhitespace }
        guard !word.isEmpty else { return nil }
        name = String(word)
        let rest = text[word.endIndex...].trimmingCharacters(in: .whitespacesAndNewlines)
        args = rest.isEmpty ? nil : rest
    }
}

extension SessionDetailModel {
    public var matchingCommands: [SessionSlashCommand] {
        guard draftText.first == "/", !draftText.contains(where: \.isWhitespace), commandNotice == nil else {
            return []
        }
        let prefix = draftText.dropFirst().lowercased()
        return header.slashCommands.filter { $0.name.lowercased().hasPrefix(prefix) }
    }

    public func selectCommand(_ command: SessionSlashCommand) {
        if command.interactive {
            draftText = "/\(command.name)"
            openCommand(command.name, remaining: nil)
        } else {
            draftText = "/\(command.name) "
        }
    }

    @discardableResult
    func handleInteractiveCommand(_ input: SlashInput) -> Bool {
        guard header.slashCommands.contains(where: { $0.interactive && $0.name == input.name }) else { return false }
        openCommand(input.name, remaining: input.args)
        return true
    }

    private func openCommand(_ name: String, remaining: String?) {
        // The interactive flag, never the agent name, determines whether the command is local.
        let menu: SessionCommandMenu?
        switch name {
        case "model", "effort":
            switch modelMenu.pickerState(fallback: composerConfig) {
            case .loading: return
            case .ready: menu = .model
            case .unavailable: menu = nil
            }
        case "permissions", "mode":
            menu = composerConfig.mode?.settable == true ? .mode : nil
        default:
            menu = nil
        }
        guard let menu else {
            commandNotice = SessionFailure(action: .send, reason: .commandInteractive)
            return
        }
        draftText = remaining ?? ""
        commandMenu = menu
    }
}
