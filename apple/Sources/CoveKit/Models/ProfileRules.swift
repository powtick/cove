import Foundation

/// Both clients assign the same avatar letter and color to a given name
/// (`design/components.md` §16, `design/fixtures/profile.js`).
public enum ProfileRules {
    /// How many avatar colors there are (Asset Catalog `avatar1` … `avatar8`).
    public static let avatarColors = 8

    /// The first letter or digit, upper-cased (one CJK character stays as it is); "?" when there is none.
    public static func initialOf(_ name: String) -> String {
        for character in name.trimmingCharacters(in: .whitespacesAndNewlines)
        where character.isLetter || character.isNumber {
            return String(character).uppercased()
        }
        return "?"
    }

    /// Which avatar color a name gets, 1-based: its code points summed, modulo the number of colors.
    public static func avatarColor(_ name: String) -> Int {
        let sum = name.trimmingCharacters(in: .whitespacesAndNewlines).unicodeScalars.reduce(0) { $0 + Int($1.value) }
        return sum % avatarColors + 1
    }

    /// Downsample before uploading so the image meets this hub's byte limit.
    @concurrent
    static func avatar(_ data: Data, maxBytes: Int, longEdge: Int) async throws -> ProcessedPhoto {
        var edge = longEdge
        while edge > 0 {
            try Task.checkCancellation()
            let photo = try PhotoProcessor.processPhoto(
                data: data, originalName: "avatar.jpg", maxLongEdge: edge, centerSquare: true)
            if photo.data.count <= maxBytes { return photo }
            edge /= 2
        }
        throw FileTransferError.attachmentTooLarge(maxBytes: Int64(maxBytes))
    }
}
