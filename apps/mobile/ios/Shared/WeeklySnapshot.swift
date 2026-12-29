import Foundation
import WidgetKit

struct WeeklySnapshot: Codable {
    struct Plan: Codable, Identifiable {
        let name: String
        let left: Double
        let resetsAt: Date?
        let readAt: Date

        var id: String { name }
    }

    let plans: [Plan]

    static let kind = "WeeklyLimits"
    static let link = URL(string: "fleetfrog-widget://usage")

    private static var store: UserDefaults? {
        UserDefaults(suiteName: "group.dev.fleetfrog.app")
    }

    static func read() -> WeeklySnapshot {
        guard let data = store?.data(forKey: kind),
            let value = try? JSONDecoder().decode(Self.self, from: data)
        else { return Self(plans: []) }
        return value
    }

    static func save(_ plans: [Plan]) {
        if plans.isEmpty {
            store?.removeObject(forKey: kind)
        } else if let data = try? JSONEncoder().encode(Self(plans: plans)) {
            store?.set(data, forKey: kind)
        }
        WidgetCenter.shared.reloadTimelines(ofKind: kind)
    }
}
