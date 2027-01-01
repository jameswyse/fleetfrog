import CryptoKit
import Foundation

extension Hub {
    var signInDigest: String { SHA256.hash(data: Data((origin + "\n" + token).utf8)).map { String(format: "%02x", $0) }.joined() }
}

enum LibraryCache {
    private static let root = FileManager.default.temporaryDirectory.appending(path: "library", directoryHint: .isDirectory)

    @MainActor static func clear() {
        try? FileManager.default.removeItem(at: root)
        HubPictures.clear()
    }

    static func emptyTemporaryFolder() {
        let files = FileManager.default
        for left in (try? files.contentsOfDirectory(at: files.temporaryDirectory, includingPropertiesForKeys: nil)) ?? [] {
            try? files.removeItem(at: left)
        }
    }

    static func files(of item: LibraryItem, hub: Hub, savedOffline: Bool = false) -> ItemFiles {
        let directory = root.appending(path: hub.signInDigest).appending(path: item.entry.id)
        let id = item.entry.id
        return ItemFiles(item.files, in: directory, savedOffline: savedOffline) { file in
            if let copy = await OfflineStore.shared.copy(of: file, in: id, hub.signIn) { return copy }
            return try await hub.download(file)
        }
    }
}
