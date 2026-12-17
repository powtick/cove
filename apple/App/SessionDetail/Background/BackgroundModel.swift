import CoveKit
import SwiftUI

/// State shared by the conversation, its pushed agent pages and the system sheet.
/// The data source accepts typed operations and feeds replies and snapshots back to this model.
@MainActor @Observable final class BackgroundModel {
    private enum Source {
        case live(SessionDetailModel)
        #if DEBUG
            case preview(BackgroundPreview.Sample)
        #endif
    }

    private let source: Source
    private var previewPath: [String] = []
    var path: [String] {
        get { session?.agentPath ?? previewPath }
        set {
            if let session { session.agentPath = newValue } else { previewPath = newValue }
        }
    }
    var panel = false
    var detail: [BackgroundEntry] = []
    var drafts: [String: String] = [:]
    var positions: [String: ScrollPosition] = [:]
    private var nextAgent: String?

    init(session: SessionDetailModel) { source = .live(session) }
    #if DEBUG
        init(sample: BackgroundPreview.Sample) { source = .preview(sample) }
    #endif

    var session: SessionDetailModel? {
        if case .live(let session) = source { return session }
        return nil
    }

    var work: SessionBackground {
        switch source {
        case .live(let session): session.background
        #if DEBUG
            case .preview(let sample): sample.work
        #endif
        }
    }

    var interactive: Bool { session?.header.isInteractive ?? true }
    var isResponding: Bool { session?.isResponding ?? work.isResponding }
    var answerFailure: SessionFailure? { session?.answerFailure ?? work.answerFailure }

    func card(for agent: String?) -> PendingInteractionCard? {
        if let session { return session.card(in: agent, visibleAgent: path.last) }
        return work.cardOwner(visibleAgent: path.last) == agent ? work.card : nil
    }

    func now(_ date: Date) -> Date {
        #if DEBUG
            if case .preview(let sample) = source { return sample.now(date) }
        #endif
        return date
    }

    /// Each level pushes the next using the existing session's stack, including on split layouts.
    func child(of parent: String?) -> Binding<String?> {
        Binding {
            if let parent {
                guard let index = self.path.firstIndex(of: parent), index + 1 < self.path.count else { return nil }
                return self.path[index + 1]
            }
            return self.path.first
        } set: { value in
            guard value == nil else { return }
            if let parent {
                if let index = self.path.firstIndex(of: parent) { self.path.removeSubrange((index + 1)...) }
            } else {
                self.path.removeAll()
            }
        }
    }

    func open(_ entry: BackgroundEntry) {
        if entry.group == .agent {
            if panel {
                nextAgent = entry.id
                panel = false
            } else {
                path.append(entry.id)
            }
        } else {
            detail = [entry]
            panel = true
        }
    }

    func didDismiss() {
        detail = []
        if let nextAgent { path.append(nextAgent) }
        nextAgent = nil
    }

    func stop(_ id: String?) {
        switch source {
        case .live(let session): Task { await session.stopBackground(id) }
        #if DEBUG
            case .preview(let sample):
                if let request = sample.work.stop(id, key: UUID().uuidString) {
                    sample.pending.append(.stop(request))
                }
        #endif
        }
    }

    func send(to id: String?) {
        guard let text = drafts[id ?? ""] else { return }
        switch source {
        case .live(let session):
            guard let id, session.sendAgentMessage(to: id, text: text) != nil else { return }
        #if DEBUG
            case .preview(let sample):
                if let id {
                    guard let request = sample.work.send(agent: id, text: text, key: UUID().uuidString) else { return }
                    sample.simulate(.message(request))
                } else {
                    // Only the preview uses this composer for the main session.
                    guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
                    sample.simulate(.prompt(text))
                }
        #endif
        }
        drafts[id ?? ""] = nil
    }

    func respond(to card: PendingInteractionCard, with answer: InteractionAnswer) {
        switch source {
        case .live(let session): Task { await session.respond(to: card, with: answer) }
        #if DEBUG
            case .preview(let sample):
                if let request = sample.work.respond(
                    to: card, with: answer, device: UIDevice.current.name, key: UUID().uuidString)
                {
                    sample.pending.append(.respond(request))
                }
        #endif
        }
    }
}

struct BackgroundDuration: View {
    @Environment(BackgroundModel.self) private var model
    let entry: BackgroundEntry

    var body: some View {
        Group {
            if entry.status == "running", let start = entry.startedAt?.date {
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    value(model.now(context.date).timeIntervalSince(start))
                }
            } else if let ms = entry.durationMs {
                value(Double(ms) / 1000)
            } else if let start = entry.startedAt?.date, let end = entry.endedAt?.date {
                value(end.timeIntervalSince(start))
            }
        }
        .monospacedDigit()
        .fixedSize()
    }

    private func value(_ seconds: Double) -> Text {
        let duration = Duration.seconds(max(0, seconds.rounded(.down)))
        let format: Duration.TimeFormatStyle =
            seconds >= 3600 ? .time(pattern: .hourMinuteSecond) : .time(pattern: .minuteSecond)
        return Text(duration, format: format)
    }
}

extension BackgroundEntry.Group {
    var title: String {
        switch self {
        case .agent: "Agent"
        case .task: "Task"
        case .monitor: "Monitor"
        case .schedule: "Schedule"
        }
    }

    var icon: Image {
        switch self {
        case .agent: Image("AgentBot")
        case .task: Image(systemName: "apple.terminal")
        case .monitor: Image(systemName: "eye")
        case .schedule: Image(systemName: "alarm")
        }
    }
}

extension BackgroundEntry {
    var accessibilityState: String {
        switch dot {
        case .waiting: String(localized: "Waiting")
        case .error: String(localized: "Failed")
        case .running: String(localized: "Running")
        case nil:
            switch status {
            case "completed": String(localized: "Completed")
            case "cancelled": String(localized: "Stopped")
            default: String(localized: "Unknown status")
            }
        }
    }

    var displayName: String {
        group == .agent && name.isEmpty ? String(localized: "background.fallbackName", defaultValue: "Agent") : name
    }

    var isCommand: Bool { name == task?.command }
    var wakeText: String {
        let name = displayName
        return switch group {
        case .agent:
            failed
                ? String(localized: "“\(name)” failed")
                : String(localized: "agent.finished", defaultValue: "“\(name)” finished")
        case .monitor: String(localized: "“\(name)” has a new event")
        case .schedule: String(localized: "“\(name)” is due")
        case .task: failed ? String(localized: "“\(name)” failed") : String(localized: "“\(name)” finished")
        }
    }
}

/// The same corner mark identifies a failed tool in the conversation and in background work.
struct ToolStatusDot: View {
    let dot: BackgroundEntry.Dot
    var ring = CoveTheme.Colors.win
    @ScaledMetric(relativeTo: .body) private var dotSize = CoveTheme.Size.dot

    var body: some View {
        Circle().fill(dot == .waiting ? CoveTheme.Colors.wait : CoveTheme.Colors.err)
            .frame(width: dotSize, height: dotSize)
            .background(Circle().fill(ring).padding(-CoveTheme.Size.dotRing))
            .offset(x: CoveTheme.Size.hairline, y: CoveTheme.Size.hairline)
            .accessibilityHidden(true)
    }
}

struct BackgroundSymbol: View {
    var group: BackgroundEntry.Group?
    var dot: BackgroundEntry.Dot?
    var ring = CoveTheme.Colors.win
    @ScaledMetric(relativeTo: .body) private var size = CoveTheme.Size.icon

    var body: some View {
        (group?.icon ?? Image(systemName: "square.3.layers.3d"))
            .resizable().scaledToFit()
            .frame(width: size, height: size)
            .foregroundStyle(CoveTheme.Colors.text2)
            .overlay(alignment: .bottomTrailing) {
                if let dot, dot != .running {
                    ToolStatusDot(dot: dot, ring: ring)
                }
            }
            .accessibilityHidden(true)
    }
}

struct BackgroundStopError: View {
    @Environment(BackgroundModel.self) private var model
    let id: String?

    var body: some View {
        if let error = model.work.stopError(id) {
            ErrorCardView(sentence: error.sentence, details: error.details)
                .padding(.vertical, CoveTheme.Space.s1)
        }
    }
}
