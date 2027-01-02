import AppKit
import Observation
import ServiceManagement

struct Shown: Decodable, Equatable {
    struct LaunchAgent: Decodable, Equatable {
        var startAtLogin: Bool
        let blocked: Bool

        private enum Key: CodingKey { case startAtLogin, path }

        init(from decoder: Decoder) throws {
            let values = try decoder.container(keyedBy: Key.self)
            startAtLogin = try values.decode(Bool.self, forKey: .startAtLogin)
            let path = try values.decode(String.self, forKey: .path)
            if #available(macOS 13, *) {
                blocked = SMAppService.statusForLegacyPlist(at: URL(fileURLWithPath: path)) == .requiresApproval
            } else {
                blocked = false
            }
        }
    }
    struct Live: Decodable, Equatable {
        enum Connection: String, Decodable { case connecting, connected, unreachable, notRunning }
        let connection: Connection
        let status: String
        let hub: String
        let dashboard: String?
        let linkedMachines: [String]?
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
    struct Files: Decodable, Equatable {
        let linked: Bool
        let hasCode: Bool
        var send: [String]
        var receive: [String]
        let unreadable: String?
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
    var launchAgent: LaunchAgent?
    let needsRegistration: Bool
    let updating: Bool?
    let live: Live
    var permissions: [String: Permission]
    let unreadablePermissions: String?
    var leftOut: [String]
    let unreadableLeftOut: String?
    var files: Files
    var menuBar: MenuBar
    let log: String
}

private struct Answer: Decodable {
    let shown: Shown
    let code: String?

    let confirmQuit: Bool

    private enum Key: CodingKey { case code, confirmQuit }

    init(from decoder: Decoder) throws {
        shown = try Shown(from: decoder)
        let result = try decoder.container(keyedBy: Key.self)
        code = try result.decodeIfPresent(String.self, forKey: .code)
        confirmQuit = try result.decode(Bool.self, forKey: .confirmQuit)
    }
}

enum Tier: String, Encodable {
    case repositories, git, cleanup, update, sessions, containers, send, receive, management, skills
    case containerControl = "container-control"
    case containerCleanup = "container-cleanup"
    case t3Projects = "t3-projects"
}

enum Topic: String, Encodable { case alerts = "Alerts", resets = "Resets" }

enum Choice {
    case permission(Tier, Bool)
    case leaveOut(String)
    case shareAgain(String)
    case startAtLogin(Bool)
    case visible(Bool)
    case icon(Shown.Icon)
    case notifications(Topic, Bool)
    case limit(String, Bool)
    case showLinks(Bool)
    case showCode
    case createCode
    case link(String)
    case linkAgain
    case unlink
    case addFolder(Tier, String)
    case addInbox
    case removeFolder(Tier, String)
    case start
    case registerAndStart
    case quit(cancelTransfer: Bool)
}

extension Choice: Encodable {
    private struct Permission: Encodable { let tier: Tier, allow: Bool }
    private struct Folder: Encodable { let folder: String }
    private struct Notifications: Encodable { let topic: Topic, on: Bool }
    private struct Shared: Encodable { let tier: Tier, folder: String }
    private struct Limit: Encodable { let tool: String, shown: Bool }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case let .permission(tier, allow): try container.encode(["permission": Permission(tier: tier, allow: allow)])
        case let .leaveOut(folder): try container.encode(["leaveOut": Folder(folder: folder)])
        case let .shareAgain(folder): try container.encode(["shareAgain": Folder(folder: folder)])
        case let .startAtLogin(on): try container.encode(["startAtLogin": on])
        case let .visible(visible): try container.encode(["visible": visible])
        case let .icon(icon): try container.encode(["icon": icon])
        case let .notifications(topic, on): try container.encode(["notifications": Notifications(topic: topic, on: on)])
        case let .limit(tool, shown): try container.encode(["limit": Limit(tool: tool, shown: shown)])
        case let .showLinks(shows): try container.encode(["showLinks": shows])
        case .showCode: try container.encode("showCode")
        case .createCode: try container.encode("createCode")
        case let .link(code): try container.encode(["link": ["code": code]])
        case .linkAgain: try container.encode("linkAgain")
        case .unlink: try container.encode("unlink")
        case let .addFolder(tier, folder): try container.encode(["addFolder": Shared(tier: tier, folder: folder)])
        case .addInbox: try container.encode("addInbox")
        case let .removeFolder(tier, folder): try container.encode(["removeFolder": Shared(tier: tier, folder: folder)])
        case .start: try container.encode("start")
        case .registerAndStart: try container.encode("registerAndStart")
        case let .quit(cancelTransfer): try container.encode(["quit": cancelTransfer])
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
    var isAskingToQuit = false
    private(set) var quitting = false
    var isAskingAboutManagement = false
    var isAskingAboutFolder = false
    private(set) var folderToShare = ""
    private(set) var problem: String?
    var hasProblem: Bool {
        get { problem != nil }
        set { if !newValue { problem = nil } }
    }
    var isReplacingCode = false
    var isUnlinking = false
    var isEnteringCode = false
    var enteredCode = ""
    var code: String?
    private(set) var codeProblem: String?
    private var waiting = 0
    var saving: Bool { waiting > 0 }

    func refresh() async {
        let answer = await withCheckedContinuation { continuation in
            ask(nil) { continuation.resume(returning: $0) }
        }
        if waiting == 0, let answer, answer.shown != shown { shown = answer.shown }
    }

    func choose(_ choice: Choice) {
        choose(choice) { [self] answer in
            if let problem = answer.shown.problem { self.problem = problem }
            if let code = answer.code { self.code = code }
        }
    }

    func quit(cancelTransfer: Bool = false) {
        guard !saving, !quitting else { return }
        quitting = true
        choose(.quit(cancelTransfer: cancelTransfer)) { [self] answer in
            if let problem = answer.shown.problem {
                self.problem = problem
            } else if answer.confirmQuit {
                isAskingToQuit = true
            } else {
                NSApp.terminate(nil)
            }
            quitting = false
        }
    }

    func link() {
        codeProblem = nil
        choose(.link(enteredCode)) { [self] answer in
            codeProblem = answer.shown.problem
            isEnteringCode = codeProblem != nil
        }
    }

    func startEnteringCode() {
        enteredCode = ""
        codeProblem = nil
        isEnteringCode = true
    }

    private func choose(_ choice: Choice, then: @escaping @MainActor (Answer) -> Void) {
        expect(choice)
        waiting += 1
        ask(choice) { [self] answer in
            waiting -= 1
            guard let answer else { return }
            if waiting == 0 { shown = answer.shown }
            then(answer)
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
        case let .startAtLogin(on): shown?.launchAgent?.startAtLogin = on
        case let .visible(visible): shown?.menuBar.visible = visible
        case let .icon(icon): shown?.menuBar.icon = icon
        case let .notifications(.alerts, on): shown?.menuBar.alerts = on
        case let .notifications(.resets, on): shown?.menuBar.resets = on
        case let .limit(tool, on):
            if let index = shown?.menuBar.limits.firstIndex(where: { $0.tool == tool }) {
                shown?.menuBar.limits[index].shown = on
            }
        case let .removeFolder(.send, folder): shown?.files.send.removeAll { $0 == folder }
        case let .removeFolder(.receive, folder): shown?.files.receive.removeAll { $0 == folder }
        default: break
        }
    }

    static func afterSaving(_ then: @escaping @MainActor () -> Void) {
        changes.async { DispatchQueue.main.async { then() } }
    }

    private func ask(_ choice: Choice?, then: @escaping @MainActor (Answer?) -> Void) {
        let text = choice.flatMap { try? JSONEncoder().encode($0) }.map { String(decoding: $0, as: UTF8.self) }
        changes.async {
            let answer = fleetfrog_settings(text)
            let data = Data(String(cString: answer).utf8)
            fleetfrog_free_settings(answer)
            let decoded = try? JSONDecoder().decode(Answer.self, from: data)
            DispatchQueue.main.async { then(decoded) }
        }
    }
}
