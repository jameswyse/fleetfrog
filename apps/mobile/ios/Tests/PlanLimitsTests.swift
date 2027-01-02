import Foundation
import Testing
@testable import MobileNavigation

private let now = Date(timeIntervalSince1970: 1_798_840_800)

private func iso(_ minutes: Double) -> String {
    now.addingTimeInterval(minutes * 60).formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
}

private func window(_ changes: [String: Any] = [:]) -> [String: Any] {
    ["name": NSNull(), "minutes": 10080, "remaining": 68, "startsAt": NSNull(), "resetsAt": iso(3 * 1440),
     "pace": ["passed": 0.5, "difference": -18, "runsOutAt": NSNull()]].merging(changes) { _, new in new }
}

private func plan(_ id: String = "a", tool: String = "codex", readAt: Double = -2, stale: Bool = false,
                  windows: [[String: Any]]) -> [String: Any] {
    ["id": id, "tool": tool, "provider": tool == "codex" ? "Codex" : "Claude", "plan": "pro", "account": 1,
     "readAt": iso(readAt), "stale": stale, "windows": windows]
}

private func limits(_ plans: [String: Any]...) throws -> PlanLimits {
    try JSONDecoder().decode(PlanLimits.self, from: JSONSerialization.data(withJSONObject: ["plans": plans]))
}

private func reading(_ window: [String: Any], readAt: Double = -2, stale: Bool = false) throws -> LimitReading {
    let plan = try limits(plan(readAt: readAt, stale: stale, windows: [window])).plans[0]
    return LimitReading(plan.windows[0], of: plan, at: now, locale: Locale(identifier: "en_AU"), zone: .gmt)
}

@Test func aSteadyLimitShowsWhatAndWhenIsLeft() throws {
    let steady = try reading(window())
    #expect(steady.percentage == "68%" && steady.timeLeft == 0.5 && steady.tone == .plain)
    #expect(steady.note == "18% to spare")
    #expect(steady.resets?.hasPrefix("Resets Mon") == true)
    #expect(try reading(window(["pace": ["passed": 0.5, "difference": 0, "runsOutAt": NSNull()]])).note == "On pace")
    #expect(try reading(window(["pace": NSNull()])).note == nil)
}

@Test func aFastLimitSaysWhenItRunsOut() throws {
    func ends(_ minutes: Double) -> [String: Any] { ["passed": 0.5, "difference": 16, "runsOutAt": iso(minutes)] }
    let ahead = try reading(window(["remaining": 34, "pace": ends(150)]))
    #expect(ahead.note == "Runs out in about 2.5h" && ahead.tone == .ahead)
    #expect(try reading(window(["pace": ends(25)])).note == "Runs out in about 20m")
    #expect(try reading(window(["pace": ends(5)])).note == "Runs out soon")
    #expect(try reading(window(["pace": ends(-5)])).note == "May have run out")
    #expect(try reading(window(["pace": ends(2 * 1440)])).note?.hasPrefix("Runs out about Sun") == true)
    #expect(try reading(window(["remaining": 6, "pace": ends(150)])).tone == .danger)
}

@Test func aLimitNearItsEndStandsOutWithoutAForecast() throws {
    #expect(try reading(window(["remaining": 8, "pace": NSNull()])).note == "Near limit")
    let used = try reading(window(["remaining": 0, "pace": NSNull()]))
    #expect(used.note == "Limit reached" && used.percentage == "0%" && used.tone == .danger)
    #expect(try reading(window(["remaining": 0.4])).percentage == "<1%")
}

@Test func aLimitThatHasResetShowsNoBalance() throws {
    for late in [window(["resetsAt": iso(-1)]), window(["remaining": NSNull(), "resetsAt": iso(-1)])] {
        let reset = try reading(late)
        #expect(reset.left == nil && reset.percentage == nil && reset.timeLeft == nil && reset.resets == nil)
        #expect(reset.note == "Waiting for a new reading")
    }
}

@Test func anOldOrFailedReadingMakesNoForecast() throws {
    for uncertain in [try reading(window(["remaining": 5]), readAt: -21), try reading(window(["remaining": 5]), stale: true)] {
        #expect(uncertain.muted && uncertain.timeLeft == nil && uncertain.note == nil && uncertain.tone == .plain)
        #expect(uncertain.percentage == "5%")
    }
    let plans = try limits(plan(readAt: -21, windows: []), plan(stale: true, windows: []),
                           plan(tool: "grok-build", readAt: -100, windows: [])).plans
    #expect(plans.map { $0.problem(at: now) } == ["Old reading", "Couldn’t check", nil])
}

@Test func nearResetsCountDownAndFarOnesGiveTheDate() throws {
    #expect(try reading(window(["resetsAt": iso(0.5)])).resets == "Resets now")
    #expect(try reading(window(["resetsAt": iso(185)])).resets == "Resets in 3h 5m")
    #expect(try reading(window(["resetsAt": iso(20 * 1440)])).resets == "Resets 21 Jan")
    #expect(try reading(window(["resetsAt": NSNull()])).resets == nil)
}

@Test func windowsHaveTheDashboardsNames() throws {
    let plan = try limits(plan(windows: [
        window(), window(["name": "Sonnet"]), window(["minutes": 300]), window(["minutes": 1440]),
        window(["minutes": 90]), window(["minutes": NSNull(), "name": "Code review"]), window(["minutes": NSNull()])
    ])).plans[0]
    #expect(plan.windows.map(\.title) == ["Week", "Week, Sonnet", "5 hours", "1 day", "90 minutes", "Code review", "Limit"])
}

@Test func accountsOfOneProviderAreNumbered() throws {
    let all = try limits(plan("a", windows: []), plan("b", tool: "claude-code", windows: []), plan("c", windows: []))
    #expect(all.plans.map(all.name) == ["Codex 1", "Claude", "Codex 2"])
}

@Test func theMainLimitIsTheLongestSharedOne() throws {
    let shared = try limits(plan(windows: [window(["name": "Sonnet", "remaining": 3]), window(["minutes": 300]), window()])).plans[0]
    #expect(shared.mainWindow(at: .now) == 2)
    let models = try limits(plan(windows: [window(["name": "A", "minutes": 300]), window(["name": "B"])])).plans[0]
    #expect(models.mainWindow(at: .now) == 1)
    #expect(try limits(plan(windows: [])).plans[0].mainWindow(at: .now) == nil)
}

@Test func aLimitIsReadAgainTheMomentItResets() throws {
    let plan = try limits(plan(windows: [window(["resetsAt": iso(0.25)]), window(["resetsAt": iso(90)])])).plans[0]
    #expect(plan.nextChange(after: now) == now.addingTimeInterval(15))
    #expect(plan.nextChange(after: now.addingTimeInterval(15)) == now.addingTimeInterval(45))
}
