import CoveKit
import MarkdownUI
import SwiftUI
import UIKit

extension EnvironmentValues {
    @Entry var sessionFilesEnabled = true
    /// The session device's platform, controlling path syntax for file links and document resources.
    @Entry var sessionDevicePlatform: Device.Platform = .linux
    /// A Markdown document on the file page draws its Mermaid fences as diagrams; the conversation shows them as code.
    @Entry var isFileDocument = false
}

/// The conversation's Markdown (`design/foundations.md` §Type “Conversation body”): parsed and laid out by
/// `swift-markdown-ui` (CommonMark + GFM), in the phone's `chat` tier that follows Dynamic Type.
/// Images from the network are links, never loaded; a fence still open while streaming is drawn closed.
struct ChatMarkdownView: View {
    @Environment(\.sessionFilesEnabled) private var filesEnabled
    @Environment(\.sessionDevicePlatform) private var devicePlatform
    @Environment(\.isFileDocument) private var isFileDocument
    let markdown: String
    var streaming = false
    /// Thinking opens in `subheadline`, `text2`; replies are `chat` in `prose`.
    var tier: Tier = .chat

    enum Tier {
        case chat
        case thinking
    }

    @ScaledMetric(relativeTo: .body) private var chatSize = CoveTheme.Chat.size
    @ScaledMetric(relativeTo: .subheadline) private var thinkingSize = CoveTheme.Chat.thinking

    var body: some View {
        Markdown(
            MarkdownOutline.displaySource(
                markdown, streaming: streaming, filesEnabled: filesEnabled, document: isFileDocument,
                platform: devicePlatform)
        )
        .markdownTheme(theme)
        .markdownImageProvider(DataImageProvider())
        .markdownInlineImageProvider(DataInlineImageProvider())
        .textSelection(.enabled)
    }

    private var baseSize: CGFloat { tier == .chat ? chatSize : thinkingSize }
    private var baseColor: Color { tier == .chat ? CoveTheme.Colors.prose : CoveTheme.Colors.text2 }

    private var theme: Theme {
        let base = baseSize
        let color = baseColor
        let lineSpacing = tier == .chat ? CoveTheme.Chat.lineSpacing : CoveTheme.Chat.thinkingLineSpacing
        return Theme()
            .text {
                ForegroundColor(color)
                FontSize(base)
            }
            .code {
                FontFamilyVariant(.monospaced)
                BackgroundColor(CoveTheme.Colors.fill2)
            }
            .strong { FontWeight(.semibold) }
            .emphasis { FontStyle(.normal) }
            .link {
                ForegroundColor(CoveTheme.Colors.link)
                UnderlineStyle(.init(pattern: .solid, color: CoveTheme.Colors.link.opacity(0.45)))
            }
            .heading1 { configuration in
                heading(configuration.label, size: CoveTheme.Chat.h1 / CoveTheme.Chat.size)
            }
            .heading2 { configuration in
                heading(configuration.label, size: CoveTheme.Chat.h2 / CoveTheme.Chat.size)
            }
            .heading3 { configuration in heading(configuration.label, size: 1) }
            .heading4 { configuration in heading(configuration.label, size: 1) }
            .heading5 { configuration in heading(configuration.label, size: 1) }
            .heading6 { configuration in heading(configuration.label, size: 1) }
            .paragraph { configuration in
                configuration.label
                    .fixedSize(horizontal: false, vertical: true)
                    .relativeLineSpacing(.em(lineSpacing))
                    .markdownMargin(top: 0, bottom: CoveTheme.Chat.blockGap)
            }
            .listItem { configuration in
                configuration.label.markdownMargin(top: CoveTheme.Chat.listGap)
            }
            .bulletedListMarker { configuration in
                Text(bullet(level: configuration.listLevel))
                    .foregroundStyle(CoveTheme.Colors.text3)
                    .relativeFrame(minWidth: .em(1.5), alignment: .trailing)
            }
            .numberedListMarker { configuration in
                Text(number(configuration.itemNumber, level: configuration.listLevel))
                    .monospacedDigit()
                    .foregroundStyle(CoveTheme.Colors.text3)
                    .relativeFrame(minWidth: .em(1.5), alignment: .trailing)
            }
            .taskListMarker { configuration in
                Image(systemName: configuration.isCompleted ? "checkmark.square.fill" : "square")
                    .foregroundStyle(CoveTheme.Colors.accent)
                    .imageScale(.small)
                    .relativeFrame(minWidth: .em(1.5), alignment: .trailing)
            }
            .blockquote { configuration in
                HStack(spacing: 0) {
                    Rectangle()
                        .fill(CoveTheme.Colors.lineStrong)
                        .frame(width: CoveTheme.Chat.quoteBar)
                    configuration.label
                        .markdownTextStyle { ForegroundColor(CoveTheme.Colors.text2) }
                        .padding(.leading, CoveTheme.Space.s1Half)
                }
                .fixedSize(horizontal: false, vertical: true)
                .markdownMargin(top: 0, bottom: CoveTheme.Chat.blockGap)
            }
            .codeBlock { configuration in
                Group {
                    if isFileDocument, configuration.language?.lowercased() == "mermaid" {
                        FileDiagramView(source: configuration.content)
                    } else {
                        ChatCodeBlock(
                            language: configuration.language, code: configuration.content, streaming: streaming)
                    }
                }
                .markdownMargin(top: 0, bottom: CoveTheme.Chat.blockGap)
            }
            .table { configuration in
                ChatTable(label: configuration.label)
                    .markdownMargin(top: 0, bottom: CoveTheme.Chat.blockGap)
            }
            .tableCell { configuration in
                configuration.label
                    .markdownTextStyle {
                        if configuration.row == 0 { FontWeight(.semibold) }
                        BackgroundColor(nil)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    .capped(.horizontal, at: CoveTheme.Size.markdownColumn)
                    .padding(.vertical, CoveTheme.Chat.cellY)
                    .padding(.leading, configuration.column == 0 ? 0 : CoveTheme.Space.s1Half)
                    .padding(.trailing, CoveTheme.Space.s1Half)
            }
            .thematicBreak {
                Rectangle()
                    .fill(CoveTheme.Colors.hair)
                    .frame(height: CoveTheme.Size.hairline)
                    .markdownMargin(top: CoveTheme.Chat.ruleGap, bottom: CoveTheme.Chat.ruleGap)
            }
    }

    private func heading(_ label: BlockConfiguration.Label, size: CGFloat) -> some View {
        label
            .relativeLineSpacing(.em(CoveTheme.Chat.headingLineSpacing))
            .markdownMargin(top: CoveTheme.Chat.headingTop, bottom: CoveTheme.Chat.headingBottom)
            .markdownTextStyle {
                FontWeight(.semibold)
                FontSize(.em(size))
                ForegroundColor(CoveTheme.Colors.text)
            }
    }

    /// Disc, then circle, then square as lists nest.
    private func bullet(level: Int) -> String {
        switch level {
        case 1: "•"
        case 2: "◦"
        default: "▪"
        }
    }

    /// Numbers, then letters as lists nest.
    private func number(_ item: Int, level: Int) -> String {
        guard level > 1 else { return "\(item)." }
        let letters = Array("abcdefghijklmnopqrstuvwxyz")
        return "\(letters[(item - 1) % letters.count])."
    }
}

/// A fenced code block (foundations §Type: Orca's layout): a head at least 44 high with the language, “Wrap”
/// and copy; the code at 13pt, scrolling sideways until wrapping is switched on for this block.
private struct ChatCodeBlock: View {
    let language: String?
    let code: String
    let streaming: Bool

    @State private var wraps = false
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: CoveTheme.Space.tight) {
                if let language, !language.isEmpty {
                    Text(verbatim: language)
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text3)
                }
                Spacer(minLength: CoveTheme.Space.s1)
                Button {
                    wraps.toggle()
                } label: {
                    Text("Wrap")
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(wraps ? CoveTheme.Colors.text : CoveTheme.Colors.text3)
                        .padding(.horizontal, CoveTheme.Space.s1)
                        .frame(minHeight: CoveTheme.Size.hit)
                }
                .buttonStyle(.coveInset(CoveTheme.Radius.card))
                .accessibilityAddTraits(wraps ? .isSelected : [])
                CopyButton(text: code, copied: $copied)
            }
            .padding(.leading, CoveTheme.Space.codeX)
            .frame(minHeight: CoveTheme.Size.codeHead)

            Group {
                if wraps {
                    codeText.fixedSize(horizontal: false, vertical: true)
                } else {
                    ScrollView(.horizontal, showsIndicators: false) {
                        codeText.fixedSize()
                    }
                }
            }
            .padding(.bottom, CoveTheme.Space.s1Half)
        }
        .background(CoveTheme.Colors.fill, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.card))
        .overlay {
            RoundedRectangle(cornerRadius: CoveTheme.Radius.card)
                .strokeBorder(CoveTheme.Colors.hair2, lineWidth: CoveTheme.Size.stroke)
        }
    }

    private var codeText: some View {
        SyntaxText(
            code: code.hasSuffix("\n") ? String(code.dropLast()) : code, language: language, streaming: streaming
        )
        .font(CoveTheme.Typography.code)
        .foregroundStyle(CoveTheme.Colors.text)
        .lineSpacing(CoveTheme.Chat.codeLineSpacing)
        .textSelection(.enabled)
        .padding(.horizontal, CoveTheme.Space.codeX)
    }
}

/// A copy control (states.md §8): show a check for `delay.copied`, without a haptic.
struct CopyButton: View {
    let text: String
    @Binding var copied: Bool
    var showsTitle = false
    var label: LocalizedStringKey = "Copy"

    var body: some View {
        Button {
            UIPasteboard.general.string = text
            copied = true
        } label: {
            Group {
                if copied {
                    Image(systemName: "checkmark")
                } else if showsTitle {
                    Text("Copy")
                } else {
                    Image(systemName: "doc.on.doc")
                }
            }
            .font(CoveTheme.Typography.footnote)
            .foregroundStyle(showsTitle ? CoveTheme.Colors.text : CoveTheme.Colors.text2)
            .frame(minWidth: CoveTheme.Size.hit, minHeight: CoveTheme.Size.hit)
        }
        .buttonStyle(.coveInsetPill)
        .accessibilityLabel(label)
        .task(id: copied) {
            guard copied else { return }
            try? await Task.sleep(for: .seconds(CoveTheme.Delay.copied))
            copied = false
        }
    }
}

/// A GFM table (foundations §Type, Persona's layout): each column as wide as its content, wrapping past `md-col`;
/// when that is still wider than the reply, the table scrolls sideways with its right edge fading out.
private struct ChatTable: View {
    let label: BlockConfiguration.Label

    var body: some View {
        ViewThatFits(in: .horizontal) {
            table
            ScrollView(.horizontal, showsIndicators: false) {
                table
            }
            .mask {
                HStack(spacing: 0) {
                    Color.black
                    LinearGradient(colors: [.black, .clear], startPoint: .leading, endPoint: .trailing)
                        .frame(width: CoveTheme.Size.fade)
                }
            }
        }
    }

    private var table: some View {
        label
            .fixedSize(horizontal: false, vertical: true)
            .markdownTableBorderStyle(.init(.insideHorizontalBorders, color: CoveTheme.Colors.hair2))
            .markdownTableBackgroundStyle(.clear)
    }
}

/// Only images the reply carries itself (`data:`) are drawn: a thumbnail, tapped to see it whole.
private struct DataImageProvider: ImageProvider {
    func makeImage(url: URL?) -> some View {
        DataImageView(url: url)
    }
}

private struct DataInlineImageProvider: InlineImageProvider {
    func image(with url: URL, label: String) async throws -> Image {
        guard let decoded = MarkdownOutline.dataImage(url.absoluteString),
            let image = UIImage(data: decoded.data)
        else { throw DataImageError.notInline }
        return Image(uiImage: image)
    }

    private enum DataImageError: Error {
        case notInline
    }
}

private struct DataImageView: View {
    let url: URL?
    @State private var showsFull = false

    nonisolated init(url: URL?) {
        self.url = url
    }

    var body: some View {
        if let url, let decoded = MarkdownOutline.dataImage(url.absoluteString),
            let image = UIImage(data: decoded.data)
        {
            Button {
                showsFull = true
            } label: {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFit()
                    .frame(maxHeight: CoveTheme.Size.markdownColumn, alignment: .leading)
                    .clipShape(RoundedRectangle(cornerRadius: CoveTheme.Radius.item))
            }
            .buttonStyle(CoveButtonStyle(look: .init(shape: RoundedRectangle(cornerRadius: CoveTheme.Radius.item))))
            .sheet(isPresented: $showsFull) {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFit()
                    .padding(CoveTheme.Space.s2)
                    .presentationDragIndicator(.visible)
            }
        }
    }
}
