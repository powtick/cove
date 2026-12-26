import CoveKit
import SwiftUI

/// What the session list says above its rows: any domain out of reach, whatever the filter shows, a session whose
/// start is unknown, and the last action's error.
struct HomeBanners: View {
    @Bindable var coordinator: AppCoordinator
    let onOpenSession: (ScopedSessionID) -> Void

    var body: some View {
        ForEach(coordinator.appStore.domains.filter { $0.domainNotice?.isSaidOnHome == true }) { domain in
            if let notice = domain.domainNotice {
                DomainNoticeBannerView(
                    domainName: domain.record.name,
                    notice: notice,
                    onRetry: { Task { await coordinator.retryDomain(id: domain.id) } },
                    onPairAgain: { coordinator.requestPairing() }
                )
            }
        }
        if let notice = coordinator.unknownRequest {
            UnknownRequestBannerView(
                notice: notice,
                onCheckStatus: {
                    Task {
                        if let created = await coordinator.checkUnknownRequest() { onOpenSession(created) }
                    }
                },
                onDismiss: { coordinator.dismissUnknownRequest() }
            )
        }
        if let error = coordinator.lastActionError {
            HStack(spacing: CoveTheme.Space.s1) {
                StatusDotView(state: .error, size: CoveTheme.Size.dotSmall)
                Text(error)
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.err)
                Spacer()
                Button {
                    coordinator.lastActionError = nil
                } label: {
                    Image(systemName: "xmark")
                        .frame(minWidth: CoveTheme.Size.hit, minHeight: CoveTheme.Size.hit)
                }
                .buttonStyle(.coveCircle)
                .accessibilityLabel("Close")
            }
            .padding(.horizontal, CoveTheme.Space.s2)
            .background(CoveTheme.Colors.errBg)
        }
    }
}
