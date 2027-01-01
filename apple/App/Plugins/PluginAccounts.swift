import CoveKit
import SwiftUI

struct AccountSummary: View {
    let accounts: [Plugin.Account]
    var body: some View {
        let expired = accounts.count { $0.state == .loginExpired }
        let failed = accounts.count { $0.state == .failed }
        Group {
            if accounts.count > 1 {
                if failed > 0 {
                    Text("\(accounts.count) accounts, \(failed+expired) unavailable")
                } else if expired > 0 {
                    Text("\(accounts.count) accounts, \(expired) expired")
                } else {
                    Text("\(accounts.count) accounts")
                }
            } else if let single = accounts.first {
                if expired > 0 {
                    Text("\(single.name), sign-in expired")
                } else if failed > 0 {
                    Text("\(single.name), unavailable")
                } else {
                    Text(verbatim: single.name)
                }
            }
        }.foregroundStyle(expired + failed > 0 ? CoveTheme.Colors.err : CoveTheme.Colors.text2)
    }
}

struct PluginAccountRow: View {
    enum Action { case settings, toggle, remove, login, restart }
    let root: Plugin
    let member: Plugin.Account
    let perform: (Action) -> Void
    @Environment(\.dynamicTypeSize) private var size
    var body: some View {
        let trouble = root.showing(member).trouble(now: .now)
        let duplicate = member.problem == "duplicate_account"
        VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
            HStack {
                VStack(alignment: .leading, spacing: 0) {
                    Text(verbatim: member.name).foregroundStyle(CoveTheme.Colors.text)
                    Group {
                        if duplicate {
                            Text("plugin.duplicate")
                        } else if member.state == .loginExpired {
                            Text("plugin.expiredAccount")
                        } else if let trouble {
                            Text(verbatim: trouble.sentence)
                        } else {
                            Text("Signed in")
                        }
                    }
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(trouble?.color ?? CoveTheme.Colors.text2)
                }.fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                if !duplicate {
                    if !size.isAccessibilitySize { recovery }
                    Menu {
                        if root.hasSettings { Button("Settings", systemImage: "gearshape") { perform(.settings) } }
                        Button(member.state == .disabled ? "Turn On" : "Turn Off", systemImage: "power") {
                            perform(.toggle)
                        }
                        Divider()
                        Button(
                            "Sign out and remove", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive
                        ) { perform(.remove) }.accessibilityIdentifier("plugin-remove-account")
                    } label: {
                        Image(systemName: "ellipsis")
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel("More").accessibilityIdentifier("plugin-more-" + member.id)
                }
            }
            if !duplicate && size.isAccessibilitySize { recovery }
        }.frame(minHeight: CoveTheme.Size.row)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("plugin-account-" + member.id)
    }
    private var recovery: some View {
        Group {
            switch member.state {
            case .loginExpired: Button("Sign In Again") { perform(.login) }
            case .needsSettings: Button("Settings") { perform(.settings) }
            case .failed: Button("Restart") { perform(.restart) }
            default: EmptyView()
            }
        }.font(CoveTheme.Typography.footnote).buttonStyle(.bordered).buttonBorderShape(.capsule)
    }
}

struct PluginAccountMenu: View {
    let accounts: [Plugin.Account]
    let value: String?
    var required = false
    var unavailable = false
    let select: (String?) -> Void
    var body: some View {
        let selected = accounts.first { $0.id == value }?.name
        let placeholder = required ? String(localized: "Choose an account") : String(localized: "All")
        MenuRow(
            title: String(localized: "Account"),
            value: unavailable ? String(localized: "Account removed") : selected ?? placeholder, truncation: .tail
        ) {
            if !required {
                Button {
                    select(nil)
                } label: {
                    if value == nil && !unavailable { Label("All", systemImage: "checkmark") } else { Text("All") }
                }
            }
            ForEach(accounts, id: \.slot) { account in
                Button {
                    select(account.id)
                } label: {
                    if account.id == value {
                        Label(account.name, systemImage: "checkmark")
                    } else {
                        Text(verbatim: account.name)
                    }
                }
            }
        }.accessibilityIdentifier("plugin-account-picker")
    }
}
