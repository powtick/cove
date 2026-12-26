import CoveKit
import SwiftUI

/// A narrow window's bars (modules §1): the system's large title, with search and New Session at the top right.
struct NarrowHomeBars: ViewModifier {
    let coordinator: AppCoordinator
    @Binding var search: SessionListSearch
    let onNewSession: () -> Void

    func body(content: Content) -> some View {
        content
            .navigationTitle("Sessions")
            .navigationBarTitleDisplayMode(.large)
            .searchable(text: $search.query, isPresented: $search.isSearching, prompt: Text("Search"))
            .searchToolbarBehavior(.minimize)
            .autocorrectionDisabled()
            .textInputAutocapitalization(.never)
            .toolbar {
                DomainFilterItem(coordinator: coordinator)
                DefaultToolbarItem(kind: .search, placement: .topBarTrailing)
                ToolbarSpacer(.fixed, placement: .topBarTrailing)
                ToolbarItem(placement: .topBarTrailing) {
                    Button("New Session", systemImage: "square.and.pencil", action: onNewSession)
                        .accessibilityIdentifier("home-new-session")
                }
            }
    }
}

/// A wide window's bottom, over the sidebar's list.
struct WideHomeBars: ViewModifier {
    @Binding var search: SessionListSearch
    let onNewSession: () -> Void

    func body(content: Content) -> some View {
        content.safeAreaInset(edge: .bottom, spacing: 0) {
            SessionListBottomDock(search: $search, onNewSession: onNewSession)
                .background { CoveBottomFade() }
        }
    }
}

/// A wide window's bottom (modules §1): a round search button on the left and the New Session capsule on the right;
/// searching, a search field and “Cancel”.
struct SessionListBottomDock: View {
    @Binding var search: SessionListSearch
    let onNewSession: () -> Void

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
                Button {
                    search.isSearching = true
                    searchFocused = true
                } label: {
                    Image(systemName: "magnifyingglass")
                        .font(CoveTheme.Typography.body)
                        .foregroundStyle(CoveTheme.Colors.text)
                        .coveIconFrame(CoveTheme.Size.toolbar)
                        .background(.ultraThinMaterial, in: Circle())
                        .overlay {
                            Circle().strokeBorder(CoveTheme.Colors.glassEdge, lineWidth: CoveTheme.Size.hairline)
                        }
                }
                .buttonStyle(.coveInsetPill)
                .accessibilityLabel("Search")

                Spacer()

                FloatingCapsuleButton(title: "New Session", systemImage: "square.and.pencil", action: onNewSession)
                    .accessibilityIdentifier("home-new-session")
            }
        }
        .padding(.horizontal, CoveTheme.Space.s2)
        .padding(.vertical, CoveTheme.Space.s1)
    }
}

/// The one action of a page, floating at its bottom right: New Session at home, Run Now on an automation's page.
struct FloatingCapsuleButton: View {
    let title: LocalizedStringKey
    let systemImage: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: CoveTheme.Space.s1) {
                Image(systemName: systemImage)
                Text(title)
            }
            .font(CoveTheme.Typography.subheadlineSemibold)
            .foregroundStyle(CoveTheme.Colors.onAccent)
            .padding(.horizontal, CoveTheme.Space.s2)
            .frame(minHeight: CoveTheme.Size.toolbar)
            .background(CoveTheme.Colors.accent, in: Capsule())
        }
        .buttonStyle(.covePill)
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
