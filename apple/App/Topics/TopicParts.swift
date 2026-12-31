import CoveKit
import SwiftUI

/// What the topic pages ask of the app's navigation (design/topics.md §7).
struct TopicRoutes {
    /// Its main session.
    let open: (TopicEntry) -> Void
    /// Any of its sessions; one step back from there is the main one.
    let openSession: (ScopedSessionID, TopicEntry) -> Void
    /// The page of who sent out whom, where it is a page.
    let openTree: (TopicEntry) -> Void
    let repositories: (TopicEntry) -> Void
    /// The page its next main session is started on.
    let replaceMain: (TopicEntry) -> Void
    /// Starts one: with a new session, or one that is there.
    let start: () -> Void
    /// The form that makes one of a session.
    let make: (ScopedSessionID) -> Void
}

/// What a topic's row ends with (topics §1): how many of its sessions wait for the user, else its most urgent state.
struct TopicMark: View {
    let lead: SessionDotState
    let waiting: Int

    var body: some View {
        if waiting > 0 {
            Text(verbatim: "\(waiting)")
                .font(CoveTheme.Typography.footnoteMedium)
                .monospacedDigit()
                .foregroundStyle(CoveTheme.Colors.win)
                .padding(.horizontal, CoveTheme.Space.tight)
                .frame(minWidth: CoveTheme.Size.tag, minHeight: CoveTheme.Size.tag)
                .background(CoveTheme.Colors.wait, in: Capsule())
        } else {
            RowStatusMark(state: lead)
        }
    }

    /// The same, said aloud; empty with nothing to say.
    var spoken: String {
        if waiting > 0 { return "\(waiting) \(CoveCopy.stateLabel(.waiting, deviceOffline: false))" }
        return lead == .none ? "" : CoveCopy.stateLabel(lead, deviceOffline: false)
    }
}

/// Renaming, another main session and dissolving, the same from a topic's card and from its tree.
struct TopicActions: ViewModifier {
    let coordinator: AppCoordinator
    @Binding var asked: Ask?

    enum Ask: Hashable {
        case rename(TopicEntry)
        case dissolve(TopicEntry)

        var topic: TopicEntry {
            switch self {
            case .rename(let topic), .dissolve(let topic): topic
            }
        }
    }

    @State private var name = ""

    private var renaming: Binding<Bool> { shows { if case .rename = $0 { true } else { false } } }
    private var dissolving: Binding<Bool> { shows { if case .dissolve = $0 { true } else { false } } }

    private func shows(_ matches: @escaping (Ask) -> Bool) -> Binding<Bool> {
        Binding(get: { asked.map(matches) == true }, set: { if !$0, asked.map(matches) == true { asked = nil } })
    }

    func body(content: Content) -> some View {
        content
            .onChange(of: asked) { _, ask in if case .rename(let topic) = ask { name = topic.name } }
            .alert("Rename", isPresented: renaming, presenting: asked?.topic) { topic in
                TextField("", text: $name).accessibilityLabel("Topic name")
                Button("Save") { Task { await coordinator.renameTopic(topic, to: name) } }
                    .disabled(name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                Button("Cancel", role: .cancel) {}
            }
            .alert(
                Text("Dissolve topic “\(asked?.topic.name ?? "")”?"), isPresented: dissolving, presenting: asked?.topic
            ) { topic in
                let open = openSessions(of: topic).count
                Button(open > 0 ? "Dissolve Only" : "Dissolve Topic") { dissolve(topic, closing: false) }
                if open > 0 {
                    Button("Dissolve and Close Sessions") { dissolve(topic, closing: true) }
                }
                Button("Cancel", role: .cancel) {}
            } message: { topic in
                Text(verbatim: consequence(topic))
            }
            .alert(
                Text(verbatim: coordinator.topicFailure?.sentence ?? ""),
                isPresented: Binding(
                    get: { coordinator.topicFailure != nil }, set: { if !$0 { coordinator.topicFailure = nil } })
            ) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(verbatim: coordinator.topicFailure?.details ?? "")
            }
    }

    private func openSessions(of topic: TopicEntry) -> [SessionListEntry] {
        coordinator.appStore.domain(id: topic.id.domainID)?.sessionListEntries
            .filter { $0.topic == topic.id && $0.archivedAt == nil } ?? []
    }

    private func consequence(_ topic: TopicEntry) -> String {
        let open = openSessions(of: topic)
        let away = open.count { $0.dotState == .offline }
        if open.isEmpty { return String(localized: "All its sessions are closed and stay in the archive") }
        guard away > 0 else {
            return String(localized: "\(open.count) sessions are still open. Close them too?")
        }
        return String(
            localized:
                "\(open.count) sessions are still open. Close them too? \(away) of them are on a device out of reach and close once it is back"
        )
    }

    private func dissolve(_ topic: TopicEntry, closing: Bool) {
        Task { await coordinator.dissolveTopic(topic, closing: closing) }
    }
}

/// The items of a topic's menu.
struct TopicMenuItems: View {
    let topic: TopicEntry
    @Binding var asked: TopicActions.Ask?
    let routes: TopicRoutes

    var body: some View {
        options
        Button("Replace Main Session", systemImage: "arrow.triangle.2.circlepath") { routes.replaceMain(topic) }
        Divider()
        Button("Dissolve Topic", systemImage: "rectangle.stack.badge.minus") { asked = .dissolve(topic) }
    }

    @ViewBuilder var options: some View {
        Button("Rename", systemImage: "pencil") { asked = .rename(topic) }
        if topic.home != nil || topic.repos != nil {
            Button("Repositories", systemImage: "folder") { routes.repositories(topic) }
        }
    }
}
