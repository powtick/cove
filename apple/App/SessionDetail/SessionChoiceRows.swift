import CoveKit
import SwiftUI

/// The agent supplies the order. Moving focus never commits an answer.
struct SessionChoiceRows: View {
    let card: PendingInteractionCard
    let composerFocused: Bool
    let choose: (CardOption) -> Void
    @FocusState private var focusedID: String?

    var body: some View {
        VStack(spacing: CoveTheme.Space.tight) {
            ForEach(Array(card.options.enumerated()), id: \.element.id) { index, option in
                CardNumberedRow(
                    number: index + 1, label: option.label, description: option.description,
                    recommended: false, selected: false
                ) { choose(option) }
                .focused($focusedID, equals: option.id)
            }
        }
        .onAppear {
            if !composerFocused { focusedID = card.initialChoice?.id }
        }
        .onKeyPress(keys: [.upArrow, .downArrow]) { key in
            guard key.modifiers.intersection([.command, .control, .option, .shift]).isEmpty,
                let index = card.options.firstIndex(where: { $0.id == focusedID })
            else { return .ignored }
            let count = card.options.count
            let next = (index + (key.key == .upArrow ? count - 1 : 1)) % count
            focusedID = card.options[next].id
            return .handled
        }
        .onKeyPress(characters: .decimalDigits, phases: .down) { key in
            guard key.modifiers.intersection([.command, .control, .option, .shift]).isEmpty,
                let option = card.choice(forDigit: key.characters)
            else { return .ignored }
            choose(option)
            return .handled
        }
        .onKeyPress(.escape, phases: .down) { key in
            guard key.modifiers.isEmpty else { return .ignored }
            if card.kind == .permission, let deny = card.options.first(where: { $0.kind == .deny && !$0.persists }) {
                choose(deny)
            } else {
                focusedID = nil
            }
            return .handled
        }
        .onKeyPress(.return, phases: [.down, .repeat]) { key in
            guard key.phase == .down, key.modifiers.isEmpty else { return .handled }
            guard let option = card.options.first(where: { $0.id == focusedID }) else { return .ignored }
            choose(option)
            return .handled
        }
    }
}

/// Pinned below the scrolling prompt. A second, explicit action is needed to persist a choice.
struct SessionPersistenceButtons: View {
    let cancel: () -> Void
    let confirm: () -> Void
    private enum Focus: Hashable {
        case cancel
        case confirm
    }
    @FocusState private var focus: Focus?

    var body: some View {
        HStack(spacing: CoveTheme.Space.buttonGap) {
            Button(action: cancel) {
                Text("Cancel")
                    .foregroundStyle(CoveTheme.Colors.text)
                    .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.button)
                    .background(
                        CoveTheme.Colors.fill2, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.card))
            }
            .focused($focus, equals: .cancel)
            .onAppear { focus = .cancel }
            Button(action: confirm) {
                Text("Confirm")
                    .foregroundStyle(CoveTheme.Colors.onAccent)
                    .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.button)
                    .background(
                        CoveTheme.Colors.accent, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.card))
            }
            .focused($focus, equals: .confirm)
        }
        .font(CoveTheme.Typography.subheadlineMedium)
        .buttonStyle(.coveCard)
        .onKeyPress(.escape, phases: .down) { key in
            guard key.modifiers.isEmpty else { return .ignored }
            cancel()
            return .handled
        }
        .onKeyPress(.return, phases: [.down, .repeat]) { key in
            guard key.phase == .down, key.modifiers.isEmpty else { return .handled }
            switch focus {
            case .cancel: cancel()
            case .confirm: confirm()
            case nil: return .ignored
            }
            return .handled
        }
    }
}
