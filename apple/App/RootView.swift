import CoveKit
import SwiftUI

/// Navigation destinations pushed on compact layouts (iPhone) or displayed in detail column on iPad.
enum AppRoute: Hashable {
    case session(ScopedSessionID)
    case newSession
    case join
    case module(HomeModuleDestination)
    case automation(ScopedTaskID)

    /// The domain whose page it is.
    var domainID: String? {
        switch self {
        case .session(let id): id.domainID
        case .automation(let id): id.domainID
        case .newSession, .join, .module: nil
        }
    }
}

/// Top-level adaptive container (`NavigationStack` on iPhone, `NavigationSplitView` on iPad).
struct RootView: View {
    @Bindable var coordinator: AppCoordinator
    @ObservedObject var notifications: PushNotifications
    @Environment(\.horizontalSizeClass) private var sizeClass

    @State private var path: [AppRoute] = []
    @State private var splitRoute: AppRoute?
    @State private var columnVisibility: NavigationSplitViewVisibility = .automatic
    @State private var revealSession: ScopedSessionID?
    @State private var connectLink: String?
    @State private var onboardingLink: String?
    @State private var pendingLaunchLink: String?
    @State private var showSettingsSheet = false
    @State private var settingsPath: [SettingsRoute] = []
    /// What lies over a module in the split view: a settings page, or an automation.
    @State private var splitDetailPath = NavigationPath()
    @State private var visibleDetails: Set<ScopedSessionID> = []

    private var selectedSessionID: ScopedSessionID? {
        if sizeClass == .regular {
            if case .session(let id) = splitRoute { return id }
            return nil
        }
        for route in path.reversed() {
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
            path.compactMap { route in
                if case .session(let id) = route { return id }
                return nil
            }
        )
    }

    /// Devices shows every domain: their resources go live while it is on screen.
    private var devicesDomains: [String] {
        guard (sizeClass == .regular ? splitRoute : path.last) == .module(.devices) else { return [] }
        return coordinator.appStore.domains.map(\.id)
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
                            if case .newSession = (sizeClass == .regular ? splitRoute : path.last) { return }
                            openNewSession(from: .home)
                        }
                        .keyboardShortcut("n", modifiers: .command)
                        .hidden()
                    }
            }
        }
        .onChange(of: coordinator.appStore.domains.map(\.id)) { before, joined in
            // A domain left takes its pages with it.
            let gone = { (id: String?) in id.map { !joined.contains($0) } ?? false }
            if path.contains(where: { gone($0.domainID) }) { path = [] }
            if gone(splitRoute?.domainID) { splitRoute = nil }
            if splitRoute == .module(.tasks), before.contains(where: gone) { splitDetailPath = NavigationPath() }
            if gone(revealSession?.domainID) { revealSession = nil }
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
        .sheet(isPresented: $showSettingsSheet) {
            NavigationStack(path: $settingsPath) {
                SettingsView(
                    coordinator: coordinator,
                    isSheet: true
                )
                .navigationDestination(for: SettingsRoute.self) { route in
                    switch route {
                    case .about:
                        AboutSettingsView(coordinator: coordinator)
                    }
                }
            }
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
                            .navigationDestination(for: SettingsRoute.self) { route in
                                switch route {
                                case .about:
                                    AboutSettingsView(coordinator: coordinator)
                                }
                            }
                            .navigationDestination(for: ScopedTaskID.self) { automation($0) }
                    }
                }
            } else {
                NavigationStack(path: $path) {
                    sessionListScreen
                        .navigationDestination(for: AppRoute.self) { route in
                            routeDestinationView(route)
                        }
                }
            }
        }
    }

    private var sessionListScreen: some View {
        SessionListView(
            coordinator: coordinator,
            selectedSession: selectedSessionID, revealSession: $revealSession,
            onOpenSession: { id in
                // The app now works in the session's domain; the list stays as it is.
                Task { await coordinator.selectDomain(id.domainID) }
                openRoute(.session(id))
            },
            onOpenNewSession: openNewSession,
            onOpenModule: { module in
                if module == .settings && sizeClass != .regular {
                    settingsPath = []
                    showSettingsSheet = true
                } else {
                    openRoute(.module(module))
                }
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
                if sizeClass == .regular { splitRoute = nil } else { path = [] }
            }
        case .newSession:
            NewSessionView(
                model: coordinator.newSession,
                onUpdateApp: coordinator.appUpdate.state.showsAboutAction ? { coordinator.requestAppUpdate() } : nil
            ) { createdID in
                guard coordinator.appStore.selectedDomainID == createdID.domainID,
                    (sizeClass == .regular ? splitRoute : path.last) == .newSession
                else { return }
                if sizeClass == .regular {
                    splitRoute = .session(createdID)
                } else {
                    if !path.isEmpty {
                        path.removeLast()
                    }
                    path.append(.session(createdID))
                }
            }

        case .module(let destination):
            switch destination {
            case .devices:
                DevicesView(
                    coordinator: coordinator,
                    onJoinDomain: sizeClass == .regular ? nil : { openJoin(keepStack: true) }
                )
            case .settings:
                SettingsView(
                    coordinator: coordinator,
                    isSheet: false
                )
            case .tasks:
                AutomationsView(coordinator: coordinator) { openRoute(.automation($0)) }
            }

        case .automation(let id):
            automation(id)
        }
    }

    private func automation(_ id: ScopedTaskID) -> some View {
        AutomationPage(
            coordinator: coordinator, id: id,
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
        showSettingsSheet = false
        if sizeClass == .regular {
            splitRoute = .join
        } else if keepStack {
            path.append(.join)
        } else {
            path = [.join]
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
            case .home: nil
            case .branch(let domainID, _, _, _): domainID
            case .session(let id): id.domainID
            }
        Task {
            if let domain { await coordinator.selectDomain(domain) }
            coordinator.newSession.open(from: entry)
            if sizeClass != .regular, path.last == .newSession { return }
            openRoute(.newSession)
        }
    }

    private func openNotification(_ destination: NotificationDestination) {
        showSettingsSheet = false
        connectLink = nil
        coordinator.wantsPairing = false
        path = []
        switch destination {
        case .session(let id):
            openRoute(.session(id))
            revealSession = id
        case .automation(let id):
            openRoute(.automation(id))
        }
    }

    private func openAppUpdate() {
        if sizeClass == .regular {
            splitRoute = .module(.settings)
            splitDetailPath = NavigationPath([SettingsRoute.about])
        } else {
            settingsPath = [.about]
            showSettingsSheet = true
        }
    }

    private func openRoute(_ route: AppRoute) {
        guard sizeClass == .regular else {
            path.append(route)
            return
        }
        if case .automation(let id) = route {
            // Its list stays under it.
            splitRoute = .module(.tasks)
            splitDetailPath = NavigationPath([id])
        } else {
            splitDetailPath = NavigationPath()
            splitRoute = route
        }
    }
}
