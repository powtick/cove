#if canImport(SQLite3)
    import AgentBridgeKit
    import Foundation
    import SQLite3

    /// SQLite-backed ``DomainCacheStore`` stored under Application Support and excluded from iCloud backups.
    ///
    /// On open, checks `PRAGMA user_version` against ``schemaVersion``; any mismatch drops all tables
    /// and recreates them cleanly so cache format changes never require migrations.
    public actor SQLiteDomainCacheStore: DomainCacheStore {
        public static let schemaVersion: Int32 = 2

        private static let sqliteTransient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

        // Owned exclusively by `SQLiteDomainCacheStore` actor; closed once in deinit.
        private final class Handle: @unchecked Sendable {
            let pointer: OpaquePointer

            init(_ pointer: OpaquePointer) {
                self.pointer = pointer
            }

            deinit {
                sqlite3_close(pointer)
            }
        }

        private let handle: Handle
        private let fileURL: URL?
        private var sidecarsExcluded = false

        private var db: OpaquePointer { handle.pointer }

        /// Returns the default `Application Support/Cove/cache` directory, created and excluded from iCloud backup.
        public static func defaultCacheDirectory() throws -> URL {
            let base = try FileManager.default.url(
                for: .applicationSupportDirectory,
                in: .userDomainMask,
                appropriateFor: nil,
                create: true
            )
            let cacheDir = base.appendingPathComponent("Cove", isDirectory: true)
                .appendingPathComponent("cache", isDirectory: true)
            try FileManager.default.createDirectory(at: cacheDir, withIntermediateDirectories: true)
            try excludeFromBackup(url: cacheDir, required: true)
            return cacheDir
        }

        /// Opens a SQLite cache at `fileURL` (or an in-memory SQLite database when `fileURL` is `nil`).
        ///
        /// Excludes the parent cache directory and SQLite database files (`.sqlite`, `-wal`, `-shm`)
        /// from iCloud backup (`docs/architecture/boundary.md`).
        public init(fileURL: URL?) throws {
            self.fileURL = fileURL
            if let fileURL {
                let directory = fileURL.deletingLastPathComponent()
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
                try Self.excludeFromBackup(url: directory, required: true)
            }
            let path = fileURL?.path ?? ":memory:"
            var rawHandle: OpaquePointer?
            let flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX
            guard sqlite3_open_v2(path, &rawHandle, flags, nil) == SQLITE_OK, let opened = rawHandle else {
                let message = rawHandle.flatMap { String(cString: sqlite3_errmsg($0)) } ?? "sqlite3_open_v2 failed"
                sqlite3_close(rawHandle)
                throw DomainCacheError.openFailed(message)
            }
            self.handle = Handle(opened)
            try Self.configureAndEnsureSchema(db: opened)
            if let fileURL {
                try Self.excludeFromBackup(url: fileURL, required: true)
                self.sidecarsExcluded = try Self.excludeWALSidecars(baseURL: fileURL)
            }
        }

        public func loadPartition(hubID: String) throws -> CachedDomainPartition {
            var partition = CachedDomainPartition()

            try query(
                "SELECT topic, topic_key, epoch, seq FROM topic_cursors WHERE hub_id = ?",
                binds: [hubID]
            ) { stmt in
                guard let topic = CoveTopic(rawValue: columnText(stmt, 0)) else {
                    return
                }
                let rawKey = columnText(stmt, 1)
                let key = TopicKey(topic: topic, key: rawKey.isEmpty ? nil : rawKey)
                let cursor = Cursor(epoch: Int(sqlite3_column_int64(stmt, 2)), seq: Int(sqlite3_column_int64(stmt, 3)))
                partition.cursors[key] = cursor
            }

            try query(
                """
                SELECT topic, topic_key, item_id, sort_order, payload_json
                FROM topic_items WHERE hub_id = ? ORDER BY sort_order ASC, item_id ASC
                """,
                binds: [hubID]
            ) { stmt in
                guard let topic = CoveTopic(rawValue: columnText(stmt, 0)) else {
                    return
                }
                let rawKey = columnText(stmt, 1)
                let key = TopicKey(topic: topic, key: rawKey.isEmpty ? nil : rawKey)
                let itemID = columnText(stmt, 2)
                let sortOrder = Int(sqlite3_column_int64(stmt, 3))
                let json = columnText(stmt, 4)
                guard let payload = try? JSONValue(parsing: Data(json.utf8)) else {
                    throw DomainCacheError.decodingFailed
                }
                partition.topicItems[key, default: []].append(
                    CachedTopicItem(itemID: itemID, sortOrder: sortOrder, payload: payload)
                )
            }

            try query(
                "SELECT topic, topic_key, payload_json FROM topic_values WHERE hub_id = ?",
                binds: [hubID]
            ) { stmt in
                guard let topic = CoveTopic(rawValue: columnText(stmt, 0)) else {
                    return
                }
                let rawKey = columnText(stmt, 1)
                let key = TopicKey(topic: topic, key: rawKey.isEmpty ? nil : rawKey)
                let json = columnText(stmt, 2)
                guard let payload = try? JSONValue(parsing: Data(json.utf8)) else {
                    throw DomainCacheError.decodingFailed
                }
                partition.topicValues[key] = payload
            }

            try query(
                "SELECT session_id, payload_json FROM session_snapshots WHERE hub_id = ?",
                binds: [hubID]
            ) { stmt in
                let sessionID = columnText(stmt, 0)
                let json = columnText(stmt, 1)
                let snapshot: SessionSnapshot
                do {
                    snapshot = try JSONValue(parsing: Data(json.utf8)).decode(as: SessionSnapshot.self)
                } catch {
                    throw DomainCacheError.decodingFailed
                }
                partition.sessionSnapshots[sessionID] = snapshot
            }

            return partition
        }

        public func saveCursor(_ cursor: Cursor, for topicKey: TopicKey, hubID: String) throws {
            try execute(
                """
                INSERT INTO topic_cursors (hub_id, topic, topic_key, epoch, seq)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(hub_id, topic, topic_key) DO UPDATE SET epoch = excluded.epoch, seq = excluded.seq
                """,
                binds: [
                    hubID,
                    topicKey.topic.rawValue,
                    topicKey.key ?? "",
                    Int64(cursor.epoch),
                    Int64(cursor.seq),
                ]
            )
        }

        public func replaceTopicItems(
            _ items: [CachedTopicItem],
            for topicKey: TopicKey,
            hubID: String
        ) throws {
            try inTransaction {
                try execute(
                    "DELETE FROM topic_items WHERE hub_id = ? AND topic = ? AND topic_key = ?",
                    binds: [hubID, topicKey.topic.rawValue, topicKey.key ?? ""]
                )
                for item in items {
                    try upsertSingleItem(item, for: topicKey, hubID: hubID)
                }
            }
        }

        public func upsertTopicItems(
            _ upserts: [CachedTopicItem],
            removes: [String],
            for topicKey: TopicKey,
            hubID: String
        ) throws {
            try inTransaction {
                for itemID in removes {
                    try execute(
                        """
                        DELETE FROM topic_items
                        WHERE hub_id = ? AND topic = ? AND topic_key = ? AND item_id = ?
                        """,
                        binds: [hubID, topicKey.topic.rawValue, topicKey.key ?? "", itemID]
                    )
                }
                for item in upserts {
                    try upsertSingleItem(item, for: topicKey, hubID: hubID)
                }
            }
        }

        public func saveTopicValue(
            _ value: JSONValue,
            for topicKey: TopicKey,
            hubID: String
        ) throws {
            let text = try encodeJSONText(value)
            try execute(
                """
                INSERT INTO topic_values (hub_id, topic, topic_key, payload_json)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(hub_id, topic, topic_key) DO UPDATE SET payload_json = excluded.payload_json
                """,
                binds: [hubID, topicKey.topic.rawValue, topicKey.key ?? "", text]
            )
        }

        public func saveSessionSnapshot(_ snapshot: SessionSnapshot, hubID: String) throws {
            let value: JSONValue
            do {
                value = try JSONValue(encoding: snapshot)
            } catch {
                throw DomainCacheError.encodingFailed
            }
            let text = try encodeJSONText(value)
            try execute(
                """
                INSERT INTO session_snapshots (hub_id, session_id, payload_json)
                VALUES (?, ?, ?)
                ON CONFLICT(hub_id, session_id) DO UPDATE SET payload_json = excluded.payload_json
                """,
                binds: [hubID, snapshot.session.id, text]
            )
        }

        public func removeSessionSnapshot(sessionID: String, hubID: String) throws {
            try execute(
                "DELETE FROM session_snapshots WHERE hub_id = ? AND session_id = ?",
                binds: [hubID, sessionID]
            )
        }

        public func clear(hubID: String) throws {
            try inTransaction {
                for table in ["topic_cursors", "topic_items", "topic_values", "session_snapshots"] {
                    try execute("DELETE FROM \(table) WHERE hub_id = ?", binds: [hubID])
                }
            }
        }

        private func upsertSingleItem(
            _ item: CachedTopicItem,
            for topicKey: TopicKey,
            hubID: String
        ) throws {
            let text = try encodeJSONText(item.payload)
            try execute(
                """
                INSERT INTO topic_items (hub_id, topic, topic_key, item_id, sort_order, payload_json)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(hub_id, topic, topic_key, item_id)
                DO UPDATE SET sort_order = excluded.sort_order, payload_json = excluded.payload_json
                """,
                binds: [
                    hubID,
                    topicKey.topic.rawValue,
                    topicKey.key ?? "",
                    item.itemID,
                    Int64(item.sortOrder),
                    text,
                ]
            )
        }

        private func encodeJSONText(_ value: JSONValue) throws -> String {
            let data: Data
            do {
                data = try JSONEncoder().encode(value)
            } catch {
                throw DomainCacheError.encodingFailed
            }
            return String(decoding: data, as: UTF8.self)
        }

        private func inTransaction(_ body: () throws -> Void) throws {
            try execSQL("BEGIN IMMEDIATE")
            do {
                try body()
                try execSQL("COMMIT")
            } catch {
                try? execSQL("ROLLBACK")
                throw error
            }
        }

        private func execSQL(_ sql: String) throws {
            guard sqlite3_exec(db, sql, nil, nil, nil) == SQLITE_OK else {
                throw DomainCacheError.queryFailed(String(cString: sqlite3_errmsg(db)))
            }
        }

        private func execute(_ sql: String, binds: [Any]) throws {
            var stmt: OpaquePointer?
            guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK, let prepared = stmt else {
                throw DomainCacheError.queryFailed(String(cString: sqlite3_errmsg(db)))
            }
            defer { sqlite3_finalize(prepared) }
            try bindValues(prepared, binds: binds)
            let step = sqlite3_step(prepared)
            guard step == SQLITE_DONE else {
                throw DomainCacheError.queryFailed(String(cString: sqlite3_errmsg(db)))
            }
            ensureSidecarsExcluded()
        }

        private func ensureSidecarsExcluded() {
            guard !sidecarsExcluded, let fileURL else { return }
            if let excluded = try? Self.excludeWALSidecars(baseURL: fileURL), excluded {
                sidecarsExcluded = true
            }
        }

        private static func excludeWALSidecars(baseURL: URL) throws -> Bool {
            let walURL = URL(fileURLWithPath: baseURL.path + "-wal")
            let shmURL = URL(fileURLWithPath: baseURL.path + "-shm")
            var allPresent = true
            for sidecar in [walURL, shmURL] {
                if FileManager.default.fileExists(atPath: sidecar.path) {
                    try excludeFromBackup(url: sidecar, required: false)
                } else {
                    allPresent = false
                }
            }
            return allPresent
        }

        private static func excludeFromBackup(url: URL, required: Bool) throws {
            #if canImport(Darwin)
                var mutableURL = url
                var values = URLResourceValues()
                values.isExcludedFromBackup = true
                do {
                    try mutableURL.setResourceValues(values)
                } catch {
                    if required {
                        throw DomainCacheError.openFailed(
                            "Failed to exclude cache path from backup: \(error.localizedDescription)"
                        )
                    }
                }
            #else
                _ = (url, required)
            #endif
        }

        private func query(_ sql: String, binds: [Any], row: (OpaquePointer) throws -> Void) throws {
            var stmt: OpaquePointer?
            guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK, let prepared = stmt else {
                throw DomainCacheError.queryFailed(String(cString: sqlite3_errmsg(db)))
            }
            defer { sqlite3_finalize(prepared) }
            try bindValues(prepared, binds: binds)
            while true {
                let step = sqlite3_step(prepared)
                if step == SQLITE_ROW {
                    try row(prepared)
                } else if step == SQLITE_DONE {
                    break
                } else {
                    throw DomainCacheError.queryFailed(String(cString: sqlite3_errmsg(db)))
                }
            }
        }

        private func bindValues(_ stmt: OpaquePointer, binds: [Any]) throws {
            for (index, value) in binds.enumerated() {
                let param = Int32(index + 1)
                let rc: Int32
                if let text = value as? String {
                    rc = sqlite3_bind_text(stmt, param, text, -1, Self.sqliteTransient)
                } else if let number = value as? Int64 {
                    rc = sqlite3_bind_int64(stmt, param, number)
                } else {
                    throw DomainCacheError.encodingFailed
                }
                guard rc == SQLITE_OK else {
                    throw DomainCacheError.queryFailed("sqlite3_bind failed (\(rc))")
                }
            }
        }

        private func columnText(_ stmt: OpaquePointer, _ index: Int32) -> String {
            guard let ptr = sqlite3_column_text(stmt, index) else { return "" }
            return String(cString: ptr)
        }

        private static func configureAndEnsureSchema(db: OpaquePointer) throws {
            let setupSQL = "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;"
            guard sqlite3_exec(db, setupSQL, nil, nil, nil) == SQLITE_OK else {
                throw DomainCacheError.queryFailed(String(cString: sqlite3_errmsg(db)))
            }
            let currentVersion = try readUserVersion(db: db)
            if currentVersion != schemaVersion {
                let resetSQL = """
                    DROP TABLE IF EXISTS topic_cursors;
                    DROP TABLE IF EXISTS topic_items;
                    DROP TABLE IF EXISTS topic_values;
                    DROP TABLE IF EXISTS session_snapshots;
                    CREATE TABLE topic_cursors (
                        hub_id TEXT NOT NULL,
                        topic TEXT NOT NULL,
                        topic_key TEXT NOT NULL,
                        epoch INTEGER NOT NULL,
                        seq INTEGER NOT NULL,
                        PRIMARY KEY (hub_id, topic, topic_key)
                    );
                    CREATE TABLE topic_items (
                        hub_id TEXT NOT NULL,
                        topic TEXT NOT NULL,
                        topic_key TEXT NOT NULL,
                        item_id TEXT NOT NULL,
                        sort_order INTEGER NOT NULL,
                        payload_json TEXT NOT NULL,
                        PRIMARY KEY (hub_id, topic, topic_key, item_id)
                    );
                    CREATE TABLE topic_values (
                        hub_id TEXT NOT NULL,
                        topic TEXT NOT NULL,
                        topic_key TEXT NOT NULL,
                        payload_json TEXT NOT NULL,
                        PRIMARY KEY (hub_id, topic, topic_key)
                    );
                    CREATE TABLE session_snapshots (
                        hub_id TEXT NOT NULL,
                        session_id TEXT NOT NULL,
                        payload_json TEXT NOT NULL,
                        PRIMARY KEY (hub_id, session_id)
                    );
                    PRAGMA user_version = \(schemaVersion);
                    """
                guard sqlite3_exec(db, resetSQL, nil, nil, nil) == SQLITE_OK else {
                    throw DomainCacheError.queryFailed(String(cString: sqlite3_errmsg(db)))
                }
            }
        }

        private static func readUserVersion(db: OpaquePointer) throws -> Int32 {
            var stmt: OpaquePointer?
            guard sqlite3_prepare_v2(db, "PRAGMA user_version", -1, &stmt, nil) == SQLITE_OK,
                let prepared = stmt
            else {
                throw DomainCacheError.queryFailed(String(cString: sqlite3_errmsg(db)))
            }
            defer { sqlite3_finalize(prepared) }
            guard sqlite3_step(prepared) == SQLITE_ROW else { return 0 }
            return sqlite3_column_int(prepared, 0)
        }
    }
#endif
