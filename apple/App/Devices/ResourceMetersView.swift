import CoveKit
import SwiftUI

/// Maps a 3-tier resource usage level to Cove's semantic meter colors (`design/foundations.md`).
func resourceTierColor(_ tier: ResourceTier) -> Color {
    switch tier {
    case .normal: CoveTheme.Colors.ok
    case .warning: CoveTheme.Colors.wait
    case .critical: CoveTheme.Colors.err
    }
}

/// Compact horizontal CPU/Memory/Disk indicator strip for mobile node rows (`design/modules.md` §4).
struct CompactResourceStripView: View {
    let resources: Resources
    let constants: SharedConstants

    private var evaluated: EvaluatedResources {
        ResourceMetrics.evaluate(resources, constants: constants)
    }

    var body: some View {
        let metrics = evaluated
        HStack(spacing: CoveTheme.Space.s1Half) {
            HStack(spacing: CoveTheme.Space.tight) {
                Text("CPU")
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text3)
                PerCoreBarsView(
                    perCore: resources.cpu.perCore,
                    constants: constants,
                    maxHeight: CoveTheme.Size.cpuBarHeight,
                    maxBars: 8
                )
            }

            HStack(spacing: CoveTheme.Space.tight) {
                Text("Mem")
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text3)
                HorizontalMeterBar(percent: metrics.memoryPercent, tier: metrics.memoryTier)
                    .frame(width: CoveTheme.Size.meterBarWidth)
            }

            HStack(spacing: CoveTheme.Space.tight) {
                Text("Disk")
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text3)
                HorizontalMeterBar(percent: metrics.diskPercent, tier: metrics.diskTier)
                    .frame(width: CoveTheme.Size.meterBarWidth)
            }

            Spacer(minLength: 0)
        }
    }
}

/// Detailed device resource status card rendered on Node and Hub detail pages (`design/modules.md` §4).
struct DeviceResourceStatusCard: View {
    let deviceName: String?
    let resources: Resources
    let constants: SharedConstants

    private var evaluated: EvaluatedResources {
        ResourceMetrics.evaluate(resources, constants: constants)
    }

    var body: some View {
        let metrics = evaluated
        VStack(alignment: .leading, spacing: CoveTheme.Space.s1Half) {
            if let deviceName, !deviceName.isEmpty {
                Text(deviceName)
                    .font(CoveTheme.Typography.footnoteMedium)
                    .foregroundStyle(CoveTheme.Colors.text2)
            }

            VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                HStack(alignment: .firstTextBaseline) {
                    Text("CPU")
                        .font(CoveTheme.Typography.footnoteMedium)
                        .foregroundStyle(CoveTheme.Colors.text2)
                    Spacer()
                    Text("\(metrics.cpuPercent)%")
                        .font(CoveTheme.Typography.headline)
                        .monospacedDigit()
                        .foregroundStyle(resourceTierColor(metrics.cpuTier))
                }

                PerCoreBarsView(
                    perCore: resources.cpu.perCore,
                    constants: constants,
                    maxHeight: CoveTheme.Size.cpuBarDetailHeight,
                    maxBars: 24
                )

                HStack {
                    Text(String(localized: "\(resources.cpu.perCore.count) cores"))
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text3)
                    Spacer()
                    if resources.cpu.load.count >= 3 {
                        let loadStr = resources.cpu.load.prefix(3)
                            .map { String(format: "%.2f", $0) }
                            .joined(separator: " ")
                        Text(String(localized: "Load \(loadStr)"))
                            .font(CoveTheme.Typography.code)
                            .foregroundStyle(CoveTheme.Colors.text3)
                    }
                }
            }

            meterDetailRow(
                label: String(localized: "Memory"),
                percent: metrics.memoryPercent,
                tier: metrics.memoryTier,
                detail:
                    "\(TimeFormatter.fileSize(bytes: Int64(resources.memory.usedBytes))) / \(TimeFormatter.fileSize(bytes: Int64(resources.memory.totalBytes)))"
            )

            meterDetailRow(
                label: String(localized: "Disk"),
                percent: metrics.diskPercent,
                tier: metrics.diskTier,
                detail: String(
                    localized:
                        "\(TimeFormatter.fileSize(bytes: Int64(resources.disk.usedBytes))) / \(TimeFormatter.fileSize(bytes: Int64(resources.disk.totalBytes))) · \(TimeFormatter.fileSize(bytes: Int64(resources.disk.freeBytes))) free"
                )
            )

            Text(CoveActionCopy.uptime(seconds: resources.uptimeS))
                .font(CoveTheme.Typography.footnote)
                .foregroundStyle(CoveTheme.Colors.text3)
        }
        .padding(.vertical, CoveTheme.Space.tight)
    }

    private func meterDetailRow(label: String, percent: Int, tier: ResourceTier, detail: String) -> some View {
        VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
            HStack {
                Text(label)
                    .font(CoveTheme.Typography.footnoteMedium)
                    .foregroundStyle(CoveTheme.Colors.text2)
                Spacer()
                Text(detail)
                    .font(CoveTheme.Typography.footnote)
                    .monospacedDigit()
                    .foregroundStyle(CoveTheme.Colors.text3)
                Text("\(percent)%")
                    .font(CoveTheme.Typography.footnoteMedium)
                    .monospacedDigit()
                    .foregroundStyle(resourceTierColor(tier))
            }
            HorizontalMeterBar(percent: percent, tier: tier)
        }
    }
}

private struct HorizontalMeterBar: View {
    let percent: Int
    let tier: ResourceTier

    var body: some View {
        GeometryReader { geo in
            let fraction = CGFloat(min(100, max(0, percent))) / 100.0
            ZStack(alignment: .leading) {
                Capsule()
                    .fill(CoveTheme.Colors.fill2)
                Capsule()
                    .fill(resourceTierColor(tier))
                    .frame(width: max(CoveTheme.Size.meterHeight, geo.size.width * fraction))
            }
        }
        .frame(height: CoveTheme.Size.meterHeight)
    }
}

private struct PerCoreBarsView: View {
    let perCore: [Double]
    let constants: SharedConstants
    let maxHeight: CGFloat
    let maxBars: Int

    private var samples: [Double] {
        guard !perCore.isEmpty else { return [0] }
        if perCore.count <= maxBars { return perCore }
        let stride = Double(perCore.count) / Double(maxBars)
        return (0..<maxBars).map { idx in
            let start = Int(Double(idx) * stride)
            let end = max(start + 1, min(perCore.count, Int(Double(idx + 1) * stride)))
            let slice = perCore[start..<end]
            return slice.reduce(0, +) / Double(slice.count)
        }
    }

    var body: some View {
        HStack(alignment: .bottom, spacing: CoveTheme.Size.dotRing) {
            ForEach(Array(samples.enumerated()), id: \.offset) { _, raw in
                let pct = Int(min(100, max(0, raw)).rounded())
                let tier = ResourceMetrics.tier(
                    percent: pct,
                    warnThreshold: constants.resourceWarnPercent,
                    criticalThreshold: constants.resourceCriticalPercent
                )
                let height = max(CoveTheme.Size.dotRing, maxHeight * CGFloat(pct) / 100.0)
                RoundedRectangle(cornerRadius: CoveTheme.Size.dotRing)
                    .fill(resourceTierColor(tier))
                    .frame(width: CoveTheme.Size.cpuBarWidth, height: height)
            }
        }
        .frame(height: maxHeight, alignment: .bottom)
    }
}
