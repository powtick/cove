import CoveKit
import SwiftUI

/// Full-page reader pushed for Plan Markdown (with TOC jump + pinned approval card) or paginated tool
/// output (`design/components.md` §6 and §8, `design/files.md` §1).
struct SessionReaderView: View {
    let destination: SessionReaderDestination
    let pendingCard: PendingInteractionCard?
    let isResponding: Bool
    let answerFailure: SessionFailure?
    let onAnswer: (PendingInteractionCard, InteractionAnswer) -> Void
    var session: SessionDetailModel?

    @State private var isTOCExpanded = false
    @State private var loaded: [String: TimelineToolPart] = [:]
    @State private var hasPartialContent = false
    @State private var isLoadingFullContent = false

    var body: some View {
        VStack(spacing: 0) {
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: CoveTheme.Space.s2) {
                        switch destination {
                        case .plan(_, let markdown):
                            planReaderBody(markdown: markdown, proxy: proxy)

                        case .tool(let step):
                            if isLoadingFullContent {
                                ProgressView()
                                    .frame(maxWidth: .infinity)
                                    .padding(CoveTheme.Space.s2)
                            }
                            ForEach(step.parts) { part in
                                fullPartView(part)
                            }
                        }
                    }
                    .padding(CoveTheme.Space.s2)
                    .frame(maxWidth: CoveTheme.Size.readerMaxWidth, alignment: .leading)
                    .frame(maxWidth: .infinity)
                }
            }
            .background(CoveTheme.Colors.win)

            if case .plan = destination,
                let card = pendingCard, card.kind == .planApproval, card.answerableByClient
            {
                InteractionCardView(
                    card: card,
                    isInReader: true,
                    isSubmitting: isResponding || card.isResolving,
                    failure: answerFailure,
                    onAnswer: { onAnswer(card, $0) },
                    onReadPlan: {}
                )
                .padding(.horizontal, CoveTheme.Space.s2)
                .padding(.vertical, CoveTheme.Space.s1)
                .background(CoveTheme.Colors.win)
                .overlay(alignment: .top) {
                    Rectangle().fill(CoveTheme.Colors.hair).frame(height: CoveTheme.Size.hairline)
                }
            }
        }
        .navigationTitle(navigationTitleText)
        .navigationSubtitle(hasPartialContent ? String(localized: "Partial content") : "")
        .navigationBarTitleDisplayMode(.inline)
        .environment(\.sessionDevicePlatform, session?.devicePlatform ?? .linux)
        .task {
            await loadFullContentIfTruncated()
        }
    }

    private var navigationTitleText: String {
        switch destination {
        case .plan(let title, _):
            return title.isEmpty ? String(localized: "Plan") : title
        case .tool(let step):
            return session?.title(of: step) ?? step.title
        }
    }

    @ViewBuilder
    private func planReaderBody(markdown: String, proxy: ScrollViewProxy) -> some View {
        let toc = MarkdownOutline.tableOfContents(markdown)

        if !toc.isEmpty {
            DisclosureGroup(isExpanded: $isTOCExpanded) {
                VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                    ForEach(toc) { heading in
                        Button {
                            proxy.scrollTo(heading.id, anchor: .top)
                            isTOCExpanded = false
                        } label: {
                            Text(heading.text)
                                .font(CoveTheme.Typography.subheadline)
                                .foregroundStyle(CoveTheme.Colors.text2)
                                .padding(.leading, heading.level > 2 ? CoveTheme.Space.s2 : 0)
                                .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.row, alignment: .leading)
                        }
                        .buttonStyle(.cove)
                    }
                }
            } label: {
                HStack(spacing: CoveTheme.Space.s1) {
                    Image(systemName: "list.bullet")
                        .foregroundStyle(CoveTheme.Colors.text2)
                    Text("Contents")
                        .font(CoveTheme.Typography.subheadlineMedium)
                        .foregroundStyle(CoveTheme.Colors.text)
                }
            }
            .tint(CoveTheme.Colors.text3)
            .padding(CoveTheme.Space.s1Half)
            .background(CoveTheme.Colors.fill, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.card))
        }

        ForEach(MarkdownOutline.sections(markdown)) { section in
            ChatMarkdownView(markdown: section.markdown)
                .id(section.id)
        }
    }

    private func fullPartView(_ part: TimelineToolPart) -> some View {
        ToolPartView(
            part: loaded[part.id] ?? part,
            isFullPage: true, onOpenFullTool: {}, onOpenSession: { _ in })
    }

    private func loadFullContentIfTruncated() async {
        guard case .tool(let step) = destination else { return }
        let requests = step.parts.filter { $0.truncatedOutputField != nil }
        guard !requests.isEmpty else { return }
        isLoadingFullContent = true
        defer { isLoadingFullContent = false }
        for part in requests {
            guard let field = part.truncatedOutputField, !field.isEmpty,
                let session, session.canReadItemContent,
                let content = try? await session.fetchFullContent(itemID: step.id, field: field)
            else { continue }
            if Task.isCancelled { return }
            loaded[part.id] = part.withOutput(content)
        }
        hasPartialContent = requests.contains { (loaded[$0.id] ?? $0).truncatedOutputField != nil }
    }
}
