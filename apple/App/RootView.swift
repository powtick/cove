import CoveKit
import SwiftUI

/// Navigation destinations pushed on compact layouts (iPhone) or displayed in detail column on iPad.
enum AppRoute: Hashable {
    case session(ScopedSessionID)
    case newSession
    case join
    case module(HomeModuleDestination)
}

/// Top-level adaptive container (`NavigationStack` on iPhone, `NavigationSplitView` on iPad).
struct RootView: View {
    @Bindable var coordinator: AppCoordinator
    @ObservedObject var notifications: PushNotifications
    @Environment(\.horizontalSizeClass) private var sizeClass

    // Control-Command-1 through 9 in pairing order (design/modules.md §1).
    private static let domainShortcuts = "123456789"

    @State private var path: [AppRoute] = []
    @State private var splitRoute: AppRoute?
    @State private var columnVisibility: NavigationSplitViewVisibility = .automatic
    @State private var revealSession: ScopedSessionID?
    @State private var connectLink: String?
    @State private var onboardingLink: String?
    @State private var pendingLaunchLink: String?
    @State private var showSettingsSheet = false
    @State private var settingsPath: [SettingsRoute] = []
    @State private var splitDetailPath: [SettingsRoute] = []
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

    private var devicesDomain: String? {
        guard (sizeClass == .regular ? splitRoute : path.last) == .module(.devices) else { return nil }
        return coordinator.appStore.selectedDomainID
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
                        if sizeClass == .regular && coordinator.appStore.isMultiDomain {
                            ForEach(Array(zip(Self.domainShortcuts, coordinator.appStore.domains)), id: \.1.id) {
                                key, domain in
                                Button(domain.record.name) { switchDomain(domain.id) }
                                    .keyboardShortcut(
                                        KeyEquivalent(key), modifiers: [.control, .command]
                                    )
                                    .hidden()
                            }
                        }
                        Button("New Session") {
                            if case .newSession = (sizeClass == .regular ? splitRoute : path.last) { return }
                            openNewSession(from: .home)
                        }
                        .keyboardShortcut("n", modifiers: .command)
                        .hidden()
                    }
            }
        }
        .onChange(of: coordinator.appStore.selectedDomainID) { old, current in
            guard let old, old != current else { return }
            if coordinator.appStore.domain(id: old) == nil {
                path = []
                splitRoute = nil
                showSettingsSheet = false
            }
            if revealSession?.domainID != current { revealSession = nil }
            if case .session(let id) = path.last, id.domainID != current { path = [] }
            if case .session(let id) = splitRoute, id.domainID != current { splitRoute = nil }
        }
        .onChange(of: devicesDomain) { previous, current in
            Task {
                if let previous { await coordinator.setDeviceResourcesLive(false, domainID: previous) }
                if let current, current == devicesDomain {
                    await coordinator.setDeviceResourcesLive(true, domainID: current)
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
                    }
                }
                // The split view owns the pushed detail pages. Reset it while retaining sidebar visibility.
                .id(coordinator.appStore.selectedDomainID)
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

    @ViewBuilder
    private var sessionListScreen: some View {
        if let domain = coordinator.appStore.currentDomain {
            SessionListView(
                coordinator: coordinator, domain: domain,
                selectedSession: selectedSessionID, revealSession: $revealSession,
                onOpenSession: { id in
                    if id.domainID == coordinator.appStore.selectedDomainID { openRoute(.session(id)) }
                },
                onOpenNewSession: openNewSession,
                onOpenModule: { module in
                    if module == .settings && sizeClass != .regular {
                        settingsPath = []
                        showSettingsSheet = true
                    } else {
                        splitDetailPath = []
                        openRoute(.module(module))
                    }
                },
                onOpenConnect: { openJoin() }, onSwitchDomain: switchDomain
            ).id(domain.id)
        }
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
                    onOpenTask: { _ in openRoute(.module(.tasks)) }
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
                .id(coordinator.appStore.selectedDomainID)
            case .settings:
                SettingsView(
                    coordinator: coordinator,
                    isSheet: false
                )
            case .tasks:
                TasksPlaceholderView(coordinator: coordinator)
            }
        }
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

    private func switchDomain(_ id: String) {
        guard let previous = coordinator.appStore.selectedDomainID, previous != id else { return }
        if sizeClass == .regular, let route = splitRoute {
            switch route {
            case .session(let session): coordinator.appStore.rememberSessionRoute(.session(session))
            case .newSession: coordinator.appStore.rememberSessionRoute(.newSession)
            case .module, .join: break
            }
        }
        Task {
            await coordinator.selectDomain(id)
            guard coordinator.appStore.selectedDomainID == id, sizeClass == .regular else { return }
            if case .module = splitRoute { return }
            switch coordinator.appStore.restoreSessionRoute() {
            case .session(let session): splitRoute = .session(session)
            case .newSession: splitRoute = .newSession
            case nil:
                if let lead = coordinator.appStore.currentDomain?.sessionListEntries
                    .filter({ $0.archivedAt == nil }).max(by: { $0.dotState.urgencyRank < $1.dotState.urgencyRank })
                {
                    splitRoute = .session(lead.scopedID)
                } else {
                    openNewSession(from: .home)
                }
            }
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

    /// Every New Session lands on the one page, its target set by where it came from (components §11).
    private func openNewSession(from entry: NewSessionEntry) {
        coordinator.newSession.open(from: entry)
        if sizeClass != .regular, path.last == .newSession { return }
        openRoute(.newSession)
    }

    private func openNotification(_ id: ScopedSessionID) {
        showSettingsSheet = false
        connectLink = nil
        coordinator.wantsPairing = false
        if sizeClass == .regular {
            splitRoute = .session(id)
        } else {
            path = [.session(id)]
        }
        revealSession = id
    }

    private func openAppUpdate() {
        if sizeClass == .regular {
            splitRoute = .module(.settings)
            splitDetailPath = [.about]
        } else {
            settingsPath = [.about]
            showSettingsSheet = true
        }
    }

    private func openRoute(_ route: AppRoute) {
        if sizeClass == .regular {
            splitDetailPath = []
            splitRoute = route
        } else {
            path.append(route)
        }
    }
}
