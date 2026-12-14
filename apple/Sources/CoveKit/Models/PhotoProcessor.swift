import Foundation

#if canImport(CoreGraphics) && canImport(ImageIO) && canImport(UniformTypeIdentifiers)
    import CoreGraphics
    import ImageIO
    import UniformTypeIdentifiers
#endif

/// Processed image payload ready for hub upload (`api.md` §1.6: client-side JPEG + max long edge 2048px).
public struct ProcessedPhoto: Hashable, Sendable {
    public let data: Data
    public let fileName: String
    public let mime: String
    public let width: Int
    public let height: Int

    public init(data: Data, fileName: String, mime: String, width: Int, height: Int) {
        self.data = data
        self.fileName = fileName
        self.mime = mime
        self.width = width
        self.height = height
    }
}

/// Errors produced when decoding or transcoding an image attachment.
public enum PhotoProcessorError: Error, Equatable, Sendable {
    case invalidImageData
    case encodingFailed
}

/// Client-side photo normalizer scaling photos to at most `photo_max_long_edge_px` (2048px) and encoding JPEG.
public enum PhotoProcessor {
    /// Computes target integer pixel dimensions preserving aspect ratio with long edge clamped to `maxLongEdge`.
    public static func scaledDimensions(
        width: Int,
        height: Int,
        maxLongEdge: Int = SharedConstants.defaults.photoMaxLongEdgePx
    ) -> (width: Int, height: Int) {
        guard width > 0, height > 0 else { return (0, 0) }
        guard maxLongEdge > 0 else { return (width, height) }
        let longEdge = max(width, height)
        guard longEdge > maxLongEdge else { return (width, height) }
        let scale = Double(maxLongEdge) / Double(longEdge)
        let scaledW = max(1, Int((Double(width) * scale).rounded()))
        let scaledH = max(1, Int((Double(height) * scale).rounded()))
        return (scaledW, scaledH)
    }

    /// Replaces any non-JPEG extension with `.jpg` so the uploaded filename matches its JPEG MIME type.
    public static func jpegFileName(from originalName: String) -> String {
        let trimmed = originalName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "photo.jpg" }
        let lower = trimmed.lowercased()
        if lower.hasSuffix(".jpg") || lower.hasSuffix(".jpeg") {
            return trimmed
        }
        if let dotIndex = trimmed.lastIndex(of: "."), dotIndex > trimmed.startIndex {
            return String(trimmed[..<dotIndex]) + ".jpg"
        }
        return trimmed + ".jpg"
    }

    /// Transcodes image bytes (HEIC/PNG/JPEG/etc.) to EXIF-oriented JPEG scaled to `maxLongEdge`.
    public static func processPhoto(
        data: Data,
        originalName: String,
        maxLongEdge: Int = SharedConstants.defaults.photoMaxLongEdgePx,
        compressionQuality: Double = 0.85,
        centerSquare: Bool = false
    ) throws -> ProcessedPhoto {
        #if canImport(CoreGraphics) && canImport(ImageIO) && canImport(UniformTypeIdentifiers)
            guard let source = CGImageSourceCreateWithData(data as CFData, nil) else {
                throw PhotoProcessorError.invalidImageData
            }
            let options: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceShouldCacheImmediately: true,
                kCGImageSourceThumbnailMaxPixelSize: max(1, maxLongEdge),
            ]
            guard let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
                throw PhotoProcessorError.invalidImageData
            }
            let output: CGImage
            if centerSquare {
                let side = min(thumbnail.width, thumbnail.height)
                let bounds = CGRect(
                    x: (thumbnail.width - side) / 2, y: (thumbnail.height - side) / 2,
                    width: side, height: side)
                guard let crop = thumbnail.cropping(to: bounds) else { throw PhotoProcessorError.invalidImageData }
                output = crop
            } else {
                output = thumbnail
            }
            let destinationData = NSMutableData()
            guard
                let destination = CGImageDestinationCreateWithData(
                    destinationData,
                    UTType.jpeg.identifier as CFString,
                    1,
                    nil
                )
            else {
                throw PhotoProcessorError.encodingFailed
            }
            let clampedQuality = min(1.0, max(0.1, compressionQuality))
            let props: [CFString: Any] = [
                kCGImageDestinationLossyCompressionQuality: clampedQuality
            ]
            CGImageDestinationAddImage(destination, output, props as CFDictionary)
            guard CGImageDestinationFinalize(destination) else {
                throw PhotoProcessorError.encodingFailed
            }
            return ProcessedPhoto(
                data: destinationData as Data,
                fileName: jpegFileName(from: originalName),
                mime: "image/jpeg",
                width: output.width,
                height: output.height
            )
        #else
            guard !data.isEmpty else {
                throw PhotoProcessorError.invalidImageData
            }
            return ProcessedPhoto(
                data: data,
                fileName: jpegFileName(from: originalName),
                mime: "image/jpeg",
                width: 0,
                height: 0
            )
        #endif
    }
}
