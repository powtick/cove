import CoveKit
import SwiftUI

/// The card's pill buttons and the kind shown in its first row (components §8, §9).
extension InteractionCardView {
    func primaryButton(_ title: LocalizedStringKey, disabled: Bool = false, action: @escaping () -> Void)
        -> some View
    {
        Button(action: action) {
            Text(title)
                .font(CoveTheme.Typography.footnoteMedium)
                .foregroundStyle(CoveTheme.Colors.onAccent)
                .padding(.horizontal, CoveTheme.Space.s1Half)
                .frame(minHeight: CoveTheme.Size.send)
                .background(CoveTheme.Colors.accent, in: Capsule())
                .opacity(disabled ? CoveTheme.Opacity.disabled : 1)
        }
        .buttonStyle(.covePill)
        .disabled(disabled)
    }

    func secondaryButton(_ title: LocalizedStringKey, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(CoveTheme.Typography.footnoteMedium)
                .foregroundStyle(CoveTheme.Colors.text2)
                .padding(.horizontal, CoveTheme.Space.s1Half)
                .frame(minHeight: CoveTheme.Size.send)
                .background(CoveTheme.Colors.fill2, in: Capsule())
        }
        .buttonStyle(.covePill)
    }

    var kindIconName: String {
        switch card.kind {
        case .question: "questionmark.circle"
        case .permission: "shield"
        case .dialog: "checkmark.circle"
        case .planApproval: "doc.plaintext"
        case .form: "list.clipboard"
        }
    }

    var kindTitle: LocalizedStringKey {
        switch card.kind {
        case .question: "Question"
        case .permission: "Permission"
        case .dialog: "Confirm"
        case .planApproval: "Plan"
        case .form: "Form"
        }
    }

    var permissionDetails: some View {
        VStack(alignment: .leading, spacing: CoveTheme.Space.s1) {
            if let command = card.command, !command.isEmpty {
                Text(verbatim: command)
                    .font(CoveTheme.Typography.code)
                    .foregroundStyle(CoveTheme.Colors.text)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, CoveTheme.Space.codeX)
                    .padding(.vertical, CoveTheme.Space.s1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(CoveTheme.Colors.side, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.menu))
            } else if !card.prompt.isEmpty {
                Text(card.prompt)
                    .font(CoveTheme.Typography.subheadlineSemibold)
                    .foregroundStyle(CoveTheme.Colors.text)
            }

            if let cwd = card.cwd, !cwd.isEmpty {
                HStack(spacing: CoveTheme.Space.tight) {
                    Image(systemName: "folder")
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text3)
                    Text(cwd)
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text2)
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                }
            }

        }
    }

    func summary(_ agent: String, questionIndex: Int) -> String {
        if let command = card.command, !command.isEmpty {
            return String(localized: "\(agent) wants to run \(command)")
        }
        let prompt = card.questions.indices.contains(questionIndex) ? card.questions[questionIndex].text : card.prompt
        return String(localized: "\(agent) asks: \(prompt.isEmpty ? card.title : prompt)")
    }
}
