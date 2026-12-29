import CoveKit
import SwiftUI

/// Top-level adaptive container (`HomeTabs` on iPhone, `NavigationSplitView` on iPad).
struct RootView: View {
    @Bindable var coordinator: AppCoordinator
    @ObservedObject var notifications: PushNotifications
    @Environment(\.horizontalSizeClass) private var sizeClass

    /// The app opens on the topics; with none to show, `shownTab` is the sessions.
    @State private var tab = HomeTab.topics
    /// The pages over the tabs, and those inside Manage, which keep the tab bar.
    @State private var path: [AppRoute] = []
    @State private var managePath: [AppRoute] = []
    @SceneStorage("home.folds") private var folds = Data()
    @State private var splitRoute: AppRoute?
    @State private var columnVisibility: NavigationSplitViewVisibility = .automatic
    @State private var revealSession: ScopedSessionID?
    @State private var connectLink: String?
    @State private var onboardingLink: String?
    @State private var pendingLaunchLink: String?
    /// What lies over a module in the split view: About, an automation or a plugin.
    @State private var splitDetailPath: [AppRoute] = []
    @State private var visibleDetails: Set<ScopedSessionID> = []
    @State private var topicForm: TopicFormModel?
    /// The new-session page of the topic whose main session is being replaced, kept while it is open.
    @State private var replacement: NewSessionModel?

    private var shownTab: HomeTab { tab == .topics && !coordinator.appStore.hasTopics ? .sessions : tab }
    private var tabChoice: Binding<HomeTab> { Binding(get: { shownTab }, set: { tab = $0 }) }

    /// The page on screen; nil for a tab's own page.
    private var shownRoute: AppRoute? {
        if sizeClass == .regular { return splitRoute }
        return path.last ?? (shownTab == .manage ? managePath.last : nil)
    }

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
                tab = .topics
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
            // A newly created session may reach the list after its detail page opens or closes. From its topic it opens
            // without unfolding anything there.
            if let selection, shownTab != .topics { revealSession = selection }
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
        .sheet(item: $topicForm) { form in
            TopicForm(model: form) { main in showTopicMain(main) }
        }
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
                    WideSidebar(coordinator: coordinator, tab: tabChoice) {
                        topicsScreen
                    } sessions: {
                        sessionListScreen
                    }
                } detail: {
                    NavigationStack(path: $splitDetailPath) {
                        splitRoot
                            .navigationDestination(for: AppRoute.self) { routeDestinationView($0) }
                    }
                }
            } else {
                CoverStack(path: $path) {
                    HomeTabs(coordinator: coordinator, tab: tabChoice) {
                        NavigationStack { topicsScreen }
                    } sessions: {
                        NavigationStack { sessionListScreen }
                    } manage: {
                        NavigationStack(path: $managePath) {
                            ManageView(coordinator: coordinator)
                                .navigationDestination(for: AppRoute.self) { routeDestinationView($0) }
                        }
                    }
                } page: {
                    routeDestinationView($0)
                }
                .ignoresSafeArea()
            }
        }
    }

    @ViewBuilder private var splitRoot: some View {
        if let splitRoute { routeDestinationView(splitRoute) } else { NothingOpen(topics: shownTab == .topics) }
    }

    private var topicsScreen: some View {
        TopicsView(
            coordinator: coordinator, wide: sizeClass == .regular,
            selected: selectedSessionID.flatMap(coordinator.appStore.topic(of:))?.id, routes: topicRoutes,
            onOpenModule: { openRoute(.module($0)) }, onOpenSession: { openRoute(.session($0)) })
    }

    private var topicRoutes: TopicRoutes {
        TopicRoutes(
            open: { topic in show(topic.main, in: topic) },
            openSession: { session, topic in show(session, in: topic) },
            openTree: { openRoute(.topicTree($0.id)) },
            replaceMain: { topic in
                replacement = coordinator.replacement(for: topic)
                openRoute(.replaceMain(topic.id))
            },
            make: { topicForm = TopicFormModel(coordinator: coordinator, from: $0) })
    }

    /// Opens a session of a topic: on a narrow window over the topic's main one, so one step back leads there.
    private func show(_ session: ScopedSessionID, in topic: TopicEntry) {
        Task { await coordinator.selectDomain(topic.id.domainID) }
        guard sizeClass != .regular else { return openRoute(.session(session)) }
        var under = path
        under.cut {
            switch $0 {
            case .session(let id): coordinator.appStore.topic(of: id)?.id == topic.id
            case .topicTree(let id): id == topic.id
            default: false
            }
        }
        path = under + (session == topic.main ? [] : [.session(topic.main)]) + [.session(session)]
    }

    /// A topic was made: right to its main session.
    private func showTopicMain(_ main: ScopedSessionID) {
        tab = .topics
        Task { await coordinator.selectDomain(main.domainID) }
        if sizeClass == .regular { openRoute(.session(main)) } else { path = [.session(main)] }
    }

    private var sessionListScreen: some View {
        SessionListView(
            coordinator: coordinator, wide: sizeClass == .regular,
            selectedSession: selectedSessionID, revealSession: $revealSession, foldData: $folds,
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
                    },
                    topics: topicRoutes,
                    wide: sizeClass == .regular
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
                onUpdateApp: updateApp
            ) { createdID in
                guard coordinator.appStore.selectedDomainID == createdID.domainID,
                    shownRoute == .newSession
                else { return }
                if sizeClass == .regular {
                    splitRoute = .session(createdID)
                } else {
                    path.removeLast()
                    path.append(.session(createdID))
                }
            }

        case .module(let destination):
            ModulePage(
                coordinator: coordinator, module: destination,
                onJoinDomain: sizeClass == .regular ? nil : { openJoin(keepStack: true) },
                onOpen: openRoute, onOpenPlugin: openPluginPage)

        case .topicTree(let id):
            TopicTreeView(
                coordinator: coordinator, topicID: id, current: path.lastSession, routes: topicRoutes,
                onDissolved: { path.removeAll { $0 == .topicTree(id) } })
        case .replaceMain:
            if let replacement {
                NewSessionView(model: replacement, onUpdateApp: updateApp, onCreated: showTopicMain)
            }
        case .about:
            AboutSettingsView(coordinator: coordinator)
        case .automation(let id):
            automation(id)
        case .plugin(let id, let setsUp):
            PluginDetailView(
                coordinator: coordinator, id: id, setsUp: setsUp,
                onInstalled: { replace(route, with: $0, new: $1) }
            )
            .id(id)
        case .pluginOffer(let id):
            PluginOfferPage(coordinator: coordinator, id: id) {
                replace(route, with: $0, new: $1)
            }
        }
    }

    private var updateApp: (() -> Void)? {
        coordinator.appUpdate.state.showsAboutAction ? { coordinator.requestAppUpdate() } : nil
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
        if sizeClass == .regular {
            splitRoute = .join
        } else if keepStack {
            managePath.append(.join)
        } else {
            showManage([.module(.devices), .join])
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

    /// A session in a topic opens in its topic, over the main one; another in the Sessions tab; an automation in Manage
    /// over its list.
    private func openNotification(_ destination: NotificationDestination) {
        connectLink = nil
        coordinator.wantsPairing = false
        let route: AppRoute =
            switch destination {
            case .session(let id): .session(id)
            case .automation(let id): .automation(id)
            }
        if sizeClass == .regular {
            if case .session(let id) = route { tab = coordinator.appStore.topic(of: id) == nil ? .sessions : .topics }
            openRoute(route)
        } else if case .automation = route {
            showManage([.module(.tasks), route])
        } else if case .session(let id) = route, let topic = coordinator.appStore.topic(of: id) {
            tab = .topics
            path = []
            show(id, in: topic)
            return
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
            showManage([.module(.settings), .about])
        }
    }

    /// Manage with these pages open, and nothing over the tabs.
    private func showManage(_ pages: [AppRoute]) {
        tab = .manage
        managePath = pages
        path = []
    }

    /// What a page opens lies over it: over the tabs, or in Manage under the tab bar.
    private func openRoute(_ route: AppRoute) {
        guard sizeClass == .regular else {
            if route.coversTabs || !path.isEmpty { path.append(route) } else { managePath.append(route) }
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
