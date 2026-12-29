import CoveKit
import SwiftUI

struct BackgroundSheet: View {
    @Environment(BackgroundModel.self) private var model

    var body: some View {
        @Bindable var model = model
        NavigationStack(path: $model.detail) {
            List {
                ForEach(model.work.sections, id: \.group) { section in
                    Section {
                        ForEach(section.entries) { entry in
                            row(entry).listRowBackground(CoveTheme.Colors.surface)
                                .listRowInsets(
                                    .init(top: 0, leading: CoveTheme.Space.s2, bottom: 0, trailing: CoveTheme.Space.s2))
                        }
                    } header: {
                        header(section.group)
                    }
                }
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .background(CoveTheme.Colors.side)
            .navigationTitle("Background")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { close }
            .navigationDestination(for: BackgroundEntry.self) { opened in
                BackgroundDetails(entry: opened)
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar { close }
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    private var close: some ToolbarContent {
        ToolbarItem(placement: .confirmationAction) {
            Button("Close", systemImage: "xmark") { model.panel = false }
                .labelStyle(.iconOnly).accessibilityIdentifier("background.close")
        }
    }

    private func header(_ group: BackgroundEntry.Group) -> some View {
        VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
            HStack {
                Label {
                    Text(verbatim: group.title)
                } icon: {
                    BackgroundSymbol(group: group, ring: CoveTheme.Colors.side)
                }
                .font(CoveTheme.Typography.subheadlineSemibold)
                .textCase(nil)
                Spacer()
                if group == .task && model.interactive && model.work.canStopAll {
                    Button {
                        model.stop(nil)
                    } label: {
                        Text(model.work.stoppingAll ? "Stopping" : "Stop All")
                            .frame(minHeight: CoveTheme.Size.hit)
                            .font(CoveTheme.Typography.subheadlineMedium)
                    }
                    .buttonStyle(.cove)
                    .disabled(model.work.stoppingAll)
                    .accessibilityIdentifier("background.stopAll")
                }
            }
            if group == .task { BackgroundStopError(id: nil) }
        }
        .foregroundStyle(CoveTheme.Colors.text2)
    }

    @ViewBuilder private func row(_ entry: BackgroundEntry) -> some View {
        let canStop = model.interactive && model.work.canStop(entry.id)
        let content = VStack(alignment: .leading, spacing: 0) {
            BackgroundRow(entry: entry, inList: true)
            BackgroundStopError(id: entry.id)
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            if canStop {
                BackgroundStopButton(id: entry.id)
                    .tint(CoveTheme.Colors.text2)
            }
        }
        if canStop || entry.task?.command != nil {
            content.contextMenu {
                if canStop { BackgroundStopButton(id: entry.id) }
                if let command = entry.task?.command {
                    Button("Copy Command", systemImage: "doc.on.doc") { UIPasteboard.general.string = command }
                }
            }
        } else {
            content
        }
    }
}

private struct BackgroundStopButton: View {
    @Environment(BackgroundModel.self) private var model
    let id: String

    var body: some View {
        let pending = model.work.isStopping(id)
        Button {
            model.stop(id)
        } label: {
            Text(pending ? "Stopping" : "Stop").foregroundStyle(CoveTheme.Colors.text)
        }
        .buttonStyle(.coveWords)
        .disabled(pending)
        .accessibilityIdentifier("background.stop.\(id)")
    }
}

extension ScrollGeometry {
    fileprivate var atOutputEnd: Bool { visibleRect.maxY >= contentSize.height - CoveTheme.Size.hairline }
}

private struct BackgroundDetails: View {
    @Environment(BackgroundModel.self) private var model
    @Environment(\.colorScheme) private var scheme
    @State private var pages = BackgroundPages()
    @State private var followsOutput = true
    @State private var position = ScrollPosition(edge: .bottom)
    @State private var pageWidth: CGFloat = 0
    // The bounded history can evict a finished task while the user is still reading it.
    @State var entry: BackgroundEntry

    var body: some View {
        List {
            if entry.task != nil {
                Section {
                    VStack(alignment: .leading, spacing: CoveTheme.Space.s1Half) {
                        switch entry.group {
                        case .monitor: monitor
                        case .schedule: schedule
                        case .task:
                            command
                            pageControls
                            output
                            if !model.work.isStopping(entry.id) {
                                BackgroundTaskStatus(entry: entry, showsExitCode: true)
                            }
                        case .agent: EmptyView()
                        }
                        BackgroundStopError(id: entry.id)
                    }
                    .textSelection(.enabled)
                    .font(CoveTheme.Typography.body)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .listRowBackground(CoveTheme.Colors.surface)
                if model.interactive && model.work.canStop(entry.id) {
                    Section {
                        BackgroundStopButton(id: entry.id)
                            .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.hit)
                            .listRowBackground(CoveTheme.Colors.surface)
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(CoveTheme.Colors.side)
        .measurePageWidth($pageWidth)
        .navigationTitle(entry.displayName)
        .toolbar {
            ToolbarItem(placement: .title) {
                HStack(spacing: CoveTheme.Space.s1) {
                    BackgroundSymbol(group: entry.group, dot: entry.dot)
                        .fixedSize()
                    Text(verbatim: entry.displayName)
                        .font(
                            entry.isCommand
                                ? CoveTheme.Typography.codeBold : CoveTheme.Typography.headline
                        )
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                .capped(
                    .horizontal,
                    at: NavigationTitleWidth.cap(pageWidth: pageWidth, trailing: CoveTheme.Size.hit))
            }
        }
        .onChange(of: model.work[entry.id], initial: true) { _, latest in
            if let latest { entry = latest }
        }
        .accessibilityIdentifier("background.detail.\(entry.id)")
        .defaultScrollAnchor(entry.group == .monitor && followsOutput ? .bottom : nil, for: .sizeChanges)
        .onScrollGeometryChange(for: Bool.self) {
            $0.atOutputEnd
        } action: { _, atEnd in
            if entry.group == .monitor { followsOutput = atEnd }
        }
        .task(id: followsOutput ? entry : nil) {
            if let session = model.session { await pages.load(entry, in: session, following: followsOutput) }
        }
    }

    @ViewBuilder private var pageControls: some View {
        if let session = model.session {
            if let failure = pages.failure {
                ErrorCardView(sentence: failure.sentence, details: failure.details)
                Button("Retry") { Task { await pages.retry(entry, in: session) } }
                    .buttonStyle(.cove).frame(minHeight: CoveTheme.Size.hit)
            } else if pages.loading && pages.lines.isEmpty {
                LoadingBarsView()
            } else if pages.hasMore {
                Button("Load more") { Task { await pages.load(entry, in: session, older: true) } }
                    .buttonStyle(.cove).frame(minHeight: CoveTheme.Size.hit)
                    .disabled(pages.loading)
            }
        }
    }

    @ViewBuilder private var command: some View {
        if let command = entry.task?.command {
            Text(verbatim: "$ \(command)").font(CoveTheme.Typography.code).backgroundBlock()
        } else if let text = entry.task?.description {
            Text(verbatim: text)
        }
    }

    @ViewBuilder private var output: some View {
        let fallback = model.work.snapshot.tails[entry.id] ?? entry.task?.lastLine
        let lines = pages.lines.isEmpty ? (fallback?.components(separatedBy: "\n") ?? []) : pages.lines.map(\.text)
        if !lines.isEmpty {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: CoveTheme.Chat.codeLineSpacing) {
                    ForEach(lines.indices, id: \.self) { index in
                        TerminalPalette.line(lines[index], scheme: scheme)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .scrollPosition($position)
            .defaultScrollAnchor(.bottom)
            .scrollBounceBehavior(.basedOnSize)
            .frame(maxHeight: CoveTheme.Size.composer * 2)
            .onScrollGeometryChange(for: Bool.self) {
                $0.atOutputEnd
            } action: { _, atEnd in
                followsOutput = atEnd
            }
            .onChange(of: lines) { if followsOutput { position.scrollTo(edge: .bottom) } }
        }
    }

    @ViewBuilder private var monitor: some View {
        command
        Text("\(entry.task?.events ?? 0) events")
        pageControls
        if !pages.lines.isEmpty {
            ForEach(pages.lines.indices, id: \.self) { index in
                let line = pages.lines[index]
                eventLine(line.at, line.text)
            }
        } else if let events = model.work.snapshot.events[entry.id], !events.isEmpty {
            ForEach(events.indices, id: \.self) { index in
                let event = events[index]
                eventLine(event.at.date, event.text)
            }
        } else if let text = entry.task?.lastEventText {
            eventLine(entry.task?.lastEventAt?.date, text)
        }
        if let date = entry.task?.expiresAt?.date {
            LabeledContent("Expires") { Text(date, format: .dateTime.hour().minute()).fixedSize() }
        }
    }

    private func eventLine(_ date: Date?, _ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: CoveTheme.Space.s1) {
            if let date {
                Text(date, format: .dateTime.hour().minute()).foregroundStyle(CoveTheme.Colors.text3).fixedSize()
            }
            Text(verbatim: text)
        }.font(CoveTheme.Typography.subheadline)
    }

    @ViewBuilder private var schedule: some View {
        Text(verbatim: entry.task?.prompt ?? "").backgroundBlock()
        LabeledContent("Repeat") {
            if entry.task?.mode == .once {
                Text("Once")
            } else if let cron = entry.task?.cron {
                if let time = dailyTime(cron) {
                    Text("Every day at \(time)").fixedSize(horizontal: false, vertical: true)
                } else {
                    Text(verbatim: cron).font(CoveTheme.Typography.code)
                }
            }
        }
        LabeledContent("Next Run") {
            if let date = entry.task?.nextFireAt?.date {
                Text(date, format: .dateTime.hour().minute()).fixedSize()
            } else {
                Text(verbatim: "—")
            }
        }
    }

    private func dailyTime(_ cron: String) -> String? {
        let fields = cron.split(separator: " ")
        guard fields.count == 5, fields.suffix(3).allSatisfy({ $0 == "*" }),
            let minute = Int(fields[0]), let hour = Int(fields[1]),
            let date = Calendar.current.date(from: DateComponents(hour: hour, minute: minute))
        else { return nil }
        return (entry.task?.nextFireAt?.date ?? date).formatted(.dateTime.hour().minute())
    }
}

extension View {
    fileprivate func backgroundBlock() -> some View {
        padding(CoveTheme.Space.s1Half)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(CoveTheme.Colors.fill, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.card))
    }
}
