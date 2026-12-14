import Foundation

/// Errors raised during chunked attachment upload or file download (`docs/architecture/api.md` §5).
public enum FileTransferError: Error, Equatable, Sendable {
    case noAddresses
    case attachmentTooLarge(maxBytes: Int64)
    case unauthorized
    case notFound
    case serverError(name: String, message: String)
    case unexpectedStatus(Int)
    case decodingFailed
    case network(String)
}

/// Resumable upload handle returned after `POST /files/uploads`, reusable to resume after interruption.
public struct UploadSession: Hashable, Sendable {
    public let uploadID: String
    public let address: String
    public let maxBytes: Int64

    public init(uploadID: String, address: String, maxBytes: Int64) {
        self.uploadID = uploadID
        self.address = address
        self.maxBytes = maxBytes
    }
}

/// Downloaded file bytes and response metadata from `GET /files/{ref}`.
public struct DownloadedFile: Hashable, Sendable {
    public let data: Data
    public let contentType: String

    public init(data: Data, contentType: String) {
        self.data = data
        self.contentType = contentType
    }
}

/// Resumable chunked attachment uploader and downloader over Cove's SPKI-pinned ``HTTPTransport``.
public struct FileTransferClient: Sendable {
    /// Default chunk size per `PATCH /files/uploads/{upload}` (1 MiB).
    public static let defaultChunkSize = 1_024 * 1_024

    private let transport: any HTTPTransport
    private let chunkSize: Int

    public init(transport: any HTTPTransport, chunkSize: Int = FileTransferClient.defaultChunkSize) {
        self.transport = transport
        self.chunkSize = max(1, chunkSize)
    }

    /// Uploads `data` via `POST /files/uploads` followed by sequential `PATCH /files/uploads/{upload}` chunks.
    ///
    /// If `existingSession` is supplied (e.g. retrying an interrupted upload), queries `HEAD /files/uploads/{upload}`
    /// first to resume from the hub's committed byte offset without re-sending uploaded bytes.
    public func upload(
        data: Data,
        name: String,
        mime: String,
        address: String,
        bearerToken: String,
        pinnedFingerprint: Fingerprint,
        existingSession: UploadSession? = nil,
        onSessionCreated: (@Sendable (UploadSession) async -> Void)? = nil,
        onProgress: (@Sendable (Double) async -> Void)? = nil
    ) async throws -> UploadDone {
        let session: UploadSession
        var offset: Int

        if let existingSession {
            session = UploadSession(
                uploadID: existingSession.uploadID, address: address, maxBytes: existingSession.maxBytes)
            offset = try await queryOffset(
                uploadID: session.uploadID,
                address: session.address,
                bearerToken: bearerToken,
                pinnedFingerprint: pinnedFingerprint
            )
        } else {
            let created = try await createUpload(
                name: name,
                mime: mime,
                size: data.count,
                address: address,
                bearerToken: bearerToken,
                pinnedFingerprint: pinnedFingerprint
            )
            session = created.session
            offset = created.offset
            await onSessionCreated?(session)
        }

        let total = data.count
        if total == 0 {
            let done = try await sendFinalChunk(
                Data(),
                offset: 0,
                session: session,
                bearerToken: bearerToken,
                pinnedFingerprint: pinnedFingerprint
            )
            await onProgress?(1.0)
            return done
        }

        await onProgress?(min(1.0, Double(offset) / Double(total)))

        var offsetRetries = 0
        while offset < total {
            let end = min(total, offset + chunkSize)
            let chunk = data.subdata(in: offset..<end)
            let response = try await sendPatch(
                chunk: chunk,
                offset: offset,
                session: session,
                bearerToken: bearerToken,
                pinnedFingerprint: pinnedFingerprint
            )

            switch response.statusCode {
            case 200:
                let done = try decodeUploadDone(response.body)
                await onProgress?(1.0)
                return done

            case 204:
                if let headerOffset = response.header("upload-offset").flatMap(Int.init),
                    headerOffset > offset
                {
                    offset = headerOffset
                } else {
                    offset = end
                }
                await onProgress?(min(1.0, Double(offset) / Double(total)))

            default:
                if let mismatch = parseOffsetMismatch(from: response.body), offsetRetries < 2 {
                    offsetRetries += 1
                    offset = mismatch
                    continue
                }
                throw mapError(response)
            }
        }

        // All bytes were already committed on a resumed session: send an empty final PATCH to retrieve UploadDone.
        let done = try await sendFinalChunk(
            Data(),
            offset: offset,
            session: session,
            bearerToken: bearerToken,
            pinnedFingerprint: pinnedFingerprint
        )
        await onProgress?(1.0)
        return done
    }

    /// Queries the committed byte offset of an in-progress upload via `HEAD /files/uploads/{upload}`.
    public func queryOffset(
        uploadID: String,
        address: String,
        bearerToken: String,
        pinnedFingerprint: Fingerprint
    ) async throws -> Int {
        let request = HTTPRequest(
            method: "HEAD",
            path: "/files/uploads/\(encodedPathComponent(uploadID))",
            bearerToken: bearerToken
        )
        let response = try await sendTransport(
            request,
            address: address,
            pinnedFingerprint: pinnedFingerprint
        )
        guard (200..<300).contains(response.statusCode) else {
            throw mapError(response)
        }
        guard let offsetHeader = response.header("upload-offset"),
            let offset = Int(offsetHeader),
            offset >= 0
        else {
            throw FileTransferError.decodingFailed
        }
        return offset
    }

    /// Downloads an uploaded file by opaque `ref` via `GET /files/{ref}`, on the selected route.
    public func download(
        ref: String,
        address: String,
        bearerToken: String,
        pinnedFingerprint: Fingerprint
    ) async throws -> DownloadedFile {
        try await download(
            path: "/files/\(encodedPathComponent(ref))", address: address,
            bearerToken: bearerToken, pinnedFingerprint: pinnedFingerprint)
    }

    public func downloadSessionFile(
        download: String, address: String, bearerToken: String, pinnedFingerprint: Fingerprint
    ) async throws -> DownloadedFile {
        try await self.download(
            path: "/fs/downloads/\(encodedPathComponent(download))", address: address,
            bearerToken: bearerToken, pinnedFingerprint: pinnedFingerprint)
    }

    private func download(
        path: String, address: String, bearerToken: String, pinnedFingerprint: Fingerprint
    ) async throws -> DownloadedFile {
        let request = HTTPRequest(
            method: "GET",
            path: path,
            bearerToken: bearerToken
        )

        let response = try await sendTransport(
            request,
            address: address,
            pinnedFingerprint: pinnedFingerprint
        )
        if response.statusCode == 200 || response.statusCode == 206 {
            let mime = response.header("content-type") ?? "application/octet-stream"
            return DownloadedFile(data: response.body, contentType: mime)
        }
        throw mapError(response)
    }

    // MARK: Private Helpers

    private func createUpload(
        name: String,
        mime: String,
        size: Int,
        address: String,
        bearerToken: String,
        pinnedFingerprint: Fingerprint
    ) async throws -> (session: UploadSession, offset: Int) {
        let body = try JSONEncoder().encode(PostFilesUploadsRequest(name: name, mime: mime, size: size))
        let request = HTTPRequest(
            method: "POST",
            path: "/files/uploads",
            headers: ["Content-Type": "application/json"],
            body: body,
            bearerToken: bearerToken
        )

        let response = try await sendTransport(
            request,
            address: address,
            pinnedFingerprint: pinnedFingerprint
        )
        guard response.statusCode == 200 || response.statusCode == 201 else {
            throw mapError(response)
        }
        guard let created = try? JSONDecoder().decode(PostFilesUploadsResponse.self, from: response.body)
        else {
            throw FileTransferError.decodingFailed
        }
        let session = UploadSession(
            uploadID: created.upload,
            address: address,
            maxBytes: Int64(created.maxBytes)
        )
        return (session, max(0, Int(created.offset)))
    }

    private func sendPatch(
        chunk: Data,
        offset: Int,
        session: UploadSession,
        bearerToken: String,
        pinnedFingerprint: Fingerprint
    ) async throws -> HTTPResponse {
        let request = HTTPRequest(
            method: "PATCH",
            path: "/files/uploads/\(encodedPathComponent(session.uploadID))",
            headers: [
                "Content-Type": "application/octet-stream",
                "Upload-Offset": String(offset),
            ],
            body: chunk,
            bearerToken: bearerToken
        )
        return try await sendTransport(
            request,
            address: session.address,
            pinnedFingerprint: pinnedFingerprint
        )
    }

    private func sendFinalChunk(
        _ chunk: Data,
        offset: Int,
        session: UploadSession,
        bearerToken: String,
        pinnedFingerprint: Fingerprint
    ) async throws -> UploadDone {
        let response = try await sendPatch(
            chunk: chunk,
            offset: offset,
            session: session,
            bearerToken: bearerToken,
            pinnedFingerprint: pinnedFingerprint
        )
        guard response.statusCode == 200 else {
            throw mapError(response)
        }
        return try decodeUploadDone(response.body)
    }

    private func sendTransport(
        _ request: HTTPRequest,
        address: String,
        pinnedFingerprint: Fingerprint
    ) async throws -> HTTPResponse {
        try Task.checkCancellation()
        do {
            return try await transport.send(
                request,
                address: address,
                pinnedFingerprint: pinnedFingerprint
            )
        } catch let failure as ConnectionFailure {
            throw FileTransferError.network(String(describing: failure))
        } catch {
            throw FileTransferError.network(String(describing: error))
        }
    }

    private func decodeUploadDone(_ data: Data) throws -> UploadDone {
        guard let decoded = try? JSONDecoder().decode(UploadDone.self, from: data) else {
            throw FileTransferError.decodingFailed
        }
        return decoded
    }

    private func parseOffsetMismatch(from data: Data) -> Int? {
        guard let body = try? JSONDecoder().decode(HttpErrorBody.self, from: data),
            body.error.name == CoveErrorName.offsetMismatch.rawValue
        else {
            return nil
        }
        return body.error.offset
    }

    private func mapError(_ response: HTTPResponse) -> FileTransferError {
        if let body = try? JSONDecoder().decode(HttpErrorBody.self, from: response.body) {
            let name = body.error.name
            switch name {
            case CoveErrorName.attachmentTooLarge.rawValue, CoveErrorName.fileTooLarge.rawValue:
                let maxBytes = Int64(body.error.maxBytes ?? SharedConstants.defaults.attachmentMaxBytes)
                return .attachmentTooLarge(maxBytes: maxBytes)
            case CoveErrorName.invalidCredentials.rawValue, CoveErrorName.credentialRevoked.rawValue:
                return .unauthorized
            case CoveErrorName.notFound.rawValue:
                return .notFound
            default:
                return .serverError(name: name, message: body.error.message ?? name)
            }
        }
        if response.statusCode == 401 {
            return .unauthorized
        }
        if response.statusCode == 404 {
            return .notFound
        }
        return .unexpectedStatus(response.statusCode)
    }

    private func encodedPathComponent(_ raw: String) -> String {
        raw.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? raw
    }
}
