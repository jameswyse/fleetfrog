import Foundation
import Testing
@testable import MobileNavigation

private func report(_ changes: [String: Any] = [:]) throws -> UsageReport {
    let base: [String: Any] = [
        "from": "2026-12-27", "to": "2027-01-02", "tokens": 400, "cost": 8, "unpriced": 0, "uncounted": 0,
        "claudeUsageMayBeIncompleteBefore": NSNull(),
        "previous": ["from": "2026-12-20", "to": "2026-12-26", "tokens": 200, "cost": 10, "unpriced": 0,
                     "claudeUsageMayBeIncompleteBefore": NSNull()],
        "groups": [
            ["id": "codex", "label": "Codex", "tokens": 300, "cost": 3, "unpriced": 0],
            ["id": "claude-code", "label": "Claude", "tokens": 100, "cost": 5, "unpriced": 0]
        ],
        "series": [
            ["start": "2026-12-27", "id": "codex", "tokens": 300, "cost": 3, "unpriced": 0],
            ["start": "2027-01-02", "id": "claude-code", "tokens": 100, "cost": 5, "unpriced": 0]
        ]
    ]
    let data = try JSONSerialization.data(withJSONObject: base.merging(changes) { _, new in new })
    return try JSONDecoder().decode(UsageReport.self, from: data)
}

@Test func rangesEndTodayAndCrossTheNewYear() {
    #expect(UsageRange.today.days(endingOn: "2027-01-02") == UsageDays(from: "2027-01-02", to: "2027-01-02"))
    #expect(UsageRange.week.days(endingOn: "2027-01-02") == UsageDays(from: "2026-12-27", to: "2027-01-02"))
    #expect(UsageRange.quarter.days(endingOn: "2027-01-02").count == 90)
}

@Test func todayFollowsTheDevicesTimeZone() throws {
    let late = try #require(instant("2027-01-01T20:00:00.000Z"))
    #expect(UsageDays.day(late, in: .gmt) == "2027-01-01")
    #expect(UsageDays.day(late, in: try #require(TimeZone(identifier: "Australia/Brisbane"))) == "2027-01-02")
}

@Test func theQueryNamesItsDatesGroupingAndZone() throws {
    let query = UsageQuery(days: UsageDays(from: "2026-12-27", to: "2027-01-02"), by: .project)
    let path = query.path(in: try #require(TimeZone(identifier: "Australia/Brisbane")))
    #expect(path == "/usage/period?from=2026-12-27&to=2027-01-02&by=project&timeZone=Australia%2FBrisbane")
}

@Test func aQuietDayStaysInTheChart() throws {
    let slots = UsageSlots(try report())
    #expect(slots.starts.count == 7)
    #expect(slots.total(at: "2026-12-27").tokens == 300)
    #expect(slots.total(at: "2026-12-28") == UsageAmount())
    #expect(slots.total(at: "2027-01-02", of: ["codex"]) == UsageAmount())
}

@Test func oneDayChartsHoursAndLongPeriodsChartMonths() throws {
    let day = UsageSlots(try report(["from": "2027-01-02", "series": [
        ["start": "2027-01-02T09:00", "id": "codex", "tokens": 5, "cost": 1, "unpriced": 0]
    ]]))
    #expect(day.starts.count == 24)
    #expect(day.total(at: "2027-01-02T09:00").tokens == 5)

    let year = UsageSlots(try report(["from": "2026-02-10", "series": [
        ["start": "2026-02-11", "id": "codex", "tokens": 5, "cost": 1, "unpriced": 0],
        ["start": "2026-02-28", "id": "codex", "tokens": 7, "cost": 1, "unpriced": 0]
    ]]))
    #expect(year.starts.first == "2026-02" && year.starts.count == 12)
    #expect(year.total(at: "2026-02").tokens == 12)
}

@Test func steppingThroughDatesStopsAtEachEnd() throws {
    let slots = UsageSlots(try report())
    #expect(slots.stepped(from: nil, by: 1) == "2026-12-27")
    #expect(slots.stepped(from: nil, by: -1) == "2027-01-02")
    #expect(slots.stepped(from: "2026-12-27", by: 1) == "2026-12-28")
    #expect(slots.stepped(from: "2026-12-27", by: -1) == "2026-12-27")
}

@Test func labelsNeverExceedTheRoom() throws {
    let slots = UsageSlots(try report(["from": "2026-10-05"]))
    #expect(slots.starts.count == 90)
    for room in 1...12 { #expect(slots.labelled(fitting: room).count <= room) }
    #expect(UsageSlots(try report()).labelled(fitting: 7).count == 7)
}

@Test func groupsFollowTheMeasure() throws {
    let usage = try report()
    #expect(usage.largestFirst(.cost).map(\.id) == ["claude-code", "codex"])
    #expect(usage.largestFirst(.tokens).map(\.id) == ["codex", "claude-code"])
}

@Test func comparesOnlyCompletePeriods() throws {
    #expect(try report().change(.tokens) == 1)
    #expect(abs(try #require(report().change(.cost)) + 0.2) < 0.0001)
    #expect(try report(["unpriced": 4]).change(.cost) == nil)
    #expect(try report(["unpriced": 4]).change(.tokens) == 1)
    let partial: [String: Any] = ["tokens": 200, "cost": 10, "unpriced": 0, "claudeUsageMayBeIncompleteBefore": "2026-12-24"]
    #expect(try report(["previous": partial]).change(.tokens) == nil)
    let unused: [String: Any] = ["tokens": 0, "cost": NSNull(), "unpriced": 0, "claudeUsageMayBeIncompleteBefore": NSNull()]
    #expect(try report(["previous": unused]).change(.tokens) == nil)
}

@Test func anUnpricedReportShowsTokens() throws {
    #expect(try report(["cost": NSNull()]).measure(.cost) == .tokens)
    #expect(try report().measure(.cost) == .cost)
}

@Test func costsSayWhenTheyAreAtLeastThatMuch() {
    let dollars = { (cost: Double) in cost.formatted(.currency(code: "USD").presentation(.narrow)) }
    #expect(UsageFigures.cost(UsageAmount(cost: 12.349)) == dollars(12.35))
    #expect(UsageFigures.cost(UsageAmount(cost: 12.349, unpriced: 2)) == dollars(12.34) + "+")
    #expect(UsageFigures.spoken(UsageAmount(cost: 12.349, unpriced: 2), .cost).hasPrefix("At least"))
    #expect(UsageFigures.cost(UsageAmount(unpriced: 2)) == "Unpriced")
    #expect(UsageFigures.cost(UsageAmount(cost: 0.002)).hasPrefix("<"))
    #expect(UsageFigures.cost(UsageAmount(cost: 0.004, unpriced: 2)) == dollars(0) + "+")
}

@Test func anUnpricedGroupHasNoShareOfTheCost() {
    let total = UsageAmount(tokens: 10, cost: 4, unpriced: 5)
    #expect(UsageAmount(tokens: 5, unpriced: 5).share(of: total, .cost) == nil)
    #expect(UsageAmount(tokens: 5, unpriced: 5).share(of: total, .tokens) == 0.5)
}

@Test func changesMatchTheDashboardsWords() {
    #expect(UsageFigures.change(0) == "0%")
    #expect(UsageFigures.change(0.12).hasPrefix("↑ 12"))
    #expect(UsageFigures.change(-0.002) == "↓ <1%")
    #expect(UsageFigures.previous(UsageDays(from: "2027-01-02", to: "2027-01-02"), endingOn: "2027-01-02") == "yesterday")
    #expect(UsageFigures.previous(UsageDays(from: "2026-12-30", to: "2026-12-30"), endingOn: "2027-01-02") == "on the previous day")
    #expect(UsageFigures.previous(UsageDays(from: "2026-12-27", to: "2027-01-02"), endingOn: "2027-01-02") == "in the previous 7 days")
}

@Test func datesReadInTheReadersLanguage() {
    let dates = UsageDates(locale: Locale(identifier: "en_AU"), today: "2027-01-02")
    #expect(dates.full("2027-01-02") == "Sat, 2 Jan")
    #expect(dates.axis("2027-01-02", among: 7) == "Sat")
    #expect(dates.axis("2027-01-02", among: 30) == "2 Jan")
    #expect(dates.full("2026-12") == "December 2026")
    #expect(dates.full("2027-01-02T09:00").contains("9"))
    #expect(dates.span(UsageDays(from: "2026-12-27", to: "2027-01-02")).contains("27 Dec"))
    #expect(!dates.span(UsageDays(from: "2027-01-01", to: "2027-01-02")).contains("2027"))
    #expect(dates.span(UsageDays(from: "2026-01-01", to: "2026-01-31")).hasSuffix("Jan 2026"))
    #expect(dates.full("2026-01-31") == "Sat, 31 Jan 2026")
}

@Test func providersAndModelsKeepTheirBrandColours() {
    #expect(UsageGrouping.agent.colors(largestFirst: ["codex", "claude-code", "antigravity"]) ==
        ["codex": .openai1, "claude-code": .anthropic1, "antigravity": .google1])
    #expect(UsageGrouping.model.colors(largestFirst: ["claude-opus-5-6", "anthropic/claude-haiku-5-5", "gpt-6"]) ==
        ["claude-opus-5-6": .anthropic1, "anthropic/claude-haiku-5-5": .anthropic2, "gpt-6": .openai1])
}

@Test func smallGroupsShareOneColourOnlyWhenThereAreManyOfThem() {
    let seven = (1...7).map { Optional("model-\($0)") }
    #expect(UsageGrouping.project.colors(largestFirst: seven).count == 6)
    let brands: [String?] = ["codex", "claude-code", "deepseek", "grok-build", "pi", "opencode", "kimi-code"]
    #expect(UsageGrouping.agent.colors(largestFirst: brands).count == 7)
    #expect(UsageGrouping.agent.colors(largestFirst: brands + ["zcode"]).count == 6)
}

@Test func hoursThatHaveNotHappenedCannotBeSelected() throws {
    let zone = try #require(TimeZone(identifier: "Australia/Brisbane"))
    let now = try #require(instant("2027-01-01T22:30:00.000Z"))
    let today = UsageSlots(try report(["from": "2027-01-02"]), at: now, in: zone)
    #expect(today.starts.count == 24)
    #expect(today.selectable.last == "2027-01-02T08:00")
    #expect(today.stepped(from: "2027-01-02T08:00", by: 1) == "2027-01-02T08:00")
    #expect(today.stepped(from: nil, by: -1) == "2027-01-02T08:00")
    #expect(UsageSlots(try report(["from": "2027-01-01", "to": "2027-01-01"]), at: now, in: zone).selectable.count == 24)
    #expect(UsageSlots(try report(), at: now, in: zone).selectable.count == 7)
}
