import CoveKit
import SwiftUI

/// The hero yields to the composer. While offline the draft stays in the model and the composer folds.
struct NewSessionView: View {
    @Bindable var model: NewSessionModel
    var onUpdateApp: (() -> Void)? = nil
    /// On the page that starts a topic: a session that is there leads it instead; nil while there is none.
    var onExisting: (() -> Void)? = nil
    let onCreated: (ScopedSessionID) -> Void

    @FocusState private var promptFocused: Bool
    @State private var showEnvironment = false
    @State private var picker: AttachmentPicker?

    var body: some View {
        VStack(spacing: 0) {
            if let since = model.creatingSince {
                creating(since: since)
            } else {
                if model.startsTopic {
                    NewTopicName(model: model) { promptFocused = true }
                }
                // The middle folds away as a whole when it does not fit (the keyboard is up): never squeezes the box.
                ViewThatFits(in: .vertical) {
                    NewSessionHero(model: model)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                    Color.clear
                }
                .frame(maxHeight: .infinity)

                bottom
            }
        }
        .background(CoveTheme.Colors.win.ignoresSafeArea())
        .navigationBarTitleDisplayMode(.inline)
        .modifier(NewSessionAgentTitle(model: model))
        .toolbar {
            if let onExisting, !model.isCreating {
                ToolbarItem(placement: .topBarTrailing) { Button("Existing…", action: onExisting) }
            }
        }
        .onAppear { promptFocused = true }
        .onDisappear { Task { await model.persistDraft() } }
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

    private func creating(since: Date) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: CoveTheme.Space.s2) {
                AttachmentChipStripView(
                    items: model.modelAttachments.filter(\.isReadyToSend), composer: model, submitted: true)
                if !model.draftText.isEmpty {
                    UserBubbleView(text: model.draftText, attachments: [], onOpenAttachment: { _ in })
                }
                WorkingStatusRow(detail: String(localized: "Creating session"), sinceISO: since.ISO8601Format())
            }
            .padding(CoveTheme.Space.s2)
        }
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .defaultScrollAnchor(.top, for: .alignment)
    }

    private var bottom: some View {
        VStack(alignment: .leading, spacing: CoveTheme.Space.s1) {
            if let notice = model.unknownRequest {
                UnknownRequestBannerView(
                    notice: notice,
                    onCheckStatus: {
                        Task {
                            if let created = await model.checkUnknownRequest() {
                                onCreated(created)
                            }
                        }
                    },
                    onDismiss: { model.dismissUnknownRequest() }
                )
            }

            NewSessionTargetBar(model: model, locked: model.visibleComposerBlock != nil) {
                promptFocused = false
                showEnvironment = true
            }

            if let block = model.visibleComposerBlock {
                strip(block)
            } else {
                NewSessionBox(
                    model: model,
                    promptFocused: $promptFocused,
                    picker: $picker,
                    onSend: send
                )
            }

            if let failure = model.failure {
                FailureLine(failure: failure)
            } else if let unavailable = model.unavailableReason, model.visibleComposerBlock == nil {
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
            if let created = await model.create() {
                onCreated(created)
            }
        }
    }
}

extension NewSessionUnavailableReason {
    var sentence: String {
        switch self {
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

/// The name of the topic the page starts; left empty it takes the first words of the message, shown as they are written.
private struct NewTopicName: View {
    @Bindable var model: NewSessionModel
    let onDone: () -> Void

    var body: some View {
        let first = model.defaultTopicName
        TextField(
            "Topic name", text: $model.topicName,
            // design-lint: allow H13 states.md §4: the name it gets when none is written.
            prompt: first.isEmpty ? Text("Topic name") : Text(verbatim: first)
        )
        .font(CoveTheme.Typography.body)
        .submitLabel(.next)
        .onSubmit(onDone)
        .padding(.horizontal, CoveTheme.Space.s1Half)
        .frame(minHeight: CoveTheme.Size.field)
        .background(CoveTheme.Colors.fill2, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.field))
        .padding(.horizontal, CoveTheme.Space.s2)
        .padding(.top, CoveTheme.Space.s1)
        .accessibilityIdentifier("topic-name")
    }
}

/// Keep the reason next to the failed action and reveal raw diagnostics only on request.
struct FailureLine: View {
    let sentence: String
    let details: String
    @State private var showsDetails = false

    init(sentence: String, details: String) {
        self.sentence = sentence
        self.details = details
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

private struct NewSessionAgentTitle: ViewModifier {
    let model: NewSessionModel
    @ScaledMetric(relativeTo: .body) private var size = CoveTheme.Size.mark

    func body(content: Content) -> some View {
        content.toolbar {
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
            if model.creatingSince == nil && !model.agents.isEmpty {
                ToolbarTitleMenu { NewSessionAgentPicker(model: model) }
            }
        }
    }
}
