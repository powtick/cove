import Foundation

/// Three-tier resource usage color level (`design/modules.md` §4 & `design/usecases/resources.json`).
public enum ResourceTier: Hashable, Sendable, Codable {
    /// Below `RESOURCE_WARN_PERCENT` (default 70%): green.
    case normal
    /// From `RESOURCE_WARN_PERCENT` up to below `RESOURCE_CRITICAL_PERCENT` (default 70–89%): yellow.
    case warning
    /// At or above `RESOURCE_CRITICAL_PERCENT` (default ≥90%): red.
    case critical
}

/// Pre-computed integer percentages and color tiers for one device's ``Resources`` snapshot.
public struct EvaluatedResources: Hashable, Sendable {
    public let cpuPercent: Int
    public let cpuTier: ResourceTier
    public let memoryPercent: Int
    public let memoryTier: ResourceTier
    public let diskPercent: Int
    public let diskTier: ResourceTier
    public let triggersDomainError: Bool

    public init(
        cpuPercent: Int,
        cpuTier: ResourceTier,
        memoryPercent: Int,
        memoryTier: ResourceTier,
        diskPercent: Int,
        diskTier: ResourceTier,
        triggersDomainError: Bool
    ) {
        self.cpuPercent = cpuPercent
        self.cpuTier = cpuTier
        self.memoryPercent = memoryPercent
        self.memoryTier = memoryTier
        self.diskPercent = diskPercent
        self.diskTier = diskTier
        self.triggersDomainError = triggersDomainError
    }
}

/// Pure resource calculations shared across device cards, status cards, and domain error dots (`design/usecases/resources.json`).
public enum ResourceMetrics {
    /// Classifies a rounded usage percentage (`0...100`) into its three-tier level.
    public static func tier(
        percent: Int,
        warnThreshold: Int = SharedConstants.defaults.resourceWarnPercent,
        criticalThreshold: Int = SharedConstants.defaults.resourceCriticalPercent
    ) -> ResourceTier {
        if percent >= criticalThreshold {
            return .critical
        }
        if percent >= warnThreshold {
            return .warning
        }
        return .normal
    }

    /// Computes average integer CPU percentage from per-core percentages (`0...100`).
    public static func averageCPUPercent(perCore: [Double]) -> Int {
        guard !perCore.isEmpty else { return 0 }
        let clampedSum = perCore.reduce(0.0) { partial, value in
            partial + min(100.0, max(0.0, value))
        }
        return Int((clampedSum / Double(perCore.count)).rounded())
    }

    /// Computes rounded integer usage percentage (`0...100`) from byte counters.
    public static func usagePercent(usedBytes: Int64, totalBytes: Int64) -> Int {
        guard totalBytes > 0 else { return 0 }
        let ratio = Double(max(0, usedBytes)) / Double(totalBytes)
        return min(100, max(0, Int((ratio * 100.0).rounded())))
    }

    /// Evaluates a generated ``Resources`` sample against hub-supplied ``SharedConstants``.
    public static func evaluate(
        _ resources: Resources,
        constants: SharedConstants = .defaults
    ) -> EvaluatedResources {
        let cpu = averageCPUPercent(perCore: resources.cpu.perCore)
        let mem = usagePercent(
            usedBytes: Int64(resources.memory.usedBytes), totalBytes: Int64(resources.memory.totalBytes))
        let disk = usagePercent(
            usedBytes: Int64(resources.disk.usedBytes), totalBytes: Int64(resources.disk.totalBytes))
        return EvaluatedResources(
            cpuPercent: cpu,
            cpuTier: tier(
                percent: cpu,
                warnThreshold: constants.resourceWarnPercent,
                criticalThreshold: constants.resourceCriticalPercent
            ),
            memoryPercent: mem,
            memoryTier: tier(
                percent: mem,
                warnThreshold: constants.resourceWarnPercent,
                criticalThreshold: constants.resourceCriticalPercent
            ),
            diskPercent: disk,
            diskTier: tier(
                percent: disk,
                warnThreshold: constants.resourceWarnPercent,
                criticalThreshold: constants.resourceCriticalPercent
            ),
            triggersDomainError: triggersDomainError(
                memoryPercent: mem,
                diskPercent: disk,
                criticalThreshold: constants.resourceCriticalPercent
            )
        )
    }

    /// Whether an online device's resource usage triggers the domain's red error dot.
    ///
    /// Per finalized device module rules: memory or disk at or above critical threshold (≥90%)
    /// triggers the domain red dot; busy CPU (≥90%) draws red on the device card only and never
    /// lights the domain red dot.
    public static func triggersDomainError(
        memoryPercent: Int,
        diskPercent: Int,
        criticalThreshold: Int = SharedConstants.defaults.resourceCriticalPercent
    ) -> Bool {
        memoryPercent >= criticalThreshold || diskPercent >= criticalThreshold
    }

    /// Evaluates whether a domain as a whole should display a red error dot from typed ``Domain`` + ``Device`` state.
    ///
    /// Unreachable or unavailable domains never show red (`design/modules.md` §4 & `design/usecases/resources.json`).
    public static func domainHasError(
        reachable: Bool,
        domainUnavailable: Bool = false,
        domain: Domain?,
        devices: [Device],
        constants: SharedConstants = .defaults
    ) -> Bool {
        guard reachable && !domainUnavailable else { return false }
        let backupFailed = domain?.backup.last.map { !$0.ok } ?? false
        let updateFailed = domain?.update.round?.state == .failed
        let onlineMetrics = devices.compactMap { device -> (memoryPercent: Int, diskPercent: Int)? in
            guard device.online, let res = device.resources else { return nil }
            let evaluated = evaluate(res, constants: constants)
            return (evaluated.memoryPercent, evaluated.diskPercent)
        }
        return domainHasError(
            reachable: reachable,
            domainUnavailable: domainUnavailable,
            backupFailed: backupFailed,
            updateFailed: updateFailed,
            onlineDeviceMetrics: onlineMetrics,
            criticalThreshold: constants.resourceCriticalPercent
        )
    }

    /// Evaluates whether a domain as a whole should display a red error dot on the home screen / sidebar.
    ///
    /// Unreachable or unavailable domains never show red (`design/modules.md` §4 & `design/usecases/resources.json`).
    public static func domainHasError(
        reachable: Bool,
        domainUnavailable: Bool = false,
        backupFailed: Bool,
        updateFailed: Bool,
        onlineDeviceMetrics: [(memoryPercent: Int, diskPercent: Int)],
        criticalThreshold: Int = SharedConstants.defaults.resourceCriticalPercent
    ) -> Bool {
        guard reachable && !domainUnavailable else { return false }
        if backupFailed || updateFailed {
            return true
        }
        return onlineDeviceMetrics.contains { metrics in
            triggersDomainError(
                memoryPercent: metrics.memoryPercent,
                diskPercent: metrics.diskPercent,
                criticalThreshold: criticalThreshold
            )
        }
    }
}
