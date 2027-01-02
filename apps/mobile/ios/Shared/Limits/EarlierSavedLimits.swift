import Foundation

private struct EarlierSavedLimits: Decodable {
    struct Plan: Decodable {
        let name: String
        let left: Double
        let resetsAt: Date?
        let readAt: Date
    }

    static let tools = ["Codex": "codex", "Claude": "claude-code", "Antigravity": "antigravity", "Grok": "grok-build"]

    let plans: [Plan]
}

extension PlanLimits {
    init?(saved data: Data) {
        if let limits = try? JSONDecoder().decode(Self.self, from: data) {
            self = limits
        } else if let earlier = try? JSONDecoder().decode(EarlierSavedLimits.self, from: data) {
            plans = earlier.plans.sorted { $0.name < $1.name }.map { plan in
                let names = plan.name.components(separatedBy: " · ")
                let account = names[0].split(separator: " ")
                let provider = account.last.flatMap { Int($0) } == nil ? names[0] : account.dropLast().joined(separator: " ")
                let window = Window(name: names.count > 1 ? names[1] : nil, resetsAt: plan.resetsAt.map(timestamp), minutes: Window.week, remaining: plan.left, pace: nil)
                return Plan(id: plan.name, tool: EarlierSavedLimits.tools[provider] ?? provider, provider: provider,
                            readAt: timestamp(plan.readAt), plan: nil, stale: false, windows: [window], label: names[0])
            }
        } else {
            return nil
        }
    }
}
