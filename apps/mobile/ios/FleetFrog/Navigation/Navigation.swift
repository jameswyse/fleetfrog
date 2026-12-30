import Observation

@Observable
final class SavedHubs<Account: Identifiable & Equatable> {
    private(set) var items: [Account]
    private let persist: ([Account]) throws -> Void

    init(_ items: [Account], persist: @escaping ([Account]) throws -> Void) {
        self.items = items
        self.persist = persist
    }

    func select(_ account: Account) throws {
        try update([account] + items.filter { $0.id != account.id })
    }

    @MainActor
    func connect(_ account: Account, revoke: () async -> Void, load: () async -> Void) async throws {
        do {
            try select(account)
        } catch {
            await revoke()
            throw error
        }
        await load()
    }

    func remove(_ account: Account) throws {
        try update(items.filter { $0 != account })
    }

    private func update(_ next: [Account]) throws {
        try persist(next)
        items = next
    }
}

func splitItem<Item: Identifiable>(_ items: [Item], selection: Item.ID?, wide: Bool, retained: Item? = nil) -> Item? {
    guard let selection else { return wide ? items.first : nil }
    return items.first { $0.id == selection } ?? (retained?.id == selection ? retained : nil)
}

func pullNotice(partial: Bool, empty: Bool) -> String? {
    if partial { return empty ? "No pull requests to show" : "Some pull requests may be missing." }
    return empty ? "No open pull requests" : nil
}
