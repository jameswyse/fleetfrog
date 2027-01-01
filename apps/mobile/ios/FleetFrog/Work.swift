import Foundation

enum Work: String, CaseIterable {
    case usage = "Usage"
    case projects = "Projects"
    case pulls = "PRs"

    var title: String { self == .pulls ? "Pull requests" : rawValue }
    var path: String { self == .pulls ? "/pull-requests" : "/" + rawValue.lowercased() }
}

func agentName(_ tool: String) -> String {
    Dashboard.agents[tool] ?? tool.capitalized
}

struct Usage: Decodable {
    let through: String?
    let cost, unpriced: Double?
    let previous: Comparison?
    struct Comparison: Decodable {
        let tokens: Double
        let cost: Double?
        let unpriced: Double
    }
    let daily: [Day]?
    struct Day: Decodable {
        let day: String
        let tool: String?
        let cost, unpriced: Double?
        let tokens: Double
    }

    var dates: [String] {
        guard let through, let date = instant(through + "T00:00:00.000Z") else { return [] }
        return (-6...0).map {
            date.addingTimeInterval(Double($0) * 86400).ISO8601Format(.iso8601.year().month().day())
        }
    }

    let plans: [Plan]
    let tokens: Double
    let sessions, uncounted: Int
    let agents: [Agent]

    struct Agent: Decodable, Identifiable {
        var id: String { "agent/" + (tool ?? "") }
        let tool: String?
        let cost, unpriced: Double?
        let tokens: Double
        let sessions: Int
    }

    struct Plan: Decodable, Identifiable {
        let tool, readAt: String
        let account: Int
        let plan: String?
        let windows: [Window]
        var id: String { "\(tool)/\(account)" }
        var week: Window? {
            windows.first { $0.minutes == 10080 && $0.name == nil }
                ?? windows.filter { $0.minutes == 10080 }.min {
                    ($0.remaining ?? .infinity) < ($1.remaining ?? .infinity)
                }
        }
    }

    struct Window: Decodable {
        let name, resetsAt: String?
        let minutes: Int?
        let remaining: Double?
        var title: String {
            if let name, !name.isEmpty { return minutes == nil ? name : name + " · " + duration }
            return duration
        }
        private var duration: String {
            guard let minutes else { return "Limit" }
            if minutes == 10080 { return "Weekly" }
            if minutes == 1440 { return "Daily" }
            return minutes.isMultiple(of: 60) ? "\(minutes / 60) hours" : "\(minutes) minutes"
        }
    }
}

extension Recent.Session {
    var name: String {
        if let title, !title.isEmpty { return title }
        return agentName(tool) + " session"
    }
}

struct Projects: Decodable {
    let groups: [Fleet.Group]?
    let projects: [Project]
    struct Project: Decodable, Identifiable {
        let id, name: String
        let problems, repositories: Int
        let icon, groupId: String?
    }

    struct Section: Identifiable {
        let group: Fleet.Group?
        let rows: [Project]
        var id: String? { group?.id }
    }

    func sections(matching search: String) -> [Section] {
        let groups = groups ?? []
        let ids = Set(groups.map(\.id))
        let visible = projects.filter { search.isEmpty || $0.name.localizedCaseInsensitiveContains(search) }
        let grouped = Dictionary(grouping: visible) { $0.groupId.flatMap { ids.contains($0) ? $0 : nil } }
        return (groups.map(Optional.some) + [nil]).compactMap { group in
            grouped[group?.id].map { Section(group: group, rows: $0) }
        }
    }
}

enum WorkPage {
    case usage(Usage)
    case projects(Projects)
    case pulls(Pulls)

    var firstID: String? {
        switch self {
        case .usage(let page): page.agents.first?.id ?? page.plans.first?.id
        case .projects(let page): page.projects.first?.id
        case .pulls(let page): page.rows.first?.id
        }
    }

    func contains(_ id: String) -> Bool {
        switch self {
        case .usage(let page): page.agents.contains { $0.id == id } || page.plans.contains { $0.id == id }
        case .projects(let page): page.projects.contains { $0.id == id }
        case .pulls(let page): page.rows.contains { $0.id == id }
        }
    }

    static func read(_ work: Work, hub: Hub, pullParameters: String) async throws -> WorkPage {
        switch work {
        case .usage: .usage(try await hub.read(work.path + "?timeZone=" + (TimeZone.current.identifier.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "UTC"), as: Usage.self))
        case .projects: .projects(try await hub.read(work.path, as: Projects.self))
        case .pulls: .pulls(try await hub.read(work.path + pullParameters, as: Pulls.self))
        }
    }
}

extension Usage {
    func accountName(_ plan: Plan) -> String {
        agentName(plan.tool) + (plans.filter { $0.tool == plan.tool }.count > 1 ? " \(plan.account)" : "")
    }
}

extension PlanLimits {
    init(_ usage: Usage) {
        plans = usage.plans.map { plan in
            Plan(id: plan.id, tool: plan.tool, provider: agentName(plan.tool), readAt: plan.readAt, plan: plan.plan, stale: false,
                 windows: plan.windows.map {
                     Window(name: $0.name, resetsAt: $0.resetsAt, minutes: $0.minutes, remaining: $0.remaining, pace: nil)
                 }, label: usage.accountName(plan))
        }
    }
}
