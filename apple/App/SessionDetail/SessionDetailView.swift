import CoveKit
import SwiftUI
import UIKit

/// Session conversation and title actions.
struct SessionDetailView: View {
    @Bindable var coordinator: AppCoordinator
    @Bindable var model: SessionDetailModel
    @State var background: BackgroundModel
    @Environment(\.approvalSessionJump) private var approvalJump
    let isSelected: Bool
    let onOpenSession: (ScopedSessionID) -> Void
    let onNewSessionHere: () -> Void
    let onOpenTask: (String) -> Void
    let topics: TopicRoutes
    /// The topic's tree comes down over a wide window, and is a page of a narrow one.
    let wide: Bool

    private struct ToolFileRequest: Equatable {
        let id = UUID()
        let path: String
        let line: Int?
    }

    @State private var peerOrigin: (agents: [String], revision: Int)?
    @State private var files = false
    @State private var fileRequest: String?
    @State private var toolFileRequest: ToolFileRequest?
    @State private var linked: SessionLinkTarget?
    @State private var readerDestination: SessionReaderDestination?
    @State private var thumbnails = AttachmentThumbnails()
    @State private var previewAttachment: TimelineAttachment?
    @State private var attachmentPage: TimelineAttachment?
    @State private var isRenamingTitle = false
    @State private var copiedID = false
    @ScaledMetric(relativeTo: .headline) private var markSize = CoveTheme.Size.mark
    @ScaledMetric(relativeTo: .headline) private var titleMenuChevron = NavigationTitleWidth.titleMenuChevronBase
    @ScaledMetric(relativeTo: .body) private var scaledIcon = CoveTheme.Size.icon
    @ScaledMetric(relativeTo: .body) private var chatLine = CoveTheme.Chat.lineHeight
    @State private var pageHeights: SessionPageHeights?
    @State private var pageWidth: CGFloat = 0

    private var openAttachment: ConversationAction<TimelineAttachment> {
        ConversationAction { attachmentPage = $0 }
    }

    private var openToolFile: ConversationAction<(path: String, line: Int?)> {
        ConversationAction { target in
            toolFileRequest = ToolFileRequest(path: target.path, line: target.line)
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            if isRenamingTitle {
                InlineTitleEditor(title: displayTitle, onFinish: commitTitleRename)
                    .frame(minHeight: CoveTheme.Size.hit)
                    .padding(.horizontal, CoveTheme.Space.s2)
            }
            if model.header.capabilities.hasChat {
                conversation
            } else {
                Text("Terminal sessions are only available on Desktop")
                    .font(CoveTheme.Typography.body)
                    .foregroundStyle(CoveTheme.Colors.text2)
                    .multilineTextAlignment(.center)
                    .padding(CoveTheme.Space.s2)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .background(CoveTheme.Colors.win.ignoresSafeArea())
        .measurePageWidth($pageWidth)
        .measureSessionPage($pageHeights, chatLine: chatLine)
        // motion rule 8: a message that did not go out.
        .sensoryFeedback(.error, trigger: model.sendFailures)
        .environment(\.eventDomainID, model.domainID)
        .environment(\.sessionFilesEnabled, model.filesOnline)
        .environment(\.sessionDevicePlatform, model.devicePlatform)
        .backgroundRoutes(background, parent: nil, onOpenSession: openPeer)
        .environment(background)
        .environment(thumbnails)
        .environment(model)
        .navigationDestination(isPresented: $files) { SessionFilesView(model: model) }
        .navigationTitle(displayTitle)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .title) {
                HStack(spacing: CoveTheme.Space.tight) {
                    AgentMarkView(
                        agentID: model.header.agentID, state: model.displayDotState, size: markSize
                    )
                    .fixedSize()
                    Text(verbatim: displayTitle)
                        .font(CoveTheme.Typography.headline)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                .capped(.horizontal, at: titleWidthCap)
                .accessibilityElement(children: .combine)
                .accessibilityLabel(Text(verbatim: model.header.spokenTitle))
                .accessibilityIdentifier("session-title")
            }
            if SessionTitleSubtitle.hasContent(branch: model.header.branch, device: model.header.deviceName) {
                ToolbarItem(placement: .subtitle) {
                    SessionTitleSubtitle(branch: model.header.branch, device: model.header.deviceName)
                        .capped(.horizontal, at: subtitleWidthCap)
                }
            }
            if hasTitleMenu {
                ToolbarTitleMenu {
                    sessionActions
                }
            }
            if approvalJump != nil || topic != nil || !model.header.isArchived {
                // One item: of two the bar puts the first away into a menu before it shortens the title.
                ToolbarItem(placement: .topBarTrailing) {
                    HStack(spacing: CoveTheme.Space.s1) {
                        if let topic {
                            TopicTreeButton(
                                coordinator: coordinator, topic: topic, session: model.scopedID, wide: wide,
                                routes: topics)
                        }
                        if let approvalJump {
                            Button(action: approvalJump) {
                                Image(systemName: "bubble.left.and.bubble.right").coveIconFrame(CoveTheme.Size.hit)
                            }.buttonStyle(.coveCircle).glassEffect(.regular, in: Circle()).accessibilityLabel(
                                "COVE_INBOX_JUMP")
                        }
                        if !model.header.isArchived { filesButton }
                    }
                }
                .sharedBackgroundVisibility(.hidden)
            }
        }
        .navigationDestination(item: $readerDestination) { destination in
            SessionReaderView(
                destination: destination, pendingCard: model.header.isInteractive ? model.pendingCard : nil,
                isResponding: model.isResponding, answerFailure: model.answerFailure,
                onAnswer: { card, answer in Task { await model.respond(to: card, with: answer) } },
                session: model
            )
        }
        .navigationDestination(item: $linked) { LinkedFilesPage(model: model, target: $0) }
        .navigationDestination(item: $attachmentPage) { AttachmentFilePage(model: model, attachment: $0) }
        .environment(\.openAttachmentPage, openAttachment)
        .environment(\.openSessionFile, model.filesOnline ? openToolFile : nil)
        .environment(
            \.openURL,
            OpenURLAction { url in
                if let link = SessionFileLink.carried(url) {
                    guard model.filesOnline else { return .discarded }
                    fileRequest = link
                    return .handled
                }
                return ["https", "http", "mailto"].contains(url.scheme?.lowercased() ?? "") ? .systemAction : .discarded
            }
        )
        .task(id: fileRequest) {
            guard let fileRequest else { return }
            let target = await model.linkTarget(fileRequest)
            guard !Task.isCancelled else { return }
            self.fileRequest = nil
            if model.filesOnline { linked = target }
        }
        .task(id: toolFileRequest) {
            guard let request = toolFileRequest else { return }
            let link = await model.resolveToolFile(request.path, line: request.line)
            guard !Task.isCancelled else { return }
            toolFileRequest = nil
            if model.filesOnline { linked = link.map(SessionLinkTarget.file) }
        }
        .sheet(item: $previewAttachment) { attachment in
            AttachmentPreviewSheet(model: model, attachment: attachment)
        }
        .task(id: model.scopedID) {
            coordinator.appStore.activeSessionID = model.scopedID
            coordinator.withdrawLocalSendNotices(for: model.scopedID)
            #if DEBUG
                if approvalJump != nil, let fixture = coordinator.inbox.sampleEvents {
                    coordinator.inbox.showSampleConversation(fixture.turns, in: model)
                    return
                }
                if approvalJump != nil && !coordinator.inbox.sampleCards.isEmpty {
                    coordinator.inbox.showSampleConversation(DebugFixture.approvalConversation, in: model)
                    return
                }
            #endif
            await model.subscribe()
        }
        .onChange(of: isSelected) {
            guard isSelected, let origin = peerOrigin else { return }
            peerOrigin = nil
            coordinator.appStore.activeSessionID = model.scopedID
            coordinator.withdrawLocalSendNotices(for: model.scopedID)
            if origin.revision == model.notificationRevision { background.path = origin.agents }
        }
        .onChange(of: model.notificationRevision) {
            background.panel = false
            files = false
            readerDestination = nil
            linked = nil
            previewAttachment = nil
        }
        .onChange(of: model.header.deviceOnline) {
            if model.header.isArchived && model.header.domainReachable && model.resumePreview != nil {
                Task { await model.loadResumePreview() }
            }
        }
        .onDisappear {
            if background.path.isEmpty && coordinator.appStore.activeSessionID == model.scopedID {
                coordinator.appStore.activeSessionID = nil
            }
        }
    }

    private var filesButton: some View {
        Button {
            files = true
        } label: {
            Image(systemName: "folder")
                .coveIconFrame(CoveTheme.Size.hit)
        }
        .buttonStyle(.coveCircle)
        .glassEffect(.regular, in: Circle())
        .accessibilityLabel("Files")
        .accessibilityIdentifier("session-files")
        .disabled(!model.filesOnline || model.fileRoot == nil)
    }

    private func openPeer(_ id: String) {
        if id == model.sessionID {
            background.path = []
        } else {
            // Pushing a session onto the app path dismisses the view-based Agent destinations.
            if !background.path.isEmpty {
                peerOrigin = (background.path, model.notificationRevision)
                background.path = []
            }
            onOpenSession(ScopedSessionID(domainID: model.domainID, sessionID: id))
        }
    }

    /// The bottom area floats over the conversation (components §7), which scrolls on underneath it.
    private var conversation: some View {
        ChatTimelineView(
            model: model,
            onOpenReader: { readerDestination = $0 },
            onOpenAttachment: { previewAttachment = $0 },
            onOpenSession: openPeer,
            onOpenTask: onOpenTask
        )
        .safeAreaInset(edge: .bottom, spacing: 0) {
            SessionBottomArea(
                model: model,
                onRetryConnection: { Task { await coordinator.retryDomain(id: model.domainID) } },
                onUpdateApp: coordinator.appUpdate.state.showsAboutAction ? { coordinator.requestAppUpdate() } : nil,
                onReadPlan: openCurrentPlanReader,
                onOpenSession: openPeer,
                onReplaceMain: topic.flatMap { $0.main == model.scopedID ? $0 : nil }.map { topic in
                    { topics.replaceMain(topic) }
                },
                onForked: { forkedID in onOpenSession(forkedID) }
            )
            .environment(\.sessionPageHeights, pageHeights)
        }
        .task(id: model.modelMenuTarget) { await model.loadModelMenu() }
        // states.md §2: one wait per notice, for the conversation and the bottom area together.
        .task(id: model.composerNotice) { await model.waitOutComposerNotice() }
    }

    private var showsRestoreAction: Bool {
        model.offersRestore && model.resumePreview?.needs != .location && model.resumePreview?.serviceRemoved != true
    }

    private var hasTitleMenu: Bool {
        !model.header.isArchived || showsRestoreAction
    }

    /// The topic it is in, whose tree is one tap away.
    private var topic: TopicEntry? { coordinator.appStore.topic(of: model.scopedID) }

    /// A conversation in no topic, where there are topics.
    private var canMakeTopic: Bool {
        topic == nil && model.header.capabilities.hasChat
            && coordinator.appStore.domain(id: model.domainID)?.hasModule(.topics) == true
    }

    private var trailingButtonsWidth: CGFloat {
        let count = CGFloat((topic == nil ? 0 : 1) + (model.header.isArchived ? 0 : 1) + (approvalJump == nil ? 0 : 1))
        return count * NavigationTitleWidth.circleButton(scaledIcon: scaledIcon) + max(0, count - 1)
            * CoveTheme.Space.s1
    }

    private var titleWidthCap: CGFloat {
        NavigationTitleWidth.cap(
            pageWidth: pageWidth,
            trailing: trailingButtonsWidth,
            titleMenuChevron: hasTitleMenu ? titleMenuChevron : 0
        )
    }

    private var subtitleWidthCap: CGFloat {
        NavigationTitleWidth.cap(
            pageWidth: pageWidth,
            trailing: trailingButtonsWidth
        )
    }

    @ViewBuilder
    private var sessionActions: some View {
        if model.header.isArchived {
            if showsRestoreAction {
                Button {
                    Task { _ = await model.resumeSession() }
                } label: {
                    Label("Restore Session", systemImage: "arrow.uturn.backward")
                }
                .disabled(!model.canRestore)
            }
        } else {
            if model.header.domainReachable && model.header.deviceOnline {
                Button {
                    onNewSessionHere()
                } label: {
                    Label("New Session Here", systemImage: "square.and.pencil")
                }
            }
            if model.header.capabilities.canSetMeta {
                Button {
                    isRenamingTitle = true
                } label: {
                    Label("Rename", systemImage: "pencil")
                }
            }

            if canMakeTopic {
                Button {
                    topics.make(model.scopedID)
                } label: {
                    Label("Make a Topic", systemImage: "list.bullet.indent")
                }
            }

            Button {
                UIPasteboard.general.string = model.sessionID
                copiedID = true
            } label: {
                Label(copiedID ? "Copied" : "Copy Session ID", systemImage: "doc.on.doc")
            }

            Divider()

            Button(role: .destructive) {
                Task { _ = await model.closeSession() }
            } label: {
                Label("Close Session", systemImage: "xmark.circle")
            }
            .disabled(model.isClosing)
        }
    }

    private var displayTitle: String {
        model.header.displayTitle
    }

    private func commitTitleRename(_ editedTitle: String?) {
        isRenamingTitle = false
        guard let newTitle = editedTitle?.trimmingCharacters(in: .whitespacesAndNewlines),
            !newTitle.isEmpty, newTitle != displayTitle
        else { return }
        Task { await model.rename(to: newTitle) }
    }

    private func openCurrentPlanReader() {
        if let markdown = model.pendingCard?.planMarkdown, !markdown.isEmpty {
            let title = model.pendingCard?.title ?? String(localized: "Plan")
            readerDestination = .plan(title: title, markdown: markdown)
            return
        }
        for turn in model.turns.reversed() {
            for item in turn.items.reversed() {
                if case .planDocument(_, let title, let markdown, _) = item {
                    readerDestination = .plan(title: title, markdown: markdown)
                    return
                }
            }
        }
    }
}
