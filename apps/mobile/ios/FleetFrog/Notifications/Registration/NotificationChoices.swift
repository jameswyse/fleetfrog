import Foundation

enum NotificationTopic: String, Codable, Sendable {
    case approvals, resets
}

struct NotificationChoice: Codable, Equatable, Sendable {
    var route: String
    var approvals = false
    var resets = false

    var isOn: Bool { approvals || resets }

    subscript(topic: NotificationTopic) -> Bool {
        get { topic == .approvals ? approvals : resets }
        set { if topic == .approvals { approvals = newValue } else { resets = newValue } }
    }
}

struct NotificationChoices: Equatable {
    private var hubs: [String: NotificationChoice]

    init(saved: Data?) {
        hubs = saved.flatMap { try? JSONDecoder().decode([String: NotificationChoice].self, from: $0) } ?? [:]
    }

    var saved: Data? { try? JSONEncoder().encode(hubs) }
    var anyOn: Bool { !hubs.isEmpty }

    subscript(origin: String) -> NotificationChoice? {
        get { hubs[origin] }
        set { hubs[origin] = newValue?.isOn == true ? newValue : nil }
    }

    func origin(route: String) -> String? {
        hubs.first { $0.value.route == route }?.key
    }

    mutating func keepOnly(_ origins: [String]) {
        hubs = hubs.filter { origins.contains($0.key) }
    }
}

struct NotificationOpen: Equatable, Sendable {
    let route: String
    let topic: NotificationTopic

    init?(payload: [AnyHashable: Any]) {
        guard let route = payload["route"] as? String, UUID(uuidString: route) != nil,
              let name = payload["topic"] as? String, let topic = NotificationTopic(rawValue: name) else { return nil }
        self.route = route
        self.topic = topic
    }
}
