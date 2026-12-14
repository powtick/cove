import CoveKit
import SwiftUI

/// The rows at the top of the composer's block (`design/components.md` §7):
/// the goal, then each queued message. They sit inside the box, so the
/// conversation never shows through them; the box's own text field follows.
struct ComposerTopRows: View {
    @Bindable var model: SessionDetailModel
    @Environment(BackgroundModel.self) private var background
    @State private var resuming = false

    var body: some View {
        if hasRows {
            VStack(alignment: .leading, spacing: 0) {
                if showsBackground || !(model.header.goalText ?? "").isEmpty {
                    HStack(spacing: 0) {
                        if let goal = model.header.goalText, !goal.isEmpty {
                            goalRow(goal)
                                .padding(.leading, CoveTheme.Space.s2)
                                .padding(.trailing, showsBackground ? 0 : CoveTheme.Space.s2)
                        }
                        if showsBackground { BackgroundEntryButton() }
                    }
                    rule.padding(.horizontal, CoveTheme.Space.s2)
                }
                ForEach(model.queuedInputs) { item in
                    queueRow(item)
                    rule
                }
            }
        }
    }

    private var showsBackground: Bool {
        model.activePreview == nil && model.visibleComposerBlock == nil && background.work.count > 0
    }

    private var hasRows: Bool {
        showsBackground || !(model.header.goalText ?? "").isEmpty || !model.queuedInputs.isEmpty
    }

    private var rule: some View {
        Rectangle()
            .fill(CoveTheme.Colors.hair)
            .frame(height: CoveTheme.Size.hairline)
            .accessibilityHidden(true)
    }

    private var canEditQueue: Bool {
        model.header.canComposePrompt && model.visibleComposerBlock == nil && model.header.capabilities.canEditQueue
    }

    private func goalRow(_ goal: String) -> some View {
        let done = model.header.goalDone
        return HStack(spacing: CoveTheme.Space.s1) {
            Image(systemName: done ? "checkmark.circle.fill" : "target")
                .font(CoveTheme.Typography.footnote)
                .foregroundStyle(done ? CoveTheme.Colors.ok : CoveTheme.Colors.text3)
                .accessibilityHidden(true)
            Text(done ? "Goal reached" : "Goal")
                .foregroundStyle(CoveTheme.Colors.text3)
                .fixedSize()
            Text(goal)
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .font(CoveTheme.Typography.subheadline)
        .foregroundStyle(CoveTheme.Colors.text2)
        .frame(minHeight: CoveTheme.Size.hit)
    }

    private func queueRow(_ item: QueuedInputProjection) -> some View {
        HStack(spacing: CoveTheme.Space.s1) {
            Image(systemName: "clock")
                .foregroundStyle(CoveTheme.Colors.text3)
                .accessibilityLabel("Queued")
            Text(item.text.isEmpty ? String(localized: "Attachments") : item.text)
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
            if item.attachmentCount > 0 {
                Label("\(item.attachmentCount)", systemImage: "paperclip")
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text3)
            }
            if canEditQueue {
                if model.canResumeFirstQueuedInput && item.id == model.queuedInputs.first?.id && !model.awaitingResend {
                    smallButton("Send") {
                        Task {
                            resuming = true
                            defer { resuming = false }
                            await model.resumeQueue()
                        }
                    }
                    .disabled(resuming)
                } else if item.canSteer && !model.awaitingResend {
                    smallButton("Steer Now") {
                        Task { await model.steerQueuedInput(id: item.id) }
                    }
                }
                Button {
                    Task { await model.cancelQueuedInput(id: item.id) }
                } label: {
                    Image(systemName: "xmark")
                        .foregroundStyle(CoveTheme.Colors.text3)
                        .coveIconFrame(CoveTheme.Size.send)
                }
                .buttonStyle(.coveCircle)
                .accessibilityLabel("Withdraw")
            }
        }
        .font(CoveTheme.Typography.subheadline)
        .foregroundStyle(CoveTheme.Colors.text2)
        .padding(.leading, CoveTheme.Space.s2)
        .padding(.trailing, canEditQueue ? 0 : CoveTheme.Space.tight)
        .frame(minHeight: CoveTheme.Size.hit)
    }

    /// A 32pt `fill2` pill with the full 44pt row as its hit area.
    private func smallButton(_ title: LocalizedStringKey, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(CoveTheme.Typography.subheadlineMedium)
                .foregroundStyle(CoveTheme.Colors.text)
                .padding(.horizontal, CoveTheme.Space.s1Half)
                .frame(minHeight: CoveTheme.Size.send)
                .background(CoveTheme.Colors.fill2, in: Capsule())
        }
        .buttonStyle(.covePill)
        .fixedSize()
    }

}
