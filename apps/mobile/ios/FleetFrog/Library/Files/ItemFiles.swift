import CryptoKit
import Foundation

enum LibraryFileError: String, LocalizedError {
    case unavailable = "This file is missing from the Library."
    case damaged = "The file didn't arrive intact. Try again."

    var errorDescription: String? { rawValue }
}

actor ItemFiles {
    typealias Download = @Sendable (LibraryFile) async throws -> URL

    private let listed: [String: LibraryFile]
    private let directory: URL
    private let download: Download
    private var ready: [String: URL] = [:]
    private var loading: [String: Task<URL, Error>] = [:]

    init(_ files: [LibraryFile], in directory: URL, download: @escaping Download) {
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
        let task = loading[path] ?? Task { [download] in
            if Self.matches(place, file) { return place }
            let received = try await download(file)
            defer { try? FileManager.default.removeItem(at: received) }
            guard Self.matches(received, file) else { throw LibraryFileError.damaged }
            try Self.keep(received, at: place)
            return place
        }
        loading[path] = task
        defer { loading[path] = nil }
        let url = try await task.value
        ready[path] = url
        return url
    }

    private static func place(for file: LibraryFile, in directory: URL) -> URL? {
        let name = file.name
        guard let sha = file.sha256, sha.wholeMatch(of: /[0-9a-f]{64}/) != nil,
              ![".", "..", ""].contains(name), !name.contains("/"), !name.contains("\0")
        else { return nil }
        return directory.appending(path: sha, directoryHint: .isDirectory).appending(path: name, directoryHint: .notDirectory)
    }

    private static func keep(_ received: URL, at place: URL) throws {
        let files = FileManager.default
        try files.createDirectory(at: place.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? files.removeItem(at: place)
        try files.moveItem(at: received, to: place)
        #if os(iOS)
        try files.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: place.path)
        #endif
    }

    private static func matches(_ url: URL, _ file: LibraryFile) -> Bool {
        guard let input = try? FileHandle(forReadingFrom: url) else { return false }
        defer { try? input.close() }
        var hash = SHA256()
        var size = 0
        while let chunk = try? input.read(upToCount: 1 << 20), !chunk.isEmpty {
            size += chunk.count
            hash.update(data: chunk)
        }
        return size == file.size && hash.finalize().map { String(format: "%02x", $0) }.joined() == file.sha256
    }
}
