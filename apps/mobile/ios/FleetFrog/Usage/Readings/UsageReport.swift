import Foundation

enum UsageMeasure: String, CaseIterable, Sendable {
    case cost, tokens

    var title: String { self == .cost ? "Estimated API cost" : "Tokens" }
}

struct UsageAmount: Equatable, Sendable {
    var tokens = 0.0
    var cost = 0.0
    var unpriced = 0.0

    func value(_ measure: UsageMeasure) -> Double { measure == .cost ? cost : tokens }

    func share(of total: UsageAmount, _ measure: UsageMeasure) -> Double? {
        let value = value(measure), all = total.value(measure)
        guard all > 0, !(measure == .cost && value == 0 && unpriced > 0) else { return nil }
        return value / all
    }

    static func + (left: Self, right: Self) -> Self {
        Self(tokens: left.tokens + right.tokens, cost: left.cost + right.cost, unpriced: left.unpriced + right.unpriced)
    }
}

protocol UsageCounts {
    var tokens: Double { get }
    var cost: Double? { get }
    var unpriced: Double { get }
}

extension UsageCounts {
    var amount: UsageAmount { UsageAmount(tokens: tokens, cost: cost ?? 0, unpriced: unpriced) }
}

struct UsageReport: Decodable, UsageCounts, Sendable {
    struct Previous: Decodable, UsageCounts, Sendable {
        let tokens: Double
        let cost: Double?
        let unpriced: Double
        let claudeUsageMayBeIncompleteBefore: String?
    }

    struct Group: Decodable, UsageCounts, Hashable, Sendable {
        let id, label: String?
        let tokens: Double
        let cost: Double?
        let unpriced: Double
    }

    struct Point: Decodable, UsageCounts, Sendable {
        let start: String
        let id: String?
        let tokens: Double
        let cost: Double?
        let unpriced: Double
    }

    let from, to: String
    let tokens: Double
    let cost: Double?
    let unpriced: Double
    let uncounted: Int
    let previous: Previous
    let groups: [Group]
    let series: [Point]

    var days: UsageDays { UsageDays(from: from, to: to) }

    func measure(_ chosen: UsageMeasure) -> UsageMeasure { cost == nil ? .tokens : chosen }

    func largestFirst(_ measure: UsageMeasure) -> [Group] {
        groups.sorted {
            let left = $0.amount.value(measure), right = $1.amount.value(measure)
            return left == right ? ($0.id ?? "none") < ($1.id ?? "none") : left > right
        }
    }

    func change(_ measure: UsageMeasure) -> Double? {
        let before = previous.amount.value(measure)
        guard before > 0, previous.claudeUsageMayBeIncompleteBefore == nil,
              measure == .tokens || (cost != nil && unpriced == 0 && previous.unpriced == 0) else { return nil }
        return amount.value(measure) / before - 1
    }
}

struct UsageSlots: Sendable {
    enum Step { case hour, day, month }

    private static let mostDays = 124

    let step: Step
    let starts: [String]
    let selectable: [String]
    private let amounts: [String: [String?: UsageAmount]]

    init(_ report: UsageReport, at now: Date = .now, in zone: TimeZone = .current) {
        let days = report.days
        let step: Step = days.count <= 1 ? .hour : days.count <= Self.mostDays ? .day : .month
        self.step = step
        switch step {
        case .hour: starts = (0..<24).map { report.from + "T" + ($0 < 10 ? "0" : "") + "\($0):00" }
        case .day: starts = days.all
        case .month: starts = days.all.reduce(into: []) { months, day in
            if months.last != String(day.prefix(7)) { months.append(String(day.prefix(7))) }
        }
        }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let hour = calendar.component(.hour, from: now)
        let thisHour = UsageDays.day(now, in: zone) + "T" + (hour < 10 ? "0" : "") + "\(hour):00"
        selectable = step == .hour ? starts.filter { $0 <= thisHour } : starts
        let shown = Set(starts)
        amounts = report.series.reduce(into: [:]) { amounts, point in
            let start = step == .month ? String(point.start.prefix(7)) : point.start
            guard shown.contains(start) else { return }
            amounts[start, default: [:]][point.id, default: UsageAmount()] = (amounts[start]?[point.id] ?? UsageAmount()) + point.amount
        }
    }

    func groups(at start: String) -> [String?: UsageAmount] { amounts[start] ?? [:] }

    func total(at start: String, of ids: Set<String?>? = nil) -> UsageAmount {
        groups(at: start).reduce(UsageAmount()) { sum, group in
            ids?.contains(group.key) == false ? sum : sum + group.value
        }
    }

    func stepped(from start: String?, by offset: Int) -> String? {
        guard let start, let index = selectable.firstIndex(of: start) else { return offset > 0 ? selectable.first : selectable.last }
        return selectable[min(max(index + offset, 0), selectable.count - 1)]
    }

    func labelled(fitting most: Int) -> [String] {
        guard !starts.isEmpty else { return [] }
        let every = min(starts.count, Int((Double(starts.count) / Double(max(1, most))).rounded(.up)))
        return stride(from: (starts.count - 1) % every / 2, to: starts.count, by: every).map { starts[$0] }
    }
}
