import CoveKit
import SwiftUI

/// A plugin's picture, or the module's mark where there is none. While it is still being read the square stays empty.
struct PluginIconView: View {
    let coordinator: AppCoordinator
    let domain: DomainModel
    let icon: String?
    @ScaledMetric private var size: CGFloat

    @State private var read: Read?

    /// What reading a picture came to: nil when there was none to be had.
    private struct Read {
        let icon: String
        let picture: UIImage?
    }

    /// It grows with the text, though less than the words beside it, which need the width.
    init(coordinator: AppCoordinator, domain: DomainModel, icon: String?, size: CGFloat) {
        self.coordinator = coordinator
        self.domain = domain
        self.icon = icon
        _size = ScaledMetric(wrappedValue: size, relativeTo: .largeTitle)
    }

    var body: some View {
        MarkTile(size: size, symbol: reading ? nil : "puzzlepiece.extension", picture: picture)
            // Read again once the domain is back, if it could not be read before.
            .task(id: Reading(icon: icon, reachable: domain.isReachable)) {
                guard let icon, picture == nil else { return }
                let png = await coordinator.pluginIcon(icon, in: domain)
                if !Task.isCancelled { read = Read(icon: icon, picture: png.flatMap(UIImage.init(data:))) }
            }
    }

    /// One read before is there from the first moment.
    private var picture: UIImage? {
        guard let icon else { return nil }
        #if DEBUG
            if ["mail", "memory"].contains(icon) { return UIImage(named: "plugin-" + icon) }
        #endif
        if let read, read.icon == icon, let picture = read.picture { return picture }
        return coordinator.knownPluginIcon(icon, in: domain).flatMap(UIImage.init(data:))
    }

    private var reading: Bool { icon != nil && read?.icon != icon && domain.isReachable }

    private struct Reading: Hashable {
        let icon: String?
        let reachable: Bool
    }
}

struct MarkTile: View {
    let size: CGFloat
    /// None while the picture is read.
    let symbol: String?
    var picture: UIImage?
    var body: some View {
        Group {
            if let picture {
                Image(uiImage: picture).resizable().scaledToFit()
            } else if let symbol {
                Image(systemName: symbol).resizable().scaledToFit()
                    .foregroundStyle(CoveTheme.Colors.text2)
                    .padding(size * 0.18)
            } else {
                Color.clear
            }
        }
        .frame(width: size, height: size)
        .background(CoveTheme.Colors.surface)
        .clipShape(RoundedRectangle(cornerRadius: size / 4))
        .overlay(RoundedRectangle(cornerRadius: size / 4).strokeBorder(CoveTheme.Colors.hair))
        .accessibilityHidden(true)
    }
}

/// The top of a plugin's page: picture, name and one line.
struct PluginHead: View {
    let coordinator: AppCoordinator
    let domain: DomainModel
    let icon: String?
    let name: String
    let line: String?

    var body: some View {
        HStack(spacing: CoveTheme.Space.s1Half) {
            PluginIconView(coordinator: coordinator, domain: domain, icon: icon, size: CoveTheme.Size.pluginHero)
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: name)
                    .font(CoveTheme.Typography.headline)
                    .foregroundStyle(CoveTheme.Colors.text)
                if let line {
                    Text(verbatim: line)
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text2)
                }
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// Its version and the repository it comes from.
struct PluginInformation: View {
    let version: String
    let library: PluginLibrary?

    @Environment(\.openURL) private var openURL

    var body: some View {
        Section("Information") {
            LabeledContent("Version", value: version)
            if let library, let url = URL(string: library.url) {
                Button {
                    openURL(url)
                } label: {
                    LabeledContent("plugin.source") {
                        Text(verbatim: library.name).foregroundStyle(CoveTheme.Colors.link)
                    }
                }
                .buttonStyle(.coveLabelRow)
                .foregroundStyle(CoveTheme.Colors.text)
            }
        }
    }
}

/// A label with its field at the row's end.
struct PluginTextRow: View {
    let label: String
    @Binding var text: String
    var secret = false
    var invalid = false

    @FocusState private var typing: Bool

    var body: some View {
        LabeledContent {
            Group {
                if secret { SecureField("", text: $text) } else { TextField("", text: $text) }
            }
            .focused($typing)
            .accessibilityLabel(label)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .multilineTextAlignment(.trailing)
            .registrationField(invalid: invalid)
            // LabeledContent uses the first baseline even when the label wraps.
            .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] }
        } label: {
            Text(verbatim: label)
                .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] }
        }
        // The label is part of the field.
        .contentShape(.rect)
        .onTapGesture { typing = true }
    }
}

extension PluginTrouble {
    var sentence: String {
        switch self {
        case .loginExpired(silentDays: 0): String(localized: "Sign-in expired")
        case .loginExpired(silentDays: 1): String(localized: "Sign-in expired, no events for 1 day")
        case .loginExpired(let days): String(localized: "Sign-in expired, no events for \(days) days")
        case .failed: String(localized: "Stopped working")
        case .needsLogin: String(localized: "Not signed in")
        case .needsSettings: String(localized: "Required settings are missing")
        case .disabled: String(localized: "Turned off")
        case .problem(let words): words
        }
    }

    var color: Color { isError ? CoveTheme.Colors.err : CoveTheme.Colors.text2 }
}

extension PluginFailure {
    /// `fallback`: “Couldn't …”, for a reason without words of its own.
    func sentence(_ fallback: String) -> String {
        switch reason {
        case .hubUnreachable: String(localized: "Couldn't reach the hub")
        case .notRunning: String(localized: "The plugin isn't running")
        case .noAnswer: String(localized: "The plugin didn't respond")
        case .cannotStart: String(localized: "Couldn't start the plugin")
        case .nameTaken: String(localized: "This short name is in use")
        case .badSettings: String(localized: "The settings aren't valid")
        case .changedElsewhere: String(localized: "Couldn't save: changed elsewhere")
        case .badAddress: String(localized: "This isn't a repository address")
        case .noRepository: String(localized: "Couldn't find this repository")
        case .unsupportedSite: String(localized: "Repositories on this site aren't supported")
        case .tooLarge: String(localized: "This repository is too large")
        case .repositoryUnreachable: String(localized: "The hub can't reach this repository")
        case .noPlugin: String(localized: "There is no plugin here")
        case .badManifest: String(localized: "Can't use this plugin: its manifest has an error")
        case .other: fallback
        }
    }
}
