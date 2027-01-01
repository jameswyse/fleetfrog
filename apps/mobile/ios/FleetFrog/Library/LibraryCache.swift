import CryptoKit
import Foundation

enum LibraryCache {
    private static let root = FileManager.default.temporaryDirectory.appending(path: "library", directoryHint: .isDirectory)

    @MainActor static func clear() {
        try? FileManager.default.removeItem(at: root)
        LibraryPictures.clear()
    }

    static func files(of item: LibraryItem, hub: Hub) -> ItemFiles {
        let signIn = SHA256.hash(data: Data((hub.origin + "\n" + hub.token).utf8)).map { String(format: "%02x", $0) }.joined()
        let directory = root.appending(path: signIn).appending(path: item.entry.id)
        return ItemFiles(item.files, in: directory) { try await hub.download($0) }
    }
}
