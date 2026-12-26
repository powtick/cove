import CoveKit
import SwiftUI

/// The events of one kind, newest first; reading on as the list is scrolled.
struct PluginEventsView: View {
    let title: String
    let overTabBar: Bool
    @State var feed: PluginEventFeed

    var body: some View {
        List {
            Group {
                ForEach(feed.items, id: \.id) { event in
                    NavigationLink {
                        PluginEventView(title: title, event: event, overTabBar: overTabBar)
                    } label: {
                        PluginEventRow(event: event)
                    }
                    .onAppear { Task { await feed.reached(event) } }
                }
                if let failure = feed.failure {
                    FailureLine(
                        sentence: failure.sentence(String(localized: "Couldn't load events")), details: failure.details)
                } else if feed.isLoaded, feed.items.isEmpty {
                    Text("No events yet").foregroundStyle(CoveTheme.Colors.text3)
                }
            }
            .listRowBackground(CoveTheme.Colors.win)
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(CoveTheme.Colors.win)
        .fadesUnderTabBar(overTabBar)
        .overlay {
            if !feed.isLoaded, feed.failure == nil { ProgressView() }
        }
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .task { await feed.reload() }
        .refreshable { await feed.reload() }
    }
}

private struct PluginEventRow: View {
    let event: PluginEvent

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let large = typeSize.isAccessibilitySize
        let head =
            large
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: CoveTheme.Space.s1))
        VStack(alignment: .leading, spacing: 0) {
            head {
                Text(verbatim: event.title)
                    .font(CoveTheme.Typography.body)
                    .foregroundStyle(CoveTheme.Colors.text)
                    .lineLimit(large ? nil : 2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                TimelineView(.everyMinute) { context in
                    Text(verbatim: CoveCopy.shortTime(iso: event.at.rawValue, now: context.date))
                }
                .font(CoveTheme.Typography.footnote)
                .foregroundStyle(CoveTheme.Colors.text3)
            }
            let line = PluginEventLine(event)
            if !line.text.isEmpty {
                Text(verbatim: line.text)
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text2)
                    .lineLimit(large ? nil : 1)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// Where an event came from and what it says, in one line.
struct PluginEventLine {
    let text: String

    init(_ event: PluginEvent) {
        let test = event.test == true ? String(localized: "Test") : nil
        text = [test, event.source?.name, event.summary].compactMap(\.self).filter { !$0.isEmpty }
            .joined(separator: " · ")
    }
}

/// One event with its text and link, under the name of its kind.
private struct PluginEventView: View {
    let title: String
    let event: PluginEvent
    let overTabBar: Bool
    @Environment(\.openURL) private var openURL

    var body: some View {
        List {
            Section {
                VStack(alignment: .leading, spacing: CoveTheme.Space.s1) {
                    Text(verbatim: event.title)
                        .font(CoveTheme.Typography.headline)
                        .foregroundStyle(CoveTheme.Colors.text)
                    let line = PluginEventLine(event)
                    if !line.text.isEmpty {
                        Text(verbatim: line.text)
                            .font(CoveTheme.Typography.footnote)
                            .foregroundStyle(CoveTheme.Colors.text2)
                    }
                    if let at = TimeFormatter.parseISO8601(event.at.rawValue) {
                        Text(at, format: .dateTime.month().day().hour().minute())
                            .font(CoveTheme.Typography.footnote)
                            .foregroundStyle(CoveTheme.Colors.text3)
                    }
                    if let body = event.body, !body.isEmpty { ChatMarkdownView(markdown: body) }
                }
                .textSelection(.enabled)
            }
            if let link = event.link, let url = URL(string: link.url) {
                Section { Button(link.label) { openURL(url) }.foregroundStyle(CoveTheme.Colors.link) }
            }
        }
        .listStyle(.insetGrouped)
        .fadesUnderTabBar(overTabBar, ground: Color(uiColor: .systemGroupedBackground))
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
    }
}
