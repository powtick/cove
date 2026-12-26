import CoveKit
import SwiftUI

/// Navigation destinations pushed on compact layouts (iPhone) or displayed in detail column on iPad.
enum AppRoute: Hashable {
    case session(ScopedSessionID)
    case newSession
    case join
    case module(HomeModuleDestination)
    /// Settings → About, opened by “Update App” too.
    case about
    case automation(ScopedTaskID)
    /// `setsUp`: just installed, so what it still needs from a person follows by itself.
    case plugin(ScopedPluginID, setsUp: Bool = false)
    case pluginOffer(ScopedOfferID)

    /// The domain whose page it is.
    var domainID: String? {
        switch self {
        case .session(let id): id.domainID
        case .automation(let id): id.domainID
        case .plugin(let id, _): id.domainID
        case .pluginOffer(let id): id.domainID
        case .newSession, .join, .module, .about: nil
        }
    }

    /// A session and the new session page have the whole screen, without the tab bar.
    var takesTabBar: Bool {
        switch self {
        case .session, .newSession: true
        case .automation, .plugin, .pluginOffer, .join, .module, .about: false
        }
    }
}

/// Top-level adaptive container (`HomeTabs` on iPhone, `NavigationSplitView` on iPad).
struct RootView: View {
    @Bindable var coordinator: AppCoordinator
    @ObservedObject var notifications: PushNotifications
    @Environment(\.horizontalSizeClass) private var sizeClass

    @State private var tab = HomeTab.sessions
    /// The pages over the session list, and those over Manage: each tab goes back its own way.
    @State private var path: [AppRoute] = []
    @State private var managePath: [AppRoute] = []
    @State private var splitRoute: AppRoute?
    @State private var columnVisibility: NavigationSplitViewVisibility = .automatic
    @State private var revealSession: ScopedSessionID?
    @State private var connectLink: String?
    @State private var onboardingLink: String?
    @State private var pendingLaunchLink: String?
    /// What lies over a module in the split view: About, an automation or a plugin.
    @State private var splitDetailPath: [AppRoute] = []
    @State private var visibleDetails: Set<ScopedSessionID> = []

    /// The pages of the tab on screen (compact). What a page opens lies over it, in the same tab.
    private var stack: [AppRoute] {
        get { tab == .manage ? managePath : path }
        nonmutating set { if tab == .manage { managePath = newValue } else { path = newValue } }
    }

    /// The page on screen; nil for a tab's own page.
    private var shownRoute: AppRoute? {
        sizeClass == .regular ? splitRoute : stack.last
    }

    private var selectedSessionID: ScopedSessionID? {
        if sizeClass == .regular {
            if case .session(let id) = splitRoute { return id }
            return nil
        }
        for route in stack.reversed() {
            if case .session(let id) = route { return id }
        }
        return nil
    }

    private var activeSessionRoutes: Set<ScopedSessionID> {
        if sizeClass == .regular {
            if case .session(let id) = splitRoute { return [id] }
            return []
        }
        return Set(
            (path + managePath).compactMap { route in
                if case .session(let id) = route { return id }
                return nil
            }
        )
    }

    /// The resources of the domains Devices shows go live while it is on screen.
    private var devicesDomains: [String] {
        guard shownRoute == .module(.devices) else { return [] }
        return coordinator.appStore.shownDomains.map(\.id)
    }

    var body: some View {
        Group {
            if !coordinator.isBootstrapped {
                launchPlaceholder
            } else if coordinator.appStore.domains.isEmpty {
                NavigationStack {
                    ConnectDomainView(
                        coordinator: coordinator,
                        showsBrand: true,
                        initialLink: onboardingLink,
                        onConnected: { _ in
                            // The link has been used: it must not pair again if this page ever comes back.
                            onboardingLink = nil
                        }
                    )
                }
            } else {
                mainNavigation
                    .gesture(KeyboardDismissTap())
                    .scrollDismissesKeyboard(.interactively)
                    .background {
                        Button("New Session") {
                            if shownRoute == .newSession { return }
                            openNewSession(from: .home)
                        }
                        .keyboardShortcut("n", modifiers: .command)
                        .hidden()
                    }
            }
        }
        .onChange(of: coordinator.appStore.domains.map(\.id)) { _, joined in
            // A domain left takes its pages with it.
            let gone = { (id: String?) in id.map { !joined.contains($0) } ?? false }
            if path.contains(where: { gone($0.domainID) }) { path = [] }
            managePath.cut { gone($0.domainID) }
            splitDetailPath.cut { gone($0.domainID) }
            if gone(splitRoute?.domainID) { splitRoute = nil }
            if gone(revealSession?.domainID) { revealSession = nil }
            if joined.isEmpty {
                managePath = []
                tab = .sessions
            }
        }
        .onChange(of: coordinator.appStore.scopeID) { _, only in
            // The filter hides the automation or the plugin on screen: its page gives way to the list.
            guard let only else { return }
            let hidden = { (route: AppRoute) in
                switch route {
                case .automation, .plugin, .pluginOffer: route.domainID != only
                default: false
                }
            }
            managePath.cut(from: hidden)
            splitDetailPath.cut(from: hidden)
        }
        .onChange(of: devicesDomains) { previous, current in
            Task {
                for id in previous where !current.contains(id) {
                    await coordinator.setDeviceResourcesLive(false, domainID: id)
                }
                for id in current where !previous.contains(id) && devicesDomains.contains(id) {
                    await coordinator.setDeviceResourcesLive(true, domainID: id)
                }
            }
        }
        .onChange(of: selectedSessionID) { _, selection in
            // A newly created session may reach the list after its detail page opens or closes.
            if let selection { revealSession = selection }
        }
        .onChange(of: activeSessionRoutes) { oldRoutes, newRoutes in
            // A popped destination still participates in the transition until it disappears.
            for id in oldRoutes.subtracting(newRoutes).subtracting(visibleDetails) {
                releaseWhenOffStack(id)
            }
        }
        .modifier(NotificationRouting(notifications: notifications, coordinator: coordinator, open: openNotification))
        #if DEBUG
            .modifier(DebugNotification(coordinator: coordinator, open: openNotification))
        #endif
        .onOpenURL(perform: handleOpenURL)
        .onChange(of: coordinator.isBootstrapped) { _, bootstrapped in
            guard bootstrapped, let link = pendingLaunchLink else { return }
            pendingLaunchLink = nil
            routeOpenLink(link)
        }
        .sheet(isPresented: $coordinator.wantsPairing) {
            // The Pair Again action of a domain whose saved credential could not be read: the paste field, nothing above it.
            NavigationStack {
                ConnectDomainView(
                    coordinator: coordinator,
                    showsBrand: false,
                    initialLink: nil,
                    onConnected: { _ in
                        coordinator.wantsPairing = false
                    }
                )
            }
        }
        .onChange(of: coordinator.wantsAppUpdate) { _, requested in
            guard requested else { return }
            coordinator.wantsAppUpdate = false
            openAppUpdate()
        }
    }

    private var launchPlaceholder: some View {
        ZStack {
            CoveTheme.Colors.win.ignoresSafeArea()
            CoveLogoView(size: CoveTheme.Size.hero)
        }
    }

    private var mainNavigation: some View {
        Group {
            if sizeClass == .regular {
                NavigationSplitView(columnVisibility: $columnVisibility) {
                    sessionListScreen
                } detail: {
                    NavigationStack(path: $splitDetailPath) {
                        splitDetailContent
                            .navigationDestination(for: AppRoute.self) { routeDestinationView($0) }
                    }
                }
            } else {
                HomeTabs(coordinator: coordinator, tab: $tab, showsBar: !stack.contains(where: \.takesTabBar)) {
                    NavigationStack(path: $path) {
                        sessionListScreen
                            .navigationDestination(for: AppRoute.self) { route in
                                routeDestinationView(route).toolbarVisibility(.hidden, for: .tabBar)
                            }
                    }
                } manage: {
                    NavigationStack(path: $managePath) {
                        ManageView(coordinator: coordinator)
                            .navigationDestination(for: AppRoute.self) { route in
                                routeDestinationView(route)
                                    .toolbarVisibility(takesTabBar(route) ? .hidden : .automatic, for: .tabBar)
                            }
                    }
                }
            }
        }
    }

    /// Whether the page, or one under it, takes Manage's tab bar away.
    private func takesTabBar(_ route: AppRoute) -> Bool {
        let under = managePath.firstIndex(of: route).map { managePath[..<$0] } ?? []
        return route.takesTabBar || under.contains(where: \.takesTabBar)
    }

    private var sessionListScreen: some View {
        SessionListView(
            coordinator: coordinator, wide: sizeClass == .regular,
            selectedSession: selectedSessionID, revealSession: $revealSession,
            onOpenSession: { id in
                // The app now works in the session's domain; the list stays as it is.
                Task { await coordinator.selectDomain(id.domainID) }
                openRoute(.session(id))
            },
            onOpenNewSession: openNewSession,
            onOpenModule: { module in
                openRoute(.module(module))
            }
        )
    }

    @ViewBuilder
    private var splitDetailContent: some View {
        if let splitRoute {
            routeDestinationView(splitRoute)
        } else {
            VStack(spacing: CoveTheme.Space.s1Half) {
                CoveLogoView(size: CoveTheme.Size.hero)
                Text("Sessions")
                    .font(CoveTheme.Typography.title2)
                    .foregroundStyle(CoveTheme.Colors.text2)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(CoveTheme.Colors.win)
        }
    }

    @ViewBuilder
    private func routeDestinationView(_ route: AppRoute) -> some View {
        switch route {
        case .session(let scopedID):
            if let model = coordinator.detailModel(for: scopedID) {
                SessionDetailView(
                    coordinator: coordinator,
                    model: model,
                    background: BackgroundModel(session: model),
                    isSelected: selectedSessionID == scopedID,
                    onOpenSession: { nextID in openRoute(.session(nextID)) },
                    onNewSessionHere: { openNewSession(from: .session(scopedID)) },
                    onOpenTask: { task in
                        openRoute(.automation(ScopedTaskID(domainID: scopedID.domainID, taskID: task)))
                    }
                )
                .id(scopedID)
                .onAppear { visibleDetails.insert(scopedID) }
                .onDisappear {
                    visibleDetails.remove(scopedID)
                    releaseWhenOffStack(scopedID)
                }
            } else {
                Text("Unable to reach the hub. Messages can be sent once it reconnects.")
                    .font(CoveTheme.Typography.subheadline)
                    .foregroundStyle(CoveTheme.Colors.text2)
                    .padding(CoveTheme.Space.s2)
            }

        case .join:
            ConnectDomainView(coordinator: coordinator, showsBrand: false, initialLink: connectLink) { _ in
                connectLink = nil
                // Back to Devices, where the domain now is.
                if sizeClass == .regular { splitRoute = nil } else { managePath.removeAll { $0 == .join } }
            }
        case .newSession:
            NewSessionView(
                model: coordinator.newSession,
                onUpdateApp: coordinator.appUpdate.state.showsAboutAction ? { coordinator.requestAppUpdate() } : nil
            ) { createdID in
                guard coordinator.appStore.selectedDomainID == createdID.domainID,
                    shownRoute == .newSession
                else { return }
                if sizeClass == .regular {
                    splitRoute = .session(createdID)
                } else {
                    stack.removeLast()
                    stack.append(.session(createdID))
                }
            }

        case .module(let destination):
            switch destination {
            case .devices:
                DevicesView(
                    coordinator: coordinator,
                    onJoinDomain: sizeClass == .regular ? nil : { openJoin(keepStack: true) }
                )
                .fadesUnderTabBar(sizeClass != .regular)
            case .settings:
                SettingsView(coordinator: coordinator)
            case .tasks:
                AutomationsView(coordinator: coordinator) { openRoute(.automation($0)) }
                    .fadesUnderTabBar(sizeClass != .regular, ground: Color(uiColor: .systemGroupedBackground))
            case .plugins:
                PluginsView(coordinator: coordinator, onOpen: openPluginPage)
                    .fadesUnderTabBar(sizeClass != .regular, ground: Color(uiColor: .systemGroupedBackground))
            }

        case .about:
            AboutSettingsView(coordinator: coordinator)
        case .automation(let id):
            automation(id, overTabBar: sizeClass != .regular && tab == .manage && !takesTabBar(route))
        case .plugin(let id, let setsUp):
            PluginDetailView(
                coordinator: coordinator, id: id, overTabBar: sizeClass != .regular, setsUp: setsUp,
                onInstalled: { replace(route, with: $0, new: $1) }
            )
            .id(id)
        case .pluginOffer(let id):
            PluginOfferPage(coordinator: coordinator, id: id, overTabBar: sizeClass != .regular) {
                replace(route, with: $0, new: $1)
            }
        }
    }

    /// A plugin's page lies right over the list.
    private func openPluginPage(_ route: AppRoute) {
        if sizeClass == .regular { splitDetailPath = [route] } else { managePath = [.module(.plugins), route] }
    }

    /// A plugin just installed takes the place of the page it was installed from, unless the person has left that one.
    private func replace(_ page: AppRoute, with plugin: ScopedPluginID, new: Bool) {
        guard (sizeClass == .regular ? splitDetailPath : managePath).last == page else { return }
        openPluginPage(.plugin(plugin, setsUp: new))
    }

    private func automation(_ id: ScopedTaskID, overTabBar: Bool) -> some View {
        AutomationPage(
            coordinator: coordinator, id: id, overTabBar: overTabBar,
            onOpenSession: { session in openRoute(.session(session)) },
            onOpen: { copy in openRoute(.automation(copy)) })
    }

    private func releaseWhenOffStack(_ id: ScopedSessionID) {
        Task { @MainActor in
            guard !activeSessionRoutes.contains(id), !visibleDetails.contains(id) else { return }
            await coordinator.releaseDetailModel(for: id)
        }
    }

    private func openJoin(link: String? = nil, keepStack: Bool = false) {
        connectLink = link
        if sizeClass == .regular {
            splitRoute = .join
        } else if keepStack {
            managePath.append(.join)
        } else {
            tab = .manage
            managePath = [.module(.devices), .join]
        }
    }

    private func handleOpenURL(_ url: URL) {
        guard url.scheme?.lowercased() == "cove", url.host?.lowercased() == "connect" else { return }
        let link = url.absoluteString
        guard coordinator.isBootstrapped else {
            pendingLaunchLink = link
            Task { await coordinator.start() }
            return
        }
        routeOpenLink(link)
    }

    private func routeOpenLink(_ link: String) {
        if coordinator.appStore.domains.isEmpty {
            onboardingLink = link
        } else {
            openJoin(link: link)
        }
    }

    /// Every New Session lands on the one page, its target set by where it came from (components §11); from a row
    /// the app works in that row's domain first.
    private func openNewSession(from entry: NewSessionEntry) {
        let domain: String? =
            switch entry {
            case .home: coordinator.appStore.newSessionDomainID
            case .branch(let domainID, _, _, _): domainID
            case .session(let id): id.domainID
            }
        Task {
            if let domain { await coordinator.selectDomain(domain) }
            coordinator.newSession.open(from: entry)
            if sizeClass != .regular, shownRoute == .newSession { return }
            openRoute(.newSession)
        }
    }

    /// A session opens in the Sessions tab, an automation in Manage over its list.
    private func openNotification(_ destination: NotificationDestination) {
        connectLink = nil
        coordinator.wantsPairing = false
        let route: AppRoute =
            switch destination {
            case .session(let id): .session(id)
            case .automation(let id): .automation(id)
            }
        if sizeClass == .regular {
            openRoute(route)
        } else if case .automation = route {
            tab = .manage
            managePath = [.module(.tasks), route]
        } else {
            tab = .sessions
            path = [route]
        }
        if case .session(let id) = route { revealSession = id }
    }

    private func openAppUpdate() {
        if sizeClass == .regular {
            splitRoute = .module(.settings)
            splitDetailPath = [.about]
        } else {
            tab = .manage
            managePath = [.module(.settings), .about]
        }
    }

    private func openRoute(_ route: AppRoute) {
        guard sizeClass == .regular else {
            stack.append(route)
            return
        }
        if case .automation = route {
            // Its list stays under it.
            splitRoute = .module(.tasks)
            splitDetailPath = [route]
        } else {
            splitDetailPath = []
            splitRoute = route
        }
    }
}

extension [AppRoute] {
    /// Closes the first page that matches and all that lies over it.
    fileprivate mutating func cut(from first: (AppRoute) -> Bool) {
        if let at = firstIndex(where: first) { removeSubrange(at...) }
    }
}
