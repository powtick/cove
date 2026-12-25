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
        compressionQuality: Double = 0.85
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
            CGImageDestinationAddImage(destination, thumbnail, props as CFDictionary)
            guard CGImageDestinationFinalize(destination) else {
                throw PhotoProcessorError.encodingFailed
            }
            return ProcessedPhoto(
                data: destinationData as Data,
                fileName: jpegFileName(from: originalName),
                mime: "image/jpeg",
                width: thumbnail.width,
                height: thumbnail.height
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

    /// A domain logo's side in pixels: the largest circle (44 points) at three times, with room to spare.
    static let logoSide = 256

    /// The picture's centred square as a PNG of `logoSide`; the circle is only drawn (design/modules.md §4).
    public static func squareLogo(data: Data) throws -> Data {
        #if canImport(CoreGraphics) && canImport(ImageIO) && canImport(UniformTypeIdentifiers)
            guard let source = CGImageSourceCreateWithData(data as CFData, nil),
                let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
                let width = properties[kCGImagePropertyPixelWidth] as? Int,
                let height = properties[kCGImagePropertyPixelHeight] as? Int, width > 0, height > 0
            else { throw PhotoProcessorError.invalidImageData }
            // Decode so that the short edge still covers the square, however long the other one is.
            let long = (Double(max(width, height)) / Double(min(width, height)) * Double(logoSide)).rounded(.up)
            let options: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: min(long, Double(max(width, height))),
            ]
            guard let picture = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
                let canvas = CGContext(
                    data: nil, width: logoSide, height: logoSide, bitsPerComponent: 8, bytesPerRow: 0,
                    space: CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB(),
                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
            else { throw PhotoProcessorError.invalidImageData }
            canvas.interpolationQuality = .high
            let scale = Double(logoSide) / Double(min(picture.width, picture.height))
            let size = CGSize(width: Double(picture.width) * scale, height: Double(picture.height) * scale)
            let origin = CGPoint(
                x: (Double(logoSide) - size.width) / 2, y: (Double(logoSide) - size.height) / 2)
            canvas.draw(picture, in: CGRect(origin: origin, size: size))
            let output = NSMutableData()
            guard let square = canvas.makeImage(),
                let destination = CGImageDestinationCreateWithData(
                    output, UTType.png.identifier as CFString, 1, nil)
            else { throw PhotoProcessorError.encodingFailed }
            CGImageDestinationAddImage(destination, square, nil)
            guard CGImageDestinationFinalize(destination) else { throw PhotoProcessorError.encodingFailed }
            return output as Data
        #else
            guard !data.isEmpty else { throw PhotoProcessorError.invalidImageData }
            return data
        #endif
    }
}
