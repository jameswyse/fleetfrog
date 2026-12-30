import Foundation

enum Work: String, CaseIterable {
    case usage = "Usage"
    case sessions = "Sessions"
    case projects = "Projects"
    case pulls = "PRs"

    var title: String { self == .pulls ? "Pull requests" : rawValue }
    var icon: String {
        switch self {
        case .usage: "chart.bar"
        case .sessions: "bubble.left.and.bubble.right"
        case .projects: "folder"
        case .pulls: "arrow.triangle.branch"
        }
    }
    var path: String { self == .pulls ? "/pull-requests" : "/" + rawValue.lowercased() }
}

func agentName(_ tool: String) -> String {
    switch tool {
    case "codex": "Codex"
    case "claude-code": "Claude Code"
    case "grok-build": "Grok Build"
    case "opencode": "OpenCode"
    case "deepseek": "DeepSeek"
    case "kimi-code": "Kimi Code"
    case "zcode": "ZCode"
    default: tool.capitalized
    }
}

func instant(_ iso: String?) -> Date? {
    guard let iso else { return nil }
    return try? Date(iso, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true))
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

struct Recent: Decodable {
    let sessions: [Session]
    struct Session: Decodable, Identifiable {
        let id, tool, machine: String
        let activeAt, title: String?
        var name: String {
            if let title, !title.isEmpty { return title }
            return agentName(tool) + " session"
        }
    }
}

struct Conversation: Decodable {
    let steps: [Step]?
    struct Step: Decodable, Identifiable {
        let ordinal: Int
        let name, summary: String
        let failed: Bool
        var id: Int { ordinal }
    }

    let messages: [Message]
    let next, previous: Int?
    let canJump: Bool?
    struct Block: Decodable {
        let kind: String
        let marker: String?
        let depth: Int?
        let spans: [Span]
        let rows: [[String]]?

        struct Span: Decodable {
            let text: String
            let style, href: String?
        }
    }

    struct Message: Decodable, Identifiable {
        let blocks: [Block]?
        let ordinal: Int
        let speaker, text: String
        let sender, senderTool: String?
        let truncated: Bool
        var id: Int { ordinal }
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
}

struct Issues: Decodable {
    let problems: [Problem]
    let more: Int
    let records: [Record]?
    let links: [Link]?
    struct Record: Decodable, Identifiable {
        let id, kind, title: String
        let recordedAt: String?
        let explanation: String?
        let blocks: [Conversation.Block]?
    }
    struct Link: Decodable, Identifiable {
        let id, label, detail: String
    }
    struct Problem: Decodable, Identifiable {
        let id, title: String
        let description, workaround: String?
        let reports: Int
        let reportedAt: String?
        let descriptionBlocks, workaroundBlocks: [Conversation.Block]?
    }
}

struct Pulls: Decodable {
    let rows: [Pull]
    let total: Int
    let partial: Bool
    struct Pull: Decodable, Identifiable {
        let label, title, branch, section: String
        let number: Int
        let checks, actions, author, url, status, updatedAt: String?
        let additions, deletions: Int?
        let copies: [Copy]?
        struct Copy: Decodable {
            let machine: String
            let state: String?
            let session: Recent.Session?
        }
        let draft, stale: Bool
        var id: String { "\(label) #\(number)" }
        var state: String {
            if draft { return "Draft" }
            if status == "changes-requested" { return "Changes requested" }
            if status == "conflicts" { return "Merge conflicts" }
            if status == "blocked" { return "Blocked" }
            if status == "behind" { return "Behind base" }
            if status == "unknown" { return "Merge state unknown" }
            if status == "approved" { return "Approved" }
            if status == "ready" { return "Ready to merge" }
            if status == "awaiting-review" { return "Awaiting review" }
            if section == "review" { return "Review requested" }
            return "Open"
        }
        var link: URL? {
            guard let url, let link = URL(string: url), link.scheme == "https", link.host == "github.com",
                link.user == nil, link.password == nil, link.port == nil
            else { return nil }
            return link
        }
    }
}

enum WorkPage {
    case usage(Usage)
    case sessions(Recent)
    case projects(Projects)
    case pulls(Pulls)

    var firstID: String? {
        switch self {
        case .usage(let page): page.agents.first?.id ?? page.plans.first?.id
        case .sessions(let page): page.sessions.first?.id
        case .projects(let page): page.projects.first?.id
        case .pulls(let page): page.rows.first?.id
        }
    }

    func contains(_ id: String) -> Bool {
        switch self {
        case .usage(let page): page.agents.contains { $0.id == id } || page.plans.contains { $0.id == id }
        case .sessions(let page): page.sessions.contains { $0.id == id }
        case .projects(let page): page.projects.contains { $0.id == id }
        case .pulls(let page): page.rows.contains { $0.id == id }
        }
    }

    static func read(_ work: Work, hub: Hub, page: Int) async throws -> WorkPage {
        switch work {
        case .usage: .usage(try await hub.read(work.path + "?timeZone=" + (TimeZone.current.identifier.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "UTC"), as: Usage.self))
        case .sessions: .sessions(try await hub.read(work.path, as: Recent.self))
        case .projects: .projects(try await hub.read(work.path, as: Projects.self))
        case .pulls: .pulls(try await hub.read(work.path + "?page=\(page)", as: Pulls.self))
        }
    }
}
