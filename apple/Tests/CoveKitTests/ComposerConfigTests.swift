import AgentBridgeKit
import Testing

@testable import CoveKit

@Suite("Composer setting pills")
struct ComposerConfigTests {
    private let options = [
        SessionConfigOption(
            id: "model", category: .model, label: "Model", value: "opus",
            choices: [
                .init(value: "opus", label: "Opus 5.5"), .init(value: "fable", label: "Fable"),
                .init(value: "sonnet", label: "Sonnet 5.5"), .init(value: "haiku", label: "Haiku 5.5"),
            ],
            settable: true),
        SessionConfigOption(
            id: "effort", category: .effort, label: "Effort", value: "High",
            choices: [.init(value: "Low", label: "Low"), .init(value: "High", label: "High")], settable: true),
        SessionConfigOption(
            id: "mode", category: .mode, label: "Mode", value: "ask",
            choices: [.init(value: "ask", label: "Ask")], settable: true),
        SessionConfigOption(id: "empty", category: .other, label: "Empty", value: nil, choices: [], settable: true),
    ]

    @Test func theMarkedModeWinsAndLaunchChoicesDoNotImplyALiveModel() {
        let mode = SessionProjector.projectConfigOption(
            ConfigOption(
                id: "permission", category: .mode, label: "Mode", value: "read", valueSource: .launch,
                choices: [
                    .init(value: "read", label: "Ask"),
                    .init(value: "unrestricted", label: "Allow all", fullAccess: true),
                ],
                settable: true))
        let launch = SessionWorkspaceService.launchOptions(
            [mode, options[0], options[1]])
        #expect(launch.compactMap(\.value) == ["unrestricted"])
        let defaulted = ComposerConfig(launch: launch, selections: [:])
        #expect(defaulted.mode?.currentLabel == "Allow all")
        #expect(defaulted.mode?.currentChoice?.fullAccess == true)
        #expect(defaulted.reportedModel == nil)
        let manual = ComposerConfig(launch: launch, selections: ["model": "haiku", "permission": "read"])
        #expect(manual.mode?.currentLabel == "Ask")
        #expect(manual.mode?.currentChoice?.fullAccess == false)
        #expect(manual.reportedModel?.model == "haiku")
        #expect(manual.reportedModel?.effort == nil)
        let unknown = SessionWorkspaceService.launchOptions(options)
        #expect(ComposerConfig(launch: unknown, selections: [:]).reportedModel == nil)
        #expect(unknown.first?.choices.map(\.value) == ["opus", "fable", "sonnet", "haiku"])
    }

    @Test func onlySubscriptionUsesTheDeviceLabel() throws {
        let config = ComposerConfig(options: options)
        let current = try #require(config.reportedModel)
        #expect(config.modelLabel(for: current) == "Opus 5.5 high")
        let item = MenuModel(name: "opus", efforts: ["low", "high"], defaultEffort: "low", imageInput: true)
        let subscription = ModelMenuResult(items: [item], provider: nil, name: nil)
        let provider = ModelMenuResult(items: [item], provider: "p", name: "Gateway")
        let row = config.modelRow(item, in: subscription, selection: current)
        #expect(row.name == "Opus 5.5" && row.checked && row.checkedEffort == "high")
        let other = config.modelRow(item, in: provider, selection: current)
        #expect(other.name == "opus" && !other.checked && other.checkedEffort == nil)
        let pick = ModelSelection(service: "p", model: item.name, effort: "low")
        #expect(config.modelLabel(for: pick) == "opus low")
        let explicit = config.modelRow(item, in: provider, selection: pick)
        #expect(explicit.checked && explicit.checkedEffort == "low")
        let noLabel = ModelSelection(service: nil, model: "org/missing", effort: nil)
        #expect(config.modelName(for: noLabel) == noLabel.model)
        #expect(current.applying() == ["model": "opus", "effort": "high"])
    }

    @Test func modeUsesTheAgentLabelVerbatim() {
        let mode = SessionConfigOption(
            id: "permission", category: .mode, label: "Permission", value: "full",
            choices: [.init(value: "full", label: "Full Access")], settable: true)
        let config = ComposerConfig(options: [mode])
        #expect(config.mode?.currentLabel == "Full Access")
        #expect(config.mode?.choices.first?.value == "full")
    }

    @Test func modelChoicesDoNotImplyTheActiveModel() {
        let missing = SessionConfigOption(
            id: "model", category: .model, label: "Model", value: nil,
            choices: options[0].choices, settable: true)
        let unreported = ComposerConfig(options: [missing, options[1]])
        #expect(unreported.reportedModel == nil)
        #expect(unreported.model?.choices.map(\.value) == ["opus", "fable", "sonnet", "haiku"])
        let deviceOnly = ComposerConfig(options: [], launchOptions: options, canSetConfig: true)
        #expect(deviceOnly.reportedModel == nil)
        #expect(deviceOnly.model?.settable == true)
        #expect(deviceOnly.changes(model: "opus", effort: nil).map(\.value) == ["opus"])
        #expect(ComposerConfig(options: []).reportedModel == nil)
    }

    @Test func modelAndEffortMergeIntoOnePillWithTheRawEffort() {
        let config = ComposerConfig(options: options)
        #expect(config.mode?.id == "mode")
        #expect(config.reportedModel?.model == "opus")
        #expect(config.reportedModel?.effort == "high")
        #expect(config.effortValues == ["low", "high"])
        #expect(config.others.isEmpty)
    }

    @Test func onePickChangesOnlyWhatDiffersModelFirst() {
        let config = ComposerConfig(options: options)
        #expect(config.changes(model: "opus", effort: "high").isEmpty)
        let both = config.changes(model: "haiku", effort: "low")
        #expect(both.map(\.id) == ["model", "effort"])
        #expect(both.map(\.value) == ["haiku", "Low"])
        #expect(config.changes(model: "haiku", effort: nil).map(\.id) == ["model"])
        #expect(config.changes(model: "opus", effort: "max").isEmpty)
        let different = config.changes(model: "other", effort: "max", menuEfforts: ["max"])
        #expect(different.map(\.value) == ["other", "max"])
        #expect(config.changes(model: "opus", effort: "low", menuEfforts: []).isEmpty)
    }
}
