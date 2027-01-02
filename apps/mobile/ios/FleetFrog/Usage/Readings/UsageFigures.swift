import Foundation

enum UsageFigures {
    private static let dollars = FloatingPointFormatStyle<Double>.Currency(code: "USD").presentation(.narrow)

    static func tokens(_ value: Double) -> String {
        value.formatted(.number.notation(.compactName).precision(.significantDigits(1...3)))
    }

    static func cost(_ amount: UsageAmount) -> String {
        let (cost, minimum) = (amount.cost, amount.unpriced > 0)
        if cost == 0 && minimum { return "Unpriced" }
        if cost > 0 && cost < 0.01 && !minimum { return "<" + 0.01.formatted(dollars) }
        let whole = cost >= 1000 ? dollars.precision(.fractionLength(0)) : dollars
        return minimum ? cost.formatted(whole.rounded(rule: .down)) + "+" : cost.formatted(whole)
    }

    static func text(_ amount: UsageAmount, _ measure: UsageMeasure) -> String {
        measure == .cost ? cost(amount) : tokens(amount.tokens)
    }

    static func spoken(_ amount: UsageAmount, _ measure: UsageMeasure) -> String {
        let text = text(amount, measure)
        if measure == .tokens { return text + " tokens" }
        return text.hasSuffix("+") ? "At least " + text.dropLast() : text
    }

    static func axis(_ value: Double, _ measure: UsageMeasure) -> String {
        if measure == .tokens { return tokens(value) }
        return value < 1000 ? value.formatted(dollars.precision(.fractionLength(0...2))) : "$" + tokens(value)
    }

    static func share(_ value: Double) -> String {
        value > 0 && value < 0.01 ? "<1%" : value.formatted(.percent.precision(.fractionLength(0)))
    }

    static func change(_ change: Double) -> String {
        if change == 0 { return "0%" }
        return (change > 0 ? "↑ " : "↓ ") + share(abs(change))
    }

    static func previous(_ days: UsageDays, endingOn today: String) -> String {
        if days.count == 1 { return days.to == today ? "yesterday" : "on the previous day" }
        return "in the previous \(days.count) days"
    }
}

struct UsageDates {
    var locale = Locale.current
    var today = UsageDays.day(.now)

    private func style() -> Date.FormatStyle { Date.FormatStyle(locale: locale, timeZone: .gmt) }

    private func isThisYear(_ day: String) -> Bool { day.prefix(4) == today.prefix(4) }

    private func date(_ start: String) -> Date? {
        switch start.count {
        case 7: UsageDays.midnight(start + "-01")
        case 10: UsageDays.midnight(start)
        default: UsageDays.midnight(String(start.prefix(10))).flatMap { day in
            Double(start.dropFirst(11).prefix(2)).map { day.addingTimeInterval($0 * 3600) }
        }
        }
    }

    func full(_ start: String) -> String {
        guard let date = date(start) else { return start }
        switch start.count {
        case 7: return date.formatted(style().month(.wide).year())
        case 10:
            let day = style().weekday(.abbreviated).day().month(.abbreviated)
            return date.formatted(isThisYear(start) ? day : day.year())
        default: return date.formatted(style().hour())
        }
    }

    func axis(_ start: String, among count: Int) -> String {
        guard let date = date(start) else { return start }
        switch start.count {
        case 7: return date.formatted(style().month(.abbreviated))
        case 10: return date.formatted(count <= 7 ? style().weekday(.abbreviated) : style().day().month(.abbreviated))
        default: return date.formatted(style().hour())
        }
    }

    func span(_ days: UsageDays) -> String {
        guard days.from != days.to, let from = UsageDays.midnight(days.from), let to = UsageDays.midnight(days.to) else {
            return full(days.from)
        }
        let span = Date.IntervalFormatStyle(locale: locale, timeZone: .gmt).day().month(.abbreviated)
        return (from..<to).formatted(isThisYear(days.to) ? span : span.year())
    }
}
