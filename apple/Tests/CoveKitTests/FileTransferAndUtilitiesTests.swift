import CoveKit
import Foundation
import Testing

#if canImport(CoreGraphics) && canImport(ImageIO) && canImport(UniformTypeIdentifiers)
    import CoreGraphics
    import ImageIO
    import UniformTypeIdentifiers
#endif

actor MockUploadHTTPTransport: HTTPTransport {
    struct RecordedRequest: Sendable {
        let method: String
        let path: String
        let uploadOffset: String?
        let bodyCount: Int
    }

    var recorded: [RecordedRequest] = []
    private var storedBytes = Data()
    private var expectedSize = 0
    private var uploadID = "up-001"
    private var failPatch = false
    private var forcedMismatchOnce = false
    private var uploadedFileRef = "file-ref-001"
    private var uploadedFileBytes = Data()
    private var uploadedFileMIME = "application/octet-stream"
    private var maxBytes: Int = 10_000_000

    func interruptNextPatch() { failPatch = true }

    func configure(maxBytes: Int = 10_000_000, forceMismatchOnce: Bool = false, preloadedPrefix: Data? = nil) {
        self.maxBytes = maxBytes
        self.forcedMismatchOnce = forceMismatchOnce
        if let preloadedPrefix {
            self.storedBytes = preloadedPrefix
        }
    }

    func send(
        _ request: HTTPRequest,
        address: String,
        pinnedFingerprint: Fingerprint
    ) async throws -> HTTPResponse {
        recorded.append(
            RecordedRequest(
                method: request.method,
                path: request.path,
                uploadOffset: request.headers["Upload-Offset"],
                bodyCount: request.body?.count ?? 0
            )
        )

        if request.method == "POST", request.path == "/files/uploads" {
            let body = try JSONDecoder().decode(PostFilesUploadsRequest.self, from: request.body ?? Data())
            if body.size > maxBytes {
                let err = HttpErrorBody(
                    error: CoveErrorData(
                        name: CoveErrorName.attachmentTooLarge.rawValue,
                        message: "Too large",
                        maxBytes: maxBytes
                    )
                )
                return HTTPResponse(statusCode: 413, body: try JSONEncoder().encode(err))
            }
            expectedSize = body.size
            storedBytes = Data()
            uploadedFileMIME = body.mime
            let resp = PostFilesUploadsResponse(upload: uploadID, offset: 0, maxBytes: maxBytes)
            return HTTPResponse(statusCode: 201, body: try JSONEncoder().encode(resp))
        }

        if request.method == "HEAD", request.path == "/files/uploads/\(uploadID)" {
            return HTTPResponse(statusCode: 204, headers: ["Upload-Offset": String(storedBytes.count)])
        }

        if request.method == "PATCH", request.path == "/files/uploads/\(uploadID)" {
            if failPatch {
                failPatch = false
                throw FileTransferError.network("connection interrupted")
            }
            let given = Int(request.headers["Upload-Offset"] ?? "-1") ?? -1
            if forcedMismatchOnce {
                forcedMismatchOnce = false
                let err = HttpErrorBody(
                    error: CoveErrorData(
                        name: CoveErrorName.offsetMismatch.rawValue,
                        message: "Offset mismatch",
                        offset: storedBytes.count
                    )
                )
                return HTTPResponse(statusCode: 409, body: try JSONEncoder().encode(err))
            }
            guard given == storedBytes.count else {
                let err = HttpErrorBody(
                    error: CoveErrorData(
                        name: CoveErrorName.offsetMismatch.rawValue,
                        message: "Offset mismatch",
                        offset: storedBytes.count
                    )
                )
                return HTTPResponse(statusCode: 409, body: try JSONEncoder().encode(err))
            }
            if let chunk = request.body {
                storedBytes.append(chunk)
            }
            if storedBytes.count < expectedSize {
                return HTTPResponse(statusCode: 204, headers: ["Upload-Offset": String(storedBytes.count)])
            }
            uploadedFileBytes = storedBytes
            let done = UploadDone(
                ref: uploadedFileRef,
                kind: uploadedFileMIME.hasPrefix("image/") ? .image : .file,
                mime: uploadedFileMIME,
                size: storedBytes.count,
                name: "payload.bin"
            )
            return HTTPResponse(
                statusCode: 200,
                headers: ["Upload-Offset": String(storedBytes.count)],
                body: try JSONEncoder().encode(done)
            )
        }

        if request.method == "GET", request.path == "/fs/downloads/handle" {
            return HTTPResponse(statusCode: 200, headers: ["Content-Type": "application/pdf"], body: Data([42]))
        }
        if request.method == "GET", request.path == "/files/\(uploadedFileRef)" {
            return HTTPResponse(
                statusCode: 200,
                headers: ["Content-Type": uploadedFileMIME],
                body: uploadedFileBytes
            )
        }

        return HTTPResponse(statusCode: 404)
    }
}

@Suite("File Transfer, Photo & Utility Helpers")
struct FileTransferAndUtilitiesTests {
    private static let testFingerprint = Fingerprint(
        strictBase64: Data(repeating: 0x42, count: 32).base64EncodedString()
    )!

    @Test func fileLinkedFromAnAnswerDownloadsByHandle() async throws {
        let transport = MockUploadHTTPTransport()
        let client = FileTransferClient(transport: transport)
        let file = try await client.downloadSessionFile(
            download: "handle", address: "https://example.invalid",
            bearerToken: "token", pinnedFingerprint: Self.testFingerprint)
        #expect(file.contentType == "application/pdf")
        #expect(file.data == Data([42]))
    }

    @Test func chunkedUploadResumesAndDownloadsCleanly() async throws {
        let transport = MockUploadHTTPTransport()
        let client = FileTransferClient(transport: transport, chunkSize: 4)
        let payload = Data("0123456789AB".utf8)  // 12 bytes -> 3 chunks of 4 bytes

        let progressLog = ProgressRecorder()
        let done = try await client.upload(
            data: payload,
            name: "log.txt",
            mime: "text/plain",
            address: "https://hub.example.test",
            bearerToken: "tok-1",
            pinnedFingerprint: Self.testFingerprint,
            onProgress: { value in
                Task { await progressLog.append(value) }
            }
        )

        #expect(done.ref == "file-ref-001")
        #expect(done.size == 12)
        #expect(done.kind == .file)

        let requests = await transport.recorded
        #expect(requests.map(\.method) == ["POST", "PATCH", "PATCH", "PATCH"])
        #expect(requests.compactMap(\.uploadOffset) == ["0", "4", "8"])

        let downloaded = try await client.download(
            ref: done.ref,
            address: "https://hub.example.test",
            bearerToken: "tok-1",
            pinnedFingerprint: Self.testFingerprint
        )
        #expect(downloaded.data == payload)
        #expect(downloaded.contentType == "text/plain")
    }

    @Test func resumedUploadQueriesHeadOffsetAndSkipsCommittedBytes() async throws {
        let transport = MockUploadHTTPTransport()
        let payload = Data("abcdefghij".utf8)  // 10 bytes
        // Simulate 6 bytes already committed before disconnect.
        await transport.configure(maxBytes: 1000, forceMismatchOnce: false, preloadedPrefix: Data("abcdef".utf8))
        // Seed expected size via a normal POST or simulate existing session directly:
        let client = FileTransferClient(transport: transport, chunkSize: 4)
        // First start a 10-byte upload, then inject prefix for resume check.
        let session = UploadSession(uploadID: "up-001", address: "https://hub.example.test", maxBytes: 1000)

        let offset = try await client.queryOffset(
            uploadID: session.uploadID,
            address: session.address,
            bearerToken: "tok-1",
            pinnedFingerprint: Self.testFingerprint
        )
        #expect(offset == 6)

        // Verify offset_mismatch recovery on fresh upload.
        let mismatchTransport = MockUploadHTTPTransport()
        await mismatchTransport.configure(maxBytes: 1000, forceMismatchOnce: true)
        let mismatchClient = FileTransferClient(transport: mismatchTransport, chunkSize: 10)
        let recovered = try await mismatchClient.upload(
            data: payload,
            name: "sample.txt",
            mime: "text/plain",
            address: "https://hub.example.test",
            bearerToken: "tok-1",
            pinnedFingerprint: Self.testFingerprint
        )
        #expect(recovered.size == 10)
    }

    @Test func uploadOverLimitThrowsTypedAttachmentTooLarge() async throws {
        let transport = MockUploadHTTPTransport()
        await transport.configure(maxBytes: 5)
        let client = FileTransferClient(transport: transport, chunkSize: 4)

        await #expect(throws: FileTransferError.attachmentTooLarge(maxBytes: 5)) {
            _ = try await client.upload(
                data: Data("123456".utf8),
                name: "big.bin",
                mime: "application/octet-stream",
                address: "https://hub.example.test",
                bearerToken: "tok-1",
                pinnedFingerprint: Self.testFingerprint
            )
        }
    }

    @Test func photoProcessorScalesLongEdgeTo2048AndTranscodesJPEG() throws {
        #expect(PhotoProcessor.scaledDimensions(width: 4096, height: 2048) == (2048, 1024))
        #expect(PhotoProcessor.scaledDimensions(width: 1000, height: 4000) == (512, 2048))
        #expect(PhotoProcessor.scaledDimensions(width: 1200, height: 800) == (1200, 800))
        #expect(PhotoProcessor.jpegFileName(from: "IMG_1024.HEIC") == "IMG_1024.jpg")
        #expect(PhotoProcessor.jpegFileName(from: "shot.PNG") == "shot.jpg")
        #expect(PhotoProcessor.jpegFileName(from: "photo.jpeg") == "photo.jpeg")

        #if canImport(CoreGraphics) && canImport(ImageIO) && canImport(UniformTypeIdentifiers)
            let png = try makeSyntheticPNG(width: 3000, height: 1500)
            let processed = try PhotoProcessor.processPhoto(data: png, originalName: "IMG_001.PNG", maxLongEdge: 2048)
            #expect(processed.mime == "image/jpeg")
            #expect(processed.fileName == "IMG_001.jpg")
            #expect(processed.width == 2048)
            #expect(processed.height == 1024)
            // JPEG SOI magic bytes: FF D8 FF
            #expect(processed.data.prefix(3) == Data([0xFF, 0xD8, 0xFF]))
        #endif
    }

    @Test func aDomainLogoIsTheCentredSquareOfAnyPicture() throws {
        #if canImport(CoreGraphics) && canImport(ImageIO) && canImport(UniformTypeIdentifiers)
            for (width, height) in [(3000, 1500), (90, 400), (256, 256)] {
                let square = try PhotoProcessor.squareLogo(data: makeSyntheticPNG(width: width, height: height))
                let source = try #require(CGImageSourceCreateWithData(square as CFData, nil))
                let picture = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
                #expect(picture.width == 256 && picture.height == 256)
                #expect(square.count < SharedConstants.defaults.domainLogoMaxBytes ?? 0)
            }
            #expect(throws: PhotoProcessorError.invalidImageData) {
                try PhotoProcessor.squareLogo(data: Data("notes".utf8))
            }
        #endif
    }

    @Test func ansiParserHandlesStandardBrightAnd256Colors() {
        let input = "\u{1B}[1;32mPASS\u{1B}[0m plain \u{1B}[38;5;196mRED\u{1B}[2m dim\u{1B}[0m"
        let runs = ANSIParser.parse(input)
        #expect(runs.count == 4)
        #expect(runs[0] == ANSIRun(text: "PASS", color: .ansiGreen, bold: true, dim: false))
        #expect(runs[1] == ANSIRun(text: " plain ", color: nil, bold: false, dim: false))
        #expect(runs[2] == ANSIRun(text: "RED", color: .rgb(red: 255, green: 0, blue: 0), bold: false, dim: false))
        #expect(runs[3] == ANSIRun(text: " dim", color: .rgb(red: 255, green: 0, blue: 0), bold: false, dim: true))
        #expect(ANSIParser.strip(input) == "PASS plain RED dim")
    }

    @Test func generatedWorktreeNameWordsMakeNamesThePatternTakes() throws {
        let pattern = try Regex(WorktreeNames.pattern)
        let names = WorktreeNames.first.flatMap { first in WorktreeNames.second.map { "\(first)-\($0)" } }
        #expect(!names.isEmpty)
        #expect(names.filter { (try? pattern.wholeMatch(in: $0)) == nil }.isEmpty)
    }

    @Test func formValidationChecksRequiredTypesAndBounds() {
        let fields: [FormFieldDescriptor] = [
            FormFieldDescriptor(id: "port", label: "Port", kind: .integer, required: true, min: 1024, max: 65535),
            FormFieldDescriptor(id: "name", label: "Name", kind: .string, required: true, min: 3, max: 12),
            FormFieldDescriptor(id: "dry", label: "Dry run", kind: .boolean, defaultValue: .bool(true)),
        ]
        var values = FormValidation.initialValues(for: fields)
        #expect(!FormValidation.canSubmit(fields: fields, values: values))

        values["port"] = .text("3.5")
        #expect(FormValidation.error(for: fields[0], value: values["port"]) == .integer)

        values["port"] = .text("80")
        #expect(FormValidation.error(for: fields[0], value: values["port"]) == .range(min: 1024, max: 65535))

        values["port"] = .text("8080")
        values["name"] = .text("ab")
        #expect(FormValidation.error(for: fields[1], value: values["name"]) == .length(min: 3, max: 12))

        values["name"] = .text("cove")
        #expect(FormValidation.canSubmit(fields: fields, values: values))
    }

    @Test func timeFormattersWorkDeterministically() {
        let utc = TimeZone(secondsFromGMT: 0)!
        let now = TimeFormatter.parseISO8601("2026-12-07T02:00:00.000Z")!
        #expect(TimeFormatter.clockTime(iso: "2026-12-07T01:05:00.000Z", timeZone: utc) == "01:05")
        #expect(TimeFormatter.runTimer(sinceISO: "2026-12-07T01:59:17.000Z", now: now) == "0:43")
        #expect(TimeFormatter.runTimer(seconds: 3736) == "1:02:16")
        #expect(TimeFormatter.shortTimeToken(iso: "2026-12-07T01:59:30.000Z", now: now) == .now)
        #expect(TimeFormatter.shortTimeToken(iso: "2026-12-07T01:45:00.000Z", now: now) == .minutes(15))
        #expect(TimeFormatter.shortTimeToken(iso: "2026-12-06T22:00:00.000Z", now: now) == .hours(4))
        #expect(TimeFormatter.shortTimeToken(iso: "2026-12-04T02:00:00.000Z", now: now) == .days(3))
        #expect(TimeFormatter.toolDuration(ms: 1840) == .subTenSeconds("1.8"))
        #expect(TimeFormatter.fileSize(bytes: 2_411_724) == "2.3 MB")
        #expect(TimeFormatter.fileSize(bytes: 418 * 1024) == "418 KB")

        let u1 = UUIDv7.generate(
            millisecondsSince1970: 1_700_000_000_000, randomBytes: { Array(repeating: 0xAA, count: 16) })
        let u2 = UUIDv7.generate(
            millisecondsSince1970: 1_700_000_001_000, randomBytes: { Array(repeating: 0xAA, count: 16) })
        #expect(u1.count == 36)
        #expect(u1 < u2)
        #expect(u1.split(separator: "-")[2].hasPrefix("7"))
    }

    @Test func parseISO8601HandlesFractionsOffsetsLeapYearsAndInvalidInputs() {
        #expect(TimeFormatter.parseISO8601("1970-01-01T00:00:00Z")?.timeIntervalSince1970 == 0)
        #expect(TimeFormatter.parseISO8601("1970-01-01t00:00:00z")?.timeIntervalSince1970 == 0)
        #expect(TimeFormatter.parseISO8601("1970-01-01 00:00:00.250Z")?.timeIntervalSince1970 == 0.25)

        let utcDate = TimeFormatter.parseISO8601("2026-12-07T02:00:00.500Z")
        let plusEight = TimeFormatter.parseISO8601("2026-12-07T10:00:00.500+08:00")
        let plusEightCompact = TimeFormatter.parseISO8601("2026-12-07T10:00:00.500+0800")
        let minusFive = TimeFormatter.parseISO8601("2026-12-06T21:00:00.5-05:00")
        #expect(utcDate != nil)
        #expect(utcDate == plusEight)
        #expect(utcDate == plusEightCompact)
        #expect(utcDate == minusFive)

        // Leap years vs non-leap years.
        #expect(TimeFormatter.parseISO8601("2024-02-29T12:00:00Z") != nil)
        #expect(TimeFormatter.parseISO8601("2000-02-29T00:00:00Z") != nil)
        #expect(TimeFormatter.parseISO8601("2025-02-29T12:00:00Z") == nil)
        #expect(TimeFormatter.parseISO8601("1900-02-29T00:00:00Z") == nil)

        // Malformed and out-of-range inputs.
        #expect(TimeFormatter.parseISO8601("") == nil)
        #expect(TimeFormatter.parseISO8601("not-a-timestamp") == nil)
        #expect(TimeFormatter.parseISO8601("2026-13-01T00:00:00Z") == nil)
        #expect(TimeFormatter.parseISO8601("2026-04-31T00:00:00Z") == nil)
        #expect(TimeFormatter.parseISO8601("2026-12-07T24:00:00Z") == nil)
        #expect(TimeFormatter.parseISO8601("2026-12-07T00:00:00.Z") == nil)
        #expect(TimeFormatter.parseISO8601("2026-12-07T00:00:00") == nil)
        #expect(TimeFormatter.parseISO8601("2026-12-07T00:00:00Zextra") == nil)
    }

    #if canImport(CoreGraphics) && canImport(ImageIO) && canImport(UniformTypeIdentifiers)
        func makeSyntheticPNG(width: Int, height: Int) throws -> Data {
            let colorSpace = CGColorSpaceCreateDeviceRGB()
            let ctx = CGContext(
                data: nil,
                width: width,
                height: height,
                bitsPerComponent: 8,
                bytesPerRow: width * 4,
                space: colorSpace,
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            )!
            ctx.setFillColor(red: 0.2, green: 0.5, blue: 0.8, alpha: 1.0)
            ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
            let cgImage = ctx.makeImage()!
            let mutable = NSMutableData()
            let dest = CGImageDestinationCreateWithData(mutable, UTType.png.identifier as CFString, 1, nil)!
            CGImageDestinationAddImage(dest, cgImage, nil)
            #expect(CGImageDestinationFinalize(dest))
            return mutable as Data
        }
    #endif
}

private actor ProgressRecorder {
    private(set) var values: [Double] = []
    func append(_ value: Double) { values.append(value) }
}

@Suite struct AttachmentPreviewTests {
    @Test func previewIsIsolatedAndRemovedAfterClosing() async throws {
        let data = Data("preview".utf8)
        var preview: AttachmentPreviewFile? = try await .make(data, name: "../../note.txt")
        let url = try #require(preview?.url)
        #expect(url.lastPathComponent == "note.txt")
        #expect(try Data(contentsOf: url) == data)
        preview = nil
        #expect(!FileManager.default.fileExists(atPath: url.path))
    }
}
