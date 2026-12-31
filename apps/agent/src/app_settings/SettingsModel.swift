import Foundation
import Observation

struct Shown: Decodable, Equatable {
    struct Live: Decodable, Equatable {
        enum Connection: String, Decodable { case connecting, connected, unreachable, notRunning }
        let connection: Connection
        let status: String
        let hub: String
        let dashboard: String?
        let notificationsBlocked: Bool
    }
    struct Permission: Decodable, Equatable {
        let name: String
        let explanation: String
        var on: Bool
    }
    struct Limit: Decodable, Equatable, Identifiable {
        let tool: String
        let name: String
        var shown: Bool
        var id: String { tool }
    }
    enum Icon: String, Codable { case colour, mono }
    struct MenuBar: Decodable, Equatable {
        var visible: Bool
        var icon: Icon
        var alerts: Bool
        var resets: Bool
        var limits: [Limit]
    }
    let problem: String?
    let version: String
    let live: Live
    var permissions: [String: Permission]
    let unreadablePermissions: String?
    var leftOut: [String]
    let unreadableLeftOut: String?
    var menuBar: MenuBar
    let log: String
}

enum Tier: String, Encodable {
    case repositories, git, cleanup, update, sessions, containers, management
    case containerControl = "container-control"
    case containerCleanup = "container-cleanup"
    case t3Projects = "t3-projects"
}

enum Topic: String, Encodable { case alerts = "Alerts", resets = "Resets" }

enum Choice {
    case permission(Tier, Bool)
    case leaveOut(String)
    case shareAgain(String)
    case visible(Bool)
    case icon(Shown.Icon)
    case notifications(Topic, Bool)
    case limit(String, Bool)
    case start
}

extension Choice: Encodable {
    private struct Permission: Encodable { let tier: Tier, allow: Bool }
    private struct Folder: Encodable { let folder: String }
    private struct Notifications: Encodable { let topic: Topic, on: Bool }
    private struct Limit: Encodable { let tool: String, shown: Bool }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case let .permission(tier, allow): try container.encode(["permission": Permission(tier: tier, allow: allow)])
        case let .leaveOut(folder): try container.encode(["leaveOut": Folder(folder: folder)])
        case let .shareAgain(folder): try container.encode(["shareAgain": Folder(folder: folder)])
        case let .visible(visible): try container.encode(["visible": visible])
        case let .icon(icon): try container.encode(["icon": icon])
        case let .notifications(topic, on): try container.encode(["notifications": Notifications(topic: topic, on: on)])
        case let .limit(tool, shown): try container.encode(["limit": Limit(tool: tool, shown: shown)])
        case .start: try container.encode("start")
        }
    }
}

private let changes = DispatchQueue(label: "net.fleetfrog.settings", qos: .userInitiated)

@available(macOS 14, *)
@MainActor
@Observable
final class SettingsModel {
    private(set) var shown: Shown?
    var pane: Pane? = .general
    var isAskingAboutManagement = false
    var isAskingAboutFolder = false
    private(set) var folderToShare = ""
    private(set) var problem: String?
    var hasProblem: Bool {
        get { problem != nil }
        set { if !newValue { problem = nil } }
    }
    private var waiting = 0

    func refresh() async {
        let answer = await withCheckedContinuation { continuation in
            ask(nil) { continuation.resume(returning: $0) }
        }
        if waiting == 0, let answer, answer != shown { shown = answer }
    }

    func choose(_ choice: Choice) {
        expect(choice)
        waiting += 1
        ask(choice) { [self] answer in
            waiting -= 1
            guard let answer else { return }
            if waiting == 0 { shown = answer }
            if let problem = answer.problem { self.problem = problem }
        }
    }

    func askToShare(_ folder: String) {
        folderToShare = folder
        isAskingAboutFolder = true
    }

    private func expect(_ choice: Choice) {
        switch choice {
        case let .permission(tier, allow): shown?.permissions[tier.rawValue]?.on = allow
        case let .shareAgain(folder): shown?.leftOut.removeAll { $0 == folder }
        case let .visible(visible): shown?.menuBar.visible = visible
        case let .icon(icon): shown?.menuBar.icon = icon
        case let .notifications(.alerts, on): shown?.menuBar.alerts = on
        case let .notifications(.resets, on): shown?.menuBar.resets = on
        case let .limit(tool, on):
            if let index = shown?.menuBar.limits.firstIndex(where: { $0.tool == tool }) {
                shown?.menuBar.limits[index].shown = on
            }
        case .leaveOut, .start: break
        }
    }

    static func afterSaving(_ then: @escaping @MainActor () -> Void) {
        changes.async { DispatchQueue.main.async { then() } }
    }

    private func ask(_ choice: Choice?, then: @escaping @MainActor (Shown?) -> Void) {
        let text = choice.flatMap { try? JSONEncoder().encode($0) }.map { String(decoding: $0, as: UTF8.self) }
        changes.async {
            let answer = fleetfrog_settings(text)
            let data = Data(String(cString: answer).utf8)
            fleetfrog_free_settings(answer)
            let shown = try? JSONDecoder().decode(Shown.self, from: data)
            DispatchQueue.main.async { then(shown) }
        }
    }
}
