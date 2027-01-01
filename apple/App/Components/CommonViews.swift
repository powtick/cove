import CoveKit
import SwiftUI
import UIKit

/// The CLI commands the App tells people to run (`docs/architecture/deployment.md`).
enum HubCommand {
    static let setup = "cove hub setup"
    static let upgrade = "cove hub upgrade"
}

extension View {
    func coveSheetList() -> some View {
        listStyle(.insetGrouped)
            .listSectionSpacing(.compact)
            .contentMargins(.top, CoveTheme.Space.s1, for: .scrollContent)
    }

    /// As big as its content along `axis`, at most `cap`. Unlike `.frame(maxWidth:)` or `.frame(maxHeight:)`, it
    /// doesn't grow to fill what it's offered: a table column keeps its own width (and its `---:` alignment)
    /// instead of sharing the row equally, and a short card isn't stretched to the tallest a card may be.
    func capped(_ axis: Axis, at cap: CGFloat) -> some View {
        CappedLayout(axis: axis, cap: cap) { self }
    }
}

private struct CappedLayout: Layout {
    let axis: Axis
    let cap: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let content = subviews.first else { return .zero }
        return content.sizeThatFits(offer(proposal))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, anchor: .topLeading, proposal: offer(ProposedViewSize(bounds.size)))
    }

    /// At most `cap` along the axis; across it a width is passed on and a height left open, so text wraps to the
    /// height it needs.
    private func offer(_ proposal: ProposedViewSize) -> ProposedViewSize {
        switch axis {
        case .horizontal:
            ProposedViewSize(width: cap.isFinite ? min(proposal.width ?? cap, cap) : proposal.width, height: nil)
        case .vertical:
            ProposedViewSize(
                width: proposal.width, height: cap.isFinite ? min(proposal.height ?? cap, cap) : proposal.height)
        }
    }
}

/// A command to run on another computer: mono, selectable, with the copy control beside it.
struct CommandCopyRow: View {
    let command: String
    var copyTitle: String.LocalizationValue = "Copy"
    @State private var copied = false

    var body: some View {
        HStack(spacing: CoveTheme.Space.s1) {
            Text(verbatim: command)
                .font(CoveTheme.Typography.code)
                .foregroundStyle(CoveTheme.Colors.text)
                .textSelection(.enabled)
            Spacer()
            Button(copied ? String(localized: "Copied") : String(localized: copyTitle)) {
                UIPasteboard.general.string = command
                copied = true
            }
            .font(CoveTheme.Typography.footnoteMedium)
            .foregroundStyle(CoveTheme.Colors.text)
            .buttonStyle(.coveWords)
        }
    }
}

/// A status mark in Cove's semantic palette (foundations §Colors): running the turning `RunningSpinner`, always at
/// `spin` whatever `size` says; needs you, error and done-unseen solid dots (`wait`, `err`, `ok`); unknown state a
/// hollow `text3` ring; idle draws nothing.
struct StatusDotView: View {
    let state: SessionDotState
    let size: CGFloat
    @ScaledMetric(relativeTo: .body) private var spinSize = CoveTheme.Size.spin

    init(state: SessionDotState, size: CGFloat = CoveTheme.Size.dot) {
        self.state = state
        self.size = size
    }

    var body: some View {
        switch state {
        case .none:
            EmptyView()
        case .running:
            RunningSpinner(size: spinSize)
        case .offline:
            Circle()
                .strokeBorder(CoveTheme.Colors.text3, lineWidth: CoveTheme.Size.selectedStroke)
                .frame(width: size, height: size)
                .accessibilityHidden(true)
        case .waiting, .error, .unread:
            Circle()
                .fill(
                    state == .waiting
                        ? CoveTheme.Colors.wait : state == .error ? CoveTheme.Colors.err : CoveTheme.Colors.ok
                )
                .frame(width: size, height: size)
                .accessibilityHidden(true)
        }
    }
}

/// Subtle neutral capsule tag for device, domain, or branch context (`design/components.md` §1).
struct PlaceTagView: View {
    let text: String

    var body: some View {
        Text(text)
            .font(CoveTheme.Typography.footnote)
            .foregroundStyle(CoveTheme.Colors.text2)
            .lineLimit(1)
            .padding(.horizontal, CoveTheme.Space.s1)
            .frame(minHeight: CoveTheme.Size.tag)
            .background(CoveTheme.Colors.fill, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.tag))
    }
}

/// Horizontal staged attachment strip shared by `SessionBottomArea` and `NewSessionView`.
struct AttachmentChipStripView: View {
    let items: [DraftAttachmentItem]
    let composer: any AttachmentComposer
    var submitted = false

    var body: some View {
        if !items.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: CoveTheme.Space.s1) {
                    ForEach(items) { item in
                        AttachmentChipItemView(
                            item: item,
                            submitted: submitted,
                            onRemove: { composer.removeAttachment(id: item.id) },
                            onRetry: { Task { await composer.retryAttachment(id: item.id) } },
                            onToggleSendAsFile: { composer.toggleSendAsFile(id: item.id) }
                        )
                    }
                }
                .padding(.horizontal, submitted ? 0 : CoveTheme.Space.s1Half)
                .padding(.vertical, submitted ? 0 : CoveTheme.Space.tight)
            }
            .defaultScrollAnchor(submitted ? .trailing : .leading)
            .fixedSize(horizontal: false, vertical: submitted)
        }
    }
}

private struct AttachmentChipItemView: View {
    let item: DraftAttachmentItem
    let submitted: Bool
    let onRemove: () -> Void
    let onRetry: () -> Void
    let onToggleSendAsFile: () -> Void
    @State private var showsImage = false

    var body: some View {
        ZStack(alignment: .topTrailing) {
            if submitted {
                attachment
            } else {
                attachment.contextMenu {
                    if item.isImage {
                        if item.sendAsFile {
                            Button("Send as Image", action: onToggleSendAsFile)
                        } else {
                            Button("Send as File", action: onToggleSendAsFile)
                        }
                    }
                    if case .failed = item.state {
                        Button("Retry", action: onRetry)
                    }
                    Button("Remove", role: .destructive, action: onRemove)
                }
                Button(action: onRemove) {
                    Image(systemName: "xmark.circle.fill")
                        .font(CoveTheme.Typography.subheadline)
                        .foregroundStyle(CoveTheme.Colors.text2, CoveTheme.Colors.surface)
                }
                .buttonStyle(.coveWords)
                .accessibilityLabel(String(localized: "Remove \(item.name)"))
            }
        }
    }

    @ViewBuilder
    private var attachment: some View {
        if item.isImage && !item.sendAsFile, let uiImage = UIImage(data: item.data) {
            Button {
                showsImage = true
            } label: {
                Image(uiImage: uiImage)
                    .resizable()
                    .scaledToFill()
                    .frame(width: CoveTheme.Size.thumb, height: CoveTheme.Size.thumb)
                    .clipShape(RoundedRectangle(cornerRadius: CoveTheme.Radius.row))
            }
            .buttonStyle(.cove)
            .accessibilityLabel(item.name)
            .overlay { attachmentStatusOverlay }
            .sheet(isPresented: $showsImage) { AttachmentImage(image: uiImage, name: item.name) }
        } else {
            Group {
                if let fileAction { Button(action: fileAction) { file }.buttonStyle(.cove) } else { file }
            }
            .sheet(isPresented: $showsImage) {
                if let image = UIImage(data: item.data) {
                    AttachmentImage(image: image, name: item.name)
                }
            }
        }
    }

    /// What a tap on a file does: another try once it failed, a look at a picture that goes as a file.
    private var fileAction: (() -> Void)? {
        if case .failed = item.state { return onRetry }
        return item.isImage && !item.data.isEmpty ? { showsImage = true } : nil
    }

    private var file: some View {
        HStack(spacing: CoveTheme.Space.s1) {
            Image(systemName: "doc")
                .font(CoveTheme.Typography.subheadline)
                .foregroundStyle(CoveTheme.Colors.text2)
            VStack(alignment: .leading, spacing: 0) {
                Text(item.name)
                    .font(CoveTheme.Typography.footnoteMedium)
                    .foregroundStyle(CoveTheme.Colors.text)
                    .lineLimit(1)
                if let subtitleText {
                    Text(subtitleText)
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(isErrorState ? CoveTheme.Colors.err : CoveTheme.Colors.text3)
                        .lineLimit(1)
                }
            }
            Spacer(minLength: CoveTheme.Space.tight)
        }
        .padding(.leading, CoveTheme.Space.s1)
        .padding(.trailing, CoveTheme.Space.s3)
        .frame(maxWidth: CoveTheme.Size.file, minHeight: CoveTheme.Size.thumb)
        .background(CoveTheme.Colors.fill, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.row))
        .overlay {
            RoundedRectangle(cornerRadius: CoveTheme.Radius.row)
                .strokeBorder(
                    isErrorState ? CoveTheme.Colors.err : CoveTheme.Colors.hair,
                    lineWidth: CoveTheme.Size.stroke
                )
        }
    }

    @ViewBuilder
    private var attachmentStatusOverlay: some View {
        switch item.state {
        case .uploading:
            RoundedRectangle(cornerRadius: CoveTheme.Radius.row)
                .fill(CoveTheme.Colors.scrim)
                .overlay { ProgressView().tint(CoveTheme.Colors.onAccent) }
        case .failed:
            Button(action: onRetry) {
                RoundedRectangle(cornerRadius: CoveTheme.Radius.row)
                    .fill(CoveTheme.Colors.errBg)
                    .overlay {
                        Image(systemName: "arrow.clockwise")
                            .foregroundStyle(CoveTheme.Colors.err)
                    }
            }
            .buttonStyle(.cove)
        case .tooLarge:
            RoundedRectangle(cornerRadius: CoveTheme.Radius.row)
                .strokeBorder(CoveTheme.Colors.err, lineWidth: CoveTheme.Size.selectedStroke)
        case .uploaded:
            RoundedRectangle(cornerRadius: CoveTheme.Radius.row)
                .strokeBorder(CoveTheme.Colors.hair, lineWidth: CoveTheme.Size.hairline)
                .allowsHitTesting(false)
        }
    }

    private var isErrorState: Bool {
        switch item.state {
        case .failed, .tooLarge: return true
        default: return false
        }
    }

    private var subtitleText: String? {
        switch item.state {
        case .uploading(let progress):
            return "\(Int((progress * 100).rounded()))%"
        case .uploaded:
            // The size of an automation's file is not kept with it.
            return item.sizeBytes > 0 ? TimeFormatter.fileSize(bytes: item.sizeBytes) : nil
        case .failed:
            return String(localized: "Retry")
        case .tooLarge:
            return String(localized: "Too large")
        }
    }
}

/// Localized display helpers translating `CoveKit` formatting tokens into UI copy.
enum CoveCopy {
    static func shortTime(iso: String, now: Date = Date()) -> String {
        switch TimeFormatter.shortTimeToken(iso: iso, now: now) {
        case .now:
            return String(localized: "now")
        case .minutes(let n):
            return String(localized: "\(n)m")
        case .hours(let n):
            return String(localized: "\(n)h")
        case .days(let n):
            return String(localized: "\(n)d")
        case .date(let date):
            return date.formatted(.dateTime.month(.abbreviated).day())
        }
    }

    static func duration(seconds: Double) -> String {
        let comps = TimeFormatter.durationComponents(seconds: seconds)
        if comps.minutes > 0 {
            return String(localized: "\(comps.minutes)m \(comps.seconds)s")
        }
        return String(localized: "\(comps.seconds)s")
    }

    static func toolDuration(ms: Int) -> String {
        switch TimeFormatter.toolDuration(ms: ms) {
        case .subTenSeconds(let tenths):
            return String(localized: "\(tenths)s")
        case .minutesSeconds(let minutes, let seconds):
            if minutes > 0 {
                return String(localized: "\(minutes)m \(seconds)s")
            }
            return String(localized: "\(seconds)s")
        }
    }

    /// What VoiceOver reads for a session's state (`design/components.md` §1). Out of reach it is unknown: "Device
    /// offline" when it is the device's node, "State unknown" when the hub.
    static func stateLabel(_ state: SessionDotState, deviceOffline: Bool) -> String {
        switch state {
        case .waiting: return String(localized: "needs action")
        case .error: return String(localized: "error")
        case .unread: return String(localized: "unread")
        case .running: return String(localized: "running")
        case .offline: return deviceOffline ? String(localized: "Device offline") : String(localized: "State unknown")
        case .none: return String(localized: "idle")
        }
    }

    static func formError(_ error: FormFieldError) -> String {
        switch error {
        case .number: return String(localized: "Enter a number")
        case .integer: return String(localized: "Enter a whole number")
        case .range(let min, let max): return String(localized: "Between \(formatNum(min)) and \(formatNum(max))")
        case .atLeast(let min): return String(localized: "At least \(formatNum(min))")
        case .atMost(let max): return String(localized: "At most \(formatNum(max))")
        case .length(let min, let max): return String(localized: "\(min) to \(max) characters")
        case .lengthAtLeast(let min): return String(localized: "At least \(min) characters")
        case .lengthAtMost(let max): return String(localized: "At most \(max) characters")
        case .pick(let min, let max): return String(localized: "Pick \(min) to \(max)")
        case .pickAtLeast(let min): return String(localized: "Pick at least \(min)")
        case .pickAtMost(let max): return String(localized: "Pick at most \(max)")
        }
    }

    private static func formatNum(_ value: Double) -> String {
        value.rounded() == value ? String(Int(value)) : String(value)
    }
}
