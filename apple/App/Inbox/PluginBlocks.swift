import CoveKit
import SwiftUI

/// Literal text, including links, is deliberately separate from the event Markdown view.
struct PluginBlocks: View {
    let blocks: [CardBlock]
    @Binding var selections: [String: [String]]
    var openFile: ((TimelineAttachment) -> Void)?
    private func when(_ value: String) -> String {
        TimeFormatter.parseISO8601(value)?.formatted(date: .abbreviated, time: .shortened) ?? value
    }
    private func heading(_ label: String) -> some View {
        Text(verbatim: label).font(CoveTheme.Typography.footnote).foregroundStyle(CoveTheme.Colors.text2)
    }
    var body: some View {
        ForEach(blocks.indices, id: \.self) { i in
            switch blocks[i] {
            case .fields(let fields):
                Grid(alignment: .topLeading, horizontalSpacing: CoveTheme.Space.s2, verticalSpacing: CoveTheme.Space.s1)
                {
                    ForEach(fields.indices, id: \.self) { j in
                        let field = fields[j]
                        GridRow {
                            Text(verbatim: field.label).foregroundStyle(CoveTheme.Colors.text2)
                            VStack(alignment: .leading) {
                                if let before = field.before {
                                    HStack(alignment: .firstTextBaseline, spacing: CoveTheme.Space.tight) {
                                        Text(verbatim: field.format == .time ? when(before) : before)
                                            .strikethrough()
                                        Text(verbatim: "→").fixedSize()
                                    }.foregroundStyle(CoveTheme.Colors.text2)
                                }
                                Text(verbatim: field.format == .time ? when(field.value) : field.value)
                            }.font(field.format == .code ? CoveTheme.Typography.code : CoveTheme.Typography.body)
                        }
                    }
                }
            case .source(let source):
                VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                    heading(source.label)
                    Text(verbatim: source.text)
                    let meta = [source.from, source.at.map { when($0.rawValue) }].compactMap { $0 }.joined(
                        separator: " · ")
                    if !meta.isEmpty { heading(meta) }
                }.frame(maxWidth: .infinity, alignment: .leading).padding(CoveTheme.Space.s2).background(
                    CoveTheme.Colors.fill, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.card))
            case .text(let text):
                Divider()
                if let label = text.label { heading(label) }
                Text(verbatim: text.text).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
            case .list(let list):
                if let label = list.label { heading(label) }
                VStack(alignment: .leading) {
                    ForEach(list.items.indices, id: \.self) { j in
                        if j > 0 { Divider() }
                        let item = list.items[j]
                        if let ref = item.file, let size = item.size, let openFile {
                            Button {
                                openFile(
                                    .init(
                                        id: ref, ref: ref, name: item.text, mime: item.type,
                                        isImage: item.type?.hasPrefix("image/") == true, sizeBytes: Int64(size)))
                            } label: {
                                HStack(alignment: .firstTextBaseline, spacing: CoveTheme.Space.s1) {
                                    Text(verbatim: item.text).multilineTextAlignment(.leading)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                    Text(Int64(size), format: .byteCount(style: .file))
                                        .font(CoveTheme.Typography.footnote)
                                        .foregroundStyle(CoveTheme.Colors.text2)
                                        .fixedSize(horizontal: true, vertical: false)
                                }.frame(minHeight: CoveTheme.Size.hit).contentShape(Rectangle())
                            }.buttonStyle(.plain).accessibilityIdentifier("approval-file-" + ref)
                        } else {
                            // The note is measured first and has up to half the row; the text makes room.
                            HStack(alignment: .firstTextBaseline, spacing: CoveTheme.Space.s1) {
                                Text(verbatim: item.text).font(
                                    item.format == .code ? CoveTheme.Typography.code : CoveTheme.Typography.body
                                ).frame(maxWidth: .infinity, alignment: .leading)
                                if let note = item.note { heading(note).multilineTextAlignment(.trailing) }
                            }
                        }
                    }
                }.padding(CoveTheme.Space.s1).overlay(
                    RoundedRectangle(cornerRadius: CoveTheme.Radius.field).strokeBorder(
                        CoveTheme.Colors.lineStrong, lineWidth: CoveTheme.Size.stroke))
            case .choice(let choice): options(choice)
            case .unknown: Text("Update the app to approve").foregroundStyle(CoveTheme.Colors.err)
            }
        }
    }
    private func options(_ c: CardBlock.Choice) -> some View {
        let picked = selections[c.id] ?? c.selected
        return VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
            heading(c.label)
            ForEach(c.options, id: \.id) { option in
                let on = picked.contains(option.id)
                let multi = c.multi == true
                Button {
                    selections[c.id] =
                        multi ? (on ? picked.filter { $0 != option.id } : picked + [option.id]) : [option.id]
                } label: {
                    HStack(alignment: .firstTextBaseline, spacing: CoveTheme.Space.s1) {
                        Image(
                            systemName: multi
                                ? (on ? "checkmark.square.fill" : "square")
                                : (on ? "largecircle.fill.circle" : "circle"))
                        VStack(alignment: .leading, spacing: 0) {
                            HStack(alignment: .firstTextBaseline, spacing: CoveTheme.Space.tight) {
                                Text(verbatim: option.label).fixedSize(horizontal: false, vertical: true)
                                if option.recommended == true {
                                    PlaceTagView(text: String(localized: "Recommended"))
                                }
                            }
                            if let detail = option.detail { heading(detail) }
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, CoveTheme.Space.s1).padding(.vertical, CoveTheme.Space.tight)
                    .frame(minHeight: CoveTheme.Size.hit).background(
                        on ? CoveTheme.Colors.sel : Color.clear,
                        in: RoundedRectangle(cornerRadius: CoveTheme.Radius.row)
                    )
                    // The mark stands in line with the title.
                    .padding(.horizontal, -CoveTheme.Space.s1)
                }.buttonStyle(.plain).accessibilityIdentifier("approval-option-" + option.id).accessibilityAddTraits(
                    on ? .isSelected : [])
            }
        }
    }
}
