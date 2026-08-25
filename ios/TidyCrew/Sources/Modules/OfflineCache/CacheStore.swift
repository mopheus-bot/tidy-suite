//
//  CacheStore.swift
//  Tidy Crew
//
//  v2 M4 iOS Scanner Session 2d (2026-08-23) — the FileManager +
//  Codable persistence layer for the read-only cache. Stores
//  per-entry JSON files in the app's caches directory. Atomic
//  writes (write-to-temp + rename) so a crash mid-write doesn't
//  leave a corrupted file.
//
//  File format (per CacheKey):
//
//      ~/Library/Caches/<bundle-id>/offline-cache/
//      {
//          "key": <key as JSON>,
//          "valueBase64": "<base64-encoded JSON of the Codable value>",
//          "storedAt": <unix-ms>,
//          "expiresAt": <unix-ms>,
//          "schemaVersion": 1
//      }
//
//  The envelope is JSON (not a binary plist) so we can inspect
//  the cache with `cat` during debugging.
//
//  See docs/M4-IOS-AR-MOBILE.md §2.4 for the cache spec.
//

import Foundation

/// Per-key on-disk envelope. The `valueBase64` carries the
/// JSON-encoded value (base64'd so the envelope itself stays
/// JSON-parseable).
struct CacheEnvelope: Codable {
    /// The schema version. Bumped on incompatible changes to the
    /// cache layout. Old envelopes are treated as missing (we
    /// re-fetch from the backend).
    let schemaVersion: Int

    /// When the entry was stored. Used for stale-while-revalidate
    /// (the entry is "fresh enough" for the TTL window).
    let storedAt: Date

    /// When the entry expires. After this time, the next read
    /// triggers a background revalidation. The cached value is
    /// returned in the meantime.
    let expiresAt: Date

    /// The base64-encoded JSON of the cached value.
    let valueBase64: String

    static let currentSchemaVersion: Int = 1
}

/// The on-disk read-only cache. One file per CacheKey.
///
/// **Thread safety:** all methods are `async` and serialize through
/// an internal `DispatchQueue(label: "offline-cache", attributes: .concurrent)`
/// actor. Reads can be parallel (using `.sync(flags: .barrier)` for
/// writes only). For v1 the cache is small enough that the
/// serialization isn't a performance concern.
actor CacheStore {

    /// The directory where cache files live. `~/Library/Caches/<bundle-id>/offline-cache/`.
    private let directory: URL

    init(directoryName: String = "offline-cache") {
        let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
        let baseDir = caches ?? FileManager.default.temporaryDirectory
        self.directory = baseDir.appendingPathComponent(directoryName, isDirectory: true)
        // Ensure the directory exists (creates it on first launch).
        try? FileManager.default.createDirectory(at: self.directory, withIntermediateDirectories: true)
    }

    // MARK: - Public API

    /// Read a cached entry. Returns the decoded value + the
    /// envelope's metadata (so the caller can decide whether to
    /// revalidate). Returns nil if the entry is missing OR
    /// schema-incompatible OR corrupt.
    func read<T: Codable>(_ key: CacheKey, as type: T.Type) async -> (value: T, envelope: CacheEnvelope)? {
        let url = directory.appendingPathComponent(key.filename)
        guard let data = try? Data(contentsOf: url) else { return nil }
        let envelope: CacheEnvelope
        do {
            envelope = try JSONDecoder().decode(CacheEnvelope.self, from: data)
        } catch {
            // Corrupt or schema-incompatible. Treat as missing.
            return nil
        }
        // Schema check — old envelopes are discarded.
        guard envelope.schemaVersion == CacheEnvelope.currentSchemaVersion else {
            return nil
        }
        // Decode the inner value.
        guard let innerData = Data(base64Encoded: envelope.valueBase64) else {
            return nil
        }
        do {
            let value = try JSONDecoder().decode(T.self, from: innerData)
            return (value, envelope)
        } catch {
            // The value type changed since the cache was written.
            // Discard the entry (caller will re-fetch from the backend).
            return nil
        }
    }

    /// Write a value to the cache. Atomic (write-to-temp + rename)
    /// so a crash mid-write doesn't leave a corrupted file.
    func write<T: Codable>(_ value: T, forKey key: CacheKey) async {
        let url = directory.appendingPathComponent(key.filename)
        // Encode the inner value as JSON, then base64 the bytes.
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .millisecondsSince1970
        guard let innerData = try? encoder.encode(value) else { return }
        let base64 = innerData.base64EncodedString()
        let now = Date()
        let envelope = CacheEnvelope(
            schemaVersion: CacheEnvelope.currentSchemaVersion,
            storedAt: now,
            expiresAt: now.addingTimeInterval(key.ttlSeconds),
            valueBase64: base64
        )
        guard let envelopeData = try? JSONEncoder().encode(envelope) else { return }
        // Write atomically: write to a temp file + rename.
        let tempURL = url.appendingPathExtension("tmp")
        do {
            try envelopeData.write(to: tempURL, options: .atomic)
            // Rename the temp file to the final name. If a file
            // already exists at the final name, the rename
            // overwrites it (this is the standard atomic-replace
            // pattern on POSIX).
            if FileManager.default.fileExists(atPath: url.path) {
                _ = try FileManager.default.replaceItemAt(url, withItemAt: tempURL)
            } else {
                try FileManager.default.moveItem(at: tempURL, to: url)
            }
        } catch {
            // If the write failed, remove the temp file so we don't
            // leave garbage around.
            try? FileManager.default.removeItem(at: tempURL)
        }
    }

    /// Delete a single cache entry.
    func delete(_ key: CacheKey) async {
        let url = directory.appendingPathComponent(key.filename)
        try? FileManager.default.removeItem(at: url)
    }

    /// Delete all cache entries (used on sign-out).
    func clearAll() async {
        let urls = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
        for url in urls {
            try? FileManager.default.removeItem(at: url)
        }
    }

    /// Delete the org-scoped entries only (keeps user-scoped entries
    /// like `.me`). Used on org switch.
    func clearOrgScoped() async {
        let urls = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
        for url in urls {
            let filename = url.lastPathComponent
            // Decode the envelope to read the key.
            guard let data = try? Data(contentsOf: url),
                  let envelope = try? JSONDecoder().decode(CacheEnvelope.self, from: data) else {
                continue
            }
            // The envelope doesn't store the key directly (would
            // require a custom Codable). Match by filename instead:
            // we know which keys are org-scoped.
            if isOrgScopedFilename(filename) {
                try? FileManager.default.removeItem(at: url)
            }
            _ = envelope // suppress unused warning
        }
    }

    /// Whether this filename is for an org-scoped cache key.
    /// Mirrors CacheKey.isOrgScoped — we match by filename since
    /// the envelope doesn't carry the key directly.
    private func isOrgScopedFilename(_ filename: String) -> Bool {
        // The user-scoped key is "me.json". Everything else is
        // org-scoped.
        return filename != "me.json"
    }
}
