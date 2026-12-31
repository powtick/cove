import CoveKit
import SwiftUI

struct BackgroundEntryButton: View {
    @Environment(BackgroundModel.self) private var model

    var body: some View {
        let n = model.work.count
        if n > 0 {
            Button {
                model.detail = []
                model.panel = true
            } label: {
                HStack(spacing: CoveTheme.Space.s1) {
                    BackgroundSymbol(dot: model.work.waiting ? .waiting : nil, ring: CoveTheme.Colors.surface)
                    Text("Background \(n)").fixedSize()
                }
                .foregroundStyle(CoveTheme.Colors.text2)
                .padding(.horizontal, CoveTheme.Space.s2)
                .padding(.vertical, CoveTheme.Space.tight)
                .frame(
                    maxWidth: model.work.snapshot.goal == nil ? .infinity : nil, minHeight: CoveTheme.Size.hit,
                    alignment: .leading
                )
                .fixedSize(horizontal: false, vertical: true)
                .contentShape(Rectangle())
            }
            .buttonStyle(.coveInset(CoveTheme.Radius.composer))
            .accessibilityLabel("Background, \(n) items")
            .accessibilityIdentifier("background.entry")
        }
    }
}

struct BackgroundRow: View {
    @Environment(BackgroundModel.self) private var model
    let entry: BackgroundEntry
    let inList: Bool
    @Environment(\.dynamicTypeSize) private var typeSize

    private var card: Bool { entry.agent != nil && !inList }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: CoveTheme.Radius.card)
        let button = Button {
            model.open(entry)
        } label: {
            VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                HStack(spacing: CoveTheme.Space.s1) {
                    BackgroundSymbol(
                        group: entry.group, dot: entry.dot,
                        ring: inList ? CoveTheme.Colors.surface : CoveTheme.Colors.win)
                    Text(verbatim: entry.displayName)
                        .font(entry.isCommand ? CoveTheme.Typography.code : CoveTheme.Typography.body)
                        .fontWeight(card ? .semibold : .regular)
                        .foregroundStyle(inList || card ? CoveTheme.Colors.text : CoveTheme.Colors.text2)
                        .layoutPriority(2)
                    if card, let role = entry.agent?.type, !role.isEmpty, role != entry.displayName {
                        Text(verbatim: role).layoutPriority(1)
                    }
                    Spacer(minLength: 0)
                    if !typeSize.isAccessibilitySize { trailing }
                    Image(systemName: "chevron.right").font(CoveTheme.Typography.footnote)
                }
                if typeSize.isAccessibilitySize { trailing }
            }
            .lineLimit(1)
            .font(CoveTheme.Typography.subheadline)
            .foregroundStyle(CoveTheme.Colors.text3)
            .padding(.horizontal, card ? CoveTheme.Space.s1Half : 0)
            .padding(.vertical, card || typeSize.isAccessibilitySize ? CoveTheme.Space.s1 : 0)
            .frame(minHeight: CoveTheme.Size.hit, alignment: .leading)
            .contentShape(Rectangle())
            .overlay { if card { shape.strokeBorder(CoveTheme.Colors.hair, lineWidth: CoveTheme.Size.hairline) } }
        }
        .accessibilityElement(children: .combine)
        .accessibilityValue(entry.dot == .error ? Text("Failed") : Text(verbatim: ""))
        .accessibilityIdentifier("background.\(inList ? "row" : "card").\(entry.id)")
        if card {
            button.buttonStyle(.coveSurface(CoveTheme.Radius.card, selected: model.path.last == entry.id))
                .accessibilityLabel("Agent, \(entry.displayName), \(entry.accessibilityState)")
                .padding(.vertical, CoveTheme.Space.tight / 2)
        } else if inList {
            button.buttonStyle(.coveLabelRow)
        } else {
            button.buttonStyle(.coveListRow)
        }
    }

    @ViewBuilder private var trailing: some View {
        if model.work.isStopping(entry.id) {
            Text("Stopping").foregroundStyle(CoveTheme.Colors.text2).fixedSize()
        } else if let request = entry.request {
            let command = request.kind == .permission
            HStack(spacing: CoveTheme.Space.tight) {
                Image(systemName: command ? "shield" : "pencil")
                Text(verbatim: request.prompt)
                    .font(command ? CoveTheme.Typography.code : CoveTheme.Typography.subheadline)
            }.foregroundStyle(CoveTheme.Colors.text2)
        } else if entry.status == "cancelled" {
            Text("Stopped").fixedSize()
        } else {
            switch entry.group {
            case .agent:
                if card && entry.status == "running", let step = entry.agent?.currentStep {
                    Text(verbatim: step).foregroundStyle(CoveTheme.Colors.text2)
                }
                if entry.status != "unknown" { BackgroundDuration(entry: entry) }
            case .task:
                BackgroundTaskStatus(entry: entry)
            case .monitor:
                Text("\(entry.task?.events ?? 0) events").fixedSize()
            case .schedule:
                if let date = entry.task?.nextFireAt?.date { Text(date, format: .dateTime.hour().minute()).fixedSize() }
            }
        }
    }
}

struct BackgroundTaskStatus: View {
    let entry: BackgroundEntry
    var showsExitCode = false

    var body: some View {
        HStack(spacing: CoveTheme.Space.tight) {
            if entry.status == "cancelled" {
                Text("Stopped")
                Text(verbatim: "·")
            } else if showsExitCode, let exit = entry.task?.exitCode, exit != 0 {
                Text("Exit code \(exit)")
                Text(verbatim: "·")
            }
            BackgroundDuration(entry: entry)
        }
        .fixedSize()
        .foregroundStyle(CoveTheme.Colors.text3)
        .font(CoveTheme.Typography.subheadline)
    }
}

struct BackgroundWakeLine: View {
    @Environment(BackgroundModel.self) private var model
    let wake: SessionBackground.Wake
    @ScaledMetric(relativeTo: .subheadline) private var size = CoveTheme.Size.iconSm

    var body: some View {
        Group {
            if let source = wake.source {
                Button {
                    model.open(source)
                } label: {
                    HStack(spacing: CoveTheme.Space.s1) {
                        source.group.icon.resizable().scaledToFit().frame(width: size, height: size)
                        Text(source.wakeText).font(
                            source.isCommand ? CoveTheme.Typography.code : CoveTheme.Typography.subheadline)
                    }
                    .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.hit, alignment: .leading)
                    .contentShape(Rectangle())
                }.buttonStyle(.cove)
                    .accessibilityIdentifier("background.wake.\(source.id)")
            } else {
                Text(verbatim: wake.text)
            }
        }
        .font(CoveTheme.Typography.subheadline)
        .foregroundStyle(CoveTheme.Colors.text2)
    }
}
