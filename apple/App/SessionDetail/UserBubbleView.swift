import CoveKit
import SwiftUI
import UIKit

/// A message you sent (components §6): a light bubble on the right, at most 85% of the column, nothing written
/// above it unless it came from another device. A failure sits below the whole message, including attachments.
struct UserBubbleView: View {
    let text: String
    let attachments: [TimelineAttachment]
    /// The other device it was sent from, or nil when it was this one.
    var deviceLabel: String?
    var clock = ""
    var failure: SessionFailure?
    /// Resend is offered only while the session can send.
    var canResend = false
    var onResend: (() -> Void)?
    var onDelete: (() -> Void)?
    var onRewind: (() -> Void)?
    var onFork: (() -> Void)?
    let onOpenAttachment: (TimelineAttachment) -> Void

    var body: some View {
        VStack(alignment: .trailing, spacing: CoveTheme.Space.tight) {
            if let deviceLabel, !deviceLabel.isEmpty {
                Text(verbatim: deviceLabel)
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text3)
            }
            if attachments.contains(where: \.isImage) {
                AttachmentRow(attachments: attachments.filter(\.isImage), onOpen: onOpenAttachment)
            }
            if !text.isEmpty {
                bubble
                    .containerRelativeFrame(.horizontal, alignment: .trailing) { width, _ in
                        width * BubbleWidth.fraction
                    }
            }
            AttachmentFileRows(attachments: attachments, onOpen: onOpenAttachment)
                .containerRelativeFrame(.horizontal, alignment: .trailing) { width, _ in width * BubbleWidth.fraction }
            if let failure {
                SendFailureRow(failure: failure, onResend: canResend ? onResend : nil)
                    // motion: Error appearing
                    .contextMenu { menu }.transition(.opacity)
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .accessibilityElement(children: .contain)
        .errorMotion(failure != nil)
    }

    private var bubble: some View {
        Text(text)
            .font(CoveTheme.Typography.chat)
            .foregroundStyle(CoveTheme.Colors.prose)
            .padding(.horizontal, CoveTheme.Space.s2)
            .padding(.vertical, CoveTheme.Space.s1)
            .background(CoveTheme.Colors.fill2, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.bubble))
            .contextMenu { menu }
    }

    @ViewBuilder
    private var menu: some View {
        if failure != nil {
            if let onDelete {
                Button(role: .destructive, action: onDelete) {
                    Label("Delete", systemImage: "trash")
                }
            }
        } else {
            if !clock.isEmpty {
                Text(verbatim: clock)
            }
            Button {
                UIPasteboard.general.string = text
            } label: {
                Label("Copy", systemImage: "doc.on.doc")
            }
            if let onRewind {
                Button(action: onRewind) {
                    Label("Rewind to Here", systemImage: "arrow.uturn.backward")
                }
            }
            if let onFork {
                Button(action: onFork) {
                    Label("Fork from Here", systemImage: "arrow.triangle.branch")
                }
            }
        }
    }
}

/// How wide a bubble may grow on the phone (components §6: 85% of the column).
private enum BubbleWidth {
    static let fraction: CGFloat = 0.85
}

/// A message's files after its body (design/files.md §8): one outlined group, a row each with the file's icon, name
/// and size and Quick Look; the row opens the copy sent with the message. Each attachment once (by `ref`).
struct AttachmentFileRows: View {
    @Environment(\.openAttachmentPage) private var openPage
    let attachments: [TimelineAttachment]
    /// The eye: the system's preview of the copy.
    let onOpen: (TimelineAttachment) -> Void

    var body: some View {
        let files = TimelineAttachment.files(attachments)
        if !files.isEmpty {
            VStack(spacing: 0) {
                ForEach(Array(files.enumerated()), id: \.element.id) { index, file in
                    if index > 0 { Rectangle().fill(CoveTheme.Colors.hair).frame(height: CoveTheme.Size.hairline) }
                    row(file)
                }
            }
            .overlay(
                RoundedRectangle(cornerRadius: CoveTheme.Radius.card)
                    .strokeBorder(CoveTheme.Colors.hair, lineWidth: CoveTheme.Size.hairline * 2))
        }
    }

    private func row(_ file: TimelineAttachment) -> some View {
        HStack(spacing: CoveTheme.Space.s1) {
            Button {
                openPage?(file)
            } label: {
                HStack(spacing: CoveTheme.Space.s1) {
                    Image(systemName: "doc")
                        .font(CoveTheme.Typography.title2)
                        .foregroundStyle(CoveTheme.Colors.text3)
                        .frame(width: CoveTheme.Size.hit)
                    VStack(alignment: .leading, spacing: 0) {
                        Text(verbatim: file.name)
                            .font(CoveTheme.Typography.subheadlineSemibold)
                            .foregroundStyle(CoveTheme.Colors.text)
                            .lineLimit(1)
                            .truncationMode(.middle)
                        if let size = file.sizeBytes {
                            Text(size, format: .byteCount(style: .file))
                                .font(CoveTheme.Typography.footnote)
                                .foregroundStyle(CoveTheme.Colors.text3)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.cove)
            .disabled(file.ref == nil || openPage == nil)
            .accessibilityLabel(Text(verbatim: file.name))
            Button {
                onOpen(file)
            } label: {
                Image(systemName: "eye")
                    .foregroundStyle(CoveTheme.Colors.text2)
                    .frame(width: CoveTheme.Size.hit, height: CoveTheme.Size.hit)
                    .overlay(Capsule().strokeBorder(CoveTheme.Colors.hair, lineWidth: CoveTheme.Size.hairline * 2))
            }
            .buttonStyle(.cove)
            .disabled(file.ref == nil)
            .accessibilityLabel(Text("Quick Look"))
        }
        .padding(.horizontal, CoveTheme.Space.s1)
        .padding(.vertical, CoveTheme.Space.tight)
    }
}

/// A message's pictures above its bubble, right-aligned, as thumbnails.
struct AttachmentRow: View {
    let attachments: [TimelineAttachment]
    let onOpen: (TimelineAttachment) -> Void
    var anchor: UnitPoint = .trailing

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: CoveTheme.Space.s1) {
                ForEach(attachments) { attachment in
                    Button {
                        onOpen(attachment)
                    } label: {
                        DeliveredAttachment(attachment: attachment)
                    }
                    .buttonStyle(.cove)
                    .disabled(attachment.ref == nil)
                }
            }
        }
        .defaultScrollAnchor(anchor)
        .fixedSize(horizontal: false, vertical: true)
    }
}

/// One cache per conversation. Keep only display-sized images, never the source payload.
@MainActor @Observable
final class AttachmentThumbnails {
    private let images = NSCache<NSString, UIImage>()

    init() {
        images.countLimit = 64
    }

    struct Request: Equatable {
        let session: ScopedSessionID
        let ref: String?
        let edge: CGFloat
    }

    func image(for request: Request, model: SessionDetailModel) async -> UIImage? {
        guard let ref = request.ref else { return nil }
        let edge = request.edge
        let key = "\(request.session.storageKey):\(edge):\(ref)" as NSString
        if let image = images.object(forKey: key) { return image }
        guard let file = try? await model.downloadAttachment(ref: ref), !Task.isCancelled,
            let source = UIImage(data: file.data),
            let image = await source.byPreparingThumbnail(ofSize: CGSize(width: edge, height: edge))
        else { return nil }
        images.setObject(image, forKey: key)
        return image
    }
}

private struct DeliveredAttachment: View {
    @Environment(AttachmentThumbnails.self) private var images
    let attachment: TimelineAttachment
    @Environment(SessionDetailModel.self) private var model
    @Environment(\.displayScale) private var scale
    @State private var thumbnail: UIImage?

    var body: some View {
        Group {
            if attachment.isImage {
                let request = AttachmentThumbnails.Request(
                    session: model.scopedID, ref: attachment.ref, edge: CoveTheme.Size.thumb * scale)
                Group {
                    if let thumbnail {
                        Image(uiImage: thumbnail).resizable().scaledToFill()
                    } else {
                        Image(systemName: "photo")
                    }
                }
                .frame(width: CoveTheme.Size.thumb, height: CoveTheme.Size.thumb)
                .clipShape(RoundedRectangle(cornerRadius: CoveTheme.Radius.row))
                .task(id: request) {
                    thumbnail = nil
                    let image = await images.image(for: request, model: model)
                    if !Task.isCancelled { thumbnail = image }
                }
            } else {
                HStack(spacing: CoveTheme.Space.s1) {
                    Image(systemName: "doc")
                    VStack(alignment: .leading, spacing: 0) {
                        Text(verbatim: attachment.name).lineLimit(1).truncationMode(.middle)
                        if let size = attachment.sizeBytes {
                            Text(TimeFormatter.fileSize(bytes: size)).foregroundStyle(CoveTheme.Colors.text3)
                        }
                    }
                }
                .font(CoveTheme.Typography.footnote)
                .padding(.horizontal, CoveTheme.Space.s1)
                .frame(maxWidth: CoveTheme.Size.file, minHeight: CoveTheme.Size.thumb)
            }
        }
        .foregroundStyle(CoveTheme.Colors.text)
        .background(CoveTheme.Colors.fill, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.row))
        .accessibilityLabel(attachment.name)
    }
}
