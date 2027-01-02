import Foundation

struct LimitsBoard {
    struct Row: Identifiable {
        let id: String
        let tool: String
        let provider: String
        let name: String
        let limit: String?
        let problem: String?
        let reading: LimitReading
        let resetsIn: String

        var percentage: String { reading.percentage ?? "–" }

        var account: String? {
            guard name.hasPrefix(provider + " ") else { return nil }
            let account = name.dropFirst(provider.count + 1)
            return account.count <= 2 ? String(account) : nil
        }

        var needsName: Bool { name != provider && account == nil }

        var drawn: [AnyHashable?] {
            [id, problem, resetsIn, reading.left, reading.timeLeft, reading.left == nil ? reading.note : nil, reading.tone, reading.muted]
        }

        var spoken: String {
            let left = reading.left == nil ? reading.note : "\(percentage) left"
            let resets = resetsIn == "–" || reading.left == nil ? nil : "resets in \(resetsIn)"
            return [name, limit, left, resets, problem].compactMap { $0 }.joined(separator: ", ")
        }
    }

    struct Group: Identifiable {
        let id: String
        let rows: [Row]
    }

    enum Freshness: Hashable {
        case current(Date)
        case old(String)
    }

    let main: [Row]
    let others: [Group]
    let freshness: Freshness?

    init(_ limits: PlanLimits, choosing ids: [String] = [], most: Int, at now: Date) {
        let row = { (plan: PlanLimits.Plan, window: Int, main: Bool) in
            Row(id: "\(plan.id)/\(window)", tool: plan.tool, provider: plan.provider, name: limits.name(plan),
                limit: main ? plan.windows[window].name : plan.windows[window].title,
                problem: plan.isOld(at: now) ? instant(plan.readAt).map { "Updated " + Self.ago($0, at: now) } : plan.problem(at: now),
                reading: LimitReading(plan.windows[window], of: plan, at: now),
                resetsIn: Self.resetsIn(instant(plan.windows[window].resetsAt), at: now))
        }
        let measured = limits.plans.compactMap { plan in plan.mainWindow(at: now).map { (plan: plan, row: row(plan, $0, true), main: $0) } }
        let wanted = ids.isEmpty
            ? measured.sorted { ($0.row.reading.left ?? .infinity) < ($1.row.reading.left ?? .infinity) }
            : ids.compactMap { id in measured.first { $0.plan.id == id } }
        let shown = wanted.prefix(most)

        main = shown.map(\.row)
        others = shown.reduce(into: [(title: String, rows: [Row])]()) { groups, entry in
            for index in entry.plan.windows.indices where index != entry.main {
                let title = entry.plan.windows[index].title
                if let group = groups.firstIndex(where: { $0.title == title }) {
                    groups[group].rows.append(row(entry.plan, index, false))
                } else {
                    groups.append((title, [row(entry.plan, index, false)]))
                }
            }
        }.map { Group(id: $0.title, rows: $0.rows) }
        freshness = Self.freshness(of: shown.map(\.plan), at: now)
    }

    func others(fittingLines lines: Int) -> [Group] {
        var left = lines
        return others.prefix { group in
            left -= group.rows.count + 1
            return left >= 0
        }
    }

    func drawn(otherLines: (Int) -> Int) -> [AnyHashable?] {
        (main + others(fittingLines: otherLines(main.count)).flatMap(\.rows)).flatMap(\.drawn) + [freshness]
    }

    private static func freshness(of plans: [PlanLimits.Plan], at now: Date) -> Freshness? {
        let old = plans.filter { $0.isOld(at: now) }.compactMap { instant($0.readAt) }.min()
        if let old { return .old(ago(old, at: now)) }
        return plans.compactMap { instant($0.readAt) }.min().map(Freshness.current)
    }

    private static func ago(_ date: Date, at now: Date) -> String {
        let minutes = Int(now.timeIntervalSince(date) / 60)
        if minutes >= 1440 { return counted(minutes / 1440, "day") + " ago" }
        if minutes >= 60 { return counted(minutes / 60, "hour") + " ago" }
        return minutes < 10 ? "just now" : "\(minutes / 10 * 10) min ago"
    }

    private static func resetsIn(_ date: Date?, at now: Date) -> String {
        guard let date else { return "–" }
        let left = date.timeIntervalSince(now)
        if left <= 0 { return "Due" }
        let minutes = Int((left / 60).rounded())
        if minutes < 60 { return "\(max(1, minutes)) min" }
        let hours = Int((left / 3600).rounded())
        return hours < 24 ? counted(hours, "hour") : counted(Int((left / 86400).rounded()), "day")
    }

    private static func counted(_ count: Int, _ unit: String) -> String { "\(count) \(unit)" + (count == 1 ? "" : "s") }
}

extension PlanLimits {
    static let mostChanges = 60

    func schedule(after now: Date, choosing ids: [String] = [], most: Int, otherLines: (Int) -> Int) -> (dates: [Date], reload: Date) {
        let changes = changes(after: now, choosing: ids, most: most, otherLines: otherLines)
        let tomorrow = now.addingTimeInterval(86400)
        let reload = changes.count > Self.mostChanges ? changes[Self.mostChanges / 2] : tomorrow
        return ([now] + changes.prefix(Self.mostChanges), min(reload, tomorrow))
    }

    func changes(after now: Date, choosing ids: [String] = [], most: Int, otherLines: (Int) -> Int) -> [Date] {
        let end = now.addingTimeInterval(86400)
        let halfHours = (1...48).map { now.addingTimeInterval(Double($0) * 1800) }
        let resets = plans.flatMap(\.windows).compactMap { instant($0.resetsAt) }
        let lastHours = resets.flatMap { reset in (1...6).map { reset.addingTimeInterval(Double($0) * -600) } }
        let ages = plans.compactMap { instant($0.readAt) }.flatMap { read in
            ([20, 30, 40, 50] + (1...24).map { $0 * 60 }).map { read.addingTimeInterval(Double($0) * 60) }
        }
        func drawn(_ date: Date) -> [AnyHashable?] { LimitsBoard(self, choosing: ids, most: most, at: date).drawn(otherLines: otherLines) }
        var shown = drawn(now)
        return Set((halfHours + lastHours + ages).filter { $0 <= end } + resets).filter { $0 > now }.sorted().filter { date in
            let next = drawn(date)
            defer { shown = next }
            return next != shown
        }
    }
}
