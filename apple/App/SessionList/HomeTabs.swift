import CoveKit
import SwiftUI

/// The tabs of a narrow window (modules §1). Every tab keeps its own way back.
enum HomeTab: Hashable {
    case topics, sessions, inbox, manage
}

/// The system tab bar.
struct HomeTabs<Topics: View, Sessions: View, Inbox: View, Manage: View>: View {
    let coordinator: AppCoordinator
    @Binding var tab: HomeTab
    @ViewBuilder let topics: Topics
    @ViewBuilder let sessions: Sessions
    @ViewBuilder let inbox: Inbox
    @ViewBuilder let manage: Manage

    var body: some View {
        let calls = coordinator.appStore.calls
        TabView(selection: $tab) {
            // Only with a hub that has them, and first then.
            if coordinator.appStore.hasTopics {
                Tab("Topics", systemImage: "list.bullet.indent", value: HomeTab.topics) {
                    topics.tint(nil)
                }
                .badge(calls.topics)
            }
            Tab("Sessions", systemImage: "bubble.left.and.bubble.right", value: HomeTab.sessions) {
                sessions.tint(nil)
            }
            .badge(calls.sessions)
            if coordinator.appStore.hasInbox {
                // The system's badge has one look: something to read fills the tray instead.
                let mark = coordinator.inbox.mark
                Tab("Inbox", systemImage: mark.unread ? "tray.full" : "tray", value: HomeTab.inbox) {
                    inbox.tint(nil)
                }
                .badge(mark.todo)
                .accessibilityHint(mark.unread ? Text("Something to read") : Text(verbatim: ""))
            }
            Tab("Manage", systemImage: "square.grid.2x2", value: HomeTab.manage) {
                manage.tint(nil)
            }
            // design-lint: allow H9 the mark on the tab, not a sentence
            .badge(coordinator.manageNeedsAttention ? Text(verbatim: "!") : nil)
        }
        .tabBarMinimizeBehavior(.never)
        // The bar's own selection is neutral; the pages keep the system's tint.
        .tint(CoveTheme.Colors.text)
    }
}

/// A wide window's sidebar has the topics, the sessions or the inbox, chosen at its top.
struct WideSidebar<Topics: View, Sessions: View, Inbox: View>: View {
    let coordinator: AppCoordinator
    @Binding var tab: HomeTab
    @ViewBuilder let topics: Topics
    @ViewBuilder let sessions: Sessions
    @ViewBuilder let inbox: Inbox

    /// Manage is no side of its own here: its pages open from More.
    private var side: Binding<HomeTab> { Binding(get: { tab == .manage ? .sessions : tab }, set: { tab = $0 }) }

    var body: some View {
        VStack(spacing: 0) {
            let store = coordinator.appStore
            if store.hasTopics || store.hasInbox {
                Picker("Sessions", selection: side) {
                    if store.hasTopics { Text("Topics").tag(HomeTab.topics) }
                    Text("Sessions").tag(HomeTab.sessions)
                    if store.hasInbox { Text(verbatim: inboxName).tag(HomeTab.inbox) }
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .padding(.horizontal, CoveTheme.Space.s2)
                .padding(.bottom, CoveTheme.Space.s1)
                .accessibilityIdentifier("home-sides")
            }
            switch side.wrappedValue {
            case .topics: topics
            case .inbox: inbox
            default: sessions
            }
        }
        .background(CoveTheme.Colors.win)
    }

    /// With how many wait for the user in every domain.
    private var inboxName: String {
        let name = String(localized: "Inbox")
        let waiting = coordinator.inbox.mark.todo
        return waiting > 0 ? "\(name) \(waiting)" : name
    }
}

/// The head of either side: its name, the domain filter and More.
struct WideSideHead: View {
    let title: LocalizedStringKey
    let coordinator: AppCoordinator
    let onOpenModule: (HomeModuleDestination) -> Void

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(title)
                .font(CoveTheme.Typography.largeTitle)
                .foregroundStyle(CoveTheme.Colors.text)
            Spacer()
            // The filter follows More's middle, not the baseline of the characters inside its circles.
            let filtering = coordinator.appStore.hasDomainFilter
            HomeMoreMenu(coordinator: coordinator, onOpenModule: onOpenModule)
                .padding(.leading, filtering ? CoveTheme.Size.domainGroup + CoveTheme.Space.s1 : 0)
                .overlay(alignment: .leading) { if filtering { WideFilterButton(coordinator: coordinator) } }
        }
    }
}

struct WideFilterButton: View {
    let coordinator: AppCoordinator

    var body: some View {
        DomainFilterMenu(coordinator: coordinator)
            .frame(width: CoveTheme.Size.domainGroup, height: CoveTheme.Size.domainGroup)
    }
}

/// A wide window's main area before anything is opened.
struct NothingOpen: View {
    let tab: HomeTab

    var body: some View {
        VStack(spacing: CoveTheme.Space.s1Half) {
            CoveLogoView(size: CoveTheme.Size.hero)
            Text(tab == .topics ? "Topics" : tab == .inbox ? "Inbox" : "Sessions")
                .font(CoveTheme.Typography.title2)
                .foregroundStyle(CoveTheme.Colors.text2)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(CoveTheme.Colors.win)
    }
}

extension AppCoordinator {
    /// The mark on “Manage”: a device error, an unseen failed run, a plugin that stopped, or an app too old for a hub.
    var manageNeedsAttention: Bool {
        hasDeviceModuleError || hasFailedScheduledTask || hasPluginProblem || appUpdate.state.showsSettingsDot
    }
}
