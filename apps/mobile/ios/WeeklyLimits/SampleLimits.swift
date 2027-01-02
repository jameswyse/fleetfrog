import Foundation

extension PlanLimits {
    static func sample(at now: Date) -> PlanLimits {
        func window(_ minutes: Int, left: Double, passed: Double) -> Window {
            let reset = now.addingTimeInterval(Double(minutes) * 60 * (1 - passed))
            return Window(name: nil, resetsAt: timestamp(reset), minutes: minutes, remaining: left,
                          pace: Window.Pace(passed: passed, difference: Int((passed * 100 - left).rounded()), runsOutAt: nil))
        }
        func plan(_ tool: String, _ provider: String, _ windows: [Window]) -> Plan {
            Plan(id: tool, tool: tool, provider: provider, readAt: timestamp(now), plan: nil, stale: false, windows: windows)
        }
        return PlanLimits(plans: [
            plan("codex", "Codex", [window(Window.week, left: 68, passed: 0.43), window(300, left: 74, passed: 0.47)]),
            plan("claude-code", "Claude", [window(Window.week, left: 52, passed: 0.57), window(300, left: 62, passed: 0.4)]),
            plan("antigravity", "Antigravity", [window(Window.week, left: 82, passed: 0.29)])
        ])
    }
}
