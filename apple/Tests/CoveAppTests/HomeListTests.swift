import CoveKit
import SwiftUI
import XCTest

@testable import Cove

/// Exercise the actual List, including the row modifiers around the different view types.
@MainActor
final class HomeListTests: XCTestCase {
    private struct Fixture: Decodable {
        let sessions: [CoveSession]
        let devices: [Device]
    }

    private struct RowFrames {
        let device, repo, branch, session: CGRect
    }

    func testGroupedPressFillsOnlyItsCell() async throws {
        var style = CoveSystemStyle.coveLabelRow.look
        style.lit = true
        var inset = CoveSystemStyle.covePlainRow.look
        inset.lit = true
        let root = List {
            Button {
            } label: {
                Color.clear.frame(height: 22)
            }.buttonStyle(inset)
            Button {
            } label: {
                Color.clear.frame(height: 22)
            }.buttonStyle(style)
            Button {
            } label: {
                Text(verbatim: "Last")
            }.buttonStyle(.coveLabelRow)
        }.listStyle(.insetGrouped)
        let host = UIHostingController(rootView: root)
        let window = try testWindow()
        window.overrideUserInterfaceStyle = .light
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        let list = try XCTUnwrap(collection(in: host.view))
        list.layoutIfNeeded()
        // Let the cell report the system margins to its SwiftUI label.
        await withCheckedContinuation { continuation in
            DispatchQueue.main.async { continuation.resume() }
        }
        let pixels = try snapshot(list)
        let control = try XCTUnwrap(list.cellForItem(at: IndexPath(item: 0, section: 0)))
        let plain = control.convert(control.bounds, to: list).offsetBy(dx: 0, dy: -list.bounds.minY)
        XCTAssertGreaterThan(pixels[Int(plain.midY)][Int(plain.minX + 3)], 250)
        XCTAssertLessThan(pixels[Int(plain.midY)][Int(plain.midX)], 245)
        let cell = try XCTUnwrap(list.cellForItem(at: IndexPath(item: 1, section: 0)))
        let frame = cell.convert(cell.bounds, to: list).offsetBy(dx: 0, dy: -list.bounds.minY)
        let middle = pixels[Int(frame.midY)][Int(frame.midX)]
        XCTAssertLessThan(middle, 245)
        for x in [frame.minX + 3, frame.midX, frame.maxX - 3] {
            for y in [frame.minY + 3, frame.midY, frame.maxY - 3] {
                XCTAssertEqual(pixels[Int(y)][Int(x)], middle, accuracy: 2)
            }
            XCTAssertGreaterThan(pixels[Int(frame.maxY + 4)][Int(x)], 250)
        }
    }

    func testRowGeometryWithoutSeparators() throws {
        try withList(typeSize: .large) { list, frames in
            let row = CoveTheme.Size.row
            XCTAssertEqual(frames.device.height, CoveTheme.Size.device, accuracy: 1)
            XCTAssertEqual(frames.repo.height, row, accuracy: 1)
            XCTAssertEqual(frames.branch.height, row, accuracy: 1)
            XCTAssertEqual(frames.session.height, row, accuracy: 1)

            let pixels = try snapshot(list)
            // Plain list separators span most of the width, starting at the first text label.
            let width = Int(list.bounds.width)
            for frame in [frames.device, frames.repo, frames.branch] {
                let boundary = Int(frame.maxY)
                let separator = (boundary - 1...boundary + 1).contains { y in
                    pixels.indices.contains(y) && pixels[y].filter { $0 < 254 }.count > width * 3 / 4
                }
                XCTAssertFalse(separator, "Unexpected separator near y = \(boundary)")
            }
        }
    }

    func testIdleTitleStaysSecondaryWhenSelected() {
        let time = "2026-12-13T00:00:00Z"
        let entry = SessionListEntry(
            scopedID: ScopedSessionID(domainID: "test", sessionID: "idle"), deviceID: "node", deviceName: "Mac",
            workspaceID: "project", repoName: "Project", branch: "main", title: "Idle", agent: "terminal",
            dotState: .none, openedAt: time, lastActivityAt: time)
        for selected in [false, true] {
            let row = SessionListRow(entry: entry, isSelected: selected, onOpen: {}, onClose: {})
            XCTAssertEqual(row.titleColor, CoveTheme.Colors.text2, "Idle title with selection = \(selected)")
        }
    }

    func testAccessibilitySizeGrowsTheRows() throws {
        try withList(typeSize: .accessibility3) { _, frames in
            XCTAssertGreaterThan(frames.repo.height, CoveTheme.Size.row)
            // A cell's frame moved by a fraction of a point carries a rounding error.
            XCTAssertGreaterThanOrEqual(frames.branch.height, CoveTheme.Size.hit - 0.01)
            // A caption's line still fits the room over a device.
            XCTAssertGreaterThanOrEqual(frames.device.height, CoveTheme.Size.device - 0.01)
            XCTAssertGreaterThan(frames.session.height, CoveTheme.Size.row)
        }
    }

    func testSwipeButtonsDoNotRequestImmediateRowDeletion() throws {
        let window = try testWindow()
        defer { window.isHidden = true }
        for action in HomeSwipeAction.allCases {
            let inspected = expectation(description: "Rendered swipe button for \(action)")
            let button = action.button {}.buttonStyle(
                RoleProbe { role in
                    inspected.fulfill()
                    XCTAssertNotEqual(role, .destructive, "\(action) must leave the list update to its data source")
                })
            let host = UIHostingController(rootView: button)
            window.rootViewController = host
            window.isHidden = false
            window.layoutIfNeeded()
            host.view.layoutIfNeeded()
            wait(for: [inspected], timeout: 5)
        }
    }

    private struct RoleProbe: ButtonStyle {
        let inspect: @MainActor (ButtonRole?) -> Void

        func makeBody(configuration: Configuration) -> some View {
            configuration.label.onAppear { inspect(configuration.role) }
        }
    }

    private func withList(typeSize: DynamicTypeSize, check: (UICollectionView, RowFrames) throws -> Void) throws {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "default", withExtension: "json"))
        let data = try Data(contentsOf: url)
        let fixture = try JSONDecoder().decode(Fixture.self, from: data)
        let fingerprint = try XCTUnwrap(Fingerprint(digest: Data(0..<32)))
        let record = DomainRecord(id: "test", name: "Test", addresses: [], fingerprint: fingerprint)
        let domain = DomainModel(record: record, now: { Date(timeIntervalSince1970: 0) })
        domain.apply(.stateChanged(.connected))
        domain.replaceDevices(fixture.devices, cursor: nil)
        let session = try XCTUnwrap(
            fixture.sessions.first {
                let branch = $0.worktree?.branch ?? $0.summary.workspace?.branch ?? ""
                return $0.archivedAt == nil && !branch.isEmpty && domain.devices[$0.device]?.nodeOnline == true
            }, "The layout test needs an active session on a named branch of an online device")
        domain.replaceSessions([session], cursor: nil)
        // A second domain, or the devices would not have their domain's logo.
        let other = DomainModel(
            record: DomainRecord(id: "other", name: "Other", addresses: [], fingerprint: fingerprint),
            now: { Date(timeIntervalSince1970: 0) })
        let coordinator = AppCoordinator(
            appStore: AppStore(domains: [domain, other]), credentialStore: InMemoryCredentialStore(),
            configStore: .inMemory(), wsTransport: URLSessionWebSocketTransport())
        let target = ScopedSessionID(domainID: domain.id, sessionID: session.summary.id)
        let root = SessionListView(
            coordinator: coordinator, wide: false, selectedSession: nil, revealSession: .constant(target),
            foldData: .constant(Data()), onOpenSession: { _ in }, onOpenNewSession: { _ in }, onOpenModule: { _ in }
        ).dynamicTypeSize(typeSize)
        let host = UIHostingController(rootView: root)
        let window = try testWindow()
        window.overrideUserInterfaceStyle = .light
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        let list = try XCTUnwrap(collection(in: host.view))
        list.layoutIfNeeded()
        let store = coordinator.appStore
        let nav = store.navigation(layout: NavigationLayout())
        let rows = HomeListRow.build(
            nav, folds: NavigationFolds(expanded: nav.revealing(target, in: [:]).values), titled: false)
        let visible = expectation(
            for: NSPredicate { _, _ in MainActor.assumeIsolated { store.homeTopRow == rows.first?.id } },
            evaluatedWith: nil)
        wait(for: [visible], timeout: 5)
        func frame(_ name: String, matching predicate: (HomeListRow) -> Bool) throws -> CGRect {
            let index = try XCTUnwrap(rows.firstIndex(where: predicate), "Missing \(name) row")
            let path = IndexPath(item: index, section: 0)
            let cell = try XCTUnwrap(list.cellForItem(at: path), "Missing cell for \(rows[index].id)")
            return cell.convert(cell.bounds, to: list).offsetBy(dx: 0, dy: -list.bounds.minY)
        }
        let frames = try RowFrames(
            device: frame("device") { if case .row(.device) = $0 { true } else { false } },
            repo: frame("repository") { if case .row(.repo) = $0 { true } else { false } },
            branch: frame("worktree") { if case .row(.branch) = $0 { true } else { false } },
            session: frame("session") { $0.sessionID == target })
        try check(list, frames)
    }

    private func testWindow() throws -> UIWindow {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        return UIWindow(windowScene: scene)
    }

    private func collection(in view: UIView) -> UICollectionView? {
        if let list = view as? UICollectionView { return list }
        for child in view.subviews {
            if let list = collection(in: child) { return list }
        }
        return nil
    }

    private func snapshot(_ view: UIView) throws -> [[UInt8]] {
        let size = view.bounds.size
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let capture = UIGraphicsImageRenderer(size: size, format: format).image { _ in
            view.drawHierarchy(in: CGRect(origin: .zero, size: size), afterScreenUpdates: true)
        }
        add(XCTAttachment(image: capture))
        let image = try XCTUnwrap(capture.cgImage)
        let context = try XCTUnwrap(
            CGContext(
                data: nil, width: image.width, height: image.height, bitsPerComponent: 8,
                bytesPerRow: image.width, space: CGColorSpaceCreateDeviceGray(),
                bitmapInfo: CGImageAlphaInfo.none.rawValue))
        context.draw(image, in: CGRect(origin: .zero, size: size))
        let bytes = try XCTUnwrap(context.data).assumingMemoryBound(to: UInt8.self)
        return (0..<image.height).map { row in
            Array(UnsafeBufferPointer(start: bytes.advanced(by: row * image.width), count: image.width))
        }
    }
}
