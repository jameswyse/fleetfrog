import Foundation

struct PlanLimits: Codable, Sendable {
    let plans: [Plan]

    struct Plan: Codable, Identifiable, Sendable {
        let id, tool, provider, readAt: String
        let plan: String?
        let stale: Bool
        let windows: [Window]
        var label: String?

        var oldAfter: TimeInterval { (tool == "grok-build" ? 120 : 20) * 60 }

        func isOld(at now: Date) -> Bool {
            guard let read = instant(readAt) else { return true }
            return now.timeIntervalSince(read) >= oldAfter
        }

        func nextChange(after date: Date) -> Date {
            let tick = date.addingTimeInterval(30)
            return windows.compactMap { instant($0.resetsAt) }.filter { $0 > date && $0 < tick }.min() ?? tick
        }

        func problem(at now: Date) -> String? { isOld(at: now) ? "Old reading" : stale ? "Couldn’t check" : nil }

        func mainWindow(at now: Date) -> Int? {
            let length = { (index: Int) in windows[index].minutes ?? -1 }
            let shared = windows.indices.filter { windows[$0].name == nil }
            if let longest = shared.max(by: { length($0) < length($1) }) { return longest }
            let longest = windows.indices.map(length).max()
            let left = { (index: Int) in windows[index].left(at: now) ?? .infinity }
            return windows.indices.filter { length($0) == longest }.min { left($0) < left($1) }
        }
    }

    struct Window: Codable, Sendable {
        static let week = 10080

        struct Pace: Codable, Sendable {
            let passed: Double
            let difference: Int
            let runsOutAt: String?
        }

        let name, resetsAt: String?
        let minutes: Int?
        let remaining: Double?
        let pace: Pace?

        func left(at now: Date) -> Double? {
            instant(resetsAt).map { $0 > now } ?? true ? remaining : nil
        }

        var title: String { [length, name].compactMap { $0 }.joined(separator: ", ").nilIfEmpty ?? "Limit" }

        private var length: String? {
            guard let minutes else { return nil }
            if minutes == Self.week { return "Week" }
            let (count, unit) = minutes.isMultiple(of: 1440) ? (minutes / 1440, "day")
                : minutes.isMultiple(of: 60) ? (minutes / 60, "hour") : (minutes, "minute")
            return "\(count) \(unit)" + (count == 1 ? "" : "s")
        }
    }

    func name(_ plan: Plan) -> String {
        if let label = plan.label { return label }
        let accounts = plans.filter { $0.tool == plan.tool }
        guard accounts.count > 1, let index = accounts.firstIndex(where: { $0.id == plan.id }) else { return plan.provider }
        return "\(plan.provider) \(index + 1)"
    }

    func marksTimeLeft(at now: Date) -> Bool {
        plans.contains { plan in
            plan.windows.contains { LimitReading($0, of: plan, at: now).timeLeft != nil }
        }
    }
}

private extension String {
    var nilIfEmpty: String? { isEmpty ? nil : self }
}

struct LimitReading: Equatable {
    enum Tone { case plain, ahead, danger }

    let left: Double?
    let timeLeft: Double?
    let note: String?
    let tone: Tone
    let resets: String?
    let muted: Bool

    var percentage: String? {
        left.map { $0 > 0 && $0 < 1 ? "<1%" : "\(Int($0.rounded(.down)))%" }
    }

    init(_ window: PlanLimits.Window, of plan: PlanLimits.Plan, at now: Date, locale: Locale = .current, zone: TimeZone = .current) {
        muted = plan.problem(at: now) != nil
        let reset = instant(window.resetsAt)
        guard let remaining = window.left(at: now) else {
            (left, timeLeft, note, tone, resets) = (nil, nil, "Waiting for a new reading", .plain, nil)
            return
        }
        let times = LimitTimes(now: now, locale: locale, zone: zone)
        let pace = muted ? nil : window.pace
        let near = !muted && remaining <= 10
        left = remaining
        timeLeft = pace.map { 1 - $0.passed }
        resets = reset.map(times.resets)
        if let end = instant(pace?.runsOutAt) {
            (note, tone) = (times.runsOut(end), near ? .danger : .ahead)
        } else if near {
            (note, tone) = (remaining <= 0 ? "Limit reached" : "Near limit", .danger)
        } else {
            (note, tone) = (pace.map { $0.difference == 0 ? "On pace" : "\(-$0.difference)% to spare" }, .plain)
        }
    }
}

private struct LimitTimes {
    let now: Date
    let locale: Locale
    let zone: TimeZone

    private static let hour = 3600.0
    private static let day = 86400.0

    private var unit: Measurement<UnitDuration>.FormatStyle {
        .measurement(width: .narrow, usage: .asProvided).locale(locale)
    }

    private func day(_ date: Date, minutes: Bool) -> String {
        let style = Date.FormatStyle(locale: locale, timeZone: zone)
        if date.timeIntervalSince(now) >= 6 * Self.day { return date.formatted(style.day().month(.abbreviated)) }
        return date.formatted(minutes ? style.weekday(.abbreviated).hour().minute() : style.weekday(.abbreviated).hour())
    }

    func resets(_ date: Date) -> String {
        let left = date.timeIntervalSince(now)
        if left < 60 { return "Resets now" }
        if left >= Self.day { return "Resets " + day(date, minutes: true) }
        let minutes = Int(left / 60)
        return "Resets in " + Duration.seconds(minutes * 60).formatted(.units(allowed: [.hours, .minutes], width: .narrow).locale(locale))
    }

    func runsOut(_ date: Date) -> String {
        let left = date.timeIntervalSince(now)
        if left <= 0 { return "May have run out" }
        if left >= Self.day {
            return "Runs out about " + day(Date(timeIntervalSince1970: (date.timeIntervalSince1970 / Self.hour).rounded(.down) * Self.hour), minutes: false)
        }
        if left >= Self.hour {
            let hours = (left / Self.hour * 2).rounded(.down) / 2
            return "Runs out in about " + Measurement(value: hours, unit: UnitDuration.hours).formatted(unit)
        }
        if left >= 600 { return "Runs out in about " + Measurement(value: (left / 600).rounded(.down) * 10, unit: UnitDuration.minutes).formatted(unit) }
        return "Runs out soon"
    }
}
