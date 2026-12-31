import CoveKit
import SwiftUI

/// The topics and the inbox, and where they lead.
extension RootView {
    var topicsScreen: some View {
        TopicsView(
            coordinator: coordinator, wide: sizeClass == .regular,
            selected: selectedSessionID.flatMap(coordinator.appStore.topic(of:))?.id, routes: topicRoutes,
            onOpenModule: { openRoute(.module($0)) }, onOpenSession: { openRoute(.session($0)) })
    }

    var topicRoutes: TopicRoutes {
        TopicRoutes(
            open: { topic in show(topic.main, in: topic) },
            openSession: { session, topic in show(session, in: topic) },
            openTree: { openRoute(.topicTree($0.id)) },
            repositories: { openRoute(.topicRepositories($0.id)) },
            replaceMain: { topic in
                replacement = coordinator.replacement(for: topic)
                openRoute(.replaceMain(topic.id))
            },
            start: {
                let draft = newTopic.flatMap { $0.isUnderWay ? $0 : nil }
                topicForm = TopicFormModel(coordinator: coordinator, left: draft?.topicName ?? "", draft: draft)
            },
            make: { topicForm = TopicFormModel(coordinator: coordinator, from: $0) })
    }

    /// Left with something written, the page is as it was, under the name on the sheet.
    private func openNewTopic(_ form: TopicFormModel) {
        if newTopic?.isUnderWay != true { newTopic = coordinator.newTopic() }
        if let newTopic { form.start(newTopic) }
        openRoute(.newTopic)
    }

    @ViewBuilder var newTopicPage: some View {
        if let newTopic {
            NewSessionView(model: newTopic, onUpdateApp: updateApp) { main in
                if shownRoute == .newTopic { showTopicMain(main) }
            }
        }
    }

    var inboxScreen: some View {
        InboxView(
            coordinator: coordinator, wide: sizeClass == .regular, selected: selectedSessionID,
            onOpenModule: { openRoute(.module($0)) }, onOpen: openEntry, onOpenSession: { openRoute(.session($0)) },
            conversation: { AnyView(routeDestinationView(.session($0), embedded: true)) })
    }

    /// An entry's session, over its topic's main one when it is in a topic; its automation when the run got none.
    private func openEntry(_ item: InboxItem) {
        coordinator.inbox.open(item)
        if let session = item.session {
            if let topic = item.topic.flatMap(coordinator.appStore.topic) { return show(session, in: topic) }
            Task { await coordinator.selectDomain(session.domainID) }
            openRoute(.session(session))
        } else if let task = item.task {
            if sizeClass == .regular {
                openRoute(.automation(task))
            } else {
                showManage([.module(.tasks), .automation(task)])
            }
        }
    }

    /// Opens a session of a topic: on a narrow window over the topic's main one, so one step back leads there.
    func show(_ session: ScopedSessionID, in topic: TopicEntry) {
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

    func topicSheet(_ form: TopicFormModel) -> some View {
        TopicForm(model: form, onNew: openNewTopic, onCreated: showTopicMain)
    }

    /// A topic was made: right to its main session.
    func showTopicMain(_ main: ScopedSessionID) {
        tab = .topics
        Task { await coordinator.selectDomain(main.domainID) }
        if sizeClass == .regular { openRoute(.session(main)) } else { path = [.session(main)] }
    }
}
