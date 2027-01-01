import CryptoKit
import Foundation

struct HubSignIn: Hashable, Sendable {
    let origin, token: String
}

enum OfflineAccess: Equatable, Sendable {
    case unknown, locked
    case open(until: Date)
}

enum OfflineError: String, LocalizedError {
    case interrupted = "Saving was interrupted. Try again."

    var errorDescription: String? { rawValue }
}

actor OfflineStore {
    static let changed = Notification.Name("OfflineStoreChanged")

    enum Reply: Equatable, Sendable {
        case renewed(until: Date)
        case ended, disconnected

        init?(status: Int, expires: String?, signIn: String?) {
            if status == 401 { self = signIn == "disconnected" ? .disconnected : .ended }
            else if (200...299).contains(status), let until = instant(expires) { self = .renewed(until: until) }
            else { return nil }
        }
    }

    private struct Record: Codable, Equatable {
        let account: String
        var token: String?
        var until: Date
    }

    private let root: URL
    private let now: @Sendable () -> Date
    private var retired: Set<HubSignIn> = []

    init(root: URL, now: @escaping @Sendable () -> Date = { .now }) {
        self.root = root
        self.now = now
        Self.removeUnfinishedItems(in: root)
    }

    private static func removeUnfinishedItems(in root: URL) {
        for item in contents(of: root).flatMap(contents).flatMap(contents)
        where item.lastPathComponent != drafts && !exists(manifest(in: item)) {
            try? FileManager.default.removeItem(at: item)
        }
    }

    func access(_ signIn: HubSignIn) -> OfflineAccess {
        guard let record = record(signIn.origin), record.token == Self.digest(signIn.token) else { return .unknown }
        return record.until > now() ? .open(until: record.until) : .locked
    }

    func signedIn(_ signIn: HubSignIn, account: String, until: Date) throws {
        guard !retired.contains(signIn) else { return }
        let record = Record(account: Self.digest(account), token: Self.digest(signIn.token), until: until)
        try write(record, for: signIn.origin)
        for place in Self.contents(of: folder(signIn.origin)) where ![record.account, "access.json"].contains(place.lastPathComponent) {
            try? FileManager.default.removeItem(at: place)
        }
    }

    func signInReplaced(_ origin: String) throws {
        guard var record = record(origin) else { return }
        record.token = nil
        try write(record, for: origin)
    }

    func retire(_ signIn: HubSignIn) { retired.insert(signIn) }

    func heard(_ reply: Reply, from signIn: HubSignIn) {
        guard var record = record(signIn.origin), record.token == Self.digest(signIn.token) else { return }
        switch reply {
        case .disconnected: return forget(signIn.origin)
        case .ended: record.until = .distantPast
        case .renewed(let until): record.until = until
        }
        if record != self.record(signIn.origin) { try? write(record, for: signIn.origin) }
    }

    func keepOnly(_ origins: [String]) {
        let kept = Set(origins.map(Self.digest))
        for place in Self.contents(of: root) where !kept.contains(place.lastPathComponent) {
            try? FileManager.default.removeItem(at: place)
        }
        announce()
    }

    func items(_ signIn: HubSignIn) -> [LibraryItem] {
        guard let folder = openItems(signIn) else { return [] }
        return Self.contents(of: folder).compactMap { Self.read(Self.manifest(in: $0)) }
            .sorted { $0.entry.name.localizedStandardCompare($1.entry.name) == .orderedAscending }
    }

    func item(_ id: String, _ signIn: HubSignIn) -> LibraryItem? {
        openItems(signIn).flatMap { Self.read(Self.manifest(in: $0.appending(path: Self.digest(id)))) }
    }

    func copy(of file: LibraryFile, in id: String, _ signIn: HubSignIn) -> URL? {
        guard let folder = openItems(signIn),
              let place = ItemFiles.place(for: file, in: Self.files(in: folder.appending(path: Self.digest(id)))),
              let saved = Self.contents(of: place.deletingLastPathComponent()).first(where: { ItemFiles.matches($0, file) }) else { return nil }
        let copy = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        return (try? FileManager.default.copyItem(at: saved, to: copy)).map { copy }
    }

    func icon(of entry: LibraryEntry, _ signIn: HubSignIn) -> Data? {
        guard let address = entry.iconUrl, let folder = openItems(signIn) else { return nil }
        return try? Data(contentsOf: Self.icons(in: folder.appending(path: Self.digest(entry.id))).appending(path: Self.digest(address)))
    }

    func saveIcon(_ icon: Data, of entry: LibraryEntry, _ signIn: HubSignIn) throws {
        guard let address = entry.iconUrl, let folder = openItems(signIn) else { return }
        let place = folder.appending(path: Self.digest(entry.id))
        guard Self.exists(Self.manifest(in: place)) else { return }
        try prepare(Self.icons(in: place))
        try Self.write(icon, to: Self.icons(in: place).appending(path: Self.digest(address)))
    }

    func save(_ item: LibraryItem, _ signIn: HubSignIn, updating: Bool = false, download: @escaping ItemFiles.Download) async throws {
        guard let folder = openItems(signIn) else { throw OfflineError.interrupted }
        let place = folder.appending(path: Self.digest(item.entry.id))
        let alreadySaved = Self.exists(Self.manifest(in: place))
        guard alreadySaved || !updating else { throw OfflineError.interrupted }
        let files = ItemFiles(item.files, in: Self.files(in: place), download: download)
        let wanted = item.files.filter { !$0.missing && !$0.deleted }
        do {
            try prepare(Self.files(in: place))
            for file in wanted {
                _ = try await files.open(file.path)
                try Task.checkCancellation()
                guard openItems(signIn) == folder else { throw OfflineError.interrupted }
            }
            guard !alreadySaved || Self.exists(Self.manifest(in: place)),
                  wanted.allSatisfy({ ItemFiles.place(for: $0, in: Self.files(in: place)).map(Self.exists) == true }) else {
                throw OfflineError.interrupted
            }
            try Self.write(JSONEncoder().encode(item), to: Self.manifest(in: place))
        } catch {
            if !Self.exists(Self.record(in: self.folder(signIn.origin))) { forget(signIn.origin) }
            else if !Self.exists(Self.manifest(in: place)) { try? FileManager.default.removeItem(at: place) }
            throw error
        }
        for old in Self.contents(of: Self.icons(in: place)) where old.lastPathComponent != item.entry.iconUrl.map(Self.digest) {
            try? FileManager.default.removeItem(at: old)
        }
        Self.removeCopies(in: Self.files(in: place), except: wanted)
        announce()
    }

    func draft(for item: String, _ signIn: HubSignIn) -> CommentDraft? { openItems(signIn).flatMap(Self.readDrafts)?[item] }

    func keep(_ draft: CommentDraft, for item: String, _ signIn: HubSignIn) {
        guard let folder = openItems(signIn) else { return }
        var drafts = Self.readDrafts(in: folder) ?? [:]
        drafts[item] = draft.text.isEmpty && draft.unansweredText == nil ? nil : draft
        try? prepare(folder)
        try? Self.write(JSONEncoder().encode(drafts), to: folder.appending(path: Self.drafts))
    }

    private static func readDrafts(in folder: URL) -> [String: CommentDraft]? { read(folder.appending(path: drafts)) }

    func remove(_ id: String, _ signIn: HubSignIn) {
        guard let record = record(signIn.origin), record.token == Self.digest(signIn.token) else { return }
        try? FileManager.default.removeItem(at: items(signIn.origin, record).appending(path: Self.digest(id)))
        announce()
    }

    private static func removeCopies(in folder: URL, except wanted: [LibraryFile]) {
        let kept = Set(wanted.map { ItemFiles.place(for: $0, in: folder).flatMap(canonicalPath) })
        guard !kept.contains(nil) else { return }
        for checksum in contents(of: folder) {
            for copy in contents(of: checksum) {
                if let path = canonicalPath(copy), !kept.contains(path) { try? FileManager.default.removeItem(at: copy) }
            }
            rmdir(checksum.path)
        }
    }

    private static func canonicalPath(_ place: URL) -> String? {
        (try? place.resourceValues(forKeys: [.canonicalPathKey]))?.canonicalPath
    }

    private func forget(_ origin: String) {
        try? FileManager.default.removeItem(at: folder(origin))
        announce()
    }

    private func announce() { NotificationCenter.default.post(name: Self.changed, object: nil) }

    private func folder(_ origin: String) -> URL { root.appending(path: Self.digest(origin)) }

    private func items(_ origin: String, _ record: Record) -> URL { folder(origin).appending(path: record.account) }

    private func openItems(_ signIn: HubSignIn) -> URL? {
        guard case .open = access(signIn), let record = record(signIn.origin) else { return nil }
        return items(signIn.origin, record)
    }

    private func record(_ origin: String) -> Record? {
        Self.read(Self.record(in: folder(origin)))
    }

    private func write(_ record: Record, for origin: String) throws {
        try prepare(folder(origin))
        try Self.write(JSONEncoder().encode(record), to: Self.record(in: folder(origin)))
        announce()
    }

    private func prepare(_ folder: URL) throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var place = root
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try place.setResourceValues(values)
    }

    private static func write(_ data: Data, to place: URL) throws {
        #if os(iOS)
        try data.write(to: place, options: [.atomic, .completeFileProtection])
        #else
        try data.write(to: place, options: .atomic)
        #endif
    }

    private static func read<Value: Decodable>(_ place: URL) -> Value? {
        (try? Data(contentsOf: place)).flatMap { try? JSONDecoder().decode(Value.self, from: $0) }
    }

    private static func exists(_ place: URL) -> Bool { FileManager.default.fileExists(atPath: place.path) }

    private static let drafts = "comments.json"

    private static func record(in folder: URL) -> URL { folder.appending(path: "access.json") }

    private static func manifest(in folder: URL) -> URL { folder.appending(path: "item.json") }

    private static func files(in folder: URL) -> URL { folder.appending(path: "files", directoryHint: .isDirectory) }

    private static func icons(in folder: URL) -> URL { folder.appending(path: "icons", directoryHint: .isDirectory) }

    private static func contents(of folder: URL) -> [URL] {
        (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
    }

    private static func digest(_ text: String) -> String {
        SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
    }
}
