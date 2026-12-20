import SwiftUI
import XCTest

@testable import Cove

@MainActor
final class TurnActionsRowTests: XCTestCase {
    /// Compare the actual icons at the leading edge, without depending on a particular SF Symbols release.
    func testCopyAndForkKeepTheirPlacesWhenRewindDisappears() throws {
        let copy = try row(fork: false, rewind: false)
        let pair = try row(fork: true, rewind: false)
        let all = try row(fork: true, rewind: true)
        XCTAssertLessThan(copy.width, pair.width)
        XCTAssertLessThan(pair.width, all.width)
        XCTAssertEqual(try leading(all, copy.width), try leading(copy, copy.width))
        XCTAssertEqual(try leading(all, pair.width), try leading(pair, pair.width))
        let withoutFork = try row(fork: false, rewind: true)
        XCTAssertNotEqual(try leading(all, pair.width), try leading(withoutFork, pair.width))
    }

    private func row(fork: Bool, rewind: Bool) throws -> CGImage {
        let view = TurnActionsRow(
            markdown: "Reply", copied: .constant(false), onRewind: rewind ? {} : nil, onFork: fork ? {} : nil
        )
        .padding(.top, CoveTheme.Space.s2)
        .padding(.leading, CoveTheme.Space.s1)
        .fixedSize()
        .environment(\.layoutDirection, .leftToRight)
        return try XCTUnwrap(ImageRenderer(content: view).cgImage)
    }

    private func leading(_ image: CGImage, _ width: Int) throws -> Data {
        let context = try XCTUnwrap(
            CGContext(
                data: nil, width: width, height: image.height, bitsPerComponent: 8, bytesPerRow: width * 4,
                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.clear(CGRect(x: 0, y: 0, width: width, height: image.height))
        context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        return Data(bytes: try XCTUnwrap(context.data), count: context.bytesPerRow * context.height)
    }
}
