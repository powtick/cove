import CoveKit
import SwiftUI

/// The hero yields to the composer. While offline the draft stays in the model and the composer folds.
struct NewSessionView: View {
    @Bindable var model: NewSessionModel
    var onUpdateApp: (() -> Void)? = nil
    let onCreated: (ScopedSessionID) -> Void

    @FocusState private var promptFocused: Bool
    @State private var visible = false
    @State private var showEnvironment = false
    @State private var picker: AttachmentPicker?

    var body: some View {
        VStack(spacing: 0) {
            if let message = model.creatingMessage {
                creating(message)
            } else {
                // The middle folds away as a whole when it does not fit (the keyboard is up): never squeezes the box.
                ViewThatFits(in: .vertical) {
                    NewSessionHero(model: model)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                    Color.clear
                }
                .frame(maxHeight: .infinity)
            }
            // Keep one composer in the keyboard's layout through submission.
            bottom
        }
        .background(CoveTheme.Colors.win.ignoresSafeArea())
        .navigationBarTitleDisplayMode(.inline)
        .modifier(NewSessionAgentTitle(model: model))
        .onAppear {
            visible = true
            promptFocused = !model.isCreating
        }
        .onDisappear {
            visible = false
            Task { await model.persistDraft() }
        }
        .task(id: model.modelTarget) { await model.loadModelMenu() }
        .task(id: model.composerNotice) { await model.waitOutComposerNotice() }
        .sheet(isPresented: $showEnvironment, onDismiss: { promptFocused = true }) {
            EnvironmentSheet(model: model) { showEnvironment = false }
        }
        .modifier(
            AttachmentPickers(
                picker: $picker,
                onPhoto: { [domainID = model.target?.domainID] data in
                    guard domainID == model.target?.domainID else { return }
                    await model.addPhoto(data: data)
                },
                onFile: model.addFile(at:)))
    }

    private func creating(_ message: SendingMessageProjection) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: CoveTheme.Space.s2) {
                firstBubble(message)
                if let copy = model.homeCopy {
                    Text("Copying the main repository")
                        .font(CoveTheme.Typography.body)
                        .coveShimmer()
                    if copy.bytes > 0 {
                        let total = copy.totalBytes.flatMap { $0 > 0 ? $0 : nil }
                        if let total {
                            ProgressView(value: Double(min(copy.bytes, total)), total: Double(total))
                                .tint(CoveTheme.Colors.text)
                                .accessibilityLabel("Copying the main repository")
                        }
                        Text(
                            verbatim: [copy.bytes, total].compactMap { $0 }.map {
                                ByteCountFormatter.string(fromByteCount: Int64($0), countStyle: .file)
                            }.joined(separator: " / ")
                        )
                        .font(CoveTheme.Typography.footnote).foregroundStyle(CoveTheme.Colors.text2)
                        .accessibilityIdentifier("topic-copy-bytes")
                    }
                } else {
                    WorkingStatusRow(detail: String(localized: "Creating session"), sinceISO: message.timestampISO)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, CoveTheme.Space.s2)
            .padding(.top, CoveTheme.Space.s1Half)
            .padding(.bottom, CoveTheme.Size.turnGap)
        }
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .defaultScrollAnchor(.top, for: .alignment)
    }

    /// Until there is a session to download from, show the local pictures in the timeline's thumbnail slots.
    /// Files go below the text from the first frame, in the same rows as in the conversation.
    private func firstBubble(_ message: SendingMessageProjection) -> some View {
        let files = TimelineAttachment.files(message.attachments)
        let pictures = model.modelAttachments.filter {
            if case .uploaded(_, .image) = $0.state { return true }
            return false
        }
        return VStack(alignment: .trailing, spacing: CoveTheme.Space.tight) {
            if !pictures.isEmpty {
                AttachmentChipStripView(items: pictures, composer: model, submitted: true)
            }
            if !message.text.isEmpty || !files.isEmpty {
                UserBubbleView(text: message.text, attachments: files, onOpenAttachment: { _ in })
                    .disabled(!files.isEmpty)
            }
        }
    }

    private var bottom: some View {
        VStack(alignment: .leading, spacing: CoveTheme.Space.s1) {
            if !model.isCreating, let notice = model.unknownRequest {
                UnknownRequestBannerView(
                    notice: notice,
                    onCheckStatus: {
                        Task {
                            if let created = await model.checkUnknownRequest(), visible {
                                onCreated(created)
                            }
                        }
                    },
                    onDismiss: { model.dismissUnknownRequest() }
                )
            }

            if !model.isCreating {
                NewSessionTargetBar(model: model, locked: model.visibleComposerBlock != nil) {
                    promptFocused = false
                    showEnvironment = true
                }
            }

            if !model.isCreating, let block = model.visibleComposerBlock {
                strip(block)
            } else {
                NewSessionBox(
                    model: model,
                    promptFocused: $promptFocused,
                    picker: $picker,
                    onSend: send
                )
                .disabled(model.isCreating)
                .padding(.horizontal, model.isCreating ? CoveTheme.Space.s1 : 0)
            }

            if let failure = model.failure {
                FailureLine(failure: failure)
            } else if !model.isCreating, let unavailable = model.unavailableReason, model.visibleComposerBlock == nil {
                Text(verbatim: unavailable.sentence)
                    .font(CoveTheme.Typography.subheadline)
                    .foregroundStyle(CoveTheme.Colors.text2)
                    .padding(.horizontal, CoveTheme.Space.s1)
            }
        }
        .padding(CoveTheme.Space.s1)
        .errorMotion(model.failure != nil)
    }

    /// states.md §2: the target device offline says it is reconnecting, with a spinner and no Retry; the hub
    /// out of reach says what the session page says.
    private func strip(_ block: ComposerBlock) -> some View {
        let reconnecting: String? =
            if case .deviceOffline(let machine) = block {
                String(localized: "\(machine) is offline. Reconnecting")
            } else {
                nil
            }
        let actionTitle: LocalizedStringKey = block.canUpdateApp ? "Update App" : "Retry"
        let onAction: (() -> Void)? =
            block.canRetry
            ? { Task { await model.retryConnection() } }
            : (block.canUpdateApp ? onUpdateApp : nil)
        return ComposerStrip(
            text: reconnecting ?? block.sentence,
            actionTitle: actionTitle,
            onAction: onAction,
            reconnecting: reconnecting != nil
        ) {
            EmptyView()
        }
    }

    private func send() {
        promptFocused = false
        dismissSessionKeyboard()
        Task {
            await model.create { created in
                if visible { onCreated(created) }
            }
        }
    }
}

extension NewSessionUnavailableReason {
    var sentence: String {
        switch self {
        case .homeAway: String(localized: "The device with the main repository is out of reach")
        case .noProjects(let machine): String(localized: "No projects on \(machine) yet")
        case .notInstalled(let machine, let agent): String(localized: "\(agent) is not installed on \(machine)")
        }
    }
}

/// A tap or pointer hover reveals the device and full path for the selected checkout.
private struct NewSessionHero: View {
    let model: NewSessionModel
    @State private var showsWhere = false

    var body: some View {
        VStack(spacing: CoveTheme.Space.s2) {
            if let agent = model.agent {
                AgentHeroMark(agentID: agent.id)
            }
            if let place = model.placeName {
                let location = [model.label?.device, place.path].compactMap { $0 }.joined(separator: " · ")
                Button {
                    showsWhere = true
                } label: {
                    Text(question(place.name))
                        .font(CoveTheme.Typography.title2)
                        .foregroundStyle(CoveTheme.Colors.text)
                        .multilineTextAlignment(.center)
                        .frame(minWidth: CoveTheme.Size.hit, minHeight: CoveTheme.Size.hit)
                        .contentShape(Rectangle())
                        .fixedSize(horizontal: false, vertical: true)
                }
                .buttonStyle(.cove)
                .popover(isPresented: $showsWhere) {
                    Text(verbatim: location)
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text2)
                        .padding(CoveTheme.Space.s1Half)
                        .presentationCompactAdaptation(.popover)
                }
                .help(Text(verbatim: location))
                .accessibilityHint(Text(verbatim: location))
            }
        }
        .padding(.horizontal, CoveTheme.Space.s3)
        .padding(.vertical, CoveTheme.Space.s2)
    }

    /// The question naming the selected checkout with a dashed `text3` line under the name.
    private func question(_ name: String) -> AttributedString {
        let format = String(localized: "What should we do in \(Self.slot)?")
        let parts = format.components(separatedBy: Self.slot)
        var named = AttributedString(name)
        named.underlineStyle = Text.LineStyle(pattern: .dash, color: CoveTheme.Colors.text3)
        var result = AttributedString(parts[0])
        for part in parts.dropFirst() {
            result.append(named)
            result.append(AttributedString(part))
        }
        return result
    }

    /// Stands in for the name while the sentence is split around it.
    private static let slot = "\u{FFFC}"
}

/// Keep the reason next to the failed action and reveal raw diagnostics only on request.
struct FailureLine: View {
    let sentence: String
    let details: String
    /// “Retry”, where asking again can help.
    let again: (() -> Void)?
    @State private var showsDetails = false

    init(sentence: String, details: String, again: (() -> Void)? = nil) {
        self.sentence = sentence
        self.details = details
        self.again = again
    }

    init(failure: SessionFailure) {
        self.init(sentence: failure.sentence, details: failure.details)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
            HStack(alignment: .firstTextBaseline, spacing: CoveTheme.Space.s1) {
                Image(systemName: "exclamationmark.circle.fill")
                    .foregroundStyle(CoveTheme.Colors.err)
                Text(verbatim: sentence)
                    .foregroundStyle(CoveTheme.Colors.text2)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                Spacer(minLength: CoveTheme.Space.s1)
                if let again {
                    Button("Retry", action: again).buttonStyle(.cove).foregroundStyle(CoveTheme.Colors.text)
                }
                if !details.isEmpty {
                    ErrorDetailsButton(expanded: $showsDetails)
                }
            }
            .font(CoveTheme.Typography.subheadline)

            if showsDetails { ErrorDetails(details: details) }
        }
        .padding(.horizontal, CoveTheme.Space.s1)
        // motion: Error appearing
        .transition(.opacity)
    }
}

/// The agent, which the title's menu changes; under it what the topic is going to be called, on the page that starts one.
private struct NewSessionAgentTitle: ViewModifier {
    let model: NewSessionModel
    @State private var pageWidth: CGFloat = 0
    @ScaledMetric(relativeTo: .body) private var size = CoveTheme.Size.mark

    private var branch: String {
        guard !model.usesTopicHome, let target = model.target else { return "" }
        switch target.place {
        case .checkout(let project, let checkout):
            return model.world?.project(project)?.checkout(id: checkout)?.branch ?? ""
        case .fresh(_, let fresh):
            switch fresh.branch {
            case .new(let name, _), .existing(let name): return name
            }
        case .nowhere, .directory, .topicHome: return ""
        }
    }

    func body(content: Content) -> some View {
        content.measurePageWidth($pageWidth).toolbar {
            if model.isCreating, let label = model.label {
                ToolbarItem(placement: .subtitle) {
                    SessionTitleSubtitle(branch: branch, device: label.device)
                        .capped(.horizontal, at: NavigationTitleWidth.cap(pageWidth: pageWidth))
                }
            } else if model.startsTopic {
                ToolbarItem(placement: .subtitle) {
                    Text(verbatim: model.settledTopicName ?? String(localized: "New Topic"))
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text2)
                        .lineLimit(1)
                        .capped(.horizontal, at: NavigationTitleWidth.cap(pageWidth: pageWidth))
                        .accessibilityIdentifier("topic-name")
                }
            }
            ToolbarItem(placement: .title) {
                if let agent = model.agent {
                    HStack(spacing: CoveTheme.Space.tight) {
                        AgentMarkView(agentID: agent.id, size: size)
                        Text(verbatim: agent.name)
                            .font(CoveTheme.Typography.headline)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityLabel(Text(verbatim: agent.name))
                } else {
                    Text("Agent")
                }
            }
            if !model.agents.isEmpty {
                ToolbarTitleMenu { NewSessionAgentPicker(model: model).disabled(model.isCreating) }
            }
        }
    }
}
