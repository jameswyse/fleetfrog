import Foundation

@MainActor
enum UnfinishedSignOuts {
    private static let list = "signing-out"

    static func remember(_ hub: Hub) throws {
        let waiting = try HubKeychain.load(list)
        if !waiting.contains(hub) { try HubKeychain.save(waiting + [hub], in: list) }
    }

    static func end(_ hub: Hub) async {
        if await !ended(hub) { try? remember(hub) }
    }

    static func finish() async {
        guard let waiting = try? HubKeychain.load(list) else { return }
        for hub in waiting {
            guard await ended(hub), let left = try? HubKeychain.load(list) else { continue }
            try? HubKeychain.save(left.filter { $0 != hub }, in: list)
        }
    }

    static func ended(_ hub: Hub) async -> Bool {
        signOutConfirmed(status: await hub.answer("/logout", body: Data("{}".utf8))?.status)
    }
}
