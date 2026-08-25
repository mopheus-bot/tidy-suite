//
//  Role.swift
//  Tidy Crew
//
//  The user's role in the org. Determines which version of each tab's UI
//  renders (crew / office / owner). Sourced from the existing members.type
//  column in the D1 database (see app/src/db/schema.ts).
//
//  See docs/M4-IOS-AR-MOBILE.md §3.3 for the role-aware design.
//

import Foundation

enum Role: String, Codable, CaseIterable {
    /// Field worker. Full feature set: clock in/out, photos, scanner,
    /// timesheet, pay info. The primary daily user of the iOS app.
    case crew

    /// Office staff (estimator, office manager). Lite version:
    /// scanner + schedule view + profile. No clock-in, no field photos.
    case office

    /// Org owner. Office view + revenue summary + billing link.
    case owner

    var displayName: String {
        switch self {
        case .crew: return "Crew"
        case .office: return "Office"
        case .owner: return "Owner"
        }
    }

    var symbolName: String {
        switch self {
        case .crew: return "person.fill"
        case .office: return "briefcase.fill"
        case .owner: return "crown.fill"
        }
    }
}
