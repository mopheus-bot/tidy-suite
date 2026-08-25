//
//  CacheKey.swift
//  Tidy Crew
//
//  v2 M4 iOS Scanner Session 2d (2026-08-23) — the typed cache
//  key enum. One case per cached resource. Hashable for the
//  FileManager-backed store (each case maps to a stable filename
//  on disk).
//
//  The cache directory is `~/Library/Caches/<bundle-id>/offline-cache/`
//  + `~/Library/Caches/<bundle-id>/offline-queue/` (the write queue
//  lives in a sibling directory).
//
//  See docs/M4-IOS-AR-MOBILE.md §2.4 for the cache spec.
//

import Foundation

/// The typed key for a cached response. One case per backend
/// resource. `Hashable` so we can compute the on-disk filename
/// deterministically + check membership in a Set during eviction.
///
/// Cached resources (per Session 2a-2c API surface):
///   - me                  (User) — 1h TTL
///   - activeOrg           (Org) — 1h TTL
///   - todayEntries        ([ScheduleEntry]) — 15m TTL
///   - weekEntries         ([ScheduleEntry]) — 15m TTL
///   - orgBuildings        ([Building]) — 1h TTL
///   - recentScans(buildingId) ([BuildingMeasurement]) — 5m TTL
enum CacheKey: Hashable {
    case me
    case activeOrg
    case todayEntries
    case weekEntries
    case orgBuildings
    case recentScans(buildingId: String)

    /// The filename used to persist this entry in the cache
    /// directory. Stable across launches (so the same key always
    /// maps to the same file).
    var filename: String {
        switch self {
        case .me:
            return "me.json"
        case .activeOrg:
            return "active_org.json"
        case .todayEntries:
            return "today_entries.json"
        case .weekEntries:
            return "week_entries.json"
        case .orgBuildings:
            return "org_buildings.json"
        case .recentScans(let buildingId):
            // Sanitize the buildingId so it works as a filename
            // (no `/` or `..` escapes).
            let safe = buildingId.replacingOccurrences(of: "/", with: "_")
            return "recent_scans_\(safe).json"
        }
    }

    /// The TTL for this entry. After this duration, the entry is
    /// considered stale (the next read triggers a background
    /// revalidation; the cached value is returned in the meantime).
    var ttlSeconds: TimeInterval {
        switch self {
        case .me, .activeOrg, .orgBuildings:
            return 60 * 60       // 1 hour
        case .todayEntries, .weekEntries:
            return 15 * 60        // 15 minutes
        case .recentScans:
            return 5 * 60         // 5 minutes
        }
    }

    /// Whether this cache entry should be cleared on sign-out.
    /// All user-scoped entries (i.e., everything for now) clear.
    var clearOnSignOut: Bool {
        return true  // v1: all entries are user-scoped
    }

    /// Whether this cache entry is org-scoped (cleared on org switch
    /// but kept on sign-out for the SAME user).
    var isOrgScoped: Bool {
        switch self {
        case .me:
            return false  // user-scoped, not org-scoped
        case .activeOrg, .todayEntries, .weekEntries, .orgBuildings, .recentScans:
            return true
        }
    }
}
