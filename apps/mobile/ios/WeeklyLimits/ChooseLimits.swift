import AppIntents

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
        return limits.plans.filter { $0.mainWindow != nil }.map { ChosenLimit(id: $0.id, name: limits.name($0)) }
    }
}

struct ChooseLimits: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Choose providers"

    @Parameter(title: "Providers", description: "Shows the providers with the least left if you choose none.")
    var providers: [ChosenLimit]?
}
