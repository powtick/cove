import CoveKit
import SwiftUI

struct EventRoutes {
    let conversation: @MainActor (ScopedSessionID) -> AnyView
    let jump: @MainActor (ScopedSessionID) -> Void
}

extension EnvironmentValues {
    @Entry var eventRoutes: EventRoutes? = nil
}

/// The inbox presents this in a sheet. The plugin history pushes the same content.
struct EventCardView: View {
    let coordinator: AppCoordinator
    @State var model: PluginEventCard
    var fallback: String
    var onJump: ((ScopedSessionID) -> Void)?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.eventRoutes) private var routes
    @State private var opened: ScopedSessionID?
    @State private var expanded = false
    @State private var editing = false
    @State private var environment = false
    @FocusState private var focused: Bool
    @Environment(\.dynamicTypeSize) private var size
    private var plugin: Plugin? { model.info?.plugin }

    var body: some View {
        PluginCardContents(
            domainID: model.domain.id, icon: plugin?.icon, coordinator: coordinator,
            plugin: plugin?.name ?? model.domain.plugins.items[model.plugin]?.name ?? "",
            account: plugin?.account?.name, title: model.event?.title ?? fallback
        ) {
            if let item = model.event {
                EventBody(event: item)
                if !model.earlier.isEmpty {
                    DisclosureGroup(isExpanded: $expanded) {
                        ForEach(model.earlier, id: \.id) { earlier in
                            VStack(alignment: .leading, spacing: CoveTheme.Space.s1) {
                                Divider()
                                Text(verbatim: earlier.title).font(CoveTheme.Typography.headline)
                                EventBody(event: earlier)
                            }
                        }
                    } label: {
                        Text("\(model.earlier.count) earlier")
                    }
                }
            } else if model.gone {
                Text("This event is no longer available")
            } else if model.failure == nil {
                ProgressView()
            }
        } footer: {
            if let session = model.session { recipient(session) }
            if let failure = model.failure {
                Text(verbatim: failure).font(CoveTheme.Typography.footnote).foregroundStyle(CoveTheme.Colors.err)
            }
            if let since = model.sending {
                WorkingStatusRow(detail: String(localized: "Creating session"), sinceISO: since.ISO8601Format())
            } else if model.event != nil && model.delivered == nil && (model.session == nil || model.entry != nil) {
                composer
            }
        }
        .task(id: model.entry?.version) { if model.delivered == nil { await model.read() } }
        .task(id: model.box.modelTarget) { await model.box.loadModelMenu() }
        .sheet(isPresented: $environment) {
            EnvironmentSheet(model: model.box, chooseAgent: true) { environment = false }
        }
        .navigationDestination(item: $opened) { id in
            routes?.conversation(id).toolbar(.visible, for: .navigationBar).environment(
                \.approvalSessionJump, { jump(id) })
        }
    }

    private func jump(_ id: ScopedSessionID) {
        if let onJump {
            onJump(id)
        } else {
            dismiss()
            routes?.jump(id)
        }
    }

    private func recipient(_ id: ScopedSessionID) -> some View {
        HStack(spacing: CoveTheme.Space.s1) {
            Button {
                opened = id
            } label: {
                if let agent = model.recipient?.agent { AgentMarkImage(agentID: agent) }
                Text("Sent to \(model.recipient?.title ?? id.sessionID)").lineLimit(2)
            }.buttonStyle(.cove)
            Button {
                jump(id)
            } label: {
                Image(systemName: "bubble.left.and.bubble.right").coveIconFrame(CoveTheme.Size.hit)
            }.accessibilityLabel("COVE_INBOX_JUMP")
        }.font(CoveTheme.Typography.footnote).foregroundStyle(CoveTheme.Colors.text2)
    }

    @ViewBuilder private var composer: some View {
        @Bindable var card = model
        @Bindable var box = model.box
        if editing {
            let layout =
                size.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: CoveTheme.Space.tight))
                : AnyLayout(HStackLayout(spacing: CoveTheme.Space.s1))
            layout {
                EventDestinationPicker(coordinator: coordinator, domain: model.domain, destination: $card.destination)
                if model.destination.mode == .newSession || model.destination.mode == .newTopic {
                    Button {
                        environment = true
                    } label: {
                        let label = [box.agent?.name, box.label?.device, box.label?.project].compactMap(\.self).joined(
                            separator: " · ")
                        Text(verbatim: label.isEmpty ? String(localized: "Choose Environment") : label).lineLimit(1)
                        Image(systemName: "chevron.down")
                    }.frame(minHeight: CoveTheme.Size.hit)
                }
            }.font(CoveTheme.Typography.footnote).foregroundStyle(CoveTheme.Colors.text2)
        }
        let actions =
            size.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .trailing, spacing: CoveTheme.Space.s1))
            : AnyLayout(HStackLayout(alignment: .bottom, spacing: CoveTheme.Space.s1))
        actions {
            // design-lint: allow H13 Event card caption (states 4)
            TextField("Ask an agent", text: $box.draftText, axis: .vertical)
                .textFieldStyle(.roundedBorder).lineLimit(1...4).focused($focused)
                .onChange(of: focused) { _, value in
                    if value { editing = true } else if box.draftText.isEmpty && !environment { editing = false }
                }
            HStack {
                if editing {
                    Button {
                        Task {
                            if let id = await model.send() {
                                focused = false
                                opened = id
                            }
                        }
                    } label: {
                        Text("Send").foregroundStyle(CoveTheme.Colors.onAccent)
                    }
                    .buttonStyle(.borderedProminent).tint(CoveTheme.Colors.accent).disabled(model.target == nil)
                } else if let row = model.entry {
                    if row.place == .later {
                        Button("Back") { mark(row, .open) }
                    } else {
                        Button("Later") { mark(row, .later) }
                    }
                    Button("Done") { mark(row, .done) }
                }
            }.buttonStyle(.bordered)
        }
    }

    private func mark(_ item: InboxItem, _ target: InboxMove.Target) {
        coordinator.inbox.move(item, to: target)
        dismiss()
    }
}

private struct EventBody: View {
    let event: PluginEvent
    var body: some View {
        let test = event.test == true ? String(localized: "Test") : nil
        let at = TimeFormatter.parseISO8601(event.at.rawValue)?.formatted(date: .abbreviated, time: .shortened)
        Text(verbatim: [test, event.actor?.name, event.source?.name, at].compactMap(\.self).joined(separator: " · "))
            .font(CoveTheme.Typography.footnote).foregroundStyle(CoveTheme.Colors.text2)
        if let blocks = event.blocks, !blocks.isEmpty {
            PluginBlocks(blocks: blocks, selections: .constant([:]))
        } else if let text = event.body ?? event.summary {
            ChatMarkdownView(markdown: text)
        }
        if let link = event.link, let url = URL(string: link.url) {
            Link(destination: url) { Text(verbatim: link.label) }
        }
    }
}
