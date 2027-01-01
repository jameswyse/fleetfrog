import CryptoKit
import Foundation

enum LibraryFileError: String, LocalizedError {
    case unavailable = "This file is missing from the Library."
    case damaged = "The file didn't arrive intact. Try again."

    var errorDescription: String? { rawValue }
}

actor ItemFiles {
    typealias Download = @Sendable (LibraryFile) async throws -> URL

    nonisolated let savedOffline: Bool
    private let listed: [String: LibraryFile]
    private let directory: URL
    private let download: Download
    private var ready: [String: URL] = [:]
    private var loading: [URL: Load] = [:]

    private struct Load {
        let task: Task<URL, Error>
        var readers = 0
    }

    init(_ files: [LibraryFile], in directory: URL, savedOffline: Bool = false, download: @escaping Download) {
        self.savedOffline = savedOffline
        listed = Dictionary(files.map { ($0.path, $0) }) { first, _ in first }
        self.directory = directory
        self.download = download
    }

    nonisolated func file(at path: String) -> LibraryFile? { listed[path] }

    func open(_ path: String) async throws -> URL {
        if let url = ready[path] { return url }
        guard let file = listed[path], !file.missing, !file.deleted, file.url != nil,
              let place = Self.place(for: file, in: directory)
        else { throw LibraryFileError.unavailable }
        let task = loading[place]?.task ?? Task { [download] in
            if Self.matches(place, file) { return place }
            let received = try await download(file)
            defer { try? FileManager.default.removeItem(at: received) }
            guard Self.matches(received, file) else { throw LibraryFileError.damaged }
            try Task.checkCancellation()
            try Self.keep(received, at: place)
            return place
        }
        loading[place, default: Load(task: task)].readers += 1
        defer { if loading[place]?.task == task { loading[place] = nil } }
        let url = try await withTaskCancellationHandler {
            try await task.value
        } onCancel: {
            Task { await leave(place, task) }
        }
        ready[path] = url
        return url
    }

    private func leave(_ place: URL, _ task: Task<URL, Error>) {
        guard loading[place]?.task == task else { return }
        loading[place]?.readers -= 1
        if loading[place]?.readers == 0 {
            loading[place] = nil
            task.cancel()
        }
    }

    static func place(for file: LibraryFile, in directory: URL) -> URL? {
        let name = file.name
        guard let sha = file.sha256, sha.wholeMatch(of: /[0-9a-f]{64}/) != nil,
              ![".", "..", ""].contains(name), !name.contains("/"), !name.contains("\0")
        else { return nil }
        return directory.appending(path: sha, directoryHint: .isDirectory).appending(path: name, directoryHint: .notDirectory)
    }

    private static func keep(_ received: URL, at place: URL) throws {
        let files = FileManager.default
        try files.createDirectory(at: place.deletingLastPathComponent(), withIntermediateDirectories: true)
        #if os(iOS)
        try files.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: received.path)
        #endif
        guard rename(received.path, place.path) == 0 else { throw CocoaError(.fileWriteUnknown) }
    }

    static func matches(_ url: URL, _ file: LibraryFile) -> Bool {
        guard let input = try? FileHandle(forReadingFrom: url) else { return false }
        defer { try? input.close() }
        var hash = SHA256()
        var size = 0
        while autoreleasepool(invoking: {
            guard let chunk = try? input.read(upToCount: 1 << 20), !chunk.isEmpty else { return false }
            size += chunk.count
            hash.update(data: chunk)
            return true
        }) {}
        return size == file.size && hash.finalize().map { String(format: "%02x", $0) }.joined() == file.sha256
    }
}
