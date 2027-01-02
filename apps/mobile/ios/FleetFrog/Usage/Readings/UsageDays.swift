import Foundation

struct UsageDays: Hashable, Sendable {
    let from, to: String

    private static let style = Date.ISO8601FormatStyle().year().month().day()

    private static var utc: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        return calendar
    }

    static func day(_ date: Date, in zone: TimeZone = .current) -> String {
        date.formatted(Date.ISO8601FormatStyle(timeZone: zone).year().month().day())
    }

    static func midnight(_ day: String) -> Date? { try? style.parse(day) }

    static func adding(_ days: Int, to day: String) -> String {
        guard let date = midnight(day), let moved = utc.date(byAdding: .day, value: days, to: date) else { return day }
        return moved.formatted(style)
    }

    var count: Int {
        guard let start = Self.midnight(from), let end = Self.midnight(to) else { return 0 }
        return (Self.utc.dateComponents([.day], from: start, to: end).day ?? -1) + 1
    }

    var all: [String] { count > 0 ? (0..<count).map { Self.adding($0, to: from) } : [] }
}

enum UsageRange: String, CaseIterable, Sendable {
    case today, week, month, quarter

    var title: String {
        switch self {
        case .today: "Today"
        case .week: "Last 7 days"
        case .month: "Last 30 days"
        case .quarter: "Last 90 days"
        }
    }

    private var length: Int {
        switch self { case .today: 1; case .week: 7; case .month: 30; case .quarter: 90 }
    }

    func days(endingOn today: String) -> UsageDays {
        UsageDays(from: UsageDays.adding(1 - length, to: today), to: today)
    }
}

enum UsageGrouping: String, CaseIterable, Sendable {
    case agent, project, model

    var title: String { self == .agent ? "Provider" : rawValue.capitalized }

    func unnamed(_ id: String?) -> String {
        if let id, self != .project { return id }
        switch self {
        case .agent: return "Unknown provider"
        case .project: return id == nil ? "No project" : "Unknown project"
        case .model: return "Unknown model"
        }
    }
}

struct UsageQuery: Hashable, Sendable {
    let days: UsageDays
    let by: UsageGrouping

    func path(in zone: TimeZone = .current) -> String {
        let name = zone.identifier.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "UTC"
        return "/usage/period?from=\(days.from)&to=\(days.to)&by=\(by.rawValue)&timeZone=\(name)"
    }
}
