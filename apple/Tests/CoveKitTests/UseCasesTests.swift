import AgentBridgeKit
import CoveKit
import Foundation
import Testing

/// Verifies CoveKit pure rules directly against every shared fixture in `design/usecases/*.json`.
@Suite("Shared Use Cases Parity")
struct UseCasesTests {
    private static func usecasesDirectory() -> URL {
        // apple/Tests/CoveKitTests/UseCasesTests.swift -> repo root / design / usecases
        URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent("design")
            .appendingPathComponent("usecases")
    }

    private static func loadJSON<T: Decodable>(_ filename: String, as type: T.Type) throws -> T {
        let url = usecasesDirectory().appendingPathComponent(filename)
        let data = try Data(contentsOf: url)
        return try JSONDecoder().decode(T.self, from: data)
    }

    // MARK: session-status.json

    private struct SessionStatusFixture: Decodable {
        struct Case: Decodable {
            struct Input: Decodable {
                let state: SessionState
                let lastActivityAt: String
                let seenAt: String?
                let deviceOnline: Bool
                let hubReachable: Bool
                let archived: Bool

                enum CodingKeys: String, CodingKey {
                    case state
                    case lastActivityAt = "last_activity_at"
                    case seenAt = "seen_at"
                    case deviceOnline = "device_online"
                    case hubReachable = "hub_reachable"
                    case archived
                }
            }

            struct Expected: Decodable {
                let attention: String
                let dot: String
                let rank: Int
                let offline: Bool
            }

            let id: String
            let input: Input
            let expected: Expected
        }

        let cases: [Case]
    }

    @Test func sessionStatusCasesMatchSharedSpec() throws {
        let fixture = try Self.loadJSON("session-status.json", as: SessionStatusFixture.self)
        #expect(!fixture.cases.isEmpty)

        for testCase in fixture.cases {
            let dot = SessionStatusRules.dotState(
                sessionState: testCase.input.state,
                pendingInteractions: 0,
                lastActivityAt: testCase.input.lastActivityAt,
                seenAt: testCase.input.seenAt,
                domainReachable: testCase.input.hubReachable,
                deviceOnline: testCase.input.deviceOnline,
                archived: testCase.input.archived
            )

            let expectedDot: SessionDotState
            switch testCase.expected.dot {
            case "amber": expectedDot = .waiting
            case "red": expectedDot = .error
            case "done": expectedDot = .unread
            case "working": expectedDot = .running
            case "hollow": expectedDot = .offline
            default: expectedDot = .none
            }

            #expect(dot == expectedDot, "Case \(testCase.id): expected \(expectedDot), got \(dot)")
            #expect(dot.priorityRank == testCase.expected.rank, "Case \(testCase.id): rank mismatch")
            #expect((dot == .offline) == testCase.expected.offline, "Case \(testCase.id): offline mismatch")
        }
    }

    // MARK: session-list.json

    private struct SessionListFixture: Decodable {
        struct Case: Decodable {
            struct DomainInput: Decodable {
                let id: String
                let name: String
                let reachable: Bool
            }

            struct DeviceInput: Decodable {
                let id: String
                let domain: String
                let name: String
                let online: Bool
            }

            struct WorktreeInput: Decodable {
                let id: String
                let branch: String
            }

            struct WorkspaceInput: Decodable {
                let id: String
                let domain: String
                let device: String
                let repo: String
                let worktrees: [WorktreeInput]
            }

            struct SessionInput: Decodable {
                let id: String
                let domain: String
                let device: String
                let workspace: String
                let worktree: String
                let branch: String
                let openedAt: String
                let archivedAt: String?
                let attention: String
                let since: String

                enum CodingKeys: String, CodingKey {
                    case id, domain, device, workspace, worktree, branch, attention, since
                    case openedAt = "opened_at"
                    case archivedAt = "archived_at"
                }
            }

            struct Input: Decodable {
                let domains: [DomainInput]
                let devices: [DeviceInput]
                let workspaces: [WorkspaceInput]
                let sessions: [SessionInput]
            }

            struct ExpectedBranch: Decodable {
                let worktree: String
                let branch: String
                let sessionIDs: [String]
                let leadSessionID: String?

                enum CodingKeys: String, CodingKey {
                    case worktree, branch
                    case sessionIDs = "session_ids"
                    case leadSessionID = "lead_session_id"
                }
            }

            struct ExpectedGroup: Decodable {
                let domain: String
                let device: String
                let workspace: String
                let repo: String
                let branches: [ExpectedBranch]
            }

            struct Expected: Decodable {
                let groups: [ExpectedGroup]
                let archivedIDs: [String]

                enum CodingKeys: String, CodingKey {
                    case groups
                    case archivedIDs = "archived_ids"
                }
            }

            let id: String
            let input: Input
            let expected: Expected
        }

        let cases: [Case]
    }

    @Test func sessionListCasesMatchSharedSpec() throws {
        let fixture = try Self.loadJSON("session-list.json", as: SessionListFixture.self)
        #expect(!fixture.cases.isEmpty)

        func mapAttention(_ attention: String) -> SessionDotState {
            switch attention {
            case "needs_you": return .waiting
            case "error": return .error
            case "done": return .unread
            case "working": return .running
            default: return .none
            }
        }

        for testCase in fixture.cases {
            let domainMap = Dictionary(uniqueKeysWithValues: testCase.input.domains.map { ($0.id, $0) })
            let deviceMap = Dictionary(uniqueKeysWithValues: testCase.input.devices.map { ($0.id, $0) })
            let workspaceMap = Dictionary(uniqueKeysWithValues: testCase.input.workspaces.map { ($0.id, $0) })

            let worktrees = testCase.input.workspaces.flatMap { ws in
                let devName = deviceMap[ws.device]?.name ?? ws.device
                return ws.worktrees.map { wt in
                    WorktreeListEntry(
                        domainID: ws.domain,
                        deviceID: ws.device,
                        deviceName: devName,
                        workspaceID: ws.id,
                        repoName: ws.repo,
                        worktreeID: wt.id,
                        branch: wt.branch
                    )
                }
            }

            let sessions = testCase.input.sessions.map { s in
                let reachable = domainMap[s.domain]?.reachable ?? true
                let online = deviceMap[s.device]?.online ?? true
                let lastKnown = mapAttention(s.attention)
                let dot: SessionDotState =
                    s.archivedAt != nil ? .none : ((reachable && online) ? lastKnown : .offline)
                return SessionListEntry(
                    scopedID: ScopedSessionID(domainID: s.domain, sessionID: s.id),
                    deviceID: s.device,
                    deviceName: deviceMap[s.device]?.name ?? s.device,
                    workspaceID: s.workspace,
                    worktreeID: s.worktree,
                    repoName: workspaceMap[s.workspace]?.repo ?? "",
                    branch: s.branch,
                    title: s.id,
                    agent: "agent",
                    dotState: dot,
                    openedAt: s.openedAt,
                    archivedAt: s.archivedAt,
                    since: s.since,
                    lastActivityAt: s.since
                )
            }

            let tree = SessionTreeBuilder.build(sessions: sessions, worktrees: worktrees)

            #expect(
                tree.archived.map(\.scopedID.sessionID) == testCase.expected.archivedIDs,
                "Case \(testCase.id): archived order mismatch"
            )
            #expect(
                tree.repositories.count == testCase.expected.groups.count,
                "Case \(testCase.id): repository count mismatch"
            )

            for (actualRepo, expectedRepo) in zip(tree.repositories, testCase.expected.groups) {
                #expect(actualRepo.domainID == expectedRepo.domain)
                #expect(actualRepo.deviceID == expectedRepo.device)
                #expect(actualRepo.workspaceID == expectedRepo.workspace)
                #expect(actualRepo.repoName == expectedRepo.repo)
                #expect(actualRepo.branches.count == expectedRepo.branches.count)

                for (actualBranch, expectedBranch) in zip(actualRepo.branches, expectedRepo.branches) {
                    #expect(actualBranch.worktreeID == expectedBranch.worktree)
                    #expect(actualBranch.branch == expectedBranch.branch)
                    #expect(actualBranch.sessions.map(\.scopedID.sessionID) == expectedBranch.sessionIDs)
                    #expect(actualBranch.leadSession?.scopedID.sessionID == expectedBranch.leadSessionID)
                }
            }
        }
    }

    // MARK: attachments.json

    private struct AttachmentsFixture: Decodable {
        struct CapabilitiesInput: Decodable {
            let images: Bool?
            let files: Bool?
            let imageFormats: [String]?
            let imageMaxBytes: Int64?
            let fileMaxBytes: Int64?
            let maxBytes: Int64?
            let maxCount: Int?

            enum CodingKeys: String, CodingKey {
                case images, files
                case imageFormats = "image_formats"
                case imageMaxBytes = "image_max_bytes"
                case fileMaxBytes = "file_max_bytes"
                case maxBytes = "max_bytes"
                case maxCount = "max_count"
            }
        }

        struct FileInput: Decodable {
            let name: String
            let mime: String
            let sizeBytes: Int64
            let asFile: Bool

            enum CodingKeys: String, CodingKey {
                case name, mime
                case sizeBytes = "size_bytes"
                case asFile = "as_file"
            }
        }

        struct Input: Decodable {
            let capabilities: CapabilitiesInput?
            let domainAttachmentMaxBytes: Int64
            let existingCount: Int
            let file: FileInput

            enum CodingKeys: String, CodingKey {
                case capabilities, file
                case domainAttachmentMaxBytes = "domain_attachment_max_bytes"
                case existingCount = "existing_count"
            }
        }

        struct Expected: Decodable {
            let ok: Bool
            let part: String?
            let reason: String?
            let limitBytes: Int64?

            enum CodingKeys: String, CodingKey {
                case ok, part, reason
                case limitBytes = "limit_bytes"
            }
        }

        struct Case: Decodable {
            let id: String
            let input: Input
            let expected: Expected
        }

        let maxAttachmentsPerMessage: Int
        let cases: [Case]

        enum CodingKeys: String, CodingKey {
            case maxAttachmentsPerMessage = "max_attachments_per_message"
            case cases
        }
    }

    @Test func attachmentsCasesMatchSharedSpec() throws {
        let fixture = try Self.loadJSON("attachments.json", as: AttachmentsFixture.self)
        #expect(!fixture.cases.isEmpty)

        for testCase in fixture.cases {
            let cap: AttachmentCapability? = testCase.input.capabilities.map { raw in
                AttachmentCapability(
                    acceptsImages: raw.images ?? true,
                    acceptsFiles: raw.files ?? true,
                    supportedImageMIMEs: raw.imageFormats.map(Set.init) ?? AttachmentCapability.defaultImageMIMEs,
                    maxImageBytes: raw.imageMaxBytes,
                    maxFileBytes: raw.fileMaxBytes,
                    maxBytes: raw.maxBytes,
                    maxCount: raw.maxCount
                )
            }

            let decision = AttachmentRules.decide(
                mime: testCase.input.file.mime,
                sizeBytes: testCase.input.file.sizeBytes,
                sendAsFile: testCase.input.file.asFile,
                capability: cap,
                domainMaxBytes: testCase.input.domainAttachmentMaxBytes,
                existingCount: testCase.input.existingCount,
                productMaxCount: fixture.maxAttachmentsPerMessage
            )

            if testCase.expected.ok {
                let expectedKind: AttachmentPartKind = testCase.expected.part == "image" ? .image : .attachment
                #expect(decision == .accepted(expectedKind), "Case \(testCase.id)")
            } else {
                switch testCase.expected.reason {
                case "too_large":
                    #expect(decision == .tooLarge(maxBytes: testCase.expected.limitBytes ?? 0), "Case \(testCase.id)")
                case "too_many":
                    #expect(decision == .tooMany, "Case \(testCase.id)")
                default:
                    #expect(decision == .unsupported, "Case \(testCase.id)")
                }
            }
        }
    }

    // MARK: resources.json

    private struct ResourcesFixture: Decodable {
        struct Thresholds: Decodable {
            let warnPercent: Int
            let criticalPercent: Int
            enum CodingKeys: String, CodingKey {
                case warnPercent = "warn_percent"
                case criticalPercent = "critical_percent"
            }
        }

        struct MeterCase: Decodable {
            struct Input: Decodable { let percent: Int }
            struct Expected: Decodable { let level: String }
            let id: String
            let input: Input
            let expected: Expected
        }

        struct SampleCase: Decodable {
            struct Expected: Decodable {
                let cpuPercent: Int
                let cpuLevel: String
                let memoryPercent: Int
                let memoryLevel: String
                let diskPercent: Int
                let diskLevel: String
                enum CodingKeys: String, CodingKey {
                    case cpuPercent = "cpu_percent"
                    case cpuLevel = "cpu_level"
                    case memoryPercent = "memory_percent"
                    case memoryLevel = "memory_level"
                    case diskPercent = "disk_percent"
                    case diskLevel = "disk_level"
                }
            }
            let id: String
            let input: Resources
            let expected: Expected
        }

        struct DomainDotCase: Decodable {
            struct DeviceInput: Decodable {
                let online: Bool
                let cpuPercent: Int
                let memoryPercent: Int
                let diskPercent: Int
                enum CodingKeys: String, CodingKey {
                    case online
                    case cpuPercent = "cpu_percent"
                    case memoryPercent = "memory_percent"
                    case diskPercent = "disk_percent"
                }
            }
            struct Input: Decodable {
                let hubReachable: Bool
                let domainUnavailable: Bool
                let backupFailed: Bool
                let updateFailed: Bool
                let devices: [DeviceInput]
                enum CodingKeys: String, CodingKey {
                    case hubReachable = "hub_reachable"
                    case domainUnavailable = "domain_unavailable"
                    case backupFailed = "backup_failed"
                    case updateFailed = "update_failed"
                    case devices
                }
            }
            struct Expected: Decodable {
                let errorDot: Bool
                enum CodingKeys: String, CodingKey { case errorDot = "error_dot" }
            }
            let id: String
            let input: Input
            let expected: Expected
        }

        let thresholds: Thresholds
        let meterCases: [MeterCase]
        let sampleCases: [SampleCase]
        let domainDotCases: [DomainDotCase]

        enum CodingKeys: String, CodingKey {
            case thresholds
            case meterCases = "meter_cases"
            case sampleCases = "sample_cases"
            case domainDotCases = "domain_dot_cases"
        }
    }

    @Test func resourcesCasesMatchSharedSpec() throws {
        let fixture = try Self.loadJSON("resources.json", as: ResourcesFixture.self)

        func mapTier(_ level: String) -> ResourceTier {
            switch level {
            case "warn": return .warning
            case "critical": return .critical
            default: return .normal
            }
        }

        for meter in fixture.meterCases {
            let actual = ResourceMetrics.tier(
                percent: meter.input.percent,
                warnThreshold: fixture.thresholds.warnPercent,
                criticalThreshold: fixture.thresholds.criticalPercent
            )
            #expect(actual == mapTier(meter.expected.level), "Meter \(meter.id)")
        }

        for sample in fixture.sampleCases {
            let evaluated = ResourceMetrics.evaluate(sample.input)
            #expect(evaluated.cpuPercent == sample.expected.cpuPercent, "Sample \(sample.id) CPU")
            #expect(evaluated.cpuTier == mapTier(sample.expected.cpuLevel))
            #expect(evaluated.memoryPercent == sample.expected.memoryPercent, "Sample \(sample.id) mem")
            #expect(evaluated.memoryTier == mapTier(sample.expected.memoryLevel))
            #expect(evaluated.diskPercent == sample.expected.diskPercent, "Sample \(sample.id) disk")
            #expect(evaluated.diskTier == mapTier(sample.expected.diskLevel))
        }

        for dotCase in fixture.domainDotCases {
            let onlineMetrics = dotCase.input.devices
                .filter(\.online)
                .map { (memoryPercent: $0.memoryPercent, diskPercent: $0.diskPercent) }
            let actual = ResourceMetrics.domainHasError(
                reachable: dotCase.input.hubReachable,
                domainUnavailable: dotCase.input.domainUnavailable,
                backupFailed: dotCase.input.backupFailed,
                updateFailed: dotCase.input.updateFailed,
                onlineDeviceMetrics: onlineMetrics,
                criticalThreshold: fixture.thresholds.criticalPercent
            )
            #expect(actual == dotCase.expected.errorDot, "Domain dot \(dotCase.id)")
        }
    }

    // MARK: domain-name.json

    private struct DomainNameFixture: Decodable {
        struct Case: Decodable {
            struct Expected: Decodable {
                let fits: Bool
                let label: String
            }

            let id: String
            let input: String
            let expected: Expected
        }

        struct Tints: Decodable {
            let id: String
            let joined: [String]
            let expected: [Int]
        }

        let cases: [Case]
        let tints: [Tints]
    }

    @Test func domainNamesFollowTheSharedCases() throws {
        let fixture = try Self.loadJSON("domain-name.json", as: DomainNameFixture.self)
        #expect(!fixture.cases.isEmpty)
        for sample in fixture.cases {
            #expect(DomainName.fits(sample.input) == sample.expected.fits, "Fits \(sample.id)")
            #expect(DomainName.label(sample.input) == sample.expected.label, "Label \(sample.id)")
        }
        for sample in fixture.tints {
            let tints = sample.joined.map { DomainName.tint($0, joined: sample.joined) }
            #expect(tints == sample.expected, "Tints \(sample.id)")
        }
    }
}
