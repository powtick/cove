import CoveKit
import SwiftUI

/// The thin ruled line over the conversation (`design/components.md` §6 “The agent's own commands” and
/// “Agent notices”): a command's line is whole before its rules (foundations §Truncation), cut in the middle only
/// when the line can't hold it, the time never; an agent's notice is shown in full, wrapped over as many lines as
/// it needs, with the time after the text.
struct SlashBannerView: View {
    let kind: String
    let text: String
    let timestampISO: String

    var body: some View {
        let clock = TimeFormatter.clockTime(iso: timestampISO)
        let label =
            switch kind {
            case "compact": String(localized: "Compacted the context")
            case "clear": String(localized: "Cleared the context")
            case "goal": text.isEmpty ? String(localized: "Cleared the goal") : String(localized: "Goal: \(text)")
            default: text.isEmpty ? kind : text
            }
        let command = kind == "compact" || kind == "clear" || kind == "goal"
        HStack(spacing: CoveTheme.Space.s1) {
            Rectangle().fill(CoveTheme.Colors.hair).frame(minWidth: CoveTheme.Space.s2).frame(
                height: CoveTheme.Size.hairline)
            if command {
                HStack(spacing: CoveTheme.Space.tight) {
                    Text(label)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    if !clock.isEmpty {
                        Text(verbatim: "· \(clock)").fixedSize()
                    }
                }
                .font(CoveTheme.Typography.footnote)
                .foregroundStyle(CoveTheme.Colors.text3)
                .layoutPriority(1)
            } else {
                (Text(label) + Text(verbatim: clock.isEmpty ? "" : " · \(clock)"))
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text3)
                    .fixedSize(horizontal: false, vertical: true)
                    .layoutPriority(1)
            }
            Rectangle().fill(CoveTheme.Colors.hair).frame(minWidth: CoveTheme.Space.s2).frame(
                height: CoveTheme.Size.hairline)
        }
        .padding(.vertical, CoveTheme.Space.tight)
    }
}
