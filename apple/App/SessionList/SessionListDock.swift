import CoveKit
import SwiftUI

/// Floating bottom dock (New + Search/Settings capsule, or live Search bar) and empty states for `SessionListView`.
struct SessionListBottomDock: View {
    @Binding var search: SessionListSearch
    var showsUpdateDot = false
    let onNewSession: () -> Void
    let onOpenSettings: () -> Void

    @FocusState private var searchFocused: Bool

    var body: some View {
        HStack(spacing: CoveTheme.Space.s1Half) {
            if search.isSearching {
                HStack(spacing: CoveTheme.Space.s1) {
                    Image(systemName: "magnifyingglass")
                        .font(CoveTheme.Typography.subheadline)
                        .foregroundStyle(CoveTheme.Colors.text3)
                    TextField("Search", text: $search.query)
                        .font(CoveTheme.Typography.body)
                        .foregroundStyle(CoveTheme.Colors.text)
                        .focused($searchFocused)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                    if !search.query.isEmpty {
                        Button {
                            search.query = ""
                        } label: {
                            Image(systemName: "xmark.circle.fill")
                                .font(CoveTheme.Typography.subheadline)
                                .foregroundStyle(CoveTheme.Colors.text3)
                        }
                        .buttonStyle(.covePill)
                        .accessibilityLabel("Clear search")
                    }
                }
                .padding(.horizontal, CoveTheme.Space.s1Half)
                .frame(minHeight: CoveTheme.Size.toolbar)
                .background(.ultraThinMaterial, in: Capsule())
                .overlay {
                    Capsule().strokeBorder(CoveTheme.Colors.glassEdge, lineWidth: CoveTheme.Size.hairline)
                }

                Button {
                    searchFocused = false
                    search.finish()
                } label: {
                    Text("Cancel")
                        .font(CoveTheme.Typography.subheadlineMedium)
                        .foregroundStyle(CoveTheme.Colors.text)
                        .padding(.horizontal, CoveTheme.Space.s2)
                        .frame(minHeight: CoveTheme.Size.toolbar)
                        .background(.ultraThinMaterial, in: Capsule())
                        .overlay {
                            Capsule().strokeBorder(CoveTheme.Colors.glassEdge, lineWidth: CoveTheme.Size.hairline)
                        }
                }
                .buttonStyle(.coveInsetPill)
            } else {
                Button(action: onNewSession) {
                    HStack(spacing: CoveTheme.Space.s1) {
                        Image(systemName: "square.and.pencil")
                            .font(CoveTheme.Typography.subheadlineSemibold)
                        Text("New")
                            .font(CoveTheme.Typography.subheadlineSemibold)
                    }
                    .foregroundStyle(CoveTheme.Colors.onAccent)
                    .padding(.horizontal, CoveTheme.Space.s2)
                    .frame(minHeight: CoveTheme.Size.toolbar)
                    .background(CoveTheme.Colors.accent, in: Capsule())
                }
                .buttonStyle(.covePill)
                .accessibilityLabel("New Session")
                .accessibilityIdentifier("home-new-session")

                Spacer()

                HStack(spacing: 0) {
                    Button {
                        search.isSearching = true
                        searchFocused = true
                    } label: {
                        Image(systemName: "magnifyingglass")
                            .font(CoveTheme.Typography.body)
                            .foregroundStyle(CoveTheme.Colors.text)
                            .coveIconFrame(CoveTheme.Size.toolbar)
                    }
                    .buttonStyle(.coveInsetPill)
                    .accessibilityLabel("Search")

                    Button(action: onOpenSettings) {
                        Image(systemName: "gearshape")
                            .font(CoveTheme.Typography.body)
                            .foregroundStyle(CoveTheme.Colors.text)
                            .overlay(alignment: .topTrailing) {
                                if showsUpdateDot {
                                    StatusDotView(state: .waiting, size: CoveTheme.Size.dotSmall)
                                        .offset(x: CoveTheme.Size.stroke, y: -CoveTheme.Size.stroke)
                                }
                            }
                            .coveIconFrame(CoveTheme.Size.toolbar)
                    }
                    .buttonStyle(.coveInsetPill)
                    .accessibilityLabel("Settings")
                    .accessibilityValue(showsUpdateDot ? String(localized: "App update required") : "")
                }
                .background(.ultraThinMaterial, in: Capsule())
                .overlay {
                    Capsule().strokeBorder(CoveTheme.Colors.glassEdge, lineWidth: CoveTheme.Size.hairline)
                }
            }
        }
        .padding(.horizontal, CoveTheme.Space.s2)
        .padding(.vertical, CoveTheme.Space.s1)
    }
}

/// Empty-state views shown in `SessionListView` when no domains, no sessions, or no search matches exist.
struct SessionListEmptyView: View {
    let searchQuery: String
    let onNewSession: () -> Void

    var body: some View {
        VStack(spacing: CoveTheme.Space.s1Half) {
            if !searchQuery.isEmpty {
                Text(String(localized: "No results for “\(searchQuery)”"))
                    .font(CoveTheme.Typography.body)
                    .foregroundStyle(CoveTheme.Colors.text2)
            } else {
                CoveLogoView(size: CoveTheme.Size.hero)
                Text("No Sessions")
                    .font(CoveTheme.Typography.headline)
                    .foregroundStyle(CoveTheme.Colors.text)
                Text("Start on a device")
                    .font(CoveTheme.Typography.subheadline)
                    .foregroundStyle(CoveTheme.Colors.text2)
                Button(action: onNewSession) {
                    Text("New Session")
                        .font(CoveTheme.Typography.subheadlineMedium)
                        .foregroundStyle(CoveTheme.Colors.onAccent)
                        .padding(.horizontal, CoveTheme.Space.s2)
                        .frame(minHeight: CoveTheme.Size.button)
                        .background(CoveTheme.Colors.accent, in: Capsule())
                }
                .buttonStyle(.covePill)
                .padding(.top, CoveTheme.Space.s1)
            }
        }
        .frame(maxWidth: .infinity)
    }
}
