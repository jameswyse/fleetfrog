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

    func remove(_ account: Account) throws {
        try update(items.filter { $0 != account })
    }

    private func update(_ next: [Account]) throws {
        try persist(next)
        items = next
    }
}

func splitItem<Item: Identifiable>(_ items: [Item], selection: Item.ID?, wide: Bool) -> Item? {
    items.first { $0.id == selection } ?? (wide && selection == nil ? items.first : nil)
}
