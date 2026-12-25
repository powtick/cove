import CoveKit
import SwiftUI

/// The events of one kind, newest first; reading on as the list is scrolled.
struct PluginEventsView: View {
    let title: String
    @State var feed: PluginEventFeed

    var body: some View {
        List {
            ForEach(feed.items, id: \.id) { event in
                NavigationLink {
                    PluginEventView(event: event)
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
        .listStyle(.plain)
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

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline, spacing: CoveTheme.Space.s1) {
                Text(verbatim: event.title)
                    .font(CoveTheme.Typography.body)
                    .foregroundStyle(CoveTheme.Colors.text)
                    .lineLimit(2)
                Spacer(minLength: 0)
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
                    .lineLimit(1)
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

/// One event with its text and link.
private struct PluginEventView: View {
    let event: PluginEvent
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
                    if let body = event.body, !body.isEmpty { ChatMarkdownView(markdown: body) }
                }
                .textSelection(.enabled)
            }
            if let link = event.link, let url = URL(string: link.url) {
                Section { Button(link.label) { openURL(url) } }
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle(CoveCopy.shortTime(iso: event.at.rawValue))
        .navigationBarTitleDisplayMode(.inline)
    }
}
