#if DEBUG
    import Combine
    import CoveKit
    import SwiftUI

    /// The preview is the only app code that loads fixture data. The three routes share one command sink.
    struct BackgroundPreview: View {
        @State private var model: BackgroundModel?
        @State private var source: Sample?

        @MainActor @Observable final class Sample {
            var work: SessionBackground
            var pending: [SessionBackground.Command] = []
            private let offset: TimeInterval

            init(_ snapshot: BackgroundSnapshot, reference: Date) {
                work = .init(snapshot: snapshot)
                offset = (snapshot.now.date ?? reference).timeIntervalSince(reference)
            }

            func now(_ date: Date) -> Date { date.addingTimeInterval(offset) }
            func simulate(_ command: SessionBackground.Command) {
                work.simulate(command, now: now(.now), id: UUID().uuidString)
            }
        }

        init(_ name: String, card: String? = nil) {
            func resource(_ name: String) -> Data? {
                guard let url = Bundle.main.url(forResource: name, withExtension: "json") else { return nil }
                return try? Data(contentsOf: url)
            }
            guard let data = resource("background"),
                let sample = try? BackgroundSnapshot.preview(
                    name, from: data, card: card, cards: card == nil ? nil : resource("background-cards"))
            else { return }
            let source = Sample(sample, reference: .now)
            _source = State(initialValue: source)
            _model = State(initialValue: BackgroundModel(sample: source))
        }

        var body: some View {
            if let model, let source {
                BackgroundConversation(model: model)
                    .onReceive(Timer.publish(every: 2, on: .main, in: .common).autoconnect()) { date in
                        for command in source.pending { source.simulate(command) }
                        source.pending.removeAll()
                        source.work.deliverQueued(now: source.now(date))
                    }
            }
        }

    }

    #Preview("Claude Code") { BackgroundPreview("claude") }
    #Preview("Question") { BackgroundPreview("claude", card: "question") }
    #Preview("Form") { BackgroundPreview("claude", card: "form") }
    #Preview("Plan") { BackgroundPreview("claude", card: "plan_approval") }
    #Preview("Codex") { BackgroundPreview("codex") }
    #Preview("Antigravity") { BackgroundPreview("agy") }
#endif
