import Foundation
import Testing
@testable import MobileNavigation

private let now = Date(timeIntervalSince1970: 1_790_000_000)

private func minutes(_ count: Double) -> Date { now.addingTimeInterval(count * 60) }

private func window(_ left: Double?, _ length: Int = PlanLimits.Window.week, name: String? = nil, resetsIn: Double? = 4320) -> PlanLimits.Window {
    PlanLimits.Window(name: name, resetsAt: resetsIn.map { timestamp(minutes($0)) }, minutes: length, remaining: left, pace: nil)
}

private func plan(_ id: String, _ tool: String, age: Double = 2, _ windows: PlanLimits.Window...) -> PlanLimits.Plan {
    PlanLimits.Plan(id: id, tool: tool, provider: tool.capitalized, readAt: timestamp(minutes(-age)), plan: nil, stale: false, windows: windows)
}

private let limits = PlanLimits(plans: [
    plan("a", "codex", window(68), window(74, 300)),
    plan("b", "claude", window(34), window(62, 300), window(0, name: "Sonnet")),
    plan("c", "claude", window(20)),
    plan("d", "grok", window(6))
])

private func names(_ board: LimitsBoard) -> [String] { board.main.map(\.name) }

@Test func aPlanWithOnlyModelLimitsShowsItsLowestLongestOne() {
    let models = PlanLimits(plans: [
        plan("a", "antigravity", window(88, 300, name: "Gemini"), window(97, name: "Gemini"), window(0, name: "Claude and GPT")),
        plan("b", "codex", window(40))
    ])
    let board = LimitsBoard(models, most: 2, at: now)
    #expect(board.main.map(\.percentage) == ["0%", "40%"])
    #expect(board.main.map(\.limit) == ["Claude and GPT", nil])
    #expect(board.main[0].spoken == "Antigravity, Claude and GPT, 0% left, resets in 3 days")
    #expect(board.others.map(\.id) == ["5 hours, Gemini", "Week, Gemini"])
}

@Test func aModelLimitThatHasResetGivesWayToTheNextLowest() {
    let models = PlanLimits(plans: [plan("a", "antigravity", window(0, name: "Claude and GPT", resetsIn: 30), window(62, name: "Gemini"))])
    #expect(LimitsBoard(models, most: 1, at: now).main.map(\.limit) == ["Claude and GPT"])
    let later = LimitsBoard(models, most: 1, at: minutes(30))
    #expect(later.main.map(\.limit) == ["Gemini"])
    #expect(later.main.map(\.percentage) == ["62%"])
    #expect(later.others.map(\.id) == ["Week, Claude and GPT"])
    let allReset = LimitsBoard(models, most: 1, at: minutes(4320)).main[0]
    #expect(allReset.percentage == "–" && allReset.resetsIn == "Due")
}

@Test func everyLaterResetChangesTheWidget() {
    let later = PlanLimits(plans: [plan("a", "codex", window(40, resetsIn: 1445), window(40, 300, resetsIn: 6000))])
    let changes = later.changes(after: now, most: 1, otherLines: { 11 - $0 })
    #expect(changes.contains(minutes(1445)) && changes.contains(minutes(6000)))
    #expect(LimitsBoard(later, most: 1, at: minutes(1445)).main[0].percentage == "–")
}

@Test func widgetsWithNoChoiceShowThePlansWithTheLeastLeft() {
    #expect(names(LimitsBoard(limits, most: 3, at: now)) == ["Grok", "Claude 2", "Claude 1"])
}

@Test func widgetsShowChosenAccountsInTheOrderChosen() {
    let board = LimitsBoard(limits, choosing: ["a", "c", "gone"], most: 3, at: now)
    #expect(names(board) == ["Codex", "Claude 2"])
    #expect(board.main.map(\.percentage) == ["68%", "20%"])
    #expect(names(LimitsBoard(limits, choosing: ["gone"], most: 3, at: now)).isEmpty)
}

@Test func shorterAndModelLimitsAreGroupedByLength() {
    let board = LimitsBoard(limits, choosing: ["a", "b"], most: 6, at: now)
    #expect(board.others.map(\.id) == ["5 hours", "Week, Sonnet"])
    #expect(board.others.map { $0.rows.map(\.name) } == [["Codex", "Claude 1"], ["Claude 1"]])
    #expect(board.others(fittingLines: 4).map(\.id) == ["5 hours"])
    #expect(board.others(fittingLines: 2).isEmpty)
}

@Test func aLimitThatHasResetIsNeverShownAsCurrent() {
    let reset = PlanLimits(plans: [plan("a", "codex", window(4, resetsIn: 30))])
    #expect(LimitsBoard(reset, most: 1, at: now).main[0].percentage == "4%")
    let later = LimitsBoard(reset, most: 1, at: minutes(30)).main[0]
    #expect(later.percentage == "–")
    #expect(later.reading.left == nil)
    #expect(later.resetsIn == "Due")
    #expect(reset.changes(after: now, most: 1, otherLines: { _ in 0 }).contains(minutes(30)))
}

@Test func widgetsSayHowOldAnOldReadingIs() {
    let aged = PlanLimits(plans: [plan("a", "codex", age: 200, window(40)), plan("b", "claude", age: 5, window(50))])
    #expect(LimitsBoard(aged, most: 2, at: now).freshness == .old("3 hours ago"))
    #expect(LimitsBoard(aged, most: 2, at: now).main.map(\.spoken) == [
        "Codex, 40% left, resets in 3 days, Updated 3 hours ago", "Claude, 50% left, resets in 3 days"
    ])
    #expect(LimitsBoard(aged, choosing: ["b"], most: 2, at: now).freshness == .current(minutes(-5)))
    #expect(LimitsBoard(aged, choosing: ["b"], most: 2, at: minutes(15)).freshness == .old("20 min ago"))
    #expect(aged.changes(after: now, choosing: ["b"], most: 2, otherLines: { _ in 0 }).contains(minutes(15)))
    #expect(LimitsBoard(aged, choosing: ["a"], most: 1, at: minutes(1440)).freshness == .old("1 day ago"))
}

@Test func aCircleWritesTheNameWhenAMarkAndNumberCannotTellAccountsApart() {
    let rows = LimitsBoard(limits, choosing: ["a", "b", "c"], most: 3, at: now).main
    #expect(rows.map(\.account) == [nil, "1", "2"])
    #expect(rows.map(\.needsName) == [false, false, false])
    let labelled = ["Work laptop", "Codex 12", "W2", "Codex Work"].enumerated().map { index, label in
        var named = plan("\(index)", "codex", window(40))
        named.label = label
        return named
    }
    let named = LimitsBoard(PlanLimits(plans: labelled), most: 4, at: now).main
    #expect(named.map(\.account) == [nil, "12", nil, nil])
    #expect(named.map(\.needsName) == [true, false, true, true])
}

@Test func aWidgetChangesOnlyWhenWhatItShowsDoes() {
    let paced = PlanLimits.Window(name: nil, resetsAt: timestamp(minutes(700)), minutes: PlanLimits.Window.week, remaining: 40,
                                  pace: .init(passed: 0.5, difference: 10, runsOutAt: timestamp(minutes(125))))
    let busy = PlanLimits(plans: [plan("a", "codex", paced, window(60, 300, resetsIn: 215))]
        + (1...11).map { plan("other\($0)", "claude", age: Double($0) * 1.5, window(50, resetsIn: 300 + Double($0) * 7), window(70, 300, resetsIn: 105)) })
    let shown = { (date: Date) in
        LimitsBoard(busy, choosing: ["a"], most: 1, at: date).main.map { [$0.spoken, "\($0.reading.muted)"] }
    }
    let small = busy.changes(after: now, choosing: ["a"], most: 1, otherLines: { _ in 0 })
    #expect([18, 28, 38, 48, 58, 650, 660, 670, 680, 690, 700].map(minutes).allSatisfy(small.contains))
    #expect(zip([now] + small, small).allSatisfy { shown($0) != shown($1) })
    #expect(!small.contains(minutes(215)))
    #expect(busy.changes(after: now, choosing: ["a"], most: 6, otherLines: { 11 - $0 }).contains(minutes(215)))
    #expect(!small.contains(minutes(105)))
    #expect(busy.changes(after: now, most: 6, otherLines: { 11 - $0 }).contains(minutes(105)))
}

@Test func shorterLimitsThatDoNotFitDoNotChangeTheWidget() {
    let six = PlanLimits(plans: (1...6).map { plan("\($0)", "claude", window(50, resetsIn: 6000), window(70, 300, resetsIn: 95)) })
    #expect(LimitsBoard(six, most: 6, at: now).others(fittingLines: 5).isEmpty)
    #expect(!six.changes(after: now, most: 6, otherLines: { 11 - $0 }).contains(minutes(95)))
    #expect(six.changes(after: now, most: 6, otherLines: { _ in 9 }).contains(minutes(95)))
}

@Test func aLongDayIsShownInPartsSoTheTimelineStaysSmall() {
    let busy = PlanLimits(plans: (1...12).map {
        plan("\($0)", "claude", age: Double($0) * 1.5, window(50, resetsIn: 300 + Double($0) * 37), window(70, 300, resetsIn: 100 + Double($0) * 23))
    })
    let changes = busy.changes(after: now, most: 6, otherLines: { 11 - $0 })
    #expect(changes.count > PlanLimits.mostChanges)
    let long = busy.schedule(after: now, most: 6, otherLines: { 11 - $0 })
    #expect(long.dates == [now] + changes.prefix(PlanLimits.mostChanges))
    #expect(long.reload == changes[PlanLimits.mostChanges / 2])
    let quiet = PlanLimits(plans: [plan("a", "codex", window(40, resetsIn: 6000))])
    let short = quiet.schedule(after: now, most: 1, otherLines: { _ in 0 })
    #expect(short.dates == [now] + quiet.changes(after: now, most: 1, otherLines: { _ in 0 }))
    #expect(short.reload == minutes(1440))
}

@Test(arguments: [(0.2, "1 min"), (59.4, "59 min"), (59.6, "1 hour"), (1400, "23 hours"), (1420, "1 day"), (5760, "4 days")])
func theTimeUntilAResetMatchesTheMacMenu(after: Double, text: String) {
    let board = LimitsBoard(PlanLimits(plans: [plan("a", "codex", window(40, resetsIn: after))]), most: 1, at: now)
    #expect(board.main[0].resetsIn == text)
}

@Test func widgetsReadWhatTheEarlierAppSaved() throws {
    let read = now.timeIntervalSinceReferenceDate - 60
    let saved = """
    {"plans":[{"name":"Grok","left":6,"readAt":\(read)},
    {"name":"Claude 2 · Sonnet","left":20,"resetsAt":\(read + 3660),"readAt":\(read)},
    {"name":"Claude 3","left":34.5,"resetsAt":\(read + 90060),"readAt":\(read)}]}
    """
    let limits = try #require(PlanLimits(saved: Data(saved.utf8)))
    let board = LimitsBoard(limits, most: 3, at: now)
    #expect(board.main.map(\.tool) == ["grok-build", "claude-code", "claude-code"])
    #expect(names(board) == ["Grok", "Claude 2", "Claude 3"])
    #expect(board.main.map(\.limit) == [nil, "Sonnet", nil])
    #expect(board.main.map(\.percentage) == ["6%", "20%", "34%"])
    #expect(board.main.map(\.resetsIn) == ["–", "1 hour", "1 day"])
}

@Test func widgetsReadBackWhatTheAppSaves() throws {
    let saved = try JSONEncoder().encode(limits)
    let read = try #require(PlanLimits(saved: saved))
    #expect(names(LimitsBoard(read, most: 4, at: now)) == names(LimitsBoard(limits, most: 4, at: now)))
    #expect(PlanLimits(saved: Data("{}".utf8)) == nil)
}
