import Foundation
import WidgetKit

enum SavedLimits {
    static let widget = "WeeklyLimits"
    static let link = URL(string: "fleetfrog-widget://usage")

    private static let key = "WeeklyLimits"

    private static var store: UserDefaults? { UserDefaults(suiteName: "group.dev.fleetfrog.app") }

    static func read() -> PlanLimits {
        store?.data(forKey: key).flatMap(PlanLimits.init(saved:)) ?? PlanLimits(plans: [])
    }

    static func save(_ limits: PlanLimits) {
        if limits.plans.isEmpty {
            store?.removeObject(forKey: key)
        } else if let data = try? JSONEncoder().encode(limits) {
            store?.set(data, forKey: key)
        }
        WidgetCenter.shared.reloadTimelines(ofKind: widget)
    }

    static func clear() { save(PlanLimits(plans: [])) }
}
