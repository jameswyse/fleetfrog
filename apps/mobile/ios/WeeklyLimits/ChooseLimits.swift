import AppIntents
import WidgetKit

struct ChosenLimit: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Provider"
    static let defaultQuery = SavedLimitsQuery()

    let id: String
    let name: String

    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }
}

struct SavedLimitsQuery: EntityQuery {
    func entities(for ids: [String]) async throws -> [ChosenLimit] {
        let known = try await suggestedEntities()
        return ids.map { id in known.first { $0.id == id } ?? ChosenLimit(id: id, name: "Unavailable") }
    }

    func suggestedEntities() async throws -> [ChosenLimit] {
        let limits = SavedLimits.read()
        return limits.plans.filter { !$0.windows.isEmpty }.map { ChosenLimit(id: $0.id, name: limits.name($0)) }
    }
}

struct ChooseLimits: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Choose providers"

    @Parameter(title: "Providers", description: "Shows the providers with the least left if you choose none.",
               size: [.systemSmall: .init(min: 0, max: 1), .accessoryInline: .init(min: 0, max: 1),
                      .accessoryCircular: .init(min: 0, max: 1), .accessoryRectangular: .init(min: 0, max: 2),
                      .systemMedium: .init(min: 0, max: 3), .systemLarge: .init(min: 0, max: 6),
                      .systemExtraLarge: .init(min: 0, max: 6)])
    var providers: [ChosenLimit]?

    var chosen: [String] { providers?.map(\.id) ?? [] }

    static func most(in family: WidgetFamily) -> Int {
        switch family {
        case .systemSmall, .accessoryInline, .accessoryCircular: 1
        case .accessoryRectangular: 2
        case .systemMedium: 3
        default: 6
        }
    }
}
